use std::collections::{HashMap, HashSet};
use std::sync::atomic::{AtomicU64, AtomicUsize, Ordering};
use std::sync::{Arc, OnceLock, RwLock};

use alloy_primitives::{Address, B256, U256};
use axum::extract::{Path, State};
use axum::http::StatusCode;
use axum::routing::{get, post};
use axum::{Json, Router};
use serde::{Deserialize, Serialize};
use tokio::sync::broadcast;

use crate::crypto::compute_challenge;
use crate::ledger::{AllocationRow, PoolLedger, Top8Entry};
use crate::postgres::PostgresStore;
use crate::relayer::PoolRelayer;

#[derive(Debug, Clone)]
pub enum BroadcastEvent {
    NewJob,
    RoundSettled {
        round: u64,
        merkle_root: String,
        routine_tokens_total: String,
        motherlode_tokens_total: String,
        motherlode_finder: String,
        finder_bounty_wei: String,
    },
}

#[allow(dead_code)]
#[derive(Debug, Clone)]
pub struct CoordinatorConfig {
    pub ws_port: u16,
    pub http_port: u16,
    pub max_clients: usize,
    pub chain_id: u64,
    pub token_address: Address,
    pub vault_address: Address,
    pub share_difficulty: u64,
    pub max_share_digest: Option<U256>,
    pub solo_floor_bits: u32,
    pub finder_bounty_bps: u64,
    pub payout_scheme: String,
    pub shadow_mode: bool,
    pub min_relayer_fee_wei: U256,
}

#[allow(dead_code)]
#[derive(Debug, Clone)]
pub struct JobState {
    pub current_round: i64,
    pub current_seed: B256,
    pub current_challenge: B256,
    pub submitted_rounds: HashSet<u64>,
    pub settled_rounds: HashSet<u64>,
}

#[allow(dead_code)]
pub struct AppState {
    pub config: CoordinatorConfig,
    pub job: RwLock<JobState>,
    pub ledger: RwLock<PoolLedger>,
    pub proof_tree_cache: RwLock<HashMap<u64, crate::merkle::MerkleTree>>,
    pub manifest_cache: RwLock<HashMap<u64, serde_json::Value>>,
    pub ip_connections: RwLock<HashMap<std::net::IpAddr, usize>>,
    pub verify_semaphore: Arc<tokio::sync::Semaphore>,
    pub pg: Option<Arc<PostgresStore>>,
    pub relayer: OnceLock<Arc<PoolRelayer>>,
    pub notify_tx: broadcast::Sender<BroadcastEvent>,
    pub active_connections: AtomicUsize,
    pub authorized_workers: AtomicUsize,
    pub shadow_frames_received: AtomicU64,
    pub total_shares_accepted: AtomicU64,
    pub total_shares_rejected: AtomicU64,
}

impl AppState {
    pub fn new(config: CoordinatorConfig, pg: Option<Arc<PostgresStore>>) -> Arc<Self> {
        let (notify_tx, _) = broadcast::channel(128);
        Arc::new(Self {
            config,
            job: RwLock::new(JobState {
                current_round: 0,
                current_seed: B256::ZERO,
                current_challenge: B256::ZERO,
                submitted_rounds: HashSet::new(),
                settled_rounds: HashSet::new(),
            }),
            ledger: RwLock::new(PoolLedger::new()),
            proof_tree_cache: RwLock::new(HashMap::new()),
            manifest_cache: RwLock::new(HashMap::new()),
            ip_connections: RwLock::new(HashMap::new()),
            verify_semaphore: Arc::new(tokio::sync::Semaphore::new(16)),
            pg,
            relayer: OnceLock::new(),
            notify_tx,
            active_connections: AtomicUsize::new(0),
            authorized_workers: AtomicUsize::new(0),
            shadow_frames_received: AtomicU64::new(0),
            total_shares_accepted: AtomicU64::new(0),
            total_shares_rejected: AtomicU64::new(0),
        })
    }

    pub fn update_job(
        &self,
        round: u64,
        seed: B256,
        chain_id_override: Option<u64>,
        token_override: Option<Address>,
    ) {
        let chain_id = chain_id_override.unwrap_or(self.config.chain_id);
        let token = token_override.unwrap_or(self.config.token_address);
        let challenge = compute_challenge(chain_id, token, round, seed, self.config.vault_address);

        let mut job = self.job.write().expect("job lock poisoned");
        job.current_round = round as i64;
        job.current_seed = seed;
        job.current_challenge = challenge;
        drop(job);
        let _ = self.notify_tx.send(BroadcastEvent::NewJob);
    }
}

#[derive(Debug, Serialize)]
pub struct HealthResponse {
    pub status: &'static str,
    pub shadow_mode: bool,
    pub current_round: i64,
    pub current_seed: String,
    pub active_connections: usize,
    pub authorized_workers: usize,
    pub shadow_frames_received: u64,
    pub total_shares_accepted: u64,
    pub total_shares_rejected: u64,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RoundInspectResponse {
    pub round: u64,
    pub total_shares: u64,
    pub top8: Vec<Top8Entry>,
    pub has_minimum_top8: bool,
    pub motherlode_winners: Vec<Top8Entry>,
    pub merkle_root: Option<String>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DryRunSettleRequest {
    pub gross_routine_reward_wei: String,
    #[serde(default)]
    pub motherlode_pot_wei: Option<String>,
    #[serde(default)]
    pub finder_bounty_bps: Option<u64>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DryRunSettleResponse {
    pub round: u64,
    pub total_shares: u64,
    pub pool_distributable_wei: String,
    pub finder_bounty_wei: String,
    pub motherlode_finder: String,
    pub merkle_root: String,
    pub top8: Vec<Top8Entry>,
    pub allocations: Vec<AllocationRow>,
    pub proofs: HashMap<String, Vec<String>>,
}

pub fn build_shadow_router(state: Arc<AppState>) -> Router {
    Router::new()
        .route("/shadow/health", get(handle_health))
        .route("/shadow/round/:round", get(handle_get_round))
        .route("/shadow/settle/:round", post(handle_dry_run_settle))
        .with_state(state)
}

async fn handle_health(State(state): State<Arc<AppState>>) -> Json<HealthResponse> {
    let job = state.job.read().expect("job lock");
    Json(HealthResponse {
        status: "ok",
        shadow_mode: state.config.shadow_mode,
        current_round: job.current_round,
        current_seed: format!("0x{}", hex::encode(job.current_seed.as_slice())),
        active_connections: state.active_connections.load(Ordering::Relaxed),
        authorized_workers: state.authorized_workers.load(Ordering::Relaxed),
        shadow_frames_received: state.shadow_frames_received.load(Ordering::Relaxed),
        total_shares_accepted: state.total_shares_accepted.load(Ordering::Relaxed),
        total_shares_rejected: state.total_shares_rejected.load(Ordering::Relaxed),
    })
}

async fn handle_get_round(
    Path(round): Path<u64>,
    State(state): State<Arc<AppState>>,
) -> Json<RoundInspectResponse> {
    let ledger = state.ledger.read().expect("ledger lock");
    let top8 = ledger.get_top8(round);
    let total_shares = ledger.get_total_round_shares(round);
    let motherlode_winners = ledger.get_motherlode_winners(round);
    let merkle_root = ledger
        .rounds
        .get(&round)
        .and_then(|rd| rd.settled_tree.as_ref())
        .map(|t| format!("0x{}", hex::encode(t.root.as_slice())));

    Json(RoundInspectResponse {
        round,
        total_shares,
        has_minimum_top8: top8.len() >= 8,
        top8,
        motherlode_winners,
        merkle_root,
    })
}

async fn handle_dry_run_settle(
    Path(round): Path<u64>,
    State(state): State<Arc<AppState>>,
    Json(req): Json<DryRunSettleRequest>,
) -> Result<Json<DryRunSettleResponse>, (StatusCode, String)> {
    if !state.config.shadow_mode {
        return Err((
            StatusCode::FORBIDDEN,
            "POST /shadow/settle is disabled in primary mode".to_string(),
        ));
    }
    let routine_wei = U256::from_str_radix(&req.gross_routine_reward_wei, 10)
        .map_err(|_| (StatusCode::BAD_REQUEST, "Invalid grossRoutineRewardWei".to_string()))?;
    let ml_wei = match &req.motherlode_pot_wei {
        Some(s) if !s.is_empty() => U256::from_str_radix(s, 10)
            .map_err(|_| (StatusCode::BAD_REQUEST, "Invalid motherlodePotWei".to_string()))?,
        _ => U256::ZERO,
    };
    let finder_bps = req.finder_bounty_bps.unwrap_or(state.config.finder_bounty_bps);

    let mut ledger = state.ledger.write().expect("ledger lock");
    let top8 = ledger.get_top8(round);
    let res = ledger.compute_pplns_allocation(round, routine_wei, finder_bps, ml_wei);

    let mut proofs = HashMap::new();
    for (i, leaf) in res.merkle_tree.leaves.iter().enumerate() {
        if let Ok(p) = res.merkle_tree.get_proof(i) {
            let p_hex: Vec<String> = p
                .into_iter()
                .map(|b| format!("0x{}", hex::encode(b.as_slice())))
                .collect();
            proofs.insert(leaf.miner.to_checksum(None), p_hex);
        }
    }

    Ok(Json(DryRunSettleResponse {
        round: res.round,
        total_shares: res.total_shares,
        pool_distributable_wei: res.pool_distributable.to_string(),
        finder_bounty_wei: res.finder_bounty.to_string(),
        motherlode_finder: res.motherlode_finder.to_checksum(None),
        merkle_root: format!("0x{}", hex::encode(res.root.as_slice())),
        top8,
        allocations: res.allocations,
        proofs,
    }))
}
