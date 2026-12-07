// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

import {Math} from "@openzeppelin/contracts/utils/math/Math.sol";

/**
 * @title SqrtEmaThrottle
 * @notice Pure internal math library implementing Space Bucks' Concave Square-Root
 *         Variable PoW Reward Throttle and 30-Day Asymmetric EMA Ramp Cap.
 * @dev All functions are `internal pure` so the library compiles directly into
 *      SpaceBuxSqrtEma / SpaceBuxToken with zero external linking (preserving single-tx CreateX deployment)
 *      while remaining cleanly visible in multi-file BaseScan / Sourcify verification.
 */
library SqrtEmaThrottle {
    uint256 internal constant BPS_DIVISOR = 10_000;
    uint256 internal constant MIN_THROTTLE_BPS = 200; // 2.00% hard floor (prevents Zeno's paradox)
    uint256 internal constant EMA_UP_DENOM = 12;      // alpha_up = 1/12 (1.0833x/rd -> ~30 days from 2% to 100%)
    uint256 internal constant EMA_DOWN_DENOM = 2;     // alpha_down = 1/2 (0.50x/rd -> closes wounded EMA in 16h)

    /**
     * @notice Computes the weight floor matching MIN_THROTTLE_BPS ((2%)^2 = 0.0004 * targetWeight).
     */
    function computeWeightFloor(uint256 targetWeight) internal pure returns (uint256 wf) {
        wf = (targetWeight * 4) / BPS_DIVISOR;
        if (targetWeight > 0 && wf == 0) wf = 1;
    }

    /**
     * @notice Concave Square-Root Variable PoW Throttle in basis points [200..10000].
     * @dev Returns 0 for dormant rounds (w == 0).
     *      Returns 10000 if targetWeight == 0 (unthrottled mode) or w >= targetWeight.
     *      Otherwise returns max(MIN_THROTTLE_BPS, 10000 * sqrt(w / targetWeight)).
     */
    function computeThrottleBps(uint256 w, uint256 targetWeight) internal pure returns (uint256) {
        if (w == 0) return 0;
        if (targetWeight == 0 || w >= targetWeight) return BPS_DIVISOR;

        uint256 scaledRatio = Math.mulDiv(w, 1e16, targetWeight);
        uint256 root = Math.sqrt(scaledRatio); // <= 1e8
        uint256 bps = (BPS_DIVISOR * root) / 1e8;
        return bps < MIN_THROTTLE_BPS ? MIN_THROTTLE_BPS : bps;
    }

    /**
     * @notice Computes effective weight applying the 2 * emaWeight Asymmetric Ramp Cap.
     */
    function computeEffectiveWeight(
        uint256 rawWeight,
        uint256 emaWeight,
        uint256 weightFloor,
        bool rampCapEnabled
    ) internal pure returns (uint256) {
        if (rawWeight == 0) return 0;
        if (!rampCapEnabled) return rawWeight;
        uint256 cap = emaWeight * 2;
        if (cap < weightFloor) cap = weightFloor;
        return rawWeight < cap ? rawWeight : cap;
    }

    /**
     * @notice Updates EMA on active rounds using asymmetric climb (1/12) vs drop (1/2) smoothing.
     */
    function updateActiveEma(
        uint256 localEma,
        uint256 effW,
        uint256 weightFloor,
        uint256 targetWeight
    ) internal pure returns (uint256 nextEma) {
        if (effW >= localEma) {
            nextEma = (localEma * (EMA_UP_DENOM - 1) + effW) / EMA_UP_DENOM;
            if (effW > localEma && nextEma == localEma && localEma < targetWeight) {
                nextEma = localEma + 1;
            }
        } else {
            nextEma = (localEma + effW) / EMA_DOWN_DENOM;
        }
        if (nextEma < weightFloor) nextEma = weightFloor;
        if (nextEma > targetWeight) nextEma = targetWeight;
    }

    /**
     * @notice Decays EMA during dormant (0-miner) rounds at exact active-drop parity (1/2).
     */
    function decayDormantEma(uint256 localEma, uint256 weightFloor) internal pure returns (uint256) {
        if (localEma <= weightFloor) return localEma;
        uint256 decayed = localEma / EMA_DOWN_DENOM;
        return decayed < weightFloor ? weightFloor : decayed;
    }
}
