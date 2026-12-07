use alloy_primitives::{keccak256, Address, B256, U256};
use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct VerifyShareResult {
    pub valid: bool,
    pub below_difficulty: bool,
    pub digest_hex: Option<String>,
    pub digest_b256: Option<B256>,
    pub error: Option<String>,
}

/// Computes canonical challenge matching SpaceBucksToken.sol / server.js:
/// keccak256(abi.encode(uint256 chainId, address tokenAddress, uint256 round, bytes32 seed, address vaultAddress))
pub fn compute_challenge(
    chain_id: u64,
    token_address: Address,
    round: u64,
    seed: B256,
    vault_address: Address,
) -> B256 {
    let mut buf = [0u8; 160];
    // Word 0: chainId (uint256 BE)
    buf[24..32].copy_from_slice(&chain_id.to_be_bytes());
    // Word 1: tokenAddress (address right-aligned in 32 bytes)
    buf[44..64].copy_from_slice(token_address.as_slice());
    // Word 2: round (uint256 BE)
    buf[88..96].copy_from_slice(&round.to_be_bytes());
    // Word 3: seed (bytes32)
    buf[96..128].copy_from_slice(seed.as_slice());
    // Word 4: vaultAddress (address right-aligned in 32 bytes)
    buf[140..160].copy_from_slice(vault_address.as_slice());
    keccak256(buf)
}

/// Parses a 0x-prefixed or raw hex string into fixed byte array.
pub fn parse_hex_exact<const N: usize>(input: &str) -> Result<[u8; N], String> {
    let clean = input.strip_prefix("0x").or_else(|| input.strip_prefix("0X")).unwrap_or(input);
    let bytes = hex::decode(clean).map_err(|_| "Invalid hex encoding".to_string())?;
    if bytes.len() != N {
        return Err(format!("Invalid byte length: expected {}, got {}", N, bytes.len()));
    }
    let mut out = [0u8; N];
    out.copy_from_slice(&bytes);
    Ok(out)
}

/// Verifies an Equi-X share using the shared native equix_core library.
pub fn verify_share(
    challenge: B256,
    nonce: u64,
    solution_hex: &str,
    max_share_digest: Option<U256>,
) -> VerifyShareResult {
    let clean = solution_hex
        .strip_prefix("0x")
        .or_else(|| solution_hex.strip_prefix("0X"))
        .unwrap_or(solution_hex);

    let sol_bytes = match hex::decode(clean) {
        Ok(b) if b.len() == 16 => b,
        _ => {
            return VerifyShareResult {
                valid: false,
                below_difficulty: false,
                digest_hex: None,
                digest_b256: None,
                error: Some("Invalid solution length (must be 16 bytes)".to_string()),
            };
        }
    };

    let mut digest = [0u8; 32];
    let res = equix_core::equix_verify(
        challenge.as_ptr(),
        nonce,
        sol_bytes.as_ptr(),
        digest.as_mut_ptr(),
    );

    if res != 1 {
        return VerifyShareResult {
            valid: false,
            below_difficulty: false,
            digest_hex: None,
            digest_b256: None,
            error: Some("Equi-X collision verification failed".to_string()),
        };
    }

    let digest_b256 = B256::from(digest);
    let digest_u256 = U256::from_be_bytes(digest);
    let digest_hex = format!("0x{}", hex::encode(digest));

    if let Some(ceiling) = max_share_digest {
        if digest_u256 > ceiling {
            return VerifyShareResult {
                valid: false,
                below_difficulty: true,
                digest_hex: Some(digest_hex),
                digest_b256: Some(digest_b256),
                error: Some("Share digest exceeds pool difficulty target".to_string()),
            };
        }
    }

    VerifyShareResult {
        valid: true,
        below_difficulty: false,
        digest_hex: Some(digest_hex),
        digest_b256: Some(digest_b256),
        error: None,
    }
}

/// Counts leading zero bits in a 32-byte digest matching server.js countLeadingZeroBits().
pub fn count_leading_zero_bits(digest: B256) -> u32 {
    let mut bits = 0u32;
    for &byte in digest.as_slice() {
        if byte == 0 {
            bits += 8;
        } else {
            bits += byte.leading_zeros();
            break;
        }
    }
    bits
}

/// Computes Pool PPLNS Share Bonus Multiplier matching server.js computeRoastShareBonus().
pub fn compute_roast_share_bonus(zero_bits: u32, solo_floor_bits: u32) -> (u64, &'static str) {
    let floor = if solo_floor_bits > 0 { solo_floor_bits } else { 12 };
    if zero_bits >= floor + 5 {
        (32, "ULTRA_SUPER_ROAST")
    } else if zero_bits >= floor + 3 {
        (8, "SUPER_ROAST")
    } else {
        (1, "STANDARD")
    }
}

/// Computes EIP-712 Domain Separator matching OpenZeppelin EIP712("XBUXPoolVault", "1").
pub fn eip712_domain_separator(chain_id: u64, verifying_contract: Address) -> B256 {
    let domain_typehash = keccak256(
        b"EIP712Domain(string name,string version,uint256 chainId,address verifyingContract)",
    );
    let name_hash = keccak256(b"XBUXPoolVault");
    let version_hash = keccak256(b"1");

    let mut buf = [0u8; 160];
    buf[0..32].copy_from_slice(domain_typehash.as_slice());
    buf[32..64].copy_from_slice(name_hash.as_slice());
    buf[64..96].copy_from_slice(version_hash.as_slice());
    buf[120..128].copy_from_slice(&chain_id.to_be_bytes());
    buf[140..160].copy_from_slice(verifying_contract.as_slice());
    keccak256(buf)
}

/// Computes EIP-712 ClaimPermit struct hash matching XBUXPoolVaultV2.sol CLAIM_PERMIT_TYPEHASH.
pub fn claim_permit_struct_hash(
    miner: Address,
    relayer: Address,
    round_id: U256,
    gross_reward: U256,
    relayer_fee_xbux: U256,
    deadline: U256,
    nonce: U256,
) -> B256 {
    let typehash = keccak256(
        b"ClaimPermit(address miner,address relayer,uint256 roundId,uint256 grossReward,uint256 relayerFeeXbux,uint256 deadline,uint256 nonce)",
    );
    encode_permit_struct_hash(
        typehash,
        miner,
        relayer,
        round_id,
        gross_reward,
        relayer_fee_xbux,
        deadline,
        nonce,
    )
}

/// Computes EIP-712 FinderClaimPermit struct hash matching XBUXPoolVaultV2.sol FINDER_CLAIM_PERMIT_TYPEHASH.
pub fn finder_claim_permit_struct_hash(
    finder: Address,
    relayer: Address,
    round_id: U256,
    gross_reward: U256,
    relayer_fee_xbux: U256,
    deadline: U256,
    nonce: U256,
) -> B256 {
    let typehash = keccak256(
        b"FinderClaimPermit(address finder,address relayer,uint256 roundId,uint256 grossReward,uint256 relayerFeeXbux,uint256 deadline,uint256 nonce)",
    );
    encode_permit_struct_hash(
        typehash,
        finder,
        relayer,
        round_id,
        gross_reward,
        relayer_fee_xbux,
        deadline,
        nonce,
    )
}

#[allow(clippy::too_many_arguments)]
fn encode_permit_struct_hash(
    typehash: B256,
    primary_addr: Address,
    relayer: Address,
    round_id: U256,
    gross_reward: U256,
    relayer_fee_xbux: U256,
    deadline: U256,
    nonce: U256,
) -> B256 {
    let mut buf = [0u8; 256];
    buf[0..32].copy_from_slice(typehash.as_slice());
    buf[44..64].copy_from_slice(primary_addr.as_slice());
    buf[76..96].copy_from_slice(relayer.as_slice());
    buf[96..128].copy_from_slice(&round_id.to_be_bytes::<32>());
    buf[128..160].copy_from_slice(&gross_reward.to_be_bytes::<32>());
    buf[160..192].copy_from_slice(&relayer_fee_xbux.to_be_bytes::<32>());
    buf[192..224].copy_from_slice(&deadline.to_be_bytes::<32>());
    buf[224..256].copy_from_slice(&nonce.to_be_bytes::<32>());
    keccak256(buf)
}

/// Computes OpenZeppelin _hashTypedDataV4(structHash) = keccak256("\x19\x01" || domainSep || structHash).
pub fn eip712_signing_digest(domain_separator: B256, struct_hash: B256) -> B256 {
    let mut buf = [0u8; 66];
    buf[0] = 0x19;
    buf[1] = 0x01;
    buf[2..34].copy_from_slice(domain_separator.as_slice());
    buf[34..66].copy_from_slice(struct_hash.as_slice());
    keccak256(buf)
}
