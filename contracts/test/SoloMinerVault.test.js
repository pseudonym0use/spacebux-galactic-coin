const { expect } = require("chai");
const { ethers } = require("hardhat");
const { time } = require("@nomicfoundation/hardhat-network-helpers");
const fs = require("fs");
const path = require("path");

describe("SoloMinerVault & SoloMinerVaultFactory (R2-CRITICAL-01 Griefing Defense)", function () {
  let verifier, token, factory;
  let owner, gasTank, newGasTank, attacker;
  let wasmExports, wasmMemory, challengePtr, solutionPtr;

  const ROUND_DURATION = 28800; // 8 hours
  const GRACE_PERIOD = 900; // 15 minutes
  const TARGET_WEIGHT = 100_000n * 1_000_000n;

  async function solveK8(targetToken, round, recipient) {
    const c = await targetToken.challenge(round, recipient);
    new Uint8Array(wasmMemory.buffer, challengePtr, 32).set(ethers.getBytes(c));

    const discovered = [];
    let n = 0n;
    while (discovered.length < 8 && n < 500n) {
      if (wasmExports.equix_solve(challengePtr, n, solutionPtr) === 1) {
        const solBytes = new Uint8Array(wasmMemory.buffer, solutionPtr, 16);
        const solHex = "0x" + Buffer.from(solBytes).toString("hex");
        const [, digestHex] = await verifier.benchmarkGas(c, n, solHex);
        discovered.push({ nonce: n, solution: solHex, digestBigInt: BigInt(digestHex) });
      }
      n++;
    }
    expect(discovered.length).to.equal(8);
    discovered.sort((a, b) =>
      a.digestBigInt < b.digestBigInt ? -1 : a.digestBigInt > b.digestBigInt ? 1 : 0
    );
    return {
      nonces: discovered.map((d) => d.nonce),
      solutions: discovered.map((d) => d.solution),
    };
  }

  before(async function () {
    const wasmPath = path.join(__dirname, "../../web/equix_core.wasm");
    const wasmBytes = fs.readFileSync(wasmPath);
    const wasmModule = await WebAssembly.instantiate(wasmBytes);
    wasmExports = wasmModule.instance.exports;
    wasmMemory = wasmExports.memory;
    challengePtr = wasmExports.equix_alloc(32);
    solutionPtr = wasmExports.equix_alloc(16);
  });

  beforeEach(async function () {
    [, owner, gasTank, newGasTank, attacker] = await ethers.getSigners();

    const VerifierFactory = await ethers.getContractFactory("EquiXVerifier");
    verifier = await VerifierFactory.deploy();
    await verifier.waitForDeployment();

    const TokenFactory = await ethers.getContractFactory("SpaceBuxToken");
    token = await TokenFactory.deploy(
      await verifier.getAddress(),
      ethers.MaxUint256,
      ROUND_DURATION,
      GRACE_PERIOD,
      TARGET_WEIGHT,
      true
    );
    await token.waitForDeployment();
    await token.pokeSeed();

    const Factory = await ethers.getContractFactory("SoloMinerVaultFactory");
    factory = await Factory.deploy(await token.getAddress());
    await factory.waitForDeployment();
  });

  it("locks the implementation contract against direct initialization", async function () {
    const implAddr = await factory.implementation();
    const impl = await ethers.getContractAt("SoloMinerVault", implAddr);
    await expect(impl.initialize(attacker.address, attacker.address)).to.be.revertedWithCustomError(
      impl,
      "AlreadyInitialized"
    );
  });

  it("deploys deterministic EIP-1167 clones matching predictVault and blocks duplicates", async function () {
    const predicted = await factory.predictVault(owner.address);
    const tx = await factory.connect(owner).createVault(gasTank.address);
    await expect(tx)
      .to.emit(factory, "SoloVaultCreated")
      .withArgs(owner.address, predicted, gasTank.address);

    expect(await factory.vaultOf(owner.address)).to.equal(predicted);

    const vault = await ethers.getContractAt("SoloMinerVault", predicted);
    expect(await vault.owner()).to.equal(owner.address);
    expect(await vault.submitter()).to.equal(gasTank.address);
    expect(await vault.token()).to.equal(await token.getAddress());

    await expect(factory.connect(owner).createVault(gasTank.address))
      .to.be.revertedWithCustomError(factory, "VaultAlreadyExists")
      .withArgs(predicted);
  });

  it("blocks unauthorized submitWork on both the vault and SpaceBuxToken directly", async function () {
    await factory.connect(owner).createVault(gasTank.address);
    const vaultAddr = await factory.vaultOf(owner.address);
    const vault = await ethers.getContractAt("SoloMinerVault", vaultAddr);

    const work = await solveK8(token, 0n, vaultAddr);

    // Attacker calling vault.submitWork reverts
    await expect(
      vault.connect(attacker).submitWork(0n, work.nonces, work.solutions)
    ).to.be.revertedWithCustomError(vault, "Unauthorized");

    // Attacker calling SpaceBuxToken.submitWork directly with victim's vault as recipient reverts
    await expect(
      token.connect(attacker)["submitWork(uint256,address,uint256[8],bytes[8])"](
        0n,
        vaultAddr,
        work.nonces,
        work.solutions
      )
    ).to.be.revertedWithCustomError(token, "Unauthorized");

    // Victim's vault weight remains 0 (no griefing)
    expect(await token.weightOf(0n, vaultAddr)).to.equal(0n);
  });

  it("allows gasTank to submitWork and claimAndForward 100% of rewards to owner (single & batch)", async function () {
    await factory.connect(owner).createVault(gasTank.address);
    const vaultAddr = await factory.vaultOf(owner.address);
    const vault = await ethers.getContractAt("SoloMinerVault", vaultAddr);

    // Round 0 via gasTank
    const work0 = await solveK8(token, 0n, vaultAddr);
    await expect(vault.connect(gasTank).submitWork(0n, work0.nonces, work0.solutions))
      .to.emit(vault, "WorkForwarded")
      .withArgs(0n, gasTank.address);
    expect(await token.weightOf(0n, vaultAddr)).to.be.gt(0n);

    // Advance into Round 1 and seed
    await time.increase(ROUND_DURATION + GRACE_PERIOD + 1);
    await token.pokeSeed();

    // Round 1 via owner
    const work1 = await solveK8(token, 1n, vaultAddr);
    await expect(vault.connect(owner).submitWork(1n, work1.nonces, work1.solutions))
      .to.emit(vault, "WorkForwarded")
      .withArgs(1n, owner.address);

    // Advance past Round 1 grace period so both 0 and 1 are claimable
    await time.increase(ROUND_DURATION + GRACE_PERIOD + 1);

    const ownerBalBefore = await token.balanceOf(owner.address);

    // Single claimAndForward for Round 0 via gasTank
    await expect(vault.connect(gasTank).claimAndForward([0n]))
      .to.emit(vault, "RewardsForwarded");

    const ownerBalAfter0 = await token.balanceOf(owner.address);
    expect(ownerBalAfter0).to.be.gt(ownerBalBefore);
    expect(await token.balanceOf(vaultAddr)).to.equal(0n);

    // Multi-round claimAndForward works on batch path
    await token.pokeSeed();
    const work2 = await solveK8(token, 2n, vaultAddr);
    await vault.connect(gasTank).submitWork(2n, work2.nonces, work2.solutions);
    await time.increase(ROUND_DURATION + GRACE_PERIOD + 1);

    await expect(vault.connect(gasTank).claimAndForward([1n, 2n]))
      .to.emit(vault, "RewardsForwarded");

    const ownerBalAfterBatch = await token.balanceOf(owner.address);
    expect(ownerBalAfterBatch).to.be.gt(ownerBalAfter0);
    expect(await token.balanceOf(vaultAddr)).to.equal(0n);
  });

  it("allows owner to rotate or revoke submitter and sweep tokens, blocking non-owners", async function () {
    await factory.connect(owner).createVault(gasTank.address);
    const vaultAddr = await factory.vaultOf(owner.address);
    const vault = await ethers.getContractAt("SoloMinerVault", vaultAddr);

    await expect(
      vault.connect(attacker).setSubmitter(attacker.address)
    ).to.be.revertedWithCustomError(vault, "OnlyOwner");

    await expect(
      vault.connect(gasTank).setSubmitter(newGasTank.address)
    ).to.be.revertedWithCustomError(vault, "OnlyOwner");

    await expect(vault.connect(owner).setSubmitter(newGasTank.address))
      .to.emit(vault, "SubmitterUpdated")
      .withArgs(gasTank.address, newGasTank.address);

    const work = await solveK8(token, 0n, vaultAddr);
    await expect(
      vault.connect(gasTank).submitWork(0n, work.nonces, work.solutions)
    ).to.be.revertedWithCustomError(vault, "Unauthorized");

    await expect(vault.connect(newGasTank).submitWork(0n, work.nonces, work.solutions))
      .to.emit(vault, "WorkForwarded")
      .withArgs(0n, newGasTank.address);

    // Revoke submitter completely
    await vault.connect(owner).setSubmitter(ethers.ZeroAddress);
    await time.increase(ROUND_DURATION + GRACE_PERIOD + 1);
    await expect(vault.connect(newGasTank).claimAndForward([0n])).to.be.revertedWithCustomError(
      vault,
      "Unauthorized"
    );

    // Owner can still claim & forward, and sweepToken is owner-only
    await expect(vault.connect(owner).claimAndForward([0n])).to.emit(vault, "RewardsForwarded");
    await expect(
      vault.connect(attacker).sweepToken(await token.getAddress())
    ).to.be.revertedWithCustomError(vault, "OnlyOwner");
  });
});
