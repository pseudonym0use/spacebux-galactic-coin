const { expect } = require("chai");
const { ethers } = require("hardhat");
const { time } = require("@nomicfoundation/hardhat-network-helpers");

describe("XBUXPoolVaultV3 — Hardened Solvency Isolation, Guardian Timelock & Nonce Slicing", function () {
  let mockToken;
  let vaultSyndicate;
  let vaultHunter;
  let deployer, coordinator, guardian, miner1, miner2, miner3, relayer, attacker, newCoordinator, newGuardian;
  const dummySolutions = Array(8).fill("0x1234567890abcdef1234567890abcdef");

  // Merkle tree utilities
  function hashLeaf(minerAddress, amount) {
    const inner = ethers.keccak256(
      ethers.AbiCoder.defaultAbiCoder().encode(["address", "uint256"], [minerAddress, amount])
    );
    return ethers.keccak256(inner);
  }

  function hashPair(a, b) {
    return a.toLowerCase() < b.toLowerCase()
      ? ethers.keccak256(ethers.concat([a, b]))
      : ethers.keccak256(ethers.concat([b, a]));
  }

  // EIP-712 Routine Claim Permit Helper
  async function signRoutinePermit(vault, signer, claimData) {
    const domain = {
      name: "XBUXPoolVault",
      version: "1",
      chainId: (await ethers.provider.getNetwork()).chainId,
      verifyingContract: await vault.getAddress(),
    };

    if (claimData.relayer === undefined) {
      claimData.relayer = ethers.ZeroAddress;
    }

    const types = {
      ClaimPermit: [
        { name: "miner", type: "address" },
        { name: "relayer", type: "address" },
        { name: "roundId", type: "uint256" },
        { name: "grossReward", type: "uint256" },
        { name: "relayerFeeXbux", type: "uint256" },
        { name: "deadline", type: "uint256" },
        { name: "nonce", type: "uint256" },
      ],
    };

    return await signer.signTypedData(domain, types, claimData);
  }

  // EIP-712 Finder Claim Permit Helper
  async function signFinderPermit(vault, signer, claimData) {
    const domain = {
      name: "XBUXPoolVault",
      version: "1",
      chainId: (await ethers.provider.getNetwork()).chainId,
      verifyingContract: await vault.getAddress(),
    };

    if (claimData.relayer === undefined) {
      claimData.relayer = ethers.ZeroAddress;
    }

    const types = {
      FinderClaimPermit: [
        { name: "finder", type: "address" },
        { name: "relayer", type: "address" },
        { name: "roundId", type: "uint256" },
        { name: "grossReward", type: "uint256" },
        { name: "relayerFeeXbux", type: "uint256" },
        { name: "deadline", type: "uint256" },
        { name: "nonce", type: "uint256" },
      ],
    };

    return await signer.signTypedData(domain, types, claimData);
  }

  beforeEach(async function () {
    [deployer, coordinator, guardian, miner1, miner2, miner3, relayer, attacker, newCoordinator, newGuardian] =
      await ethers.getSigners();

    // Deploy Mock Token
    const MockTokenFactory = await ethers.getContractFactory("MockSpaceBucksToken");
    mockToken = await MockTokenFactory.deploy();

    // Deploy Vault 1: Syndicate (20% finder bounty, 80% to pool)
    const VaultFactory = await ethers.getContractFactory("XBUXPoolVaultV3");
    vaultSyndicate = await VaultFactory.deploy(
      await mockToken.getAddress(),
      coordinator.address,
      guardian.address,
      2000, // 20.00%
      "Space Bucks Syndicate Vault V3"
    );

    // Deploy Vault 2: Hunter (100% finder bounty, 0% to pool)
    vaultHunter = await VaultFactory.deploy(
      await mockToken.getAddress(),
      coordinator.address,
      guardian.address,
      10000, // 100.00%
      "Space Bucks Hunter Vault V3"
    );
  });

  describe("1. Worker Registration Engine & Anti-Front-Running", function () {
    it("should assign monotonically increasing 32-bit worker IDs when called by coordinator", async function () {
      const tx1 = await vaultSyndicate.connect(coordinator).registerWorkerFor(miner1.address);
      await expect(tx1)
        .to.emit(vaultSyndicate, "WorkerRegistered")
        .withArgs(miner1.address, 1);

      expect(await vaultSyndicate.addressToWorkerId(miner1.address)).to.equal(1);
      expect(await vaultSyndicate.workerIdToAddress(1)).to.equal(miner1.address);

      const tx2 = await vaultSyndicate.connect(coordinator).registerWorkerFor(miner2.address);
      await expect(tx2)
        .to.emit(vaultSyndicate, "WorkerRegistered")
        .withArgs(miner2.address, 2);

      expect(await vaultSyndicate.addressToWorkerId(miner2.address)).to.equal(2);
      expect(await vaultSyndicate.workerIdToAddress(2)).to.equal(miner2.address);
    });

    it("should be idempotent and not reassign existing worker IDs", async function () {
      await vaultSyndicate.connect(coordinator).registerWorkerFor(miner1.address);
      expect(await vaultSyndicate.addressToWorkerId(miner1.address)).to.equal(1);

      // Re-register
      await vaultSyndicate.connect(coordinator).registerWorkerFor(miner1.address);
      expect(await vaultSyndicate.addressToWorkerId(miner1.address)).to.equal(1);
      expect(await vaultSyndicate.nextWorkerId()).to.equal(2);
    });

    it("should reject non-coordinator attempting to register a worker (front-running defense)", async function () {
      await expect(
        vaultSyndicate.connect(attacker).registerWorkerFor(attacker.address)
      ).to.be.revertedWithCustomError(vaultSyndicate, "OnlyCoordinator");
    });

    it("should reject registering the zero address with InvalidAddress error", async function () {
      await expect(
        vaultSyndicate.connect(coordinator).registerWorkerFor(ethers.ZeroAddress)
      ).to.be.revertedWithCustomError(vaultSyndicate, "InvalidAddress");
    });
  });

  describe("2. Deterministic Nonce Slicing & Autonomous Finder Extraction", function () {
    it("should extract finder from _nonces[0] >> 32 on Motherlode hit in submitWork", async function () {
      await vaultSyndicate.connect(coordinator).registerWorkerFor(miner1.address);
      const workerId1 = 1;

      const nonces = [
        (BigInt(workerId1) << 32n) | 0xbeefn,
        2n, 3n, 4n, 5n, 6n, 7n, 8n
      ];

      const motherlodePayout = ethers.parseEther("10000");
      await mockToken.setTriggerMotherlodeOnSubmit(motherlodePayout);

      const round = 42;
      const tx = await vaultSyndicate.connect(coordinator).submitWork(round, nonces, dummySolutions);
      await expect(tx)
        .to.emit(vaultSyndicate, "MotherlodeCaptured")
        .withArgs(round, workerId1, miner1.address);

      const settlement = await vaultSyndicate.settlements(round);
      expect(settlement.motherlodeFinder).to.equal(miner1.address);
    });

    it("should settle round autonomously using stored finder without operator parameter (Syndicate 20%)", async function () {
      await vaultSyndicate.connect(coordinator).registerWorkerFor(miner1.address);
      const nonces = [
        (BigInt(1) << 32n) | 0x9999n,
        2n, 3n, 4n, 5n, 6n, 7n, 8n
      ];

      const round = 100;
      const motherlodePayout = ethers.parseEther("10000");
      const routinePayout = ethers.parseEther("1000");
      await mockToken.setClaimAmount(round, await vaultSyndicate.getAddress(), routinePayout + motherlodePayout);
      await mockToken.setTriggerMotherlodeOnSubmit(motherlodePayout);

      await vaultSyndicate.connect(coordinator).submitWork(round, nonces, dummySolutions);

      const dummyRoot = ethers.keccak256(ethers.toUtf8Bytes("merkleRootRound100"));
      const settleTx = await vaultSyndicate.connect(coordinator).settleRound(round, dummyRoot);

      const expectedFinderBounty = ethers.parseEther("2000");
      const expectedRoutinePool = ethers.parseEther("9000");

      await expect(settleTx)
        .to.emit(vaultSyndicate, "RoundSettled")
        .withArgs(
          round,
          dummyRoot,
          expectedRoutinePool,
          motherlodePayout,
          miner1.address,
          expectedFinderBounty
        );

      const settlement = await vaultSyndicate.settlements(round);
      expect(settlement.settled).to.be.true;
      expect(settlement.motherlodeFinder).to.equal(miner1.address);
      expect(settlement.finderBountyAmount).to.equal(expectedFinderBounty);
      expect(settlement.routineTokensClaimable).to.equal(expectedRoutinePool);
    });

    it("should settle Hunter mode with 100% finder pass-through autonomously", async function () {
      await vaultHunter.connect(coordinator).registerWorkerFor(miner2.address);
      const nonces = [
        (BigInt(1) << 32n) | 0x5555n,
        2n, 3n, 4n, 5n, 6n, 7n, 8n
      ];

      const round = 101;
      const motherlodePayout = ethers.parseEther("50000");
      const routinePayout = ethers.parseEther("1000");
      await mockToken.setClaimAmount(round, await vaultHunter.getAddress(), routinePayout + motherlodePayout);
      await mockToken.setTriggerMotherlodeOnSubmit(motherlodePayout);

      await vaultHunter.connect(coordinator).submitWork(round, nonces, dummySolutions);

      const dummyRoot = ethers.keccak256(ethers.toUtf8Bytes("hunterRoot101"));
      await vaultHunter.connect(coordinator).settleRound(round, dummyRoot);

      const settlement = await vaultHunter.settlements(round);
      expect(settlement.finderBountyAmount).to.equal(motherlodePayout);
      expect(settlement.routineTokensClaimable).to.equal(routinePayout);
      expect(settlement.motherlodeFinder).to.equal(miner2.address);
    });
  });

  describe("3. SEC-01 Per-Round Routine Allocation Solvency Isolation", function () {
    const round = 400;
    const routineReward = ethers.parseEther("1000");
    const miner1Share = ethers.parseEther("600");
    const miner2Share = ethers.parseEther("400");
    let leaf1, leaf2, root;

    beforeEach(async function () {
      leaf1 = hashLeaf(miner1.address, miner1Share);
      leaf2 = hashLeaf(miner2.address, miner2Share);
      root = hashPair(leaf1, leaf2);

      await mockToken.setClaimAmount(round, await vaultSyndicate.getAddress(), routineReward);
      await vaultSyndicate.connect(coordinator).settleRound(round, root);
    });

    it("should allow miners to claim their legitimate routine share within allocation", async function () {
      const proof1 = [leaf2];
      await expect(vaultSyndicate.connect(miner1).claimShare(round, miner1Share, proof1))
        .to.emit(vaultSyndicate, "RoutineShareClaimed")
        .withArgs(round, miner1.address, miner1Share);

      expect(await vaultSyndicate.claimedRoutineTokens(round)).to.equal(miner1Share);
      expect(await mockToken.balanceOf(miner1.address)).to.equal(miner1Share);
    });

    it("should strictly REVERT with ExceedsRoundRoutineAllocation if claim exceeds s.routineTokensClaimable", async function () {
      const roundEvil = 401;
      const forgedAmount = ethers.parseEther("1500");
      const forgedLeaf = hashLeaf(attacker.address, forgedAmount);
      const forgedRoot = forgedLeaf;

      await mockToken.setClaimAmount(roundEvil, await vaultSyndicate.getAddress(), routineReward); // 1,000 XBUX
      await vaultSyndicate.connect(coordinator).settleRound(roundEvil, forgedRoot);

      await expect(
        vaultSyndicate.connect(attacker).claimShare(roundEvil, forgedAmount, [])
      ).to.be.revertedWithCustomError(vaultSyndicate, "ExceedsRoundRoutineAllocation")
        .withArgs(roundEvil, forgedAmount, routineReward);
    });

    it("should enforce solvency cap cumulatively across multiple miners", async function () {
      // Miner 1 claims 600 of 1,000
      await vaultSyndicate.connect(miner1).claimShare(round, miner1Share, [leaf2]);
      expect(await vaultSyndicate.claimedRoutineTokens(round)).to.equal(miner1Share);

      // Miner 2 claims 400 of 1,000 (total claimed now 1,000)
      await vaultSyndicate.connect(miner2).claimShare(round, miner2Share, [leaf1]);
      expect(await vaultSyndicate.claimedRoutineTokens(round)).to.equal(routineReward);

      // Duplicate claim rejected
      await expect(
        vaultSyndicate.connect(miner1).claimShare(round, miner1Share, [leaf2])
      ).to.be.revertedWithCustomError(vaultSyndicate, "AlreadyClaimedRoutine");
    });

    it("should enforce solvency cap during claimShareBatch", async function () {
      const proofs = [[leaf2]];
      await expect(
        vaultSyndicate.connect(miner1).claimShareBatch([round], [miner1Share], proofs)
      ).to.emit(vaultSyndicate, "RoutineShareClaimed")
        .withArgs(round, miner1.address, miner1Share);

      expect(await vaultSyndicate.claimedRoutineTokens(round)).to.equal(miner1Share);
    });

    it("should enforce solvency cap during claimWithPermit", async function () {
      const grossReward = miner1Share;
      const relayerFee = ethers.parseEther("10");
      const deadline = (await time.latest()) + 3600;

      const claimData = {
        miner: miner1.address,
        relayer: relayer.address,
        roundId: round,
        grossReward: grossReward,
        relayerFeeXbux: relayerFee,
        deadline: deadline,
        nonce: 0,
      };

      const sig = await signRoutinePermit(vaultSyndicate, miner1, claimData);
      await expect(
        vaultSyndicate.connect(relayer).claimWithPermit(claimData, [leaf2], sig)
      ).to.emit(vaultSyndicate, "GaslessClaimSettled")
        .withArgs(round, miner1.address, grossReward - relayerFee, relayer.address, relayerFee);

      expect(await vaultSyndicate.claimedRoutineTokens(round)).to.equal(grossReward);
    });

    it("should isolate round solvency: Round 400 claims do not drain or impact Round 402 claims", async function () {
      const roundNext = 402;
      const r2Amount = ethers.parseEther("500");
      const r2Leaf = hashLeaf(miner3.address, r2Amount);

      await mockToken.setClaimAmount(roundNext, await vaultSyndicate.getAddress(), r2Amount);
      await vaultSyndicate.connect(coordinator).settleRound(roundNext, r2Leaf);

      // Claim Round 400
      await vaultSyndicate.connect(miner1).claimShare(round, miner1Share, [leaf2]);
      expect(await vaultSyndicate.claimedRoutineTokens(round)).to.equal(miner1Share);
      expect(await vaultSyndicate.claimedRoutineTokens(roundNext)).to.equal(0n);

      // Claim Round 402
      await vaultSyndicate.connect(miner3).claimShare(roundNext, r2Amount, []);
      expect(await vaultSyndicate.claimedRoutineTokens(roundNext)).to.equal(r2Amount);
    });
  });

  describe("4. SEC-02 Guardian, 2-Step Rotation & Coordinator Timelock (48h Delay)", function () {
    it("should allow 2-step guardian transfer", async function () {
      await expect(vaultSyndicate.connect(attacker).transferGuardian(newGuardian.address))
        .to.be.revertedWithCustomError(vaultSyndicate, "OnlyGuardian");

      await expect(vaultSyndicate.connect(guardian).transferGuardian(newGuardian.address))
        .to.emit(vaultSyndicate, "GuardianTransferStarted")
        .withArgs(guardian.address, newGuardian.address);

      expect(await vaultSyndicate.pendingGuardian()).to.equal(newGuardian.address);

      // Attacker cannot accept
      await expect(vaultSyndicate.connect(attacker).acceptGuardian())
        .to.be.revertedWith("Caller not pending guardian");

      // New guardian accepts
      await expect(vaultSyndicate.connect(newGuardian).acceptGuardian())
        .to.emit(vaultSyndicate, "GuardianTransferred")
        .withArgs(guardian.address, newGuardian.address);

      expect(await vaultSyndicate.guardian()).to.equal(newGuardian.address);
      expect(await vaultSyndicate.pendingGuardian()).to.equal(ethers.ZeroAddress);
    });

    it("should reject non-guardian attempting to propose coordinator", async function () {
      await expect(
        vaultSyndicate.connect(attacker).proposeCoordinator(newCoordinator.address)
      ).to.be.revertedWithCustomError(vaultSyndicate, "OnlyGuardian");
    });

    it("should allow guardian to propose new coordinator and set 48h timelock", async function () {
      const now = await time.latest();
      const expectedUnlock = now + 1 + 2 * 24 * 3600;

      const tx = await vaultSyndicate.connect(guardian).proposeCoordinator(newCoordinator.address);
      await expect(tx)
        .to.emit(vaultSyndicate, "CoordinatorProposed")
        .withArgs(newCoordinator.address, expectedUnlock);

      expect(await vaultSyndicate.pendingCoordinator()).to.equal(newCoordinator.address);
      expect(await vaultSyndicate.coordinatorRotationTimestamp()).to.equal(expectedUnlock);
    });

    it("should strictly REVERT executeCoordinatorRotation if 48h delay has not elapsed", async function () {
      await vaultSyndicate.connect(guardian).proposeCoordinator(newCoordinator.address);

      // Advance 24 hours (less than 48 hours)
      await time.increase(24 * 3600);

      await expect(
        vaultSyndicate.connect(guardian).executeCoordinatorRotation()
      ).to.be.revertedWithCustomError(vaultSyndicate, "TimelockNotElapsed");
    });

    it("should successfully execute coordinator rotation after 48h delay elapses", async function () {
      await vaultSyndicate.connect(guardian).proposeCoordinator(newCoordinator.address);

      // Advance 48 hours + 10 seconds
      await time.increase(48 * 3600 + 10);

      const oldCoordinator = coordinator.address;
      const tx = await vaultSyndicate.connect(guardian).executeCoordinatorRotation();
      await expect(tx)
        .to.emit(vaultSyndicate, "CoordinatorRotated")
        .withArgs(oldCoordinator, newCoordinator.address);

      expect(await vaultSyndicate.coordinator()).to.equal(newCoordinator.address);
      expect(await vaultSyndicate.pendingCoordinator()).to.equal(ethers.ZeroAddress);
      expect(await vaultSyndicate.coordinatorRotationTimestamp()).to.equal(0);

      // Old coordinator no longer has coordinator privileges
      const nonces = Array(8).fill(0x01n);
      await expect(
        vaultSyndicate.connect(coordinator).submitWork(1, nonces, dummySolutions)
      ).to.be.revertedWithCustomError(vaultSyndicate, "OnlyCoordinator");

      // New coordinator can submit work successfully
      await expect(
        vaultSyndicate.connect(newCoordinator).submitWork(1, nonces, dummySolutions)
      ).to.not.be.reverted;
    });

    it("should allow guardian to cancel a pending coordinator proposal", async function () {
      await vaultSyndicate.connect(guardian).proposeCoordinator(newCoordinator.address);
      expect(await vaultSyndicate.pendingCoordinator()).to.equal(newCoordinator.address);

      await expect(vaultSyndicate.connect(guardian).cancelCoordinatorProposal())
        .to.emit(vaultSyndicate, "CoordinatorProposalCancelled");

      expect(await vaultSyndicate.pendingCoordinator()).to.equal(ethers.ZeroAddress);
      expect(await vaultSyndicate.coordinatorRotationTimestamp()).to.equal(0);
    });

    it("should support instant emergency freeze by guardian", async function () {
      await expect(vaultSyndicate.connect(guardian).emergencyFreezeCoordinator())
        .to.emit(vaultSyndicate, "CoordinatorFrozen")
        .withArgs(coordinator.address);

      expect(await vaultSyndicate.isCoordinatorFrozen()).to.be.true;

      // SubmitWork and SettleRound must immediately revert
      const nonces = Array(8).fill(0x01n);
      await expect(
        vaultSyndicate.connect(coordinator).submitWork(1, nonces, dummySolutions)
      ).to.be.revertedWithCustomError(vaultSyndicate, "CoordinatorIsFrozen");

      const fakeRoot = ethers.keccak256(ethers.toUtf8Bytes("frozen-test"));
      await expect(
        vaultSyndicate.connect(coordinator).settleRound(1, fakeRoot)
      ).to.be.revertedWithCustomError(vaultSyndicate, "CoordinatorIsFrozen");
    });

    it("should allow guardian to unfreeze coordinator if false alarm cleared", async function () {
      await vaultSyndicate.connect(guardian).emergencyFreezeCoordinator();
      expect(await vaultSyndicate.isCoordinatorFrozen()).to.be.true;

      await expect(vaultSyndicate.connect(guardian).unfreezeCoordinator())
        .to.emit(vaultSyndicate, "CoordinatorUnfrozen")
        .withArgs(coordinator.address);

      expect(await vaultSyndicate.isCoordinatorFrozen()).to.be.false;

      // Coordinator can operate again
      const nonces = Array(8).fill(0x01n);
      await expect(
        vaultSyndicate.connect(coordinator).submitWork(1, nonces, dummySolutions)
      ).to.not.be.reverted;
    });
  });

  describe("5. SEC-03 Atomic Worker Registration & Expected ID Verification", function () {
    it("should atomically register new miners and verify expected IDs without drift", async function () {
      expect(await vaultSyndicate.addressToWorkerId(miner1.address)).to.equal(0);

      const expectedWorkerId = 1;
      const nonces = [
        (BigInt(expectedWorkerId) << 32n) | 0xdeadbeefn,
        2n, 3n, 4n, 5n, 6n, 7n, 8n
      ];

      const motherlodePayout = ethers.parseEther("10000");
      await mockToken.setTriggerMotherlodeOnSubmit(motherlodePayout);

      // Submit work with atomic registration and verified expected worker IDs
      const tx = await vaultSyndicate.connect(coordinator).submitWorkWithRegistration(
        1,
        nonces,
        dummySolutions,
        [miner1.address],
        [expectedWorkerId]
      );

      await expect(tx)
        .to.emit(vaultSyndicate, "WorkerRegistered")
        .withArgs(miner1.address, 1);

      await expect(tx)
        .to.emit(vaultSyndicate, "MotherlodeCaptured")
        .withArgs(1, expectedWorkerId, miner1.address);

      expect(await vaultSyndicate.addressToWorkerId(miner1.address)).to.equal(1);
      expect(await vaultSyndicate.finderGoldenCount(1, miner1.address)).to.equal(1);
    });

    it("should strictly REVERT if expected worker ID does not match assigned on-chain ID (drift defense)", async function () {
      const nonces = Array(8).fill(0x01n);
      const wrongExpectedId = 99; // Alice expects 99, but on-chain nextWorkerId is 1

      await expect(
        vaultSyndicate.connect(coordinator).submitWorkWithRegistration(
          1,
          nonces,
          dummySolutions,
          [miner1.address],
          [wrongExpectedId]
        )
      ).to.be.revertedWithCustomError(vaultSyndicate, "WorkerIdMismatch")
        .withArgs(miner1.address, wrongExpectedId, 1);
    });
  });

  describe("6. Gasless Claims & Permit Signatures (EIP-712)", function () {
    const round = 300;
    const motherlodePayout = ethers.parseEther("10000");
    const routinePayout = ethers.parseEther("1000");

    beforeEach(async function () {
      await vaultSyndicate.connect(coordinator).registerWorkerFor(miner1.address);
      const goldenNonce = (BigInt(1) << 32n) | 0x4321n;
      const nonces = [goldenNonce, 2n, 3n, 4n, 5n, 6n, 7n, 8n];

      await mockToken.setClaimAmount(round, await vaultSyndicate.getAddress(), routinePayout + motherlodePayout);
      await mockToken.setTriggerMotherlodeOnSubmit(motherlodePayout);
      await vaultSyndicate.connect(coordinator).submitWork(round, nonces, dummySolutions);

      const dummyRoot = ethers.keccak256(ethers.toUtf8Bytes("root300"));
      await vaultSyndicate.connect(coordinator).settleRound(round, dummyRoot);
    });

    it("should allow registered finder to pull claim bounty directly", async function () {
      const expectedBounty = ethers.parseEther("2000"); // 20%
      const balBefore = await mockToken.balanceOf(miner1.address);

      await expect(vaultSyndicate.connect(miner1).claimFinderBounty(round))
        .to.emit(vaultSyndicate, "FinderBountyClaimed")
        .withArgs(round, miner1.address, expectedBounty);

      const balAfter = await mockToken.balanceOf(miner1.address);
      expect(balAfter - balBefore).to.equal(expectedBounty);

      // Revert on double claim
      await expect(
        vaultSyndicate.connect(miner1).claimFinderBounty(round)
      ).to.be.revertedWithCustomError(vaultSyndicate, "AlreadyClaimedFinder");
    });

    it("should execute gasless finder claim with EIP-712 permit", async function () {
      const grossBounty = ethers.parseEther("2000");
      const relayerFee = ethers.parseEther("100"); // 5% fee cap
      const deadline = (await time.latest()) + 3600;

      const claimData = {
        finder: miner1.address,
        relayer: relayer.address,
        roundId: round,
        grossReward: grossBounty,
        relayerFeeXbux: relayerFee,
        deadline: deadline,
        nonce: await vaultSyndicate.nonces(miner1.address),
      };

      const signature = await signFinderPermit(vaultSyndicate, miner1, claimData);
      const finderBalBefore = await mockToken.balanceOf(miner1.address);
      const relayerBalBefore = await mockToken.balanceOf(relayer.address);

      await expect(
        vaultSyndicate.connect(relayer).claimFinderBountyWithPermit(claimData, signature)
      )
        .to.emit(vaultSyndicate, "GaslessFinderClaimSettled")
        .withArgs(round, miner1.address, grossBounty - relayerFee, relayer.address, relayerFee);

      const finderBalAfter = await mockToken.balanceOf(miner1.address);
      const relayerBalAfter = await mockToken.balanceOf(relayer.address);

      expect(finderBalAfter - finderBalBefore).to.equal(grossBounty - relayerFee);
      expect(relayerBalAfter - relayerBalBefore).to.equal(relayerFee);
    });

    it("should reject gasless claim if fee exceeds 5% cap", async function () {
      const grossBounty = ethers.parseEther("2000");
      const extortionFee = ethers.parseEther("101"); // > 5% (5.05%)
      const deadline = (await time.latest()) + 3600;

      const claimData = {
        finder: miner1.address,
        relayer: relayer.address,
        roundId: round,
        grossReward: grossBounty,
        relayerFeeXbux: extortionFee,
        deadline: deadline,
        nonce: await vaultSyndicate.nonces(miner1.address),
      };

      const signature = await signFinderPermit(vaultSyndicate, miner1, claimData);
      await expect(
        vaultSyndicate.connect(relayer).claimFinderBountyWithPermit(claimData, signature)
      ).to.be.revertedWithCustomError(vaultSyndicate, "FeeExceedsCap");
    });
  });
});
