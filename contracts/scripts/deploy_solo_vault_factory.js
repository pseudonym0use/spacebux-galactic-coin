const { ethers } = require("hardhat");
const fs = require("fs");
const path = require("path");

async function main() {
    console.log("================================================================");
    console.log("   Space Bucks ($XBUX) SoloMinerVaultFactory Deploy Pipeline    ");
    console.log("================================================================");

    const provider = ethers.provider;
    const network = await provider.getNetwork();
    const chainId = Number(network.chainId);
    if (chainId !== 8453 && chainId !== 84532) {
        throw new Error(`ABORT: Expected Base Mainnet (8453) or Base Sepolia (84532), got Chain ID ${chainId}`);
    }

    let tokenAddress = process.env.TOKEN_ADDRESS;
    if (!tokenAddress) {
        const depFile = chainId === 8453 ? "baseMainnet.json" : "baseSepolia.json";
        const depPath = path.join(__dirname, "../deployments", depFile);
        if (fs.existsSync(depPath)) {
            const dep = JSON.parse(fs.readFileSync(depPath, "utf8"));
            tokenAddress = dep.token;
        }
    }
    if (!tokenAddress || !ethers.isAddress(tokenAddress)) {
        throw new Error("ABORT: TOKEN_ADDRESS (or deployment JSON) is required.");
    }

    const [deployer] = await ethers.getSigners();
    const balance = await provider.getBalance(deployer.address);
    console.log(`Network Chain ID:  ${chainId}`);
    console.log(`Deployer Address:  ${deployer.address}`);
    console.log(`Deployer Balance:  ${ethers.formatEther(balance)} ETH`);
    console.log(`Target Token:      ${tokenAddress}`);
    if (balance === 0n) {
        throw new Error("ABORT: Deployer wallet has 0 ETH.");
    }

    const Factory = await ethers.getContractFactory("SoloMinerVaultFactory");
    const factory = await Factory.deploy(tokenAddress);
    await factory.waitForDeployment();
    const factoryAddress = await factory.getAddress();
    const implAddress = await factory.implementation();

    console.log(`\nSoloMinerVaultFactory deployed at: ${factoryAddress}`);
    console.log(`SoloMinerVault implementation at:  ${implAddress}`);

    const deploymentsDir = path.join(__dirname, "../deployments");
    if (!fs.existsSync(deploymentsDir)) fs.mkdirSync(deploymentsDir, { recursive: true });
    const label = chainId === 8453 ? "baseMainnet" : "baseSepolia";
    const outPath = path.join(deploymentsDir, `${label}SoloVaultFactory.json`);
    fs.writeFileSync(outPath, JSON.stringify({
        network: label,
        chainId,
        deployedAt: new Date().toISOString(),
        deployer: deployer.address,
        token: tokenAddress,
        factory: factoryAddress,
        implementation: implAddress
    }, null, 2));
    console.log(`Saved deployment record to: ${outPath}`);
}

main()
    .then(() => process.exit(0))
    .catch((err) => {
        console.error(err);
        process.exit(1);
    });
