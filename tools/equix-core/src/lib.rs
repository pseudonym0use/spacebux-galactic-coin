// Space Bucks ($BUCKS) - Equi-X Asymmetric Memory-Hard Solver & Verifier
// Compatible with Base L2 / EVM 0x09 BLAKE2F Precompile (EIP-152)

// --- Standard BLAKE2b Constants (RFC 7693 & EIP-152) ---
pub const BLAKE2B_IV: [u64; 8] = [
    0x6a09e667f3bcc908, 0xbb67ae8584caa73b,
    0x3c6ef372fe94f82b, 0xa54ff53a5f1d36f1,
    0x510e527fade682d1, 0x9b05688c2b3e6c1f,
    0x1f83d9abfb41bd6b, 0x5be0cd19137e2179,
];

pub const SIGMA: [[usize; 16]; 12] = [
    [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15],
    [14, 10, 4, 8, 9, 15, 13, 6, 1, 12, 0, 2, 11, 7, 5, 3],
    [11, 8, 12, 0, 5, 2, 15, 13, 10, 14, 3, 6, 7, 1, 9, 4],
    [7, 9, 3, 1, 13, 12, 11, 14, 2, 6, 5, 10, 4, 0, 15, 8],
    [9, 0, 5, 7, 2, 4, 10, 15, 14, 1, 11, 12, 6, 8, 3, 13],
    [2, 12, 6, 10, 0, 11, 8, 3, 4, 13, 7, 5, 15, 14, 1, 9],
    [12, 5, 1, 15, 14, 13, 4, 10, 0, 7, 6, 3, 9, 2, 8, 11],
    [13, 11, 7, 14, 12, 1, 3, 9, 5, 0, 15, 4, 8, 6, 2, 10],
    [6, 15, 14, 9, 11, 3, 0, 8, 12, 2, 13, 7, 1, 4, 10, 5],
    [10, 2, 8, 4, 7, 6, 1, 5, 15, 11, 9, 14, 3, 12, 13, 0],
    [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15],
    [14, 10, 4, 8, 9, 15, 13, 6, 1, 12, 0, 2, 11, 7, 5, 3],
];

#[inline(always)]
fn g(v: &mut [u64; 16], a: usize, b: usize, c: usize, d: usize, x: u64, y: u64) {
    v[a] = v[a].wrapping_add(v[b]).wrapping_add(x);
    v[d] = (v[d] ^ v[a]).rotate_right(32);
    v[c] = v[c].wrapping_add(v[d]);
    v[b] = (v[b] ^ v[c]).rotate_right(24);
    v[a] = v[a].wrapping_add(v[b]).wrapping_add(y);
    v[d] = (v[d] ^ v[a]).rotate_right(16);
    v[c] = v[c].wrapping_add(v[d]);
    v[b] = (v[b] ^ v[c]).rotate_right(63);
}

/// BLAKE2b F compression function matching EVM precompile 0x09
pub fn blake2b_f(rounds: u32, h: &mut [u64; 8], m: &[u64; 16], t: [u64; 2], f: bool) {
    let mut v = [0u64; 16];
    v[0..8].copy_from_slice(h);
    v[8..12].copy_from_slice(&BLAKE2B_IV[0..4]);
    v[12] = BLAKE2B_IV[4] ^ t[0];
    v[13] = BLAKE2B_IV[5] ^ t[1];
    v[14] = BLAKE2B_IV[6] ^ (if f { !0u64 } else { 0u64 });
    v[15] = BLAKE2B_IV[7];

    for r in 0..(rounds as usize) {
        let s = &SIGMA[r % 12];
        g(&mut v, 0, 4, 8, 12, m[s[0]], m[s[1]]);
        g(&mut v, 1, 5, 9, 13, m[s[2]], m[s[3]]);
        g(&mut v, 2, 6, 10, 14, m[s[4]], m[s[5]]);
        g(&mut v, 3, 7, 11, 15, m[s[6]], m[s[7]]);

        g(&mut v, 0, 5, 10, 15, m[s[8]], m[s[9]]);
        g(&mut v, 1, 6, 11, 12, m[s[10]], m[s[11]]);
        g(&mut v, 2, 7, 8, 13, m[s[12]], m[s[13]]);
        g(&mut v, 3, 4, 9, 14, m[s[14]], m[s[15]]);
    }

    for i in 0..8 {
        h[i] ^= v[i] ^ v[i + 8];
    }
}

// --- Keccak-256 Implementation ---
const KECCAK_ROUNDS: usize = 24;
const RC: [u64; 24] = [
    0x0000000000000001, 0x0000000000008082, 0x800000000000808a,
    0x8000000080008000, 0x000000000000808b, 0x0000000080000001,
    0x8000000080008081, 0x8000000000008009, 0x000000000000008a,
    0x0000000000000088, 0x0000000080008009, 0x000000008000000a,
    0x000000008000808b, 0x800000000000008b, 0x8000000000008089,
    0x8000000000008003, 0x8000000000008002, 0x8000000000000080,
    0x000000000000800a, 0x800000008000000a, 0x8000000080008081,
    0x8000000000008080, 0x0000000080000001, 0x8000000080008008,
];

const RHO: [u32; 24] = [
    1, 3, 6, 10, 15, 21, 28, 36, 45, 55, 2, 14,
    27, 41, 56, 8, 25, 43, 62, 18, 39, 61, 20, 44,
];

const PI: [usize; 24] = [
    10, 7, 11, 17, 18, 3, 5, 16, 8, 21, 24, 4,
    15, 23, 19, 13, 12, 2, 20, 14, 22, 9, 6, 1,
];

pub fn keccak_f1600(st: &mut [u64; 25]) {
    for round in 0..KECCAK_ROUNDS {
        let mut bc = [0u64; 5];
        for i in 0..5 {
            bc[i] = st[i] ^ st[i + 5] ^ st[i + 10] ^ st[i + 15] ^ st[i + 20];
        }
        for i in 0..5 {
            let t = bc[(i + 4) % 5] ^ bc[(i + 1) % 5].rotate_left(1);
            for j in (0..25).step_by(5) {
                st[j + i] ^= t;
            }
        }
        let mut t = st[1];
        for i in 0..24 {
            let j = PI[i];
            bc[0] = st[j];
            st[j] = t.rotate_left(RHO[i]);
            t = bc[0];
        }
        for j in (0..25).step_by(5) {
            for i in 0..5 {
                bc[i] = st[j + i];
            }
            for i in 0..5 {
                st[j + i] ^= (!bc[(i + 1) % 5]) & bc[(i + 2) % 5];
            }
        }
        st[0] ^= RC[round];
    }
}

pub fn keccak256(data: &[u8]) -> [u8; 32] {
    let mut st = [0u64; 25];
    let rate = 136; // 1088 bits / 8
    let mut offset = 0;
    while offset + rate <= data.len() {
        for i in 0..17 {
            let chunk = &data[offset + i * 8..offset + (i + 1) * 8];
            st[i] ^= u64::from_le_bytes(chunk.try_into().unwrap());
        }
        keccak_f1600(&mut st);
        offset += rate;
    }
    // Final block with padding 0x01 ... 0x80
    let mut pad = [0u8; 136];
    let rem = data.len() - offset;
    pad[..rem].copy_from_slice(&data[offset..]);
    pad[rem] = 0x01;
    pad[135] |= 0x80;
    for i in 0..17 {
        let chunk = &pad[i * 8..(i + 1) * 8];
        st[i] ^= u64::from_le_bytes(chunk.try_into().unwrap());
    }
    keccak_f1600(&mut st);

    let mut out = [0u8; 32];
    for i in 0..4 {
        out[i * 8..(i + 1) * 8].copy_from_slice(&st[i].to_le_bytes());
    }
    out
}

// --- Leaf Hash Generation ---
#[inline(always)]
pub fn compute_leaf_hash(seed: &[u8; 32], index: u16) -> u64 {
    let mut h = BLAKE2B_IV;
    let mut m = [0u64; 16];
    // Copy 32-byte seed into first 4 words
    for i in 0..4 {
        m[i] = u64::from_le_bytes(seed[i * 8..(i + 1) * 8].try_into().unwrap());
    }
    // Append 2-byte index as little-endian
    m[4] = index as u64;
    // 34 message bytes, 12 rounds, final block = true
    blake2b_f(12, &mut h, &m, [34, 0], true);
    // Lower 60 bits
    h[0] & 0x0fffffffffffffff
}

// --- Equi-X Parameters ---
pub const N_ITEMS: usize = 65536; // 2^16
pub const STAGE1_BITS: u32 = 15;
pub const STAGE2_BITS: u32 = 15;
pub const STAGE3_BITS: u32 = 30;
pub const TOTAL_BITS: u32 = 60;

#[derive(Clone, Copy)]
struct Stage1Pair {
    i0: u16,
    i1: u16,
    val: u64, // remaining 45 bits
}

#[derive(Clone, Copy)]
struct Stage2Pair {
    i: [u16; 4],
    val: u64, // remaining 30 bits
}

/// Solves the Equi-X Wagner collision puzzle
pub fn equix_solve_core(challenge: &[u8; 32], nonce: u64, out_sol: &mut [u16; 8]) -> bool {
    // Step 0: Derive Wagner seed S = keccak256(challenge, nonce)
    let mut seed_input = [0u8; 40];
    seed_input[..32].copy_from_slice(challenge);
    seed_input[32..].copy_from_slice(&nonce.to_be_bytes());
    let seed = keccak256(&seed_input);

    // Step 1: Compute all 65,536 leaves
    let mut leaves = vec![0u64; N_ITEMS];
    for i in 0..N_ITEMS {
        leaves[i] = compute_leaf_hash(&seed, i as u16);
    }

    // Bucket leaves by lowest 15 bits
    const BUCKETS1: usize = 1 << STAGE1_BITS; // 32,768
    let mut head1 = vec![u16::MAX; BUCKETS1];
    let mut next1 = vec![u16::MAX; N_ITEMS];

    for i in 0..N_ITEMS {
        let b = (leaves[i] & ((1 << STAGE1_BITS) - 1)) as usize;
        next1[i] = head1[b];
        head1[b] = i as u16;
    }

    // Collect Stage 1 colliding pairs
    let mut stage1_pairs: Vec<Stage1Pair> = Vec::with_capacity(32768);
    for b in 0..BUCKETS1 {
        let mut curr = head1[b];
        while curr != u16::MAX {
            let mut second = next1[curr as usize];
            while second != u16::MAX {
                let (i0, i1) = if curr < second { (curr, second) } else { (second, curr) };
                let val = (leaves[i0 as usize] ^ leaves[i1 as usize]) >> STAGE1_BITS;
                stage1_pairs.push(Stage1Pair { i0, i1, val });
                second = next1[second as usize];
            }
            curr = next1[curr as usize];
        }
    }

    // Step 2: Bucket Stage 1 pairs by next 15 bits
    const BUCKETS2: usize = 1 << STAGE2_BITS; // 32,768
    let mut head2 = vec![u32::MAX; BUCKETS2];
    let mut next2 = vec![u32::MAX; stage1_pairs.len()];

    for (idx, p) in stage1_pairs.iter().enumerate() {
        let b = (p.val & ((1 << STAGE2_BITS) - 1)) as usize;
        next2[idx] = head2[b];
        head2[b] = idx as u32;
    }

    let mut stage2_pairs: Vec<Stage2Pair> = Vec::with_capacity(32768);
    for b in 0..BUCKETS2 {
        let mut curr = head2[b];
        while curr != u32::MAX {
            let p1 = &stage1_pairs[curr as usize];
            let mut second = next2[curr as usize];
            while second != u32::MAX {
                let p2 = &stage1_pairs[second as usize];
                // Check disjoint indices and canonical subtree ordering
                if p1.i0 < p2.i0 && p1.i0 != p2.i1 && p1.i1 != p2.i0 && p1.i1 != p2.i1 {
                    let val = (p1.val ^ p2.val) >> STAGE2_BITS;
                    stage2_pairs.push(Stage2Pair {
                        i: [p1.i0, p1.i1, p2.i0, p2.i1],
                        val,
                    });
                } else if p2.i0 < p1.i0 && p2.i0 != p1.i1 && p2.i1 != p1.i0 && p2.i1 != p1.i1 {
                    let val = (p1.val ^ p2.val) >> STAGE2_BITS;
                    stage2_pairs.push(Stage2Pair {
                        i: [p2.i0, p2.i1, p1.i0, p1.i1],
                        val,
                    });
                }
                second = next2[second as usize];
            }
            curr = next2[curr as usize];
        }
    }

    // Step 3: Match Stage 2 pairs on remaining 30 bits
    // Use a hash table for the 30-bit remainder
    const BUCKETS3: usize = 1 << 16; // 65,536 buckets
    let mut head3 = vec![u32::MAX; BUCKETS3];
    let mut next3 = vec![u32::MAX; stage2_pairs.len()];

    for (idx, p) in stage2_pairs.iter().enumerate() {
        let b = (p.val & 0xffff) as usize;
        next3[idx] = head3[b];
        head3[b] = idx as u32;
    }

    for b in 0..BUCKETS3 {
        let mut curr = head3[b];
        while curr != u32::MAX {
            let q1 = &stage2_pairs[curr as usize];
            let mut second = next3[curr as usize];
            while second != u32::MAX {
                let q2 = &stage2_pairs[second as usize];
                // Check full 30-bit cancellation
                if q1.val == q2.val {
                    // Check canonical ordering: left subtree < right subtree
                    let (left, right) = if q1.i[0] < q2.i[0] { (q1, q2) } else { (q2, q1) };
                    // Verify all 8 indices are distinct
                    let mut distinct = true;
                    for &x in left.i.iter() {
                        for &y in right.i.iter() {
                            if x == y {
                                distinct = false;
                                break;
                            }
                        }
                        if !distinct { break; }
                    }

                    if distinct {
                        out_sol[0] = left.i[0];
                        out_sol[1] = left.i[1];
                        out_sol[2] = left.i[2];
                        out_sol[3] = left.i[3];
                        out_sol[4] = right.i[0];
                        out_sol[5] = right.i[1];
                        out_sol[6] = right.i[2];
                        out_sol[7] = right.i[3];
                        return true;
                    }
                }
                second = next3[second as usize];
            }
            curr = next3[curr as usize];
        }
    }

    false
}

/// Verifies an Equi-X solution and computes the final PoW digest
pub fn equix_verify_core(
    challenge: &[u8; 32],
    nonce: u64,
    solution: &[u16; 8],
    out_digest: &mut [u8; 32],
) -> bool {
    // 1. Check canonical Wagner ordering
    if !(solution[0] < solution[1]
        && solution[2] < solution[3]
        && solution[4] < solution[5]
        && solution[6] < solution[7])
    {
        return false;
    }
    if !(solution[0] < solution[2] && solution[4] < solution[6]) {
        return false;
    }
    if !(solution[0] < solution[4]) {
        return false;
    }

    // 2. Check all 8 indices are strictly distinct
    for i in 0..8 {
        for j in (i + 1)..8 {
            if solution[i] == solution[j] {
                return false;
            }
        }
    }

    // 3. Recompute Wagner seed S = keccak256(challenge, nonce)
    let mut seed_input = [0u8; 40];
    seed_input[..32].copy_from_slice(challenge);
    seed_input[32..].copy_from_slice(&nonce.to_be_bytes());
    let seed = keccak256(&seed_input);

    // 4. Compute 8 leaf hashes using BLAKE2F
    let mut x = [0u64; 8];
    for i in 0..8 {
        x[i] = compute_leaf_hash(&seed, solution[i]);
    }

    // 5. Verify Stage 1 collisions (lowest 15 bits)
    let mask15 = (1u64 << STAGE1_BITS) - 1;
    if ((x[0] ^ x[1]) & mask15) != 0
        || ((x[2] ^ x[3]) & mask15) != 0
        || ((x[4] ^ x[5]) & mask15) != 0
        || ((x[6] ^ x[7]) & mask15) != 0
    {
        return false;
    }

    // 6. Verify Stage 2 collisions (lowest 30 bits)
    let mask30 = (1u64 << (STAGE1_BITS + STAGE2_BITS)) - 1;
    if ((x[0] ^ x[1] ^ x[2] ^ x[3]) & mask30) != 0
        || ((x[4] ^ x[5] ^ x[6] ^ x[7]) & mask30) != 0
    {
        return false;
    }

    // 7. Verify Root collision (lowest 60 bits XOR sum == 0)
    let mask60 = (1u64 << TOTAL_BITS) - 1;
    if ((x[0] ^ x[1] ^ x[2] ^ x[3] ^ x[4] ^ x[5] ^ x[6] ^ x[7]) & mask60) != 0 {
        return false;
    }

    // 8. Compute final PoW digest = keccak256(challenge, nonce, solution)
    let mut final_input = [0u8; 32 + 8 + 16];
    final_input[..32].copy_from_slice(challenge);
    final_input[32..40].copy_from_slice(&nonce.to_be_bytes());
    for i in 0..8 {
        final_input[40 + i * 2..40 + (i + 1) * 2].copy_from_slice(&solution[i].to_le_bytes());
    }
    *out_digest = keccak256(&final_input);
    true
}

// --- WebAssembly C-ABI Exports ---

#[no_mangle]
pub extern "C" fn equix_solve(
    challenge_ptr: *const u8,
    nonce_low: u64,
    out_solution_ptr: *mut u8,
) -> i32 {
    let challenge: &[u8; 32] = unsafe { &*(challenge_ptr as *const [u8; 32]) };
    let mut solution = [0u16; 8];

    if equix_solve_core(challenge, nonce_low, &mut solution) {
        unsafe {
            for i in 0..8 {
                let bytes = solution[i].to_le_bytes();
                *out_solution_ptr.add(i * 2) = bytes[0];
                *out_solution_ptr.add(i * 2 + 1) = bytes[1];
            }
        }
        1
    } else {
        0
    }
}

#[no_mangle]
pub extern "C" fn equix_verify(
    challenge_ptr: *const u8,
    nonce_low: u64,
    solution_ptr: *const u8,
    out_digest_ptr: *mut u8,
) -> i32 {
    let challenge: &[u8; 32] = unsafe { &*(challenge_ptr as *const [u8; 32]) };
    let mut solution = [0u16; 8];
    unsafe {
        for i in 0..8 {
            let b0 = *solution_ptr.add(i * 2);
            let b1 = *solution_ptr.add(i * 2 + 1);
            solution[i] = u16::from_le_bytes([b0, b1]);
        }
    }
    let mut digest = [0u8; 32];
    if equix_verify_core(challenge, nonce_low, &solution, &mut digest) {
        unsafe {
            let out_slice = core::slice::from_raw_parts_mut(out_digest_ptr, 32);
            out_slice.copy_from_slice(&digest);
        }
        1
    } else {
        0
    }
}

#[no_mangle]
pub extern "C" fn equix_alloc(size: usize) -> *mut u8 {
    let mut buf = Vec::with_capacity(size);
    let ptr = buf.as_mut_ptr();
    core::mem::forget(buf);
    ptr
}

#[no_mangle]
pub extern "C" fn equix_free(ptr: *mut u8, size: usize) {
    unsafe {
        let _ = Vec::from_raw_parts(ptr, 0, size);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_solve_and_verify() {
        let challenge = [0x5au8; 32];
        let mut solution = [0u16; 8];
        let mut found = false;
        let mut nonce = 0u64;

        for n in 0..100 {
            if equix_solve_core(&challenge, n, &mut solution) {
                found = true;
                nonce = n;
                break;
            }
        }

        assert!(found, "Should find a solution within 100 nonces");
        let mut digest = [0u8; 32];
        let valid = equix_verify_core(&challenge, nonce, &solution, &mut digest);
        assert!(valid, "Equi-X verify should validate authentic solution");
    }
}

