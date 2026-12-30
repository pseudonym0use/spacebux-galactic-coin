// Canonical Base Mainnet (Chain ID 8453) Production Configuration
// SpaceBux ($XBUX) — 8-Hour Epochs, 15-Minute Grace Window

// 5-node Base Mainnet (8453) RPC fallback pool (REC-19)
const BASE_MAINNET_RPC_POOL = [
    "https://mainnet.base.org",
    "https://base-rpc.publicnode.com",
    "https://base.drpc.org",
    "https://1rpc.io/base",
    "https://base.llamarpc.com"
];

// Base Mainnet (8453) Paymaster proxy endpoint (never expose raw CDP key in frontend)
const BASE_MAINNET_PAYMASTER_URL = "https://spacebux.fyi/api/paymaster";

const BASE_SEPOLIA_CONFIG = {
    chainId: 8453,
    networkName: "Base",
    explorerUrl: "https://basescan.org",
    poolHost: "pool.spacebux.fyi",
    rpcUrl: "https://mainnet.base.org",
    fallbackRpcUrls: [
        "https://mainnet.base.org",
        "https://base-rpc.publicnode.com",
        "https://base.drpc.org",
        "https://1rpc.io/base",
        "https://base.llamarpc.com"
    ],
    verifierAddress: "0xE82cfd09470A0F9F92297a3Fb86CA390Ebe96030",
    tokenAddress: "0xc0fFEe97CE15E71d0bBfF1a4f3a566d3E1440000",
    genesisRoundSeed: "0xf1614c362c416aef85d268cff5b19daac0404566e21cd0027add85b3de9df443",
    difficultyBits: 12,
    paymasterRpcUrl: "https://spacebux.fyi/api/paymaster",
    roundDuration: 28800,
    gracePeriod: 900,
    multicall3Address: "0xcA11bde05977b3631167028862bE2a173976CA11",
    syndicateVaultAddress: "0x8fdA9d07Bb9DD32253385b2758768A4C4E35a680",
    hunterVaultAddress: "0xdd3F66852f50b65Bd91181CCB8d4928B417Eedb7",
    soloVaultFactoryAddress: "0x70072E48932C880ba9815B11881d589CDBe64844"
};

const MULTICALL3_ABI = [
    "function aggregate3((address target, bool allowFailure, bytes callData)[] calls) view returns ((bool success, bytes returnData)[])"
];

const SPACE_BUCKS_ABI = [
    "function name() view returns (string)",
    "function symbol() view returns (string)",
    "function decimals() view returns (uint8)",
    "function totalSupply() view returns (uint256)",
    "function balanceOf(address) view returns (uint256)",
    "function transfer(address to, uint256 amount) returns (bool)",
    "function currentRound() view returns (uint256)",
    "function closedRounds() view returns (uint256)",
    "function genesis() view returns (uint256)",
    "function maxDigest() view returns (uint256)",
    "function seed(uint256) view returns (bytes32)",
    "function challenge(uint256 r, address recipient) view returns (bytes32)",
    "function weightOf(uint256 r, address recipient) view returns (uint256)",
    "function claimed(uint256 r, address recipient) view returns (bool)",
    "function totalRoundWeight(uint256 r) view returns (uint256)",
    "function roundEmission(uint256 r) view returns (uint256)",
    "function previewReward(uint256 r, address recipient) view returns (uint256 routineReward, uint256 motherlodeReward)",
    "function roundSettledRoutine(uint256 r) view returns (uint256)",
    "function roundSettledSiphon(uint256 r) view returns (uint256)",
    "function roundThrottleBps(uint256 r) view returns (uint256)",
    "function roundRoutineRain(uint256 r) view returns (uint256)",
    "function hasMotherlode(uint256 r, address recipient) view returns (bool)",
    "function roundMotherlodePayoutPerWinner(uint256 r) view returns (uint256)",
    "function lastSettledMotherlodeRound() view returns (uint256)",
    "function activeEra() view returns (uint256)",
    "function eraRemainingBudget() view returns (uint256)",
    "function emaWeight() view returns (uint256)",
    "function targetWeight() view returns (uint256)",
    "function rampCapEnabled() view returns (bool)",
    "function computeThrottleBps(uint256 effectiveW) view returns (uint256)",
    "function settleMotherlodeBatch(uint256 maxRounds)",
    "function motherlodePool() view returns (uint256)",
    "function hydrologicalReservoir() view returns (uint256)",
    "function marqueeSponsorName() view returns (string)",
    "function marqueeMotherlodeShield() view returns (bool)",
    "function marqueeClaimedRound() view returns (uint256)",
    "function isMarqueeShieldActive() view returns (bool)",
    "function MIN_MARQUEE_BID() view returns (uint256)",
    "function MAX_MARQUEE_ROUNDS() view returns (uint256)",
    "function highestSponsorshipRecord() view returns (uint256)",
    "function nextMarqueeSponsorName() view returns (string)",
    "function nextSponsorshipRecord() view returns (uint256)",
    "function pokeSeed() returns (bytes32)",
    "function roundSparkBounty(uint256) view returns (uint256)",
    "function submitWork(uint256 r, address recipient, uint256[8] calldata nonces, bytes[8] calldata solutions)",
    "function claim(uint256 r, address recipient)",
    "function claimBatch(uint256[] calldata rounds, address recipient)",
    "function sponsorReservoir(uint256 amount, string calldata sponsorName, string calldata memo)",
    "event SparkBountyPaid(uint256 indexed round, address indexed recipient, uint256 amount)",
    "event MarqueeExpired(uint256 indexed round, string previousSponsor)"
];

const SOLO_VAULT_FACTORY_ABI = [
    "function token() view returns (address)",
    "function implementation() view returns (address)",
    "function vaultOf(address owner) view returns (address)",
    "function predictVault(address owner) view returns (address)",
    "function createVault(address submitter) returns (address vault)"
];

const SOLO_VAULT_ABI = [
    "function token() view returns (address)",
    "function owner() view returns (address)",
    "function submitter() view returns (address)",
    "function setSubmitter(address newSubmitter)",
    "function submitWork(uint256 r, uint256[8] calldata nonces, bytes[8] calldata solutions)",
    "function claimAndForward(uint256[] calldata rounds) returns (uint256 forwarded)"
];

if (typeof window !== 'undefined') {
    window.BASE_SEPOLIA_CONFIG = BASE_SEPOLIA_CONFIG;
    window.SPACE_BUCKS_ABI = SPACE_BUCKS_ABI;
    window.MULTICALL3_ABI = MULTICALL3_ABI;
    window.SOLO_VAULT_FACTORY_ABI = SOLO_VAULT_FACTORY_ABI;
    window.SOLO_VAULT_ABI = SOLO_VAULT_ABI;
}
if (typeof module !== 'undefined' && module.exports) {
    module.exports = { BASE_SEPOLIA_CONFIG, SPACE_BUCKS_ABI, MULTICALL3_ABI, SOLO_VAULT_FACTORY_ABI, SOLO_VAULT_ABI };
}
