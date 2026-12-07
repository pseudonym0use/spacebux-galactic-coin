// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {MerkleProof} from "@openzeppelin/contracts/utils/cryptography/MerkleProof.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import {EIP712} from "@openzeppelin/contracts/utils/cryptography/EIP712.sol";
import {SignatureChecker} from "@openzeppelin/contracts/utils/cryptography/SignatureChecker.sol";

interface ISpaceBucksToken is IERC20 {
    function claim(uint256 r, address recipient) external;
    function submitWork(uint256 r, address recipient, uint256[8] calldata nonces, bytes[8] calldata solutions) external;
    function claimed(uint256 r, address recipient) external view returns (bool);
    function hasMotherlode(uint256 r, address recipient) external view returns (bool);
    function roundMotherlodePayoutPerWinner(uint256 r) external view returns (uint256);
    function previewReward(uint256 r, address recipient) external view returns (uint256 routineReward, uint256 motherlodeReward);
}

/**
 * @title XBUXPoolVaultV3
 * @notice Production Non-Custodial Splitter Vault with Deterministic Nonce Slicing & Hardened Solvency Isolation (Phase 3).
 *         - SEC-01: Enforces per-round routine allocation solvency cap on-chain (claimedRoutineTokens[r] + amount <= s.routineTokensClaimable).
 *                   Prevents rogue/compromised coordinator roots from draining historical vault TVL.
 *         - SEC-02: 2-step timelocked coordinator rotation (48-hour delay) managed by a Guardian Safe/Hardware key,
 *                   with instant zero-delay emergency freeze capability to neutralize compromised hot signers.
 *                   Includes 2-step Guardian transfer for long-term safe rotation.
 *         - SEC-03: Restricted coordinator-only worker registration & atomic ID verification in submitWorkWithRegistration()
 *                   to completely eliminate registration front-running and sequential worker ID drift.
 *         - Preserves gasless meta-transaction claims (EIP-712) for both routine shares and finder bounties.
 * @author Space Bucks Architecture Team & NEON Adversarial Audit
 */
contract XBUXPoolVaultV3 is ReentrancyGuard, EIP712 {
    using SafeERC20 for IERC20;

    // --- CUSTOM ERRORS ---
    error ExceedsRoundRoutineAllocation(uint256 roundId, uint256 requestedAmount, uint256 availableAllocation);
    error OnlyCoordinator();
    error OnlyGuardian();
    error CoordinatorIsFrozen();
    error TimelockNotElapsed(uint256 currentTimestamp, uint256 unlockTimestamp);
    error NoPendingCoordinator();
    error InvalidAddress();
    error InvalidRoot();
    error RoundAlreadySettled();
    error RoundNotSettled();
    error AlreadyClaimedRoutine();
    error AlreadyClaimedFinder();
    error InvalidMerkleProof();
    error InvalidPermitSignature();
    error PermitSignatureExpired();
    error UnauthorizedRelayer();
    error FeeExceedsGrossReward();
    error FeeExceedsCap();
    error ZeroTokensMinted();
    error ZeroReward();
    error ArrayLengthMismatch();
    error InvalidBatchSize();
    error WorkerIdMismatch(address miner, uint32 expectedId, uint32 assignedId);

    // --- IMMUTABLE PROTOCOL CONSTANTS ---
    IERC20 public immutable token;
    string public poolName;

    /// @notice Basis points of Motherlode paid to finder (e.g., 2000 = 20% for Syndicate, 10000 = 100% for Hunter)
    uint16 public immutable finderBountyBps;
    uint16 public constant BPS_DENOMINATOR = 10000;

    /// @notice Maximum allowable gas fee deduction for gasless claims (500 bps = 5.00%)
    uint16 public constant MAX_GAS_FEE_BPS = 500;

    /// @notice Timelock duration for proposing and activating a new coordinator (48 hours)
    uint256 public constant COORDINATOR_ROTATION_DELAY = 2 days;

    // --- GUARDIAN 2-STEP ROTATION STATE ---
    address public guardian;
    address public pendingGuardian;

    // --- COORDINATOR ROTATION & SAFETY STATE ---
    address public coordinator;
    address public pendingCoordinator;
    uint256 public coordinatorRotationTimestamp;
    bool public isCoordinatorFrozen;

    // --- DETERMINISTIC WORKER REGISTRY (ANTI-THEFT) ---
    /// @notice Monotonically incrementing worker ID (0 is reserved as unmapped/unregistered)
    uint32 public nextWorkerId = 1;

    /// @notice Mapping from miner wallet address => assigned worker ID
    mapping(address => uint32) public addressToWorkerId;

    /// @notice Mapping from worker ID => miner wallet address
    mapping(uint32 => address) public workerIdToAddress;

    // --- EIP-712 TYPEHASHES ---
    bytes32 public constant CLAIM_PERMIT_TYPEHASH = keccak256(
        "ClaimPermit(address miner,address relayer,uint256 roundId,uint256 grossReward,uint256 relayerFeeXbux,uint256 deadline,uint256 nonce)"
    );

    bytes32 public constant FINDER_CLAIM_PERMIT_TYPEHASH = keccak256(
        "FinderClaimPermit(address finder,address relayer,uint256 roundId,uint256 grossReward,uint256 relayerFeeXbux,uint256 deadline,uint256 nonce)"
    );

    // --- NONCE TRACKING (REPLAY DEFENSE) ---
    mapping(address => uint256) public nonces;

    // --- ROUND SETTLEMENT STORAGE ---
    struct RoundSettlement {
        bytes32 merkleRoot;
        uint256 routineTokensClaimable;
        uint256 motherlodePotTotal;
        uint256 finderBountyAmount;
        address motherlodeFinder;
        bool settled;
        bool finderClaimed;
    }

    /// @notice Mapping from round number => settlement specification
    mapping(uint256 => RoundSettlement) public settlements;

    /// @notice SEC-01: Cumulative routine tokens claimed per round (solvency cap guard)
    mapping(uint256 => uint256) public claimedRoutineTokens;

    /// @notice Mapping from round number => miner address => whether miner claimed routine share
    mapping(uint256 => mapping(address => bool)) public hasClaimedRoutine;

    /// @notice Multi-finder Golden Nonce tracking (Design A1: proportional split across all Golden Nonces in Top-8)
    mapping(uint256 => mapping(address => uint256)) public finderGoldenCount;
    mapping(uint256 => mapping(address => bool)) public hasClaimedFinder;
    mapping(uint256 => uint256) public totalGoldenNonces;
    mapping(uint256 => uint256) public finderClaimedCount;

    // --- EVENTS ---
    event WorkerRegistered(address indexed miner, uint32 indexed workerId);
    event MotherlodeCaptured(uint256 indexed round, uint32 indexed workerId, address indexed finder);
    event UnregisteredMotherlodeHit(uint256 indexed round, uint32 indexed workerId);
    event RoundSettled(
        uint256 indexed round,
        bytes32 indexed merkleRoot,
        uint256 routineAmount,
        uint256 motherlodeAmount,
        address indexed finder,
        uint256 finderBounty
    );
    event RoutineShareClaimed(uint256 indexed round, address indexed miner, uint256 amount);
    event FinderBountyClaimed(uint256 indexed round, address indexed finder, uint256 amount);
    event GaslessClaimSettled(
        uint256 indexed round,
        address indexed miner,
        uint256 netPayout,
        address indexed relayer,
        uint256 relayerFee
    );
    event GaslessFinderClaimSettled(
        uint256 indexed round,
        address indexed finder,
        uint256 netPayout,
        address indexed relayer,
        uint256 relayerFee
    );
    event CoordinatorProposed(address indexed proposedCoordinator, uint256 unlockTimestamp);
    event CoordinatorRotated(address indexed oldCoordinator, address indexed newCoordinator);
    event CoordinatorProposalCancelled();
    event CoordinatorFrozen(address indexed frozenCoordinator);
    event CoordinatorUnfrozen(address indexed activeCoordinator);
    event GuardianTransferStarted(address indexed currentGuardian, address indexed pendingGuardian);
    event GuardianTransferred(address indexed oldGuardian, address indexed newGuardian);

    // --- MODIFIERS ---
    modifier onlyCoordinator() {
        if (isCoordinatorFrozen) revert CoordinatorIsFrozen();
        if (msg.sender != coordinator) revert OnlyCoordinator();
        _;
    }

    modifier onlyGuardian() {
        if (msg.sender != guardian) revert OnlyGuardian();
        _;
    }

    /**
     * @notice Construct a new autonomous hardened pool vault instance.
     * @param _token Address of SpaceBucksToken contract.
     * @param _coordinator Address authorized to submit work and publish validated Merkle roots.
     * @param _guardian Address of governance safe / hardware wallet authorized for key rotation & emergency freeze.
     * @param _finderBountyBps Split ratio for Motherlode (2000 for Syndicate, 10000 for Hunter).
     * @param _poolName Human-readable descriptor for block explorer verification.
     */
    constructor(
        address _token,
        address _coordinator,
        address _guardian,
        uint16 _finderBountyBps,
        string memory _poolName
    ) EIP712("XBUXPoolVault", "1") {
        if (_token == address(0) || _coordinator == address(0) || _guardian == address(0)) {
            revert InvalidAddress();
        }
        require(_finderBountyBps <= BPS_DENOMINATOR, "Bps exceeds 100%");

        token = IERC20(_token);
        coordinator = _coordinator;
        guardian = _guardian;
        finderBountyBps = _finderBountyBps;
        poolName = _poolName;
    }

    // =========================================================================
    // GUARDIAN 2-STEP ROTATION & GOVERNANCE
    // =========================================================================

    /**
     * @notice Initiates a 2-step transfer of the Guardian role to a new address/multisig.
     * @param newGuardian Address of prospective new guardian.
     */
    function transferGuardian(address newGuardian) external onlyGuardian {
        if (newGuardian == address(0)) revert InvalidAddress();
        require(newGuardian != guardian, "Already current guardian");
        pendingGuardian = newGuardian;
        emit GuardianTransferStarted(guardian, newGuardian);
    }

    /**
     * @notice Accepts the Guardian role, proving control of the target key/safe.
     */
    function acceptGuardian() external {
        require(msg.sender == pendingGuardian, "Caller not pending guardian");
        address old = guardian;
        guardian = pendingGuardian;
        pendingGuardian = address(0);
        emit GuardianTransferred(old, guardian);
    }

    // =========================================================================
    // GUARDIAN & COORDINATOR GOVERNANCE (SEC-02)
    // =========================================================================

    /**
     * @notice Guardian proposes a replacement coordinator address, starting a 48-hour timelock delay.
     * @param newCoordinator Address of the prospective new coordinator.
     */
    function proposeCoordinator(address newCoordinator) external onlyGuardian {
        if (newCoordinator == address(0)) revert InvalidAddress();
        require(newCoordinator != coordinator, "Already active coordinator");
        pendingCoordinator = newCoordinator;
        coordinatorRotationTimestamp = block.timestamp + COORDINATOR_ROTATION_DELAY;
        emit CoordinatorProposed(newCoordinator, coordinatorRotationTimestamp);
    }

    /**
     * @notice Guardian executes rotation to the proposed coordinator once the 48-hour delay has elapsed.
     */
    function executeCoordinatorRotation() external onlyGuardian {
        if (pendingCoordinator == address(0)) revert NoPendingCoordinator();
        if (block.timestamp < coordinatorRotationTimestamp) {
            revert TimelockNotElapsed(block.timestamp, coordinatorRotationTimestamp);
        }
        address old = coordinator;
        coordinator = pendingCoordinator;
        pendingCoordinator = address(0);
        coordinatorRotationTimestamp = 0;
        isCoordinatorFrozen = false;
        emit CoordinatorRotated(old, coordinator);
    }

    /**
     * @notice Guardian cancels an active coordinator rotation proposal.
     */
    function cancelCoordinatorProposal() external onlyGuardian {
        if (pendingCoordinator == address(0)) revert NoPendingCoordinator();
        pendingCoordinator = address(0);
        coordinatorRotationTimestamp = 0;
        emit CoordinatorProposalCancelled();
    }

    /**
     * @notice Emergency freeze: Guardian immediately suspends coordinator functions without delay.
     */
    function emergencyFreezeCoordinator() external onlyGuardian {
        isCoordinatorFrozen = true;
        emit CoordinatorFrozen(coordinator);
    }

    /**
     * @notice Guardian unfreezes the coordinator if a false alarm is cleared.
     */
    function unfreezeCoordinator() external onlyGuardian {
        isCoordinatorFrozen = false;
        emit CoordinatorUnfrozen(coordinator);
    }

    // =========================================================================
    // WORKER REGISTRY FUNCTIONS (SEC-03 ANTI-FRONT-RUNNING)
    // =========================================================================

    /**
     * @notice Allows coordinator to register a worker address on their behalf.
     *         Restricted to coordinator to eliminate sequential ID front-running & griefing.
     * @param miner Miner wallet address to register.
     */
    function registerWorkerFor(address miner) external onlyCoordinator returns (uint32) {
        return _registerWorker(miner);
    }

    function _registerWorker(address miner) internal returns (uint32) {
        if (miner == address(0)) revert InvalidAddress();
        uint32 existing = addressToWorkerId[miner];
        if (existing != 0) {
            return existing;
        }
        uint32 id = nextWorkerId++;
        addressToWorkerId[miner] = id;
        workerIdToAddress[id] = miner;
        emit WorkerRegistered(miner, id);
        return id;
    }

    function getWorkerId(address miner) external view returns (uint32) {
        return addressToWorkerId[miner];
    }

    function getWorkerAddress(uint32 workerId) external view returns (address) {
        return workerIdToAddress[workerId];
    }

    // =========================================================================
    // WORK SUBMISSION & SETTLEMENT (SEC-03)
    // =========================================================================

    /**
     * @notice Coordinator submits verified Top-8 work for this vault to SpaceBucksToken.
     * @param r Round number.
     * @param _nonces Array of 8 nonces.
     * @param solutions Array of 8 Equi-X solutions.
     */
    function submitWork(
        uint256 r,
        uint256[8] calldata _nonces,
        bytes[8] calldata solutions
    ) external onlyCoordinator nonReentrant {
        _submitWorkInternal(r, _nonces, solutions);
    }

    /**
     * @notice Coordinator submits work with atomic worker registration & expected ID verification.
     *         Guarantees that sequential worker IDs assigned on-chain strictly match expected IDs.
     * @param r Round number.
     * @param _nonces Array of 8 nonces.
     * @param solutions Array of 8 Equi-X solutions.
     * @param minersToRegister Array of miner addresses to register before submitting work.
     * @param expectedWorkerIds Array of expected worker IDs corresponding to minersToRegister.
     */
    function submitWorkWithRegistration(
        uint256 r,
        uint256[8] calldata _nonces,
        bytes[8] calldata solutions,
        address[] calldata minersToRegister,
        uint32[] calldata expectedWorkerIds
    ) external onlyCoordinator nonReentrant {
        if (minersToRegister.length != expectedWorkerIds.length) revert ArrayLengthMismatch();
        if (minersToRegister.length > 8) revert InvalidBatchSize();

        for (uint256 i = 0; i < minersToRegister.length; ++i) {
            uint32 assigned = _registerWorker(minersToRegister[i]);
            if (assigned != expectedWorkerIds[i]) {
                revert WorkerIdMismatch(minersToRegister[i], expectedWorkerIds[i], assigned);
            }
        }
        _submitWorkInternal(r, _nonces, solutions);
    }

    function _submitWorkInternal(
        uint256 r,
        uint256[8] calldata _nonces,
        bytes[8] calldata solutions
    ) internal {
        ISpaceBucksToken(address(token)).submitWork(r, address(this), _nonces, solutions);

        // Check if this submission unlocked the Motherlode
        if (ISpaceBucksToken(address(token)).hasMotherlode(r, address(this))) {
            uint8 mask = 1;
            (bool ok, bytes memory data) = address(token).staticcall(
                abi.encodeWithSignature("roundMotherlodeMask(uint256,address)", r, address(this))
            );
            if (ok && data.length >= 32) {
                uint8 fetched = abi.decode(data, (uint8));
                if (fetched != 0) mask = fetched;
            }
            for (uint256 i = 0; i < 8; ++i) {
                if ((mask & uint8(1 << i)) != 0) {
                    uint32 workerId = uint32(_nonces[i] >> 32);
                    address finder = workerIdToAddress[workerId];
                    if (finder != address(0)) {
                        finderGoldenCount[r][finder] += 1;
                        totalGoldenNonces[r] += 1;
                        if (settlements[r].motherlodeFinder == address(0)) {
                            settlements[r].motherlodeFinder = finder;
                        }
                        emit MotherlodeCaptured(r, workerId, finder);
                    } else {
                        emit UnregisteredMotherlodeHit(r, workerId);
                    }
                }
            }
        }
    }

    /**
     * @notice Autonomously claims minted tokens from SpaceBucksToken for round `r` and sets the Merkle root.
     *         Finder is derived autonomously from storage (locked during submitWork); zero operator tampering.
     * @param r The round number being settled.
     * @param root The Merkle root of the PPLNS share distribution for this round.
     */
    function settleRound(
        uint256 r,
        bytes32 root
    ) external onlyCoordinator nonReentrant {
        RoundSettlement storage s = settlements[r];
        if (s.settled) revert RoundAlreadySettled();
        if (root == bytes32(0)) revert InvalidRoot();

        uint256 balBefore = token.balanceOf(address(this));

        // 1. Trigger non-custodial pull-claim from SpaceBucksToken into this vault if not already claimed
        if (!ISpaceBucksToken(address(token)).claimed(r, address(this))) {
            ISpaceBucksToken(address(token)).claim(r, address(this));
        }

        uint256 balAfter = token.balanceOf(address(this));
        uint256 totalMinted = balAfter - balBefore;
        if (totalMinted == 0) revert ZeroTokensMinted();

        // 2. Inspect if Motherlode was hit for this vault in round r
        uint256 mlAmount = 0;
        uint256 finderBounty = 0;
        address finder = s.motherlodeFinder;

        if (ISpaceBucksToken(address(token)).hasMotherlode(r, address(this))) {
            mlAmount = ISpaceBucksToken(address(token)).roundMotherlodePayoutPerWinner(r);

            uint256 goldenCount = totalGoldenNonces[r];
            if (goldenCount > 0) {
                uint256 rawBounty = (mlAmount * finderBountyBps) / BPS_DENOMINATOR;
                uint256 perHit = rawBounty / goldenCount;
                finderBounty = perHit * goldenCount;
                if (finderBounty > totalMinted) {
                    finderBounty = totalMinted;
                }
                s.finderBountyAmount = finderBounty;
            } else {
                // Unregistered worker fallback: zero finder bounty, rolls 100% into routine pool
                finderBounty = 0;
                s.finderBountyAmount = 0;
            }
            s.motherlodePotTotal = mlAmount;
        }

        // 3. Remainder of minted tokens is allocated to the PPLNS routine Merkle root
        uint256 routinePool = totalMinted > finderBounty ? totalMinted - finderBounty : 0;

        s.merkleRoot = root;
        s.routineTokensClaimable = routinePool;
        s.settled = true;

        emit RoundSettled(r, root, routinePool, mlAmount, finder, finderBounty);
    }

    // =========================================================================
    // ROUTINE SHARE CLAIMS (SEC-01 SOLVENCY ISOLATION)
    // =========================================================================

    /**
     * @notice Non-custodial pull-claim for individual miners to withdraw their earned routine PPLNS share.
     *         Enforces per-round solvency cap to prevent cross-round TVL drain.
     * @param r Round number.
     * @param amount Token amount entitled to the caller.
     * @param proof Merkle proof demonstrating inclusion of (caller, amount) in settlements[r].merkleRoot.
     */
    function claimShare(
        uint256 r,
        uint256 amount,
        bytes32[] calldata proof
    ) external nonReentrant {
        RoundSettlement storage s = settlements[r];
        if (!s.settled) revert RoundNotSettled();
        if (hasClaimedRoutine[r][msg.sender]) revert AlreadyClaimedRoutine();

        // SEC-01 Solvency Check
        uint256 currentClaimed = claimedRoutineTokens[r];
        uint256 newClaimed = currentClaimed + amount;
        if (newClaimed > s.routineTokensClaimable) {
            revert ExceedsRoundRoutineAllocation(r, amount, s.routineTokensClaimable - currentClaimed);
        }

        // Verify cryptographic Merkle proof
        bytes32 leaf = keccak256(bytes.concat(keccak256(abi.encode(msg.sender, amount))));
        if (!MerkleProof.verify(proof, s.merkleRoot, leaf)) revert InvalidMerkleProof();

        hasClaimedRoutine[r][msg.sender] = true;
        claimedRoutineTokens[r] = newClaimed;
        token.safeTransfer(msg.sender, amount);

        emit RoutineShareClaimed(r, msg.sender, amount);
    }

    /**
     * @notice Batch claim routine shares across multiple past rounds in a single transaction.
     *         Enforces per-round solvency caps across all processed rounds.
     * @param rounds Array of round numbers to claim.
     * @param amounts Array of token amounts corresponding to each round.
     * @param proofs Array of Merkle proofs for each round.
     */
    function claimShareBatch(
        uint256[] calldata rounds,
        uint256[] calldata amounts,
        bytes32[][] calldata proofs
    ) external nonReentrant {
        if (rounds.length != amounts.length || amounts.length != proofs.length) revert ArrayLengthMismatch();
        if (rounds.length == 0 || rounds.length > 100) revert InvalidBatchSize();

        uint256 totalPayout = 0;

        for (uint256 i = 0; i < rounds.length; i++) {
            uint256 r = rounds[i];
            uint256 amt = amounts[i];
            RoundSettlement storage s = settlements[r];
            if (!s.settled) revert RoundNotSettled();
            if (hasClaimedRoutine[r][msg.sender]) revert AlreadyClaimedRoutine();

            // SEC-01 Solvency Check
            uint256 currentClaimed = claimedRoutineTokens[r];
            uint256 newClaimed = currentClaimed + amt;
            if (newClaimed > s.routineTokensClaimable) {
                revert ExceedsRoundRoutineAllocation(r, amt, s.routineTokensClaimable - currentClaimed);
            }

            bytes32 leaf = keccak256(bytes.concat(keccak256(abi.encode(msg.sender, amt))));
            if (!MerkleProof.verify(proofs[i], s.merkleRoot, leaf)) revert InvalidMerkleProof();

            hasClaimedRoutine[r][msg.sender] = true;
            claimedRoutineTokens[r] = newClaimed;
            totalPayout += amt;

            emit RoutineShareClaimed(r, msg.sender, amt);
        }

        token.safeTransfer(msg.sender, totalPayout);
    }

    struct PermitClaim {
        address miner;
        address relayer;
        uint256 roundId;
        uint256 grossReward;
        uint256 relayerFeeXbux;
        uint256 deadline;
    }

    /**
     * @notice Gasless Meta-Transaction Claim (EIP-712): allows a third-party relayer to pay Base ETH
     *         and be atomically reimbursed with a small bounty in $XBUX from the miner's payout.
     *         Enforces per-round solvency cap.
     * @param claimData The structured permit claim parameters.
     * @param proof Merkle proof verifying (miner, grossReward) in settlements[roundId].merkleRoot.
     * @param signature EIP-712 signature generated by `miner`.
     */
    function claimWithPermit(
        PermitClaim calldata claimData,
        bytes32[] calldata proof,
        bytes calldata signature
    ) external nonReentrant {
        if (block.timestamp > claimData.deadline) revert PermitSignatureExpired();
        if (claimData.miner == address(0)) revert InvalidAddress();
        if (claimData.relayer != address(0) && msg.sender != claimData.relayer) {
            revert UnauthorizedRelayer();
        }
        RoundSettlement storage s = settlements[claimData.roundId];
        if (!s.settled) revert RoundNotSettled();
        if (hasClaimedRoutine[claimData.roundId][claimData.miner]) revert AlreadyClaimedRoutine();
        if (claimData.grossReward == 0) revert ZeroReward();
        if (claimData.relayerFeeXbux > (claimData.grossReward * MAX_GAS_FEE_BPS) / BPS_DENOMINATOR) {
            revert FeeExceedsCap();
        }
        if (claimData.relayerFeeXbux > claimData.grossReward) revert FeeExceedsGrossReward();

        // SEC-01 Solvency Check
        uint256 currentClaimed = claimedRoutineTokens[claimData.roundId];
        uint256 newClaimed = currentClaimed + claimData.grossReward;
        if (newClaimed > s.routineTokensClaimable) {
            revert ExceedsRoundRoutineAllocation(
                claimData.roundId,
                claimData.grossReward,
                s.routineTokensClaimable - currentClaimed
            );
        }

        // 1. Verify EIP-712 signature from the miner
        bytes32 structHash = keccak256(abi.encode(
            CLAIM_PERMIT_TYPEHASH,
            claimData.miner,
            claimData.relayer,
            claimData.roundId,
            claimData.grossReward,
            claimData.relayerFeeXbux,
            claimData.deadline,
            nonces[claimData.miner]++
        ));
        bytes32 hash = _hashTypedDataV4(structHash);
        if (!SignatureChecker.isValidSignatureNow(claimData.miner, hash, signature)) {
            revert InvalidPermitSignature();
        }

        // 2. Verify Cryptographic Merkle Proof against round root
        bytes32 leaf = keccak256(bytes.concat(keccak256(abi.encode(claimData.miner, claimData.grossReward))));
        if (!MerkleProof.verify(proof, s.merkleRoot, leaf)) revert InvalidMerkleProof();

        hasClaimedRoutine[claimData.roundId][claimData.miner] = true;
        claimedRoutineTokens[claimData.roundId] = newClaimed;

        uint256 netPayout = claimData.grossReward - claimData.relayerFeeXbux;

        // 3. Atomic transfers: Net to miner, gas bounty to relayer/caller
        address feeRecipient = claimData.relayer == address(0) ? msg.sender : claimData.relayer;
        token.safeTransfer(claimData.miner, netPayout);
        if (claimData.relayerFeeXbux > 0) {
            token.safeTransfer(feeRecipient, claimData.relayerFeeXbux);
        }

        emit GaslessClaimSettled(claimData.roundId, claimData.miner, netPayout, feeRecipient, claimData.relayerFeeXbux);
    }

    // =========================================================================
    // MOTHERLODE FINDER BOUNTY CLAIMS
    // =========================================================================

    /**
     * @dev Computes and consumes `finder`'s proportional share of the round's Motherlode finder bounty.
     */
    function _consumeFinderBounty(uint256 r, address finder) internal returns (uint256 bounty) {
        RoundSettlement storage s = settlements[r];
        if (!s.settled) revert RoundNotSettled();
        if (s.finderClaimed || hasClaimedFinder[r][finder]) revert AlreadyClaimedFinder();
        uint256 count = finderGoldenCount[r][finder];
        require(count > 0, "Only finder can claim bounty");
        require(s.finderBountyAmount > 0, "No finder bounty for round");

        uint256 totalHits = totalGoldenNonces[r];
        bounty = (s.finderBountyAmount * count) / totalHits;
        hasClaimedFinder[r][finder] = true;
        finderGoldenCount[r][finder] = 0;
        finderClaimedCount[r] += count;
        if (finderClaimedCount[r] >= totalHits) {
            s.finderClaimed = true;
        }
    }

    /**
     * @notice Non-custodial pull-claim for a Motherlode Golden Nonce finder.
     * @param r Round number where Golden Nonce was discovered.
     */
    function claimFinderBounty(uint256 r) external nonReentrant {
        uint256 bounty = _consumeFinderBounty(r, msg.sender);
        token.safeTransfer(msg.sender, bounty);

        emit FinderBountyClaimed(r, msg.sender, bounty);
    }

    struct FinderPermitClaim {
        address finder;
        address relayer;
        uint256 roundId;
        uint256 grossReward;
        uint256 relayerFeeXbux;
        uint256 deadline;
    }

    /**
     * @notice Gasless Meta-Transaction Claim for Motherlode Golden Nonce Finder (EIP-712).
     * @param claimData The structured finder permit claim parameters.
     * @param signature EIP-712 signature generated by `finder`.
     */
    function claimFinderBountyWithPermit(
        FinderPermitClaim calldata claimData,
        bytes calldata signature
    ) external nonReentrant {
        if (block.timestamp > claimData.deadline) revert PermitSignatureExpired();
        if (claimData.finder == address(0)) revert InvalidAddress();
        if (claimData.relayer != address(0) && msg.sender != claimData.relayer) {
            revert UnauthorizedRelayer();
        }
        RoundSettlement storage s = settlements[claimData.roundId];
        if (!s.settled) revert RoundNotSettled();
        if (s.finderClaimed || hasClaimedFinder[claimData.roundId][claimData.finder]) revert AlreadyClaimedFinder();
        uint256 count = finderGoldenCount[claimData.roundId][claimData.finder];
        require(count > 0, "Only finder can claim bounty");
        require(s.finderBountyAmount > 0, "No finder bounty for round");
        uint256 expectedBounty = (s.finderBountyAmount * count) / totalGoldenNonces[claimData.roundId];
        require(claimData.grossReward == expectedBounty, "Gross reward mismatch");
        if (claimData.relayerFeeXbux > (claimData.grossReward * MAX_GAS_FEE_BPS) / BPS_DENOMINATOR) {
            revert FeeExceedsCap();
        }
        if (claimData.relayerFeeXbux > claimData.grossReward) revert FeeExceedsGrossReward();

        // 1. Verify EIP-712 signature from the finder
        bytes32 structHash = keccak256(abi.encode(
            FINDER_CLAIM_PERMIT_TYPEHASH,
            claimData.finder,
            claimData.relayer,
            claimData.roundId,
            claimData.grossReward,
            claimData.relayerFeeXbux,
            claimData.deadline,
            nonces[claimData.finder]++
        ));
        bytes32 hash = _hashTypedDataV4(structHash);
        if (!SignatureChecker.isValidSignatureNow(claimData.finder, hash, signature)) {
            revert InvalidPermitSignature();
        }

        _consumeFinderBounty(claimData.roundId, claimData.finder);
        uint256 netPayout = claimData.grossReward - claimData.relayerFeeXbux;

        address feeRecipient = claimData.relayer == address(0) ? msg.sender : claimData.relayer;
        token.safeTransfer(claimData.finder, netPayout);
        if (claimData.relayerFeeXbux > 0) {
            token.safeTransfer(feeRecipient, claimData.relayerFeeXbux);
        }

        emit GaslessFinderClaimSettled(claimData.roundId, claimData.finder, netPayout, feeRecipient, claimData.relayerFeeXbux);
    }
}
