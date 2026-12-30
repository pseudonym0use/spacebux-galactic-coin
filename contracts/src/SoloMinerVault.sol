// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import {Clones} from "@openzeppelin/contracts/proxy/Clones.sol";

interface ISpaceBuxToken {
    function submitWork(
        uint256 r,
        address recipient,
        uint256[8] calldata nonces,
        bytes[8] calldata solutions
    ) external;
    function claim(uint256 r, address recipient) external;
    function claimBatch(uint256[] calldata rounds, address recipient) external;
}

/**
 * @title SoloMinerVault
 * @notice Minimal immutable EIP-1167 clone protecting Solo miners from third-party
 *         `SpaceBuxToken.submitWork` griefing & Motherlode censorship (R2-CRITICAL-01).
 *         Because SpaceBuxToken enforces `msg.sender == recipient` for non-delegated
 *         smart contracts, nobody except `owner` or the owner's delegated `submitter`
 *         (e.g., local Gas Tank EOA) can submit work or trigger claims for this vault.
 *         100% of claimed $XBUX is forwarded immediately to `owner`.
 */
contract SoloMinerVault is ReentrancyGuard {
    using SafeERC20 for IERC20;

    IERC20 public immutable token;
    address public owner;
    address public submitter;
    bool private _initialized;

    error AlreadyInitialized();
    error InvalidAddress();
    error OnlyOwner();
    error Unauthorized();
    error EmptyRounds();

    event Initialized(address indexed owner, address indexed submitter);
    event SubmitterUpdated(address indexed oldSubmitter, address indexed newSubmitter);
    event WorkForwarded(uint256 indexed round, address indexed caller);
    event RewardsForwarded(address indexed owner, uint256 amount);

    modifier onlyOwner() {
        if (msg.sender != owner) revert OnlyOwner();
        _;
    }

    modifier onlyAuthorized() {
        if (msg.sender != owner && (submitter == address(0) || msg.sender != submitter)) {
            revert Unauthorized();
        }
        _;
    }

    constructor(address _token) {
        if (_token == address(0)) revert InvalidAddress();
        token = IERC20(_token);
        _initialized = true; // Permanently lock the implementation contract
    }

    /**
     * @notice Initializes a freshly deployed EIP-1167 clone.
     * @param _owner Cold/main wallet receiving 100% of minted $XBUX and controlling submitter rotation.
     * @param _submitter Optional delegated Gas Tank EOA allowed to submit work & trigger claims (or address(0)).
     */
    function initialize(address _owner, address _submitter) external {
        if (_initialized) revert AlreadyInitialized();
        if (_owner == address(0)) revert InvalidAddress();
        _initialized = true;
        owner = _owner;
        submitter = _submitter;
        emit Initialized(_owner, _submitter);
    }

    /**
     * @notice Rotates or revokes (`address(0)`) the delegated submitter (Gas Tank EOA).
     */
    function setSubmitter(address newSubmitter) external onlyOwner {
        address old = submitter;
        submitter = newSubmitter;
        emit SubmitterUpdated(old, newSubmitter);
    }

    /**
     * @notice Forwards a Top-8 Equi-X submission to SpaceBuxToken with `recipient = address(this)`.
     */
    function submitWork(
        uint256 r,
        uint256[8] calldata nonces,
        bytes[8] calldata solutions
    ) external onlyAuthorized nonReentrant {
        ISpaceBuxToken(address(token)).submitWork(r, address(this), nonces, solutions);
        emit WorkForwarded(r, msg.sender);
    }

    /**
     * @notice Claims one or more settled rounds from SpaceBuxToken and forwards 100% of $XBUX to `owner`.
     */
    function claimAndForward(uint256[] calldata rounds)
        external
        onlyAuthorized
        nonReentrant
        returns (uint256 forwarded)
    {
        uint256 len = rounds.length;
        if (len == 0) revert EmptyRounds();

        if (len == 1) {
            ISpaceBuxToken(address(token)).claim(rounds[0], address(this));
        } else {
            ISpaceBuxToken(address(token)).claimBatch(rounds, address(this));
        }

        forwarded = token.balanceOf(address(this));
        if (forwarded > 0) {
            token.safeTransfer(owner, forwarded);
        }
        emit RewardsForwarded(owner, forwarded);
    }

    /**
     * @notice Recovers any ERC-20 tokens sent directly to this vault back to `owner`.
     */
    function sweepToken(address erc20) external onlyOwner nonReentrant {
        if (erc20 == address(0)) revert InvalidAddress();
        uint256 bal = IERC20(erc20).balanceOf(address(this));
        if (bal > 0) {
            IERC20(erc20).safeTransfer(owner, bal);
        }
    }
}

/**
 * @title SoloMinerVaultFactory
 * @notice Deterministic EIP-1167 minimal-proxy factory deploying one personal SoloMinerVault
 *         per Solo miner address on Base L2. Zero admin privileges, zero fees, fully serverless.
 */
contract SoloMinerVaultFactory {
    IERC20 public immutable token;
    address public immutable implementation;
    mapping(address => address) public vaultOf;

    event SoloVaultCreated(address indexed owner, address indexed vault, address indexed submitter);

    error InvalidAddress();
    error VaultAlreadyExists(address existingVault);

    constructor(address _token) {
        if (_token == address(0)) revert InvalidAddress();
        token = IERC20(_token);
        implementation = address(new SoloMinerVault(_token));
    }

    /**
     * @notice Deploys the caller's personal deterministic SoloMinerVault clone.
     * @param submitter Optional delegated Gas Tank EOA (or address(0) for owner-only submission).
     */
    function createVault(address submitter) external returns (address vault) {
        address existing = vaultOf[msg.sender];
        if (existing != address(0)) revert VaultAlreadyExists(existing);

        bytes32 salt = bytes32(uint256(uint160(msg.sender)));
        vault = Clones.cloneDeterministic(implementation, salt);
        SoloMinerVault(vault).initialize(msg.sender, submitter);
        vaultOf[msg.sender] = vault;

        emit SoloVaultCreated(msg.sender, vault, submitter);
    }

    /**
     * @notice Predicts the deterministic SoloMinerVault address for a given owner wallet.
     */
    function predictVault(address owner) external view returns (address) {
        bytes32 salt = bytes32(uint256(uint160(owner)));
        return Clones.predictDeterministicAddress(implementation, salt, address(this));
    }
}
