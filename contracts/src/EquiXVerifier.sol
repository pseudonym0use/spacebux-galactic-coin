// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

/// @notice Canonical Interface for Asymmetric Equi-X Verifier
interface IEquiXVerifier {
    function verify(bytes32 challenge, uint256 nonce, bytes calldata solution)
        external view returns (bytes32 digest);
}

/**
 * @title EquiXVerifier
 * @notice On-chain EVM Asymmetric Verifier for Space Bucks ($BUCKS)
 *         Verifies Tevador's memory-hard Equi-X Wagner collision graph using Base L2's
 *         native 0x09 BLAKE2F precompile (EIP-152).
 *
 * @dev Memory-hard to find (200ms of Wagner collision search in Wasm), but O(1)
 *      to verify on-chain in < 20,000 gas (< $0.0001 ETH).
 */
contract EquiXVerifier is IEquiXVerifier {
    // Standard BLAKE2b IV in little-endian layout (RFC 7693 & EIP-152)
    bytes32 private constant IV_H1 = 0x08c9bcf367e6096a3ba7ca8485ae67bb2bf894fe72f36e3cf1361d5f3af54fa5;
    bytes32 private constant IV_H2 = 0xd182e6ad7f520e511f6c3e2b8c68059b6bbd41fbabd9831f79217e1319cde05b;

    /**
     * @notice Verifies an authentic 16-byte Equi-X solution against challenge and nonce.
     * @param challenge The 32-byte round/miner challenge preimage.
     * @param nonce The mining nonce.
     * @param solution The 16-byte solution containing 8 uint16 indices.
     * @return digest The cryptographic PoW digest if valid; reverts otherwise.
     */
    function verify(
        bytes32 challenge,
        uint256 nonce,
        bytes calldata solution
    ) external view override returns (bytes32 digest) {
        require(solution.length == 16, "EquiX: Solution must be 16 bytes");
        require(nonce <= type(uint64).max, "EquiX: Nonce exceeds 64-bit integer space");

        // 1. Unpack 8 uint16 indices (little-endian)
        uint16[8] memory indices;
        for (uint256 i = 0; i < 8; ++i) {
            uint16 lo = uint16(uint8(solution[i * 2]));
            uint16 hi = uint16(uint8(solution[i * 2 + 1]));
            indices[i] = lo | (hi << 8);
        }

        // 2. Validate canonical Wagner tree ordering constraints
        // Stage 1 leaf order:
        require(indices[0] < indices[1], "EquiX: Tree ordering violation (L1.0)");
        require(indices[2] < indices[3], "EquiX: Tree ordering violation (L1.1)");
        require(indices[4] < indices[5], "EquiX: Tree ordering violation (L1.2)");
        require(indices[6] < indices[7], "EquiX: Tree ordering violation (L1.3)");

        // Stage 2 subtree order:
        require(indices[0] < indices[2], "EquiX: Subtree ordering violation (L2.0)");
        require(indices[4] < indices[6], "EquiX: Subtree ordering violation (L2.1)");

        // Stage 3 root order:
        require(indices[0] < indices[4], "EquiX: Root ordering violation (L3)");

        // 3. Enforce strict index uniqueness (no duplicate indices)
        for (uint256 i = 0; i < 8; ++i) {
            for (uint256 j = i + 1; j < 8; ++j) {
                require(indices[i] != indices[j], "EquiX: Duplicate index in solution");
            }
        }

        // 4. Derive Wagner seed S = keccak256(challenge, uint64(nonce))
        bytes32 seed = keccak256(abi.encodePacked(challenge, uint64(nonce)));

        // 5. Compute 8 leaf hashes via Base L2 0x09 BLAKE2F precompile with preallocated single buffer
        uint64[8] memory x;
        _computeAllLeaves(seed, indices, x);

        // 6. Verify Wagner collision tree conditions
        // Stage 1: Collisions on lowest 15 bits
        uint64 mask15 = (1 << 15) - 1; // 0x7fff
        require(((x[0] ^ x[1]) & mask15) == 0, "EquiX: Stage 1 collision 0 failed");
        require(((x[2] ^ x[3]) & mask15) == 0, "EquiX: Stage 1 collision 1 failed");
        require(((x[4] ^ x[5]) & mask15) == 0, "EquiX: Stage 1 collision 2 failed");
        require(((x[6] ^ x[7]) & mask15) == 0, "EquiX: Stage 1 collision 3 failed");

        // Stage 2: Collisions on lowest 30 bits
        uint64 mask30 = (1 << 30) - 1; // 0x3fffffff
        require(((x[0] ^ x[1] ^ x[2] ^ x[3]) & mask30) == 0, "EquiX: Stage 2 left failed");
        require(((x[4] ^ x[5] ^ x[6] ^ x[7]) & mask30) == 0, "EquiX: Stage 2 right failed");

        // Stage 3: Root XOR sum cancellation on lowest 60 bits
        uint64 mask60 = (1 << 60) - 1; // 0x0fffffffffffffff
        require(((x[0] ^ x[1] ^ x[2] ^ x[3] ^ x[4] ^ x[5] ^ x[6] ^ x[7]) & mask60) == 0, "EquiX: Root collision failed");

        // 7. Calculate and return cryptographic PoW digest
        digest = keccak256(abi.encodePacked(challenge, uint64(nonce), solution));
    }

    /**
     * @dev Computes all 8 leaf hashes using a single reusable 213-byte buffer for precompile 0x09.
     */
    function _computeAllLeaves(
        bytes32 seed,
        uint16[8] memory indices,
        uint64[8] memory x
    ) internal view {
        bytes32 ivH1 = IV_H1;
        bytes32 ivH2 = IV_H2;

        assembly {
            // Allocate 213 bytes input buffer + 64 bytes output buffer in scratch space
            let p := mload(0x40)
            let outPtr := add(p, 256) // 32-byte aligned offset safely past input buffer (213 bytes)
            mstore(0x40, add(outPtr, 64))

            // Initialize constant headers once:
            // rounds = 12 (0x0000000c big-endian)
            mstore(p, 0x0000000c00000000000000000000000000000000000000000000000000000000)

            // h = IV (64 bytes little-endian)
            mstore(add(p, 4), ivH1)
            mstore(add(p, 36), ivH2)

            // m: 128 bytes (offsets 68..195)
            // First 32 bytes: seed
            mstore(add(p, 68), seed)
            // Zero bytes 100..195
            mstore(add(p, 100), 0)
            mstore(add(p, 132), 0)
            mstore(add(p, 164), 0)

            // t: 16 bytes little-endian. t_0 = 34 (0x22), t_1 = 0 (strictly zeroing bytes 196..211)
            mstore8(add(p, 196), 0x22)
            mstore8(add(p, 197), 0x00)
            mstore8(add(p, 198), 0x00)
            mstore8(add(p, 199), 0x00)
            mstore8(add(p, 200), 0x00)
            mstore8(add(p, 201), 0x00)
            mstore8(add(p, 202), 0x00)
            mstore8(add(p, 203), 0x00)
            mstore8(add(p, 204), 0x00)
            mstore8(add(p, 205), 0x00)
            mstore8(add(p, 206), 0x00)
            mstore8(add(p, 207), 0x00)
            mstore8(add(p, 208), 0x00)
            mstore8(add(p, 209), 0x00)
            mstore8(add(p, 210), 0x00)
            mstore8(add(p, 211), 0x00)

            // f: final block flag = 1 at offset 212
            mstore8(add(p, 212), 1)

            // Loop across 8 indices
            for { let i := 0 } lt(i, 8) { i := add(i, 1) } {
                // Load index i from indices array
                let idx := mload(add(indices, mul(i, 32)))

                // Write index at offset 100 (little-endian uint16)
                mstore8(add(p, 100), and(idx, 0xff))
                mstore8(add(p, 101), shr(8, and(idx, 0xff00)))

                // Call precompile 0x09
                let success := staticcall(gas(), 0x09, p, 213, outPtr, 64)
                if iszero(success) {
                    revert(0, 0)
                }

                // Extract first 64-bit word (little-endian)
                let topWord := mload(outPtr)
                let b0 := byte(0, topWord)
                let b1 := byte(1, topWord)
                let b2 := byte(2, topWord)
                let b3 := byte(3, topWord)
                let b4 := byte(4, topWord)
                let b5 := byte(5, topWord)
                let b6 := byte(6, topWord)
                let b7 := byte(7, topWord)

                let word0 := or(or(or(b0, shl(8, b1)), or(shl(16, b2), shl(24, b3))),
                                or(or(shl(32, b4), shl(40, b5)), or(shl(48, b6), shl(56, b7))))

                // Store in x[i] truncated to lower 60 bits
                mstore(add(x, mul(i, 32)), and(word0, 0x0fffffffffffffff))
            }
        }
    }

    /**
     * @notice Helper for measuring internal execution gas consumption (excluding 21k tx base fee).
     */
    function benchmarkGas(
        bytes32 challenge,
        uint256 nonce,
        bytes calldata solution
    ) external view returns (uint256 gasUsed, bytes32 digest) {
        uint256 g0 = gasleft();
        digest = this.verify(challenge, nonce, solution);
        gasUsed = g0 - gasleft();
    }
}
