// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import {Math} from "@openzeppelin/contracts/utils/math/Math.sol";
import {IEquiXVerifier} from "./EquiXVerifier.sol";
import {SqrtEmaThrottle} from "./SqrtEmaThrottle.sol";

/**
 * @title SpaceBuxToken ($XBUX)
 * @notice Canonical Base Mainnet ($XBUX) token contract (0xC0FFEE...0000) implementing:
 *         1. Concave Square-Root Variable PoW Reward Throttle (2% floor, 100% at targetWeight) via SqrtEmaThrottle
 *         2. 30-Day Asymmetric EMA Ramp Cap (1/12 climb up, 1/2 decay down, 2*emaWeight ceiling)
 *         3. Emission-Budget Era Clock (Model C: un-emitted throttled tokens remain in active era budget)
 *         4. Proportional Pre-Split Throttling (90% Routine KMV Pool / 10% Motherlode Siphon)
 *         5. Perpetual Era 65+ (era >= 64) Hydrological Reservoir Rain & Sponsorship Engine
 * @dev Immutable, ownerless, zero-fee Base Mainnet ERC-20 Proof-of-Roast contract.
 */
contract SpaceBuxToken is ERC20, ReentrancyGuard {
    // ───────── Immutables ─────────
    IEquiXVerifier public immutable verifier;
    uint256 public immutable genesis;
    uint256 public immutable maxDigest;
    uint256 public immutable roundDuration;
    uint256 public immutable submissionGracePeriod;
    uint256 public immutable transitBuffer;

    /// @notice KMV weight representing 100,000 phone-equivalents (0 = unthrottled legacy mode)
    uint256 public immutable targetWeight;

    /// @notice Floor weight matching MIN_THROTTLE_BPS (2% -> 0.0004 * targetWeight)
    uint256 public immutable weightFloor;

    /// @notice Enables 30-Day Asymmetric 2*emaWeight Ramp Cap against flash-whale floods
    bool public immutable rampCapEnabled;

    // ───────── Genesis Dedication ─────────
    string public constant GENESIS_DEDICATION =
        "Dedicated to Satoshi Nakamoto and the EVM: For the CPU in every pocket, and the world computer that never sleeps.";

    // ───────── Canonical Smoother Curve Constants (21B Hard Cap) ─────────
    uint256 public constant ROUNDS_PER_ERA = 4380;
    uint256 public constant TOTAL_ERAS = 64; // Eras 0..63; Era 64+ (Era 65 human-indexed) emits 0 base curve
    uint256 public constant MAX_SUPPLY = 21_000_000_000 * 10**18;
    uint256 public constant ERA1_SUPPLY = MAX_SUPPLY / 3; // 7,000,000,000 $XBUX
    uint256 public constant ERA1_ROUND_EMISSION = ERA1_SUPPLY / ROUNDS_PER_ERA;

    // ───────── KMV & Motherlode Constants ─────────
    uint256 public constant K = 8;
    uint256 public constant MIN_DIGEST = 1 << 64;
    uint256 public constant MOTHERLODE_TARGET = type(uint256).max >> 44; // Canonical Mainnet (1 in 17.6T)
    uint256 public constant MAX_CATCHUP_BATCH = 150; // Safe ceiling under Base L2 30M / EIP-7825 16.77M limits

    // ───────── Hydrological Reservoir & Sponsorship Constants ─────────
    uint256 private constant DRIP_BPS = 2; // 0.02% per round
    uint256 private constant DUAL_POND_ROUTINE_BPS = 8_000;
    uint256 private constant DUAL_POND_VAULT_BPS = 2_000;
    uint256 private constant MIN_SPONSORSHIP = 1_000 * 10**18;
    uint256 public constant MIN_MARQUEE_BID = 50_000 * 10**18;
    uint256 public constant MAX_MARQUEE_ROUNDS = 90;

    // ───────── Emission-Budget Era Clock State (Model C) ─────────
    uint256 public activeEra;
    uint256 public eraRemainingBudget;
    uint256 public emaWeight;
    uint256 public totalSparkBountiesCommitted;
    uint256 public totalBaseRoutineCommitted;
    uint256 public totalBaseSiphonCommitted;

    // ───────── Packed Round Settlement Struct (1 Storage Slot = 256 bits) ─────────
    struct RoundSettlement {
        uint120 routine;
        uint120 siphon;
        uint16 throttleBps;
    }

    // ───────── Round State ─────────
    mapping(uint256 => bytes32) public seed;
    mapping(uint256 => uint256) public totalRoundWeight;
    mapping(uint256 => mapping(address => uint256)) public weightOf;
    mapping(uint256 => mapping(address => bool)) public claimed;
    mapping(uint256 => RoundSettlement) internal roundSettlement;

    // ───────── Motherlode State & Fair Split ─────────
    uint256 public motherlodePool;
    uint256 public unmintedRecycledPool;
    uint256 public lastSettledMotherlodeRound;
    mapping(uint256 => address[]) internal roundMotherlodeWinners;
    mapping(uint256 => mapping(address => bool)) public hasMotherlode;
    mapping(uint256 => mapping(address => bool)) public motherlodeClaimed;
    mapping(uint256 => uint256) public roundMotherlodePot;
    mapping(uint256 => uint256) public roundMotherlodePayoutPerWinner;
    mapping(uint256 => mapping(address => uint256)) public motherlodeHits;
    mapping(uint256 => uint256) public totalRoundMotherlodeHits;
    mapping(uint256 => mapping(address => uint8)) public roundMotherlodeMask;

    // ───────── Hydrological Reservoir & Marquee State ─────────
    uint256 public hydrologicalReservoir;
    uint256 public highestSponsorshipRecord;
    string public marqueeSponsorName;
    address public marqueeSponsorAddress;
    bool public marqueeMotherlodeShield;
    uint256 public marqueeClaimedRound;

    string public nextMarqueeSponsorName;
    address public nextMarqueeSponsorAddress;
    uint256 public nextSponsorshipRecord;

    mapping(uint256 => uint256) public roundRoutineRain;
    mapping(uint256 => uint256) public roundSparkBounty;

    // ───────── Custom Errors (EIP-170 Bytecode Savings) ─────────
    error InvalidAddress();
    error Unauthorized();
    error RoundWindowError();
    error AlreadyDone();
    error NoWork();
    error BadBatch();
    error BadInput();
    error InvalidDigestOrder();
    error DigestOutOfBounds();

    // ───────── Events ─────────
    event SeedSet(uint256 indexed round, bytes32 seed);
    event SparkBountyPaid(uint256 indexed round, address indexed recipient, uint256 amount);
    event WorkSubmitted(uint256 indexed round, address indexed recipient, uint256 weight);
    event RoundEmissionSettled(uint256 indexed round, uint256 indexed era, uint256 throttleBps, uint256 routine, uint256 siphon);
    event EraAdvanced(uint256 indexed newEra, uint256 newBudget);
    event RewardsClaimed(uint256 indexed round, address indexed recipient, uint256 amount);
    event MotherlodeFound(uint256 indexed round, address indexed recipient, uint256 digest);
    event MotherlodeSettled(uint256 indexed round, uint256 pot, uint256 numWinners, uint256 payoutPerWinner, uint256 recycled, string sponsor);
    event PoolSponsored(address indexed sponsor, uint256 amount, string sponsorName, string memo);
    event MarqueeClaimed(address indexed sponsor, uint256 amount, string sponsorName);
    event OnDeckMarqueeClaimed(address indexed sponsor, uint256 amount, string sponsorName);
    event MarqueePromoted(address indexed sponsor, uint256 amount, string sponsorName);
    event MarqueeExpired(uint256 indexed round, string previousSponsor);
    event RainDripped(uint256 indexed round, uint256 totalDrip, uint256 toRoutine, uint256 toVault);

    constructor(
        IEquiXVerifier _verifier,
        uint256 _customMaxDigest,
        uint256 _customRoundDuration,
        uint256 _customGracePeriod,
        uint256 _targetWeight,
        bool _rampCapEnabled
    ) ERC20("Space Bucks", "XBUX") {
        if (address(_verifier) == address(0)) revert InvalidAddress();

        verifier = _verifier;
        genesis = block.timestamp;
        maxDigest = _customMaxDigest == 0 ? (type(uint256).max >> 12) : _customMaxDigest;
        roundDuration = _customRoundDuration == 0 ? 8 hours : _customRoundDuration;
        submissionGracePeriod = _customGracePeriod == 0 ? 900 : _customGracePeriod;
        transitBuffer = submissionGracePeriod;
        targetWeight = _targetWeight;

        uint256 wf = SqrtEmaThrottle.computeWeightFloor(_targetWeight);
        weightFloor = wf;
        rampCapEnabled = (_targetWeight > 0) && _rampCapEnabled;
        emaWeight = wf;

        activeEra = 0;
        eraRemainingBudget = ERA1_SUPPLY;
        marqueeSponsorName = "Satoshi Nakamoto x The EVM";
    }

    function ROUND_DURATION() external view returns (uint256) {
        return roundDuration;
    }

    function SUBMISSION_GRACE_PERIOD() external view returns (uint256) {
        return submissionGracePeriod;
    }

    function TRANSIT_BUFFER() external view returns (uint256) {
        return transitBuffer;
    }

    function currentRound() public view returns (uint256) {
        return (block.timestamp - genesis) / roundDuration;
    }

    function closedRounds() public view returns (uint256) {
        if (block.timestamp < genesis + roundDuration + submissionGracePeriod) {
            return 0;
        }
        return (block.timestamp - genesis - submissionGracePeriod) / roundDuration;
    }

    function _scaleEra(uint256 baseVal, uint256 e) internal pure returns (uint256) {
        if (e >= TOTAL_ERAS) return 0;
        if (e == 0) return baseVal;
        return (baseVal * (1 << e)) / (3 ** e);
    }

    /**
     * @notice Total supply budget allocated to era `e` (0-indexed: e=0 is Era 1, e=63 is Era 64).
     */
    function eraSupply(uint256 e) public pure returns (uint256) {
        return _scaleEra(ERA1_SUPPLY, e);
    }

    /**
     * @notice Base (100% throttle) per-round emission for era `e`.
     */
    function eraBaseRoundEmission(uint256 e) public pure returns (uint256) {
        return _scaleEra(ERA1_ROUND_EMISSION, e);
    }

    /**
     * @notice Concave Square-Root Variable PoW Throttle in basis points [200..10000].
     */
    function computeThrottleBps(uint256 w) public view returns (uint256) {
        return SqrtEmaThrottle.computeThrottleBps(w, targetWeight);
    }

    function roundSettledRoutine(uint256 r) external view returns (uint256) {
        return roundSettlement[r].routine;
    }

    function roundSettledSiphon(uint256 r) external view returns (uint256) {
        return roundSettlement[r].siphon;
    }

    function roundThrottleBps(uint256 r) external view returns (uint256) {
        return roundSettlement[r].throttleBps;
    }

    /**
     * @notice Computes effective weight applying 30-Day Asymmetric EMA Ramp Cap (2 * emaWeight).
     */
    function computeEffectiveWeight(uint256 rawWeight) public view returns (uint256) {
        return SqrtEmaThrottle.computeEffectiveWeight(rawWeight, emaWeight, weightFloor, rampCapEnabled);
    }

    /**
     * @notice Pokes on-chain seed at the start of a round with unpredictable entropy.
     */
    function pokeSeed() public returns (bytes32 s) {
        return _pokeSeed(msg.sender);
    }

    function _pokeSeed(address bountyRecipient) internal returns (bytes32 s) {
        uint256 r = currentRound();
        s = seed[r];
        if (s == bytes32(0)) {
            if (r > 0) {
                _catchUpMotherlodeSnapshots(r, 35);
            }
            _expireMarqueeIfDue(r);

            s = keccak256(abi.encode(
                blockhash(block.number - 1),
                block.prevrandao,
                r,
                address(this)
            ));
            seed[r] = s;

            // Hydrological Reservoir Drip (continues forever, including Era 65+)
            uint256 res = hydrologicalReservoir;
            if (res > 0) {
                uint256 drip = (res * DRIP_BPS) / SqrtEmaThrottle.BPS_DIVISOR;
                if (drip == 0) drip = 1;

                hydrologicalReservoir = res - drip;
                uint256 toVault = (drip * DUAL_POND_VAULT_BPS) / SqrtEmaThrottle.BPS_DIVISOR;
                uint256 toRoutine = drip - toVault;

                roundRoutineRain[r] = toRoutine;
                motherlodePool += toVault;
                emit RainDripped(r, drip, toRoutine, toVault);
            }

            // Spark Bounty derived from current activeEra floor (capped by eraRemainingBudget)
            if (activeEra < TOTAL_ERAS && eraRemainingBudget > 0) {
                uint256 baseEm = eraBaseRoundEmission(activeEra);
                uint256 floorEm = targetWeight == 0
                    ? baseEm
                    : (baseEm * SqrtEmaThrottle.MIN_THROTTLE_BPS) / SqrtEmaThrottle.BPS_DIVISOR;
                uint256 sparkBounty = floorEm / 10_000;
                if (sparkBounty > eraRemainingBudget) {
                    sparkBounty = eraRemainingBudget;
                }
                address target = bountyRecipient == address(0) ? msg.sender : bountyRecipient;
                if (sparkBounty > 0 && target != address(0)) {
                    if (totalSupply() + sparkBounty > MAX_SUPPLY) {
                        sparkBounty = MAX_SUPPLY > totalSupply() ? MAX_SUPPLY - totalSupply() : 0;
                    }
                    if (sparkBounty > 0) {
                        eraRemainingBudget -= sparkBounty;
                        roundSparkBounty[r] = sparkBounty;
                        totalSparkBountiesCommitted += sparkBounty;
                        _mint(target, sparkBounty);
                        emit SparkBountyPaid(r, target, sparkBounty);

                        if (eraRemainingBudget == 0) {
                            _advanceEra();
                        }
                    }
                }
            }

            emit SeedSet(r, s);
        }
    }

    function challenge(uint256 r, address recipient) public view returns (bytes32) {
        return keccak256(abi.encode(block.chainid, address(this), r, seed[r], recipient));
    }

    function submitWork(
        uint256 r,
        address recipient,
        uint256[K] calldata nonces,
        bytes[K] calldata solutions
    ) public nonReentrant {
        _submitWork(r, recipient, nonces, solutions);
    }

    function submitWork(
        address recipient,
        uint256[K] calldata nonces,
        bytes[K] calldata solutions
    ) external nonReentrant {
        _submitWork(currentRound(), recipient, nonces, solutions);
    }

    function _submitWork(
        uint256 r,
        address recipient,
        uint256[K] calldata nonces,
        bytes[K] calldata solutions
    ) internal {
        if (block.timestamp < genesis + (r * roundDuration)) revert RoundWindowError();
        if (block.timestamp >= genesis + ((r + 1) * roundDuration) + submissionGracePeriod) revert RoundWindowError();
        if (seed[r] == bytes32(0)) revert BadInput();
        if (weightOf[r][recipient] != 0) revert AlreadyDone();
        if (recipient == address(0)) revert InvalidAddress();
        if (_isNonDelegatedContract(recipient) && msg.sender != recipient) revert Unauthorized();

        bytes32 c = challenge(r, recipient);
        uint256 prevDigest = 0;
        uint256 dK;
        uint8 mlMask = 0;
        uint256 hitsInTx = 0;

        for (uint256 i = 0; i < K; ++i) {
            uint256 d = uint256(verifier.verify(c, nonces[i], solutions[i]));
            if (d <= prevDigest) revert InvalidDigestOrder();
            prevDigest = d;
            dK = d;

            if (d <= MOTHERLODE_TARGET) {
                mlMask |= uint8(1 << i);
                ++hitsInTx;
                if (!hasMotherlode[r][recipient]) {
                    hasMotherlode[r][recipient] = true;
                    roundMotherlodeWinners[r].push(recipient);
                    emit MotherlodeFound(r, recipient, d);
                }
            }
        }

        if (hitsInTx > 0) {
            roundMotherlodeMask[r][recipient] = mlMask;
            motherlodeHits[r][recipient] += hitsInTx;
            totalRoundMotherlodeHits[r] += hitsInTx;
        }

        if (dK > maxDigest || dK < MIN_DIGEST) revert DigestOutOfBounds();

        uint256 w = (type(uint256).max / dK) * (K - 1);
        weightOf[r][recipient] = w;
        totalRoundWeight[r] += w;

        emit WorkSubmitted(r, recipient, w);

        uint256 cur = currentRound();
        if (seed[cur] == bytes32(0)) {
            _pokeSeed(recipient);
        }
    }

    function claim(uint256 r, address recipient) public nonReentrant {
        uint256[] memory single = new uint256[](1);
        single[0] = r;
        _claimRounds(single, recipient);
    }

    function claimBatch(uint256[] calldata rounds, address recipient) external nonReentrant {
        _claimRounds(rounds, recipient);
    }

    function _claimRounds(uint256[] memory rounds, address recipient) internal {
        if (_isNonDelegatedContract(recipient) && msg.sender != recipient) revert Unauthorized();
        uint256 len = rounds.length;
        if (len == 0 || len > 100) revert BadBatch();
        for (uint256 i = 1; i < len; i++) {
            if (rounds[i] <= rounds[i - 1]) revert BadBatch();
        }

        // Single upfront bounded catchup (prevents O(N*150) sparse-batch OOG) + overflow-safe closed check
        uint256 closed = closedRounds();
        uint256 lastRound = rounds[len - 1];
        require(lastRound < closed, "Round still active or in transit buffer");
        _catchUpMotherlodeSnapshots(lastRound + 1, MAX_CATCHUP_BATCH);

        for (uint256 i = 0; i < len; i++) {
            uint256 r = rounds[i];
            if (claimed[r][recipient]) revert AlreadyDone();
            uint256 w = weightOf[r][recipient];
            if (w == 0) revert NoWork();

            claimed[r][recipient] = true;
            uint256 totalWeight = totalRoundWeight[r];
            require(lastSettledMotherlodeRound >= r + 1, "Round not settled; call settleMotherlodeBatch first");

            uint256 poolReward = uint256(roundSettlement[r].routine) + roundRoutineRain[r];
            uint256 amount = Math.mulDiv(poolReward, w, totalWeight);

            if (hasMotherlode[r][recipient] && !motherlodeClaimed[r][recipient]) {
                motherlodeClaimed[r][recipient] = true;
                uint256 hits = motherlodeHits[r][recipient] > 0 ? motherlodeHits[r][recipient] : 1;
                amount += roundMotherlodePayoutPerWinner[r] * hits;
            }

            if (totalSupply() + amount > MAX_SUPPLY) {
                amount = MAX_SUPPLY - totalSupply();
            }

            _mint(recipient, amount);
            emit RewardsClaimed(r, recipient, amount);
        }

        uint256 cur = currentRound();
        if (seed[cur] == bytes32(0)) {
            _pokeSeed(recipient);
        }
    }

    function sponsorReservoir(
        uint256 amount,
        string calldata sponsorName,
        string calldata memo
    ) external nonReentrant {
        if (amount < MIN_SPONSORSHIP) revert BadInput();
        if (bytes(sponsorName).length == 0 || bytes(sponsorName).length > 64) revert BadInput();
        if (bytes(memo).length > 256) revert BadInput();

        uint256 curRound = currentRound();
        if (curRound > 0) {
            _catchUpMotherlodeSnapshots(curRound, MAX_CATCHUP_BATCH);
        }
        _expireMarqueeIfDue(curRound);

        _burn(msg.sender, amount);
        hydrologicalReservoir += amount;

        bool hasPendingUnsettledMotherlode = roundMotherlodeWinners[curRound].length > 0;
        if (!hasPendingUnsettledMotherlode && lastSettledMotherlodeRound < curRound) {
            if (curRound > lastSettledMotherlodeRound + MAX_CATCHUP_BATCH) {
                hasPendingUnsettledMotherlode = true;
            } else {
                for (uint256 p = lastSettledMotherlodeRound; p < curRound; ++p) {
                    if (roundMotherlodeWinners[p].length > 0 && roundMotherlodePot[p] == 0) {
                        hasPendingUnsettledMotherlode = true;
                        break;
                    }
                }
            }
        }

        if (!marqueeMotherlodeShield && !hasPendingUnsettledMotherlode) {
            uint256 minRecordBeat = highestSponsorshipRecord == 0
                ? MIN_MARQUEE_BID
                : (highestSponsorshipRecord * 110) / 100;

            if (amount >= minRecordBeat && amount >= MIN_MARQUEE_BID) {
                highestSponsorshipRecord = amount;
                marqueeSponsorName = sponsorName;
                marqueeSponsorAddress = msg.sender;
                marqueeMotherlodeShield = true;
                marqueeClaimedRound = curRound;
                emit MarqueeClaimed(msg.sender, amount, sponsorName);
            }
        } else {
            uint256 minNextBeat = nextSponsorshipRecord == 0
                ? MIN_MARQUEE_BID
                : (nextSponsorshipRecord * 110) / 100;

            if (amount >= minNextBeat && amount >= MIN_MARQUEE_BID) {
                nextSponsorshipRecord = amount;
                nextMarqueeSponsorName = sponsorName;
                nextMarqueeSponsorAddress = msg.sender;
                emit OnDeckMarqueeClaimed(msg.sender, amount, sponsorName);
            }
        }

        emit PoolSponsored(msg.sender, amount, sponsorName, memo);
    }

    function settleMotherlodeBatch(uint256 maxRounds) external {
        uint256 batch = maxRounds > MAX_CATCHUP_BATCH
            ? MAX_CATCHUP_BATCH
            : (maxRounds == 0 ? MAX_CATCHUP_BATCH : maxRounds);
        uint256 target = lastSettledMotherlodeRound + batch;
        uint256 cur = closedRounds();
        if (target > cur) target = cur;
        _catchUpMotherlodeSnapshots(target, batch);
    }

    function _advanceEra() internal {
        activeEra += 1;
        if (activeEra < TOTAL_ERAS) {
            eraRemainingBudget = eraSupply(activeEra);
        } else {
            eraRemainingBudget = 0;
        }
        emit EraAdvanced(activeEra, eraRemainingBudget);
    }

    function _catchUpMotherlodeSnapshots(uint256 upToRound, uint256 maxBatch) internal {
        uint256 maxClosed = closedRounds();
        if (upToRound > maxClosed) {
            upToRound = maxClosed;
        }

        uint256 start = lastSettledMotherlodeRound;
        if (start >= upToRound) {
            return;
        }

        uint256 limit = maxBatch == 0 ? 35 : (maxBatch > MAX_CATCHUP_BATCH ? MAX_CATCHUP_BATCH : maxBatch);
        uint256 end = upToRound > start + limit ? start + limit : upToRound;

        // Cache global accumulators in memory for loop gas efficiency
        uint256 localEra = activeEra;
        uint256 localBaseEm = eraBaseRoundEmission(localEra);
        uint256 localBudget = eraRemainingBudget;
        uint256 localEma = emaWeight;
        uint256 localMotherlode = motherlodePool;
        uint256 localReservoir = hydrologicalReservoir;
        uint256 localRoutineSum = totalBaseRoutineCommitted;
        uint256 localSiphonSum = totalBaseSiphonCommitted;
        bool useRamp = rampCapEnabled;
        uint256 wf = weightFloor;
        uint256 tw = targetWeight;

        for (uint256 i = start; i < end; ++i) {
            uint256 wTotal = totalRoundWeight[i];

            if (wTotal == 0) {
                // Dormant round: base emission stays unminted in eraRemainingBudget; skips Motherlode SLOAD
                uint256 rain = roundRoutineRain[i];
                if (rain > 0) {
                    localReservoir += rain;
                    roundRoutineRain[i] = 0;
                }
                if (useRamp) {
                    localEma = SqrtEmaThrottle.decayDormantEma(localEma, wf);
                }
            } else {
                uint256 effW = SqrtEmaThrottle.computeEffectiveWeight(wTotal, localEma, wf, useRamp);
                uint256 throttleBps = SqrtEmaThrottle.computeThrottleBps(effW, tw);

                if (useRamp) {
                    localEma = SqrtEmaThrottle.updateActiveEma(localEma, effW, wf, tw);
                }

                if (localEra < TOTAL_ERAS && localBudget > 0) {
                    uint256 effectiveEm = (localBaseEm * throttleBps) / SqrtEmaThrottle.BPS_DIVISOR;

                    if (effectiveEm >= localBudget) {
                        effectiveEm = localBudget;
                    }

                    uint256 settledEra = localEra;
                    localBudget -= effectiveEm;

                    uint256 siphon = (effectiveEm * 10) / 100;
                    uint256 routine = effectiveEm - siphon;

                    roundSettlement[i] = RoundSettlement({
                        routine: uint120(routine),
                        siphon: uint120(siphon),
                        throttleBps: uint16(throttleBps)
                    });
                    localRoutineSum += routine;
                    localSiphonSum += siphon;
                    localMotherlode += siphon;

                    emit RoundEmissionSettled(i, settledEra, throttleBps, routine, siphon);

                    if (localBudget == 0) {
                        localEra += 1;
                        localBudget = localEra < TOTAL_ERAS ? eraSupply(localEra) : 0;
                        localBaseEm = eraBaseRoundEmission(localEra);
                        emit EraAdvanced(localEra, localBudget);
                    }
                } else {
                    // Era 65+: store throttleBps for off-chain telemetry (0 routine / 0 siphon)
                    roundSettlement[i] = RoundSettlement({
                        routine: 0,
                        siphon: 0,
                        throttleBps: uint16(throttleBps)
                    });
                }

                if (roundMotherlodeWinners[i].length > 0 && roundMotherlodePot[i] == 0 && localMotherlode > 0) {
                    motherlodePool = localMotherlode;
                    hydrologicalReservoir = localReservoir;
                    _snapshotMotherlode(i);
                    localMotherlode = motherlodePool; // 0 after snapshot
                    localReservoir = hydrologicalReservoir;
                }
            }
        }

        // Flush modified accumulators once after loop
        if (localEra != activeEra) activeEra = localEra;
        if (localBudget != eraRemainingBudget) eraRemainingBudget = localBudget;
        if (localEma != emaWeight) emaWeight = localEma;
        if (localMotherlode != motherlodePool) motherlodePool = localMotherlode;
        if (localReservoir != hydrologicalReservoir) hydrologicalReservoir = localReservoir;
        if (localRoutineSum != totalBaseRoutineCommitted) totalBaseRoutineCommitted = localRoutineSum;
        if (localSiphonSum != totalBaseSiphonCommitted) totalBaseSiphonCommitted = localSiphonSum;

        if (end > lastSettledMotherlodeRound) {
            lastSettledMotherlodeRound = end;
        }
    }

    function _snapshotMotherlode(uint256 r) internal {
        if (roundMotherlodeWinners[r].length > 0 && roundMotherlodePot[r] == 0 && motherlodePool > 0) {
            uint256 pot = motherlodePool;
            roundMotherlodePot[r] = pot;
            motherlodePool = 0;

            uint256 numWinners = roundMotherlodeWinners[r].length;
            uint256 numHits = totalRoundMotherlodeHits[r] > 0 ? totalRoundMotherlodeHits[r] : numWinners;
            uint256 totalWinnerPool = (pot * 90) / 100;
            uint256 payoutPerWinner = totalWinnerPool / numHits;
            uint256 totalPaidOut = payoutPerWinner * numHits;
            uint256 recycled = pot - totalPaidOut;

            unmintedRecycledPool += recycled;
            hydrologicalReservoir += recycled;
            roundMotherlodePayoutPerWinner[r] = payoutPerWinner;

            emit MotherlodeSettled(r, pot, numWinners, payoutPerWinner, recycled, marqueeSponsorName);

            if (nextSponsorshipRecord > 0) {
                marqueeSponsorName = nextMarqueeSponsorName;
                marqueeSponsorAddress = nextMarqueeSponsorAddress;
                highestSponsorshipRecord = nextSponsorshipRecord;
                marqueeMotherlodeShield = true;
                marqueeClaimedRound = currentRound();

                emit MarqueePromoted(nextMarqueeSponsorAddress, nextSponsorshipRecord, nextMarqueeSponsorName);

                nextSponsorshipRecord = 0;
                nextMarqueeSponsorName = "";
                nextMarqueeSponsorAddress = address(0);
            } else {
                marqueeMotherlodeShield = false;
                highestSponsorshipRecord = 0;
            }
        }
    }

    function isMarqueeShieldActive() public view returns (bool) {
        return marqueeMotherlodeShield && currentRound() < marqueeClaimedRound + MAX_MARQUEE_ROUNDS;
    }

    function _expireMarqueeIfDue(uint256 curRound) internal {
        if (marqueeMotherlodeShield && curRound >= marqueeClaimedRound + MAX_MARQUEE_ROUNDS) {
            string memory prev = marqueeSponsorName;
            if (nextSponsorshipRecord > 0) {
                marqueeSponsorName = nextMarqueeSponsorName;
                marqueeSponsorAddress = nextMarqueeSponsorAddress;
                highestSponsorshipRecord = nextSponsorshipRecord;
                marqueeMotherlodeShield = true;
                marqueeClaimedRound = curRound;

                emit MarqueePromoted(nextMarqueeSponsorAddress, nextSponsorshipRecord, nextMarqueeSponsorName);

                nextSponsorshipRecord = 0;
                nextMarqueeSponsorName = "";
                nextMarqueeSponsorAddress = address(0);
            } else {
                marqueeMotherlodeShield = false;
                highestSponsorshipRecord = 0;
                emit MarqueeExpired(curRound, prev);
            }
        }
    }

    function getMotherlodeWinners(uint256 r) external view returns (address[] memory) {
        return roundMotherlodeWinners[r];
    }

    /**
     * @notice V2-compatible view returning settled (routine + siphon) emission for settled rounds,
     *         or live throttled emission for active/unsettled rounds with work.
     */
    function roundEmission(uint256 r) external view returns (uint256) {
        if (r < lastSettledMotherlodeRound) {
            return uint256(roundSettlement[r].routine) + uint256(roundSettlement[r].siphon);
        }
        uint256 totalWeight = totalRoundWeight[r];
        if (totalWeight == 0 || activeEra >= TOTAL_ERAS || eraRemainingBudget == 0) {
            return 0;
        }
        uint256 effW = computeEffectiveWeight(totalWeight);
        uint256 bps = computeThrottleBps(effW);
        uint256 effEm = (eraBaseRoundEmission(activeEra) * bps) / SqrtEmaThrottle.BPS_DIVISOR;
        return effEm > eraRemainingBudget ? eraRemainingBudget : effEm;
    }

    /**
     * @notice Preview rewards for a recipient in round r.
     * @dev Exact for settled rounds (r < lastSettledMotherlodeRound); provisional estimate for active/unsettled rounds.
     */
    function previewReward(uint256 r, address recipient) external view returns (uint256 routineReward, uint256 motherlodeReward) {
        uint256 w = weightOf[r][recipient];
        if (w == 0) return (0, 0);
        uint256 totalWeight = totalRoundWeight[r];
        if (totalWeight == 0) return (0, 0);

        uint256 baseRoutine;
        if (r < lastSettledMotherlodeRound) {
            baseRoutine = roundSettlement[r].routine;
        } else if (activeEra < TOTAL_ERAS && eraRemainingBudget > 0) {
            uint256 effW = computeEffectiveWeight(totalWeight);
            uint256 bps = computeThrottleBps(effW);
            uint256 baseEm = eraBaseRoundEmission(activeEra);
            uint256 effEm = (baseEm * bps) / SqrtEmaThrottle.BPS_DIVISOR;
            if (effEm > eraRemainingBudget) effEm = eraRemainingBudget;
            baseRoutine = effEm - ((effEm * 10) / 100);
        }

        uint256 poolReward = baseRoutine + roundRoutineRain[r];
        routineReward = Math.mulDiv(poolReward, w, totalWeight);

        if (hasMotherlode[r][recipient]) {
            uint256 hits = motherlodeHits[r][recipient] > 0 ? motherlodeHits[r][recipient] : 1;
            motherlodeReward = roundMotherlodePayoutPerWinner[r] * hits;
        }
    }

    /**
     * @dev Returns true only for real contracts, exempting pure EOAs (size == 0) and
     *      EIP-7702 delegated EOAs (23-byte `0xef0100 || delegate` indicator, unspoofable via EIP-3541).
     */
    function _isNonDelegatedContract(address account) internal view returns (bool) {
        uint256 size;
        assembly {
            size := extcodesize(account)
        }
        if (size == 0) return false;
        if (size == 23) {
            uint256 prefixWord;
            assembly {
                mstore(0x00, 0)
                extcodecopy(account, 0x00, 0, 3)
                prefixWord := shr(232, mload(0x00))
            }
            if (prefixWord == 0xef0100) return false;
        }
        return true;
    }
}
