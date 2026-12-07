const { ethers } = require("hardhat");
const fs = require("fs");
const path = require("path");

const CREATEX_ADDRESS = "0xba5Ed099633D3B313e4D5F7bdc1305d3c28ba5Ed";
const CREATEX_ABI = [
    "function deployCreate3(bytes32 salt, bytes memory initCode) external payable returns (address)"
];

async function main() {
    console.log("================================================================");
    console.log("   Space Bucks ($XBUX) — Base Mainnet Atomic Deploy Pipeline    ");
    console.log("   Target Network: Base Mainnet (Chain ID: 8453)                ");
    console.log("================================================================");

    const provider = ethers.provider;
    const network = await provider.getNetwork();
    const chainId = Number(network.chainId);
    if (chainId !== 8453) {
        throw new Error(`ABORT: Expected Base Mainnet (8453), got Chain ID ${chainId}`);
    }

    const [deployer] = await ethers.getSigners();
    const balance = await provider.getBalance(deployer.address);
    console.log(`Deployer Address:      ${deployer.address}`);
    console.log(`Deployer Balance:      ${ethers.formatEther(balance)} ETH`);
    if (balance < ethers.parseEther("0.01")) {
        throw new Error("ABORT: Deployer balance below 0.01 ETH safety floor.");
    }

    const salt = process.env.MAINNET_CREATEX_SALT;
    const guardianAddress = process.env.GUARDIAN_ADDRESS;
    const syndicateCoordinator = process.env.SYNDICATE_COORDINATOR_ADDRESS;
    const hunterCoordinator = process.env.HUNTER_COORDINATOR_ADDRESS;

    if (!salt || !/^0x[0-9a-fA-F]{64}$/.test(salt)) {
        throw new Error("ABORT: MAINNET_CREATEX_SALT (32-byte hex) is required.");
    }
    if (!guardianAddress || !ethers.isAddress(guardianAddress)) {
        throw new Error("ABORT: GUARDIAN_ADDRESS (Pristine Cold Safe) is required.");
    }
    if (!syndicateCoordinator || !ethers.isAddress(syndicateCoordinator)) {
        throw new Error("ABORT: SYNDICATE_COORDINATOR_ADDRESS is required.");
    }
    if (!hunterCoordinator || !ethers.isAddress(hunterCoordinator)) {
        throw new Error("ABORT: HUNTER_COORDINATOR_ADDRESS is required.");
    }

    const norm = (a) => a.toLowerCase();
    if (norm(syndicateCoordinator) === norm(hunterCoordinator)) {
        throw new Error("SECURITY VIOLATION: Syndicate and Hunter coordinators must be distinct!");
    }
    if (norm(syndicateCoordinator) === norm(deployer.address) || norm(hunterCoordinator) === norm(deployer.address)) {
        throw new Error("SECURITY VIOLATION: Coordinators must not reuse the ephemeral deployer address!");
    }

    // 1. Deploy EquiXVerifier
    console.log("\n1. Deploying EquiXVerifier...");
    const VerifierFactory = await ethers.getContractFactory("EquiXVerifier");
    const verifier = await VerifierFactory.deploy();
    await verifier.waitForDeployment();
    const verifierAddress = await verifier.getAddress();
    console.log(`   EquiXVerifier deployed at: ${verifierAddress}`);

    // 2. Prepare Canonical SpaceBuxToken initCode (8h rounds, 900s grace, 12-bit floor, 100K phone target, 30d EMA cap)
    console.log("\n2. Preparing SpaceBuxToken CreateX deployment...");
    const TokenFactory = await ethers.getContractFactory("SpaceBuxToken");
    const maxDigest = ethers.MaxUint256 >> 12n;
    const roundDuration = 28800; // 8 hours
    const gracePeriod = 900;     // 15 minutes
    const targetWeight = 100_000n * 1_000_000n;
    const rampCapEnabled = true;

    const deployTxReq = await TokenFactory.getDeployTransaction(
        verifierAddress,
        maxDigest,
        roundDuration,
        gracePeriod,
        targetWeight,
        rampCapEnabled
    );

    const createX = new ethers.Contract(CREATEX_ADDRESS, CREATEX_ABI, deployer);
    const predictedAddress = await createX.deployCreate3.staticCall(salt, deployTxReq.data);
    console.log(`   Predicted Create3 Address: ${predictedAddress}`);
    if (!norm(predictedAddress).startsWith("0xc0ffee") || !norm(predictedAddress).endsWith("0000")) {
        throw new Error(`ABORT: Predicted address ${predictedAddress} does not match 0xC0FFEE...0000!`);
    }

    const tokenTx = await createX.deployCreate3(salt, deployTxReq.data);
    const tokenReceipt = await tokenTx.wait();
    console.log(`   SpaceBuxToken deployed at: ${predictedAddress} (block #${tokenReceipt.blockNumber})`);

    // 3. Call Genesis pokeSeed() immediately so seed(0) != 0
    console.log("\n3. Calling genesis pokeSeed()...");
    const token = TokenFactory.attach(predictedAddress);
    const pokeTx = await token.pokeSeed();
    await pokeTx.wait();
    const round0Seed = await token.seed(0);
    console.log(`   Genesis Round 0 Seed: ${round0Seed}`);

    // 4. Deploy Syndicate & Hunter XBUXPoolVaultV3
    const VaultFactory = await ethers.getContractFactory("XBUXPoolVaultV3");

    console.log("\n4. Deploying Syndicate XBUXPoolVaultV3 (20% Finder Bounty / 80% PPLNS)...");
    const syndicateVault = await VaultFactory.deploy(
        predictedAddress,
        syndicateCoordinator,
        guardianAddress,
        2000,
        "Space Bucks Syndicate Pool V3"
    );
    await syndicateVault.waitForDeployment();
    const syndicateAddress = await syndicateVault.getAddress();
    console.log(`   Syndicate Vault V3: ${syndicateAddress}`);

    console.log("\n5. Deploying Hunter XBUXPoolVaultV3 (100% Finder Pass-Through)...");
    const hunterVault = await VaultFactory.deploy(
        predictedAddress,
        hunterCoordinator,
        guardianAddress,
        10000,
        "Space Bucks Hunter Pool V3"
    );
    await hunterVault.waitForDeployment();
    const hunterAddress = await hunterVault.getAddress();
    console.log(`   Hunter Vault V3:    ${hunterAddress}`);

    // Post-deploy invariant checks
    if (norm(await syndicateVault.coordinator()) !== norm(syndicateCoordinator)) throw new Error("Syndicate coordinator mismatch!");
    if (norm(await hunterVault.coordinator()) !== norm(hunterCoordinator)) throw new Error("Hunter coordinator mismatch!");
    if (norm(await syndicateVault.guardian()) !== norm(guardianAddress) || norm(await hunterVault.guardian()) !== norm(guardianAddress)) {
        throw new Error("Guardian address mismatch!");
    }

    const deploymentsDir = path.join(__dirname, "../deployments");
    if (!fs.existsSync(deploymentsDir)) fs.mkdirSync(deploymentsDir, { recursive: true });
    const outPath = path.join(deploymentsDir, "baseMainnet.json");
    fs.writeFileSync(outPath, JSON.stringify({
        network: "baseMainnet",
        chainId: 8453,
        deployedAt: new Date().toISOString(),
        deployer: deployer.address,
        guardian: guardianAddress,
        syndicateCoordinator,
        hunterCoordinator,
        verifier: verifierAddress,
        token: predictedAddress,
        createxSalt: salt,
        genesisRoundSeed: round0Seed,
        roundDuration,
        gracePeriod,
        difficultyBits: 12,
        targetWeight: targetWeight.toString(),
        rampCapEnabled,
        syndicateVault: syndicateAddress,
        hunterVault: hunterAddress
    }, null, 2));
    console.log(`\nSaved Mainnet deployment record to: ${outPath}`);
}

main()
    .then(() => process.exit(0))
    .catch((err) => {
        console.error(err);
        process.exit(1);
    });
