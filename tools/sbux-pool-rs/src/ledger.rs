use std::cmp::Reverse;
use std::collections::{HashMap, HashSet};

use alloy_primitives::{Address, B256, U256, U512};
use serde::{Deserialize, Serialize};

use crate::merkle::{MerkleElement, MerkleTree};

/// Canonical Mainnet 44-bit Motherlode Target (type(uint256).max >> 44)
pub fn motherlode_target() -> U256 {
    U256::MAX >> 44
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Top8Entry {
    pub nonce: u64,
    pub solution: String,
    pub digest_hex: String,
    #[serde(skip)]
    pub digest_u256: U256,
    pub miner: String,
    #[serde(skip)]
    pub miner_addr: Address,
}

#[allow(dead_code)]
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ShareRecord {
    pub round: u64,
    pub miner: Address,
    pub miner_checksum: String,
    pub nonce: u64,
    pub solution: String,
    pub digest_hex: String,
    pub digest_u256: U256,
    pub difficulty: u64,
    pub timestamp: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AllocationRow {
    pub miner: String,
    pub shares: u64,
    pub amount_wei: String,
}

#[derive(Debug, Clone)]
pub struct PplnsSettlementResult {
    pub round: u64,
    pub total_shares: u64,
    pub pool_distributable: U256,
    pub finder_bounty: U256,
    pub motherlode_finder: Address,
    pub allocations: Vec<AllocationRow>,
    pub merkle_tree: MerkleTree,
    pub root: B256,
}

#[allow(dead_code)]
#[derive(Debug, Clone)]
pub struct RecordShareOutcome {
    pub accepted: bool,
    pub is_duplicate: bool,
    pub is_top8: bool,
    pub is_motherlode: bool,
    pub current_rank: usize,
    pub error: Option<String>,
}

#[derive(Debug, Default)]
pub struct RoundData {
    pub seen_nonces: HashSet<u64>,
    pub seen_digests: HashSet<U256>,
    pub shares_by_miner: HashMap<Address, u64>,
    pub top8: Vec<Top8Entry>,
    pub motherlode_winner: Option<Top8Entry>,
    pub settled_tree: Option<MerkleTree>,
    pub settled_amounts: HashMap<Address, U256>,
}

#[derive(Debug, Default)]
pub struct PoolLedger {
    pub next_worker_id: u32,
    pub miner_to_worker_id: HashMap<Address, u32>,
    pub worker_id_to_miner: HashMap<u32, Address>,
    pub rounds: HashMap<u64, RoundData>,
}

impl PoolLedger {
    pub fn new() -> Self {
        Self {
            next_worker_id: 1,
            miner_to_worker_id: HashMap::new(),
            worker_id_to_miner: HashMap::new(),
            rounds: HashMap::new(),
        }
    }

    pub fn get_or_create_worker_id(&mut self, addr: Address) -> u32 {
        if let Some(&id) = self.miner_to_worker_id.get(&addr) {
            return id;
        }
        let id = self.next_worker_id;
        self.next_worker_id += 1;
        self.miner_to_worker_id.insert(addr, id);
        self.worker_id_to_miner.insert(id, addr);
        id
    }

    pub fn force_set_worker_id(&mut self, addr: Address, worker_id: u32) {
        self.miner_to_worker_id.insert(addr, worker_id);
        self.worker_id_to_miner.insert(worker_id, addr);
        if worker_id >= self.next_worker_id {
            self.next_worker_id = worker_id + 1;
        }
    }

    pub fn record_share(
        &mut self,
        round: u64,
        miner: Address,
        nonce: u64,
        solution: String,
        digest_b256: B256,
        difficulty: u64,
    ) -> RecordShareOutcome {
        let digest_u256 = U256::from_be_bytes(digest_b256.0);
        let norm_digest_hex = format!("0x{}", hex::encode(digest_b256.as_slice()));
        let norm_difficulty = difficulty.max(1);
        let miner_checksum = miner.to_checksum(None);

        let rd = self.rounds.entry(round).or_default();

        if rd.seen_nonces.contains(&nonce) || rd.seen_digests.contains(&digest_u256) {
            return RecordShareOutcome {
                accepted: false,
                is_duplicate: true,
                is_top8: false,
                is_motherlode: false,
                current_rank: 0,
                error: Some("Duplicate share: nonce or digest already submitted for this round".to_string()),
            };
        }

        rd.seen_nonces.insert(nonce);
        rd.seen_digests.insert(digest_u256);
        *rd.shares_by_miner.entry(miner).or_insert(0) += norm_difficulty;

        let entry = Top8Entry {
            nonce,
            solution,
            digest_hex: norm_digest_hex,
            digest_u256,
            miner: miner_checksum,
            miner_addr: miner,
        };

        rd.top8.push(entry.clone());
        rd.top8.sort_by_key(|e| e.digest_u256);
        if rd.top8.len() > 8 {
            rd.top8.pop();
        }

        let ml_target = motherlode_target();
        let is_motherlode = digest_u256 <= ml_target;
        if is_motherlode {
            let replace = match &rd.motherlode_winner {
                None => true,
                Some(existing) => entry.digest_u256 < existing.digest_u256,
            };
            if replace {
                rd.motherlode_winner = Some(entry.clone());
            }
        }

        let rank_opt = rd.top8.iter().position(|item| item.nonce == nonce);
        RecordShareOutcome {
            accepted: true,
            is_duplicate: false,
            is_top8: rank_opt.is_some(),
            is_motherlode,
            current_rank: rank_opt.map(|i| i + 1).unwrap_or(0),
            error: None,
        }
    }

    pub fn get_top8(&self, round: u64) -> Vec<Top8Entry> {
        self.rounds
            .get(&round)
            .map(|r| r.top8.iter().take(8).cloned().collect())
            .unwrap_or_default()
    }

    pub fn get_total_round_shares(&self, round: u64) -> u64 {
        self.rounds
            .get(&round)
            .map(|r| r.shares_by_miner.values().copied().sum())
            .unwrap_or(0)
    }

    pub fn get_motherlode_winner(&self, round: u64) -> Option<Top8Entry> {
        self.rounds
            .get(&round)
            .and_then(|r| r.motherlode_winner.clone())
    }

    pub fn get_motherlode_winners(&self, round: u64) -> Vec<Top8Entry> {
        let ml_target = motherlode_target();
        self.get_top8(round)
            .into_iter()
            .filter(|e| e.digest_u256 <= ml_target)
            .collect()
    }

    /// Computes exact byte-for-byte PPLNS distribution matching ledger.js computePPLNSAllocation().
    pub fn compute_pplns_allocation(
        &mut self,
        round: u64,
        gross_routine_reward_wei: U256,
        finder_bounty_bps: u64,
        motherlode_pot_wei: U256,
    ) -> PplnsSettlementResult {
        let share_rows_raw: Vec<(Address, String, u64)> = {
            let Some(rd) = self.rounds.get(&round) else {
                return PplnsSettlementResult {
                    round,
                    total_shares: 0,
                    pool_distributable: U256::ZERO,
                    finder_bounty: U256::ZERO,
                    motherlode_finder: Address::ZERO,
                    allocations: Vec::new(),
                    merkle_tree: MerkleTree::new(Vec::new()),
                    root: B256::ZERO,
                };
            };
            let mut rows: Vec<(Address, String, u64)> = rd
                .shares_by_miner
                .iter()
                .map(|(&addr, &count)| (addr, addr.to_checksum(None), count))
                .collect();
            // Exact SQLite match: ORDER BY share_count DESC, miner ASC (case-sensitive EIP-55 ASCII)
            rows.sort_by(|a, b| (Reverse(a.2), &a.1).cmp(&(Reverse(b.2), &b.1)));
            rows
        };

        if share_rows_raw.is_empty() {
            return PplnsSettlementResult {
                round,
                total_shares: 0,
                pool_distributable: U256::ZERO,
                finder_bounty: U256::ZERO,
                motherlode_finder: Address::ZERO,
                allocations: Vec::new(),
                merkle_tree: MerkleTree::new(Vec::new()),
                root: B256::ZERO,
            };
        }

        let total_shares: u64 = share_rows_raw.iter().map(|r| r.2).sum();
        let ml_winner = self.get_motherlode_winner(round);
        let ml_winners = self.get_motherlode_winners(round);
        let golden_count: u64 = if !ml_winners.is_empty() {
            ml_winners.len() as u64
        } else if ml_winner.is_some() {
            1
        } else {
            0
        };

        let mut pool_distributable = gross_routine_reward_wei;
        let mut finder_bounty = U256::ZERO;

        if golden_count > 0 && motherlode_pot_wei > U256::ZERO {
            let raw_bounty =
                (U512::from(motherlode_pot_wei) * U512::from(finder_bounty_bps) / U512::from(10_000u64))
                    .to::<U256>();
            let per_hit = raw_bounty / U256::from(golden_count);
            finder_bounty = per_hit * U256::from(golden_count);
            let pool_siphon_from_ml = motherlode_pot_wei - finder_bounty;
            pool_distributable += pool_siphon_from_ml;
        }

        let mut allocations_raw: Vec<(Address, String, u64, U256)> = Vec::with_capacity(share_rows_raw.len());
        let mut distributed_wei = U256::ZERO;
        let total_shares_512 = U512::from(total_shares);
        let pool_dist_512 = U512::from(pool_distributable);

        for (addr, checksum, shares) in share_rows_raw {
            let share_wei = ((pool_dist_512 * U512::from(shares)) / total_shares_512).to::<U256>();
            distributed_wei += share_wei;
            allocations_raw.push((addr, checksum, shares, share_wei));
        }

        let dust_wei = pool_distributable - distributed_wei;
        if dust_wei > U256::ZERO && !allocations_raw.is_empty() {
            allocations_raw[0].3 += dust_wei;
        }

        let merkle_elements: Vec<MerkleElement> = allocations_raw
            .iter()
            .map(|(addr, _, _, amt)| MerkleElement {
                miner: *addr,
                amount: *amt,
            })
            .collect();
        let tree = MerkleTree::new(merkle_elements);
        let root = tree.root;

        let allocations: Vec<AllocationRow> = allocations_raw
            .iter()
            .map(|(_, checksum, shares, amt)| AllocationRow {
                miner: checksum.clone(),
                shares: *shares,
                amount_wei: amt.to_string(),
            })
            .collect();

        if let Some(rd) = self.rounds.get_mut(&round) {
            rd.settled_tree = Some(tree.clone());
            rd.settled_amounts.clear();
            for (addr, _, _, amt) in allocations_raw {
                rd.settled_amounts.insert(addr, amt);
            }
        }

        PplnsSettlementResult {
            round,
            total_shares,
            pool_distributable,
            finder_bounty,
            motherlode_finder: ml_winner.map(|w| w.miner_addr).unwrap_or(Address::ZERO),
            allocations,
            merkle_tree: tree,
            root,
        }
    }
}
