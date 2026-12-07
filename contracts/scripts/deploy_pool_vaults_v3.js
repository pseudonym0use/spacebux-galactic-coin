const { ethers } = require("hardhat");
const fs = require("fs");
const path = require("path");

async function main() {
    console.log("================================================================");
    console.log("   Space Bucks ($XBUX) Pool Vaults V3 Deployment Pipeline       ");
    console.log("   Hardened: Solvency Cap, Guardian Timelock & Split Signers    ");
    console.log("================================================================");

    const provider = ethers.provider;
    const network = await provider.getNetwork();
    const chainId = Number(network.chainId);
    console.log(`Connected to Chain ID: ${chainId}`);
    if (chainId !== 84532 && chainId !== 8453) {
        throw new Error(`Expected Base Sepolia (84532) or Base Mainnet (8453), got ${chainId}`);
    }

    const [deployer] = await ethers.getSigners();
    const balance = await provider.getBalance(deployer.address);
    console.log(`Deployer Address:      ${deployer.address}`);
    console.log(`Deployer Balance:      ${ethers.formatEther(balance)} ETH`);
    if (balance === 0n) {
        throw new Error("Deployer wallet has 0 ETH!");
    }

    const tokenAddress = process.env.TOKEN_ADDRESS;
    const guardianAddress = process.env.GUARDIAN_ADDRESS;
    const syndicateCoordinator = process.env.SYNDICATE_COORDINATOR_ADDRESS;
    const hunterCoordinator = process.env.HUNTER_COORDINATOR_ADDRESS;

    if (!tokenAddress || !ethers.isAddress(tokenAddress)) {
        throw new Error("TOKEN_ADDRESS env var is required and must be a valid address.");
    }
    if (!guardianAddress || !ethers.isAddress(guardianAddress)) {
        throw new Error("GUARDIAN_ADDRESS env var is required and must be a valid address.");
    }
    if (!syndicateCoordinator || !ethers.isAddress(syndicateCoordinator)) {
        throw new Error("SYNDICATE_COORDINATOR_ADDRESS env var is required.");
    }
    if (!hunterCoordinator || !ethers.isAddress(hunterCoordinator)) {
        throw new Error("HUNTER_COORDINATOR_ADDRESS env var is required.");
    }

    // Strict key-isolation invariants
    const norm = (a) => a.toLowerCase();
    if (norm(syndicateCoordinator) === norm(hunterCoordinator)) {
        throw new Error("SECURITY VIOLATION: SYNDICATE_COORDINATOR_ADDRESS and HUNTER_COORDINATOR_ADDRESS must be distinct!");
    }
    if (norm(syndicateCoordinator) === norm(deployer.address) || norm(hunterCoordinator) === norm(deployer.address)) {
        throw new Error("SECURITY VIOLATION: Coordinator addresses must not reuse the deployer address!");
    }

    console.log(`Target Token Address:  ${tokenAddress}`);
    console.log(`Guardian Address:      ${guardianAddress}`);
    console.log(`Syndicate Coordinator: ${syndicateCoordinator}`);
    console.log(`Hunter Coordinator:    ${hunterCoordinator}`);

    const VaultFactory = await ethers.getContractFactory("XBUXPoolVaultV3");

    console.log("\n1. Deploying Syndicate Pool Vault V3 (20% Finder Bounty / 80% PPLNS Split)...");
    const syndicateVault = await VaultFactory.deploy(
        tokenAddress,
        syndicateCoordinator,
        guardianAddress,
        2000,
        "Space Bucks Syndicate Pool V3"
    );
    await syndicateVault.waitForDeployment();
    const syndicateAddress = await syndicateVault.getAddress();
    console.log(`   Syndicate Vault V3 Deployed at: ${syndicateAddress}`);

    console.log("\n2. Deploying Hunter Pool Vault V3 (100% Finder Bounty Pass-Through)...");
    const hunterVault = await VaultFactory.deploy(
        tokenAddress,
        hunterCoordinator,
        guardianAddress,
        10000,
        "Space Bucks Hunter Pool V3"
    );
    await hunterVault.waitForDeployment();
    const hunterAddress = await hunterVault.getAddress();
    console.log(`   Hunter Vault V3 Deployed at:    ${hunterAddress}`);

    // Post-deploy on-chain invariant verification
    if (norm(await syndicateVault.coordinator()) !== norm(syndicateCoordinator)) {
        throw new Error("Post-deploy check failed: Syndicate coordinator mismatch!");
    }
    if (norm(await hunterVault.coordinator()) !== norm(hunterCoordinator)) {
        throw new Error("Post-deploy check failed: Hunter coordinator mismatch!");
    }
    if (norm(await syndicateVault.guardian()) !== norm(guardianAddress) || norm(await hunterVault.guardian()) !== norm(guardianAddress)) {
        throw new Error("Post-deploy check failed: Guardian address mismatch!");
    }

    const networkLabel = chainId === 8453 ? "baseMainnet" : "baseSepolia";
    const deploymentsDir = path.join(__dirname, "../deployments");
    if (!fs.existsSync(deploymentsDir)) fs.mkdirSync(deploymentsDir, { recursive: true });

    const outPath = path.join(deploymentsDir, `${networkLabel}PoolVaultsV3.json`);
    const deploymentRecord = {
        network: networkLabel,
        chainId,
        deployedAt: new Date().toISOString(),
        deployer: deployer.address,
        guardian: guardianAddress,
        syndicateCoordinator,
        hunterCoordinator,
        token: tokenAddress,
        syndicateVault: syndicateAddress,
        hunterVault: hunterAddress,
        version: "V3-SolvencyCap-GuardianTimelock"
    };
    fs.writeFileSync(outPath, JSON.stringify(deploymentRecord, null, 2));
    console.log(`\nSaved deployment record to: ${outPath}`);
}

main()
    .then(() => process.exit(0))
    .catch((error) => {
        console.error(error);
        process.exit(1);
    });
