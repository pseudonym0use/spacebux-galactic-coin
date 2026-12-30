use std::net::IpAddr;
use std::sync::atomic::Ordering;
use std::sync::Arc;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use alloy_primitives::{Address, Bytes, B256, U256};
use futures_util::{SinkExt, StreamExt};
use serde_json::{json, Value};
use tokio::net::{TcpListener, TcpStream};
use tokio_tungstenite::tungstenite::protocol::frame::coding::CloseCode;
use tokio_tungstenite::tungstenite::protocol::{CloseFrame, WebSocketConfig};
use tokio_tungstenite::tungstenite::Message;

use crate::crypto::{compute_roast_share_bonus, count_leading_zero_bits, parse_hex_exact, verify_share};
use crate::merkle::{MerkleElement, MerkleTree};
use crate::relayer::{FinderPermitClaim, PermitClaim};
use crate::shadow::{AppState, BroadcastEvent};

struct ClientSession {
    id: String,
    miner_address: Option<Address>,
    worker_id: u32,
    subscribed: bool,
    authorized: bool,
    submit_count: u32,
    last_submit_reset: Instant,
    consecutive_invalid: u32,
    auth_count: u32,
    relay_count: u32,
    last_relay_reset: Instant,
    query_count: u32,
    last_query_reset: Instant,
}

fn check_query_rate_limit(session: &mut ClientSession) -> bool {
    let now = Instant::now();
    if now.duration_since(session.last_query_reset) > Duration::from_secs(10) {
        session.query_count = 0;
        session.last_query_reset = now;
    }
    session.query_count += 1;
    session.query_count <= 5
}

const PROOF_TREE_CACHE_MAX_ROUNDS: usize = 16;
const MAX_CONNS_PER_IP: usize = 32;
const AUTH_TIMEOUT_SECS: u64 = 15;
const IDLE_TIMEOUT_SECS: u64 = 90;

struct IpConnGuard {
    state: Arc<AppState>,
    ip: IpAddr,
}

impl Drop for IpConnGuard {
    fn drop(&mut self) {
        let mut map = self.state.ip_connections.write().expect("ip_connections lock");
        if let Some(cnt) = map.get_mut(&self.ip) {
            *cnt = cnt.saturating_sub(1);
            if *cnt == 0 {
                map.remove(&self.ip);
            }
        }
    }
}

fn get_cached_manifest(state: &AppState, round_num: u64) -> Option<Value> {
    state
        .manifest_cache
        .read()
        .expect("manifest_cache lock")
        .get(&round_num)
        .cloned()
}

fn insert_cached_manifest(state: &AppState, round_num: u64, manifest: Value) {
    let mut cache = state.manifest_cache.write().expect("manifest_cache lock");
    if cache.len() >= PROOF_TREE_CACHE_MAX_ROUNDS && !cache.contains_key(&round_num) {
        if let Some(&oldest_round) = cache.keys().min() {
            cache.remove(&oldest_round);
        }
    }
    cache.insert(round_num, manifest);
}

fn get_cached_proof_tree(state: &AppState, round_num: u64) -> Option<MerkleTree> {
    if let Some(tree) = state
        .ledger
        .read()
        .expect("ledger lock")
        .rounds
        .get(&round_num)
        .and_then(|rd| rd.settled_tree.clone())
    {
        return Some(tree);
    }
    state
        .proof_tree_cache
        .read()
        .expect("proof_tree_cache lock")
        .get(&round_num)
        .cloned()
}

fn insert_cached_proof_tree(state: &AppState, round_num: u64, tree: MerkleTree) {
    let mut cache = state.proof_tree_cache.write().expect("proof_tree_cache lock");
    if cache.len() >= PROOF_TREE_CACHE_MAX_ROUNDS && !cache.contains_key(&round_num) {
        if let Some(&oldest_round) = cache.keys().min() {
            cache.remove(&oldest_round);
        }
    }
    cache.insert(round_num, tree);
}

fn parse_u64_param(val: Option<&Value>) -> Option<u64> {
    let v = val?;
    if let Some(n) = v.as_u64() {
        return Some(n);
    }
    if let Some(s) = v.as_str() {
        if let Some(hex_part) = s.strip_prefix("0x").or_else(|| s.strip_prefix("0X")) {
            return u64::from_str_radix(hex_part, 16).ok();
        }
        return s.trim().parse::<u64>().ok();
    }
    None
}

fn parse_address(val: Option<&Value>) -> Option<Address> {
    let s = val?.as_str()?;
    s.parse::<Address>().ok()
}

fn parse_u256_param(val: Option<&Value>) -> Option<U256> {
    let v = val?;
    if let Some(n) = v.as_u64() {
        return Some(U256::from(n));
    }
    if let Some(s) = v.as_str() {
        let trimmed = s.trim();
        if let Some(hex_part) = trimmed.strip_prefix("0x").or_else(|| trimmed.strip_prefix("0X")) {
            return U256::from_str_radix(hex_part, 16).ok();
        }
        return U256::from_str_radix(trimmed, 10).ok();
    }
    None
}

fn now_sec() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_secs()
}

fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as u64
}

pub async fn run_stratum_server(state: Arc<AppState>) -> std::io::Result<()> {
    let bind_host = if state.config.shadow_mode { "127.0.0.1" } else { "0.0.0.0" };
    let addr = format!("{}:{}", bind_host, state.config.ws_port);
    let listener = TcpListener::bind(&addr).await?;
    println!("[Stratum-RS] Listening on ws://{} (shadow_mode={})", addr, state.config.shadow_mode);

    loop {
        let (stream, peer_addr) = listener.accept().await?;
        let ip = peer_addr.ip();
        if state.active_connections.load(Ordering::Relaxed) >= state.config.max_clients {
            drop(stream);
            continue;
        }
        let ip_allowed = {
            let mut map = state.ip_connections.write().expect("ip_connections lock");
            let entry = map.entry(ip).or_insert(0);
            if *entry >= MAX_CONNS_PER_IP {
                false
            } else {
                *entry += 1;
                true
            }
        };
        if !ip_allowed {
            drop(stream);
            continue;
        }
        let st = Arc::clone(&state);
        tokio::spawn(async move {
            let _ip_guard = IpConnGuard {
                state: Arc::clone(&st),
                ip,
            };
            handle_connection(stream, st).await;
        });
    }
}

async fn handle_connection(stream: TcpStream, state: Arc<AppState>) {
    let mut ws_cfg = WebSocketConfig::default();
    ws_cfg.max_message_size = Some(64 * 1024);
    ws_cfg.max_frame_size = Some(64 * 1024);

    let ws_stream = match tokio::time::timeout(
        Duration::from_secs(5),
        tokio_tungstenite::accept_async_with_config(stream, Some(ws_cfg)),
    )
    .await
    {
        Ok(Ok(ws)) => ws,
        _ => return,
    };

    let current_conns = state.active_connections.fetch_add(1, Ordering::Relaxed) + 1;
    let (mut ws_tx, mut ws_rx) = ws_stream.split();

    if current_conns > state.config.max_clients {
        let _ = ws_tx
            .send(Message::Close(Some(CloseFrame {
                code: CloseCode::Again,
                reason: "Pool connection limit reached".into(),
            })))
            .await;
        state.active_connections.fetch_sub(1, Ordering::Relaxed);
        return;
    }

    let mut session = ClientSession {
        id: format!("rs{:06x}", (now_ms() ^ (current_conns as u64)) & 0xffffff),
        miner_address: None,
        worker_id: 0,
        subscribed: false,
        authorized: false,
        submit_count: 0,
        last_submit_reset: Instant::now(),
        consecutive_invalid: 0,
        auth_count: 0,
        relay_count: 0,
        last_relay_reset: Instant::now(),
        query_count: 0,
        last_query_reset: Instant::now(),
    };

    let mut notify_rx = state.notify_tx.subscribe();
    let connected_at = Instant::now();
    let mut last_activity = Instant::now();
    let mut ping_interval = tokio::time::interval(Duration::from_secs(15));
    ping_interval.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);

    loop {
        tokio::select! {
            _ = ping_interval.tick() => {
                if !session.authorized && connected_at.elapsed() > Duration::from_secs(AUTH_TIMEOUT_SECS) {
                    let _ = ws_tx
                        .send(Message::Close(Some(CloseFrame {
                            code: CloseCode::Policy,
                            reason: "Authorization timeout".into(),
                        })))
                        .await;
                    break;
                }
                if last_activity.elapsed() > Duration::from_secs(IDLE_TIMEOUT_SECS) {
                    let _ = ws_tx
                        .send(Message::Close(Some(CloseFrame {
                            code: CloseCode::Normal,
                            reason: "Idle timeout".into(),
                        })))
                        .await;
                    break;
                }
                if ws_tx.send(Message::Ping(Vec::new())).await.is_err() {
                    break;
                }
            }
            maybe_msg = ws_rx.next() => {
                let msg = match maybe_msg {
                    Some(Ok(m)) => m,
                    _ => break,
                };

                let text = match msg {
                    Message::Text(t) => {
                        last_activity = Instant::now();
                        t
                    }
                    Message::Ping(p) => {
                        last_activity = Instant::now();
                        if ws_tx.send(Message::Pong(p)).await.is_err() {
                            break;
                        }
                        continue;
                    }
                    Message::Pong(_) => {
                        last_activity = Instant::now();
                        continue;
                    }
                    Message::Close(_) => break,
                    _ => continue,
                };

                let parsed: Value = match serde_json::from_str(&text) {
                    Ok(v) => v,
                    Err(e) => {
                        let err_resp = json!({
                            "id": Value::Null,
                            "error": { "code": -32700, "message": format!("Parse error: {}", e) }
                        });
                        if ws_tx.send(Message::Text(err_resp.to_string())).await.is_err() {
                            break;
                        }
                        continue;
                    }
                };

                let (replies, should_close) = process_rpc(&parsed, &mut session, &state).await;
                for rep in replies {
                    if ws_tx.send(Message::Text(rep.to_string())).await.is_err() {
                        break;
                    }
                }
                if let Some(reason) = should_close {
                    let _ = ws_tx
                        .send(Message::Close(Some(CloseFrame {
                            code: CloseCode::Policy,
                            reason: reason.into(),
                        })))
                        .await;
                    break;
                }
            }
            ev = notify_rx.recv() => {
                match ev {
                    Ok(BroadcastEvent::NewJob) => {
                        if session.subscribed || session.authorized {
                            let payload_opt = {
                                let job = state.job.read().expect("job lock");
                                if job.current_round >= 0 && job.current_seed != B256::ZERO {
                                    Some(json!({
                                        "id": null,
                                        "method": "mining.notify",
                                        "params": [
                                            job.current_round,
                                            format!("0x{}", hex::encode(job.current_seed.as_slice())),
                                            format!("0x{}", hex::encode(job.current_challenge.as_slice())),
                                            state.config.vault_address.to_checksum(None),
                                            state.config.share_difficulty.max(1),
                                            session.worker_id
                                        ]
                                    }))
                                } else {
                                    None
                                }
                            };
                            if let Some(payload) = payload_opt {
                                if ws_tx.send(Message::Text(payload.to_string())).await.is_err() {
                                    break;
                                }
                            }
                        }
                    }
                    Ok(BroadcastEvent::RoundSettled {
                        round,
                        merkle_root,
                        routine_tokens_total,
                        motherlode_tokens_total,
                        motherlode_finder,
                        finder_bounty_wei,
                    }) => {
                        if session.subscribed || session.authorized {
                            let payload = json!({
                                "id": null,
                                "method": "pool.round_settled",
                                "params": [{
                                    "round": round,
                                    "merkleRoot": merkle_root,
                                    "routineTokensTotal": routine_tokens_total,
                                    "motherlodeTokensTotal": motherlode_tokens_total,
                                    "motherlodeFinder": motherlode_finder,
                                    "finderBountyWei": finder_bounty_wei,
                                    "vaultAddress": state.config.vault_address.to_checksum(None)
                                }]
                            });
                            if ws_tx.send(Message::Text(payload.to_string())).await.is_err() {
                                break;
                            }
                        }
                    }
                    Err(tokio::sync::broadcast::error::RecvError::Lagged(_)) => continue,
                    Err(tokio::sync::broadcast::error::RecvError::Closed) => break,
                }
            }
        }
    }

    if session.authorized {
        state.authorized_workers.fetch_sub(1, Ordering::Relaxed);
    }
    state.active_connections.fetch_sub(1, Ordering::Relaxed);
}

async fn process_rpc(
    msg: &Value,
    session: &mut ClientSession,
    state: &Arc<AppState>,
) -> (Vec<Value>, Option<&'static str>) {
    let id = msg.get("id").cloned().unwrap_or(Value::Null);
    let method = msg.get("method").and_then(|v| v.as_str()).unwrap_or("");
    let params = msg.get("params").and_then(|v| v.as_array());

    match method {
        "mining.subscribe" => {
            session.subscribed = true;
            (
                vec![json!({
                    "id": id,
                    "result": [session.id, "0x00", 4],
                    "error": null
                })],
                None,
            )
        }

        "mining.authorize" => {
            if session.auth_count >= 2 {
                return (
                    vec![json!({
                        "id": id,
                        "result": false,
                        "error": { "code": -32008, "message": "Authorize rate limit exceeded for session" }
                    })],
                    None,
                );
            }
            let miner_opt = params.and_then(|p| parse_address(p.first()));
            let Some(miner_addr) = miner_opt else {
                return (
                    vec![json!({
                        "id": id,
                        "result": false,
                        "error": { "code": -32602, "message": "Invalid miner Ethereum address" }
                    })],
                    None,
                );
            };

            session.auth_count += 1;
            let was_authorized = session.authorized;
            session.authorized = true;
            session.miner_address = Some(miner_addr);
            if !was_authorized {
                state.authorized_workers.fetch_add(1, Ordering::Relaxed);
            }

            // Defer allocating new worker_id / Postgres / on-chain registration until first valid PoW share (CRITICAL-02)
            // Skip worker_id lookup for Address::ZERO (disconnected frontend preview sessions, R2-MEDIUM-02)
            let worker_id = if miner_addr == Address::ZERO {
                0
            } else {
                state
                    .ledger
                    .read()
                    .expect("ledger lock")
                    .miner_to_worker_id
                    .get(&miner_addr)
                    .copied()
                    .unwrap_or(0)
            };
            session.worker_id = worker_id;

            let mut replies = vec![json!({
                "id": id,
                "result": true,
                "workerId": worker_id,
                "error": null
            })];

            let job = state.job.read().expect("job lock");
            if job.current_round >= 0 && job.current_seed != B256::ZERO {
                replies.push(json!({
                    "id": null,
                    "method": "mining.notify",
                    "params": [
                        job.current_round,
                        format!("0x{}", hex::encode(job.current_seed.as_slice())),
                        format!("0x{}", hex::encode(job.current_challenge.as_slice())),
                        state.config.vault_address.to_checksum(None),
                        state.config.share_difficulty.max(1),
                        worker_id
                    ]
                }));
            }
            (replies, None)
        }

        "mining.get_job" => {
            let job = state.job.read().expect("job lock");
            (
                vec![json!({
                    "id": id,
                    "result": {
                        "round": job.current_round,
                        "seed": format!("0x{}", hex::encode(job.current_seed.as_slice())),
                        "challenge": format!("0x{}", hex::encode(job.current_challenge.as_slice())),
                        "vaultAddress": state.config.vault_address.to_checksum(None),
                        "difficulty": state.config.share_difficulty.max(1),
                        "workerId": session.worker_id
                    },
                    "error": null
                })],
                None,
            )
        }

        "mining.submit" => handle_mining_submit(id, params, session, state, false).await,

        "pool.get_stats" => {
            let (cur_round, top8_len, total_round_shares) = {
                let job = state.job.read().expect("job lock");
                let r = if job.current_round >= 0 { job.current_round as u64 } else { 0 };
                let ledger = state.ledger.read().expect("ledger lock");
                (r, ledger.get_top8(r).len(), ledger.get_total_round_shares(r))
            };
            (
                vec![json!({
                    "id": id,
                    "result": {
                        "round": cur_round,
                        "activeWorkers": state.authorized_workers.load(Ordering::Relaxed),
                        "totalRoundShares": total_round_shares,
                        "poolAddress": state.config.vault_address.to_checksum(None),
                        "hasMinimumTop8": top8_len >= 8,
                        "shareDifficulty": state.config.share_difficulty.max(1),
                        "payoutScheme": state.config.payout_scheme
                    },
                    "error": null
                })],
                None,
            )
        }

        "pool.get_merkle_proof" => {
            if !check_query_rate_limit(session) {
                return (
                    vec![json!({
                        "id": id,
                        "result": null,
                        "error": { "code": -32008, "message": "Proof query rate limit exceeded (max 5 per 10s)" }
                    })],
                    None,
                );
            }
            let round_opt = params.and_then(|p| parse_u64_param(p.first()));
            let miner_opt = params.and_then(|p| parse_address(p.get(1)));
            let (Some(round_num), Some(miner_addr)) = (round_opt, miner_opt) else {
                return (
                    vec![json!({
                        "id": id,
                        "result": null,
                        "error": { "code": -32602, "message": "Invalid params: expected [round, minerAddress]" }
                    })],
                    None,
                );
            };

            // Verify on-chain settlement if relayer enabled and round not yet marked settled locally
            let is_settled_locally = state.job.read().expect("job lock").settled_rounds.contains(&round_num);
            if !is_settled_locally {
                if let Some(relayer) = state.relayer.get() {
                    if let Ok(settled) = relayer.is_vault_settled_onchain(round_num).await {
                        if !settled {
                            return (
                                vec![json!({
                                    "id": id,
                                    "result": null,
                                    "error": { "code": -32004, "message": "Round not yet settled on-chain" }
                                })],
                                None,
                            );
                        }
                        state.job.write().expect("job lock").settled_rounds.insert(round_num);
                    }
                }
            }

            let ram_proof_res = get_cached_proof_tree(state, round_num)
                .and_then(|t| t.get_proof_for_miner(miner_addr))
                .map(|(p, amt, _, _)| (p, amt, false, None::<String>));

            let final_proof = if let Some((p, amt, mut claimed, mut claim_tx)) = ram_proof_res {
                if let Some(pg) = &state.pg {
                    if let Ok(Some(row)) = pg.get_settlement(round_num, miner_addr).await {
                        claimed = row.claimed;
                        claim_tx = row.claim_tx;
                    }
                }
                Some((p, amt, claimed, claim_tx))
            } else if let Some(pg) = &state.pg {
                match (
                    pg.get_settlement(round_num, miner_addr).await,
                    pg.get_all_round_settlements(round_num).await,
                ) {
                    (Ok(Some(settlement)), Ok(all_settlements)) => {
                        let elements: Vec<MerkleElement> = all_settlements
                            .into_iter()
                            .map(|s| MerkleElement {
                                miner: s.miner,
                                amount: s.amount_wei,
                            })
                            .collect();
                        let tree = MerkleTree::new(elements);
                        let res = tree
                            .get_proof_for_miner(miner_addr)
                            .map(|(p, amt, _, _)| (p, amt, settlement.claimed, settlement.claim_tx));
                        if !tree.leaves.is_empty() {
                            insert_cached_proof_tree(state, round_num, tree);
                        }
                        res
                    }
                    _ => None,
                }
            } else {
                None
            };

            match final_proof {
                None => (
                    vec![json!({
                        "id": id,
                        "result": null,
                        "error": { "code": -32004, "message": "No rewards found for miner in round or round not yet settled" }
                    })],
                    None,
                ),
                Some((proof, amount, claimed, claim_tx)) => {
                    let proof_hex: Vec<String> = proof
                        .into_iter()
                        .map(|b| format!("0x{}", hex::encode(b.as_slice())))
                        .collect();
                    let relayer_addr = state
                        .relayer
                        .get()
                        .filter(|r| r.has_signer())
                        .map(|r| r.signer_address.to_checksum(None));
                    (
                        vec![json!({
                            "id": id,
                            "result": {
                                "round": round_num,
                                "miner": miner_addr.to_checksum(None),
                                "amount": amount.to_string(),
                                "proof": proof_hex,
                                "claimed": claimed,
                                "claimTxHash": claim_tx,
                                "relayerAddress": relayer_addr
                            },
                            "error": null
                        })],
                        None,
                    )
                }
            }
        }

        "pool.get_round_manifest" => {
            if !check_query_rate_limit(session) {
                return (
                    vec![json!({
                        "id": id,
                        "result": null,
                        "error": { "code": -32008, "message": "Manifest query rate limit exceeded (max 5 per 10s)" }
                    })],
                    None,
                );
            }
            let Some(round_num) = params.and_then(|p| parse_u64_param(p.first())) else {
                return (
                    vec![json!({
                        "id": id,
                        "result": null,
                        "error": { "code": -32602, "message": "Invalid params: expected [round]" }
                    })],
                    None,
                );
            };

            let manifest_opt = build_round_manifest(state, round_num).await;
            match manifest_opt {
                Some(manifest) => (
                    vec![json!({
                        "id": id,
                        "result": manifest,
                        "error": null
                    })],
                    None,
                ),
                None => (
                    vec![json!({
                        "id": id,
                        "result": null,
                        "error": { "code": -32004, "message": "Manifest not available for round" }
                    })],
                    None,
                ),
            }
        }

        "pool.relay_permit" => {
            let now = Instant::now();
            if now.duration_since(session.last_relay_reset) > Duration::from_secs(10) {
                session.relay_count = 0;
                session.last_relay_reset = now;
            }
            session.relay_count += 1;
            if session.relay_count > 3 {
                return (
                    vec![json!({
                        "id": id,
                        "result": false,
                        "error": { "code": -32008, "message": "Permit relay rate limit exceeded (max 3 per 10s)" }
                    })],
                    None,
                );
            }
            let Some(relayer) = state.relayer.get() else {
                return (
                    vec![json!({
                        "id": id,
                        "result": false,
                        "error": { "code": -32005, "message": "Relayer not enabled on coordinator" }
                    })],
                    None,
                );
            };
            if !relayer.has_signer() {
                return (
                    vec![json!({
                        "id": id,
                        "result": false,
                        "error": { "code": -32005, "message": "Relayer signer not configured (read-only mode)" }
                    })],
                    None,
                );
            }

            let claim_obj = params.and_then(|p| p.first());
            let proof_arr = params.and_then(|p| p.get(1)).and_then(|v| v.as_array());
            let sig_str = params.and_then(|p| p.get(2)).and_then(|v| v.as_str());

            let (Some(claim_val), Some(proof_vals), Some(sig_hex)) = (claim_obj, proof_arr, sig_str) else {
                return (
                    vec![json!({
                        "id": id,
                        "result": false,
                        "error": { "code": -32602, "message": "Missing required parameters: [claimData, proof, signature]" }
                    })],
                    None,
                );
            };

            let Some(miner) = parse_address(claim_val.get("miner")) else {
                return (
                    vec![json!({ "id": id, "result": false, "error": { "code": -32602, "message": "Invalid miner in claimData" } })],
                    None,
                );
            };
            let relayer_addr = parse_address(claim_val.get("relayer")).unwrap_or(Address::ZERO);
            if relayer_addr == Address::ZERO || relayer_addr != relayer.signer_address {
                return (
                    vec![json!({
                        "id": id,
                        "result": false,
                        "error": { "code": -32602, "message": "Invalid relayer address (must match active pool relayer)" }
                    })],
                    None,
                );
            }
            if proof_vals.len() > 32 {
                return (
                    vec![json!({
                        "id": id,
                        "result": false,
                        "error": { "code": -32602, "message": "Merkle proof exceeds maximum depth (32)" }
                    })],
                    None,
                );
            }
            let Some(round_id) = parse_u256_param(claim_val.get("roundId")) else {
                return (
                    vec![json!({ "id": id, "result": false, "error": { "code": -32602, "message": "Invalid roundId in claimData" } })],
                    None,
                );
            };
            let Some(gross_reward) = parse_u256_param(claim_val.get("grossReward")) else {
                return (
                    vec![json!({ "id": id, "result": false, "error": { "code": -32602, "message": "Invalid grossReward in claimData" } })],
                    None,
                );
            };
            let relayer_fee = parse_u256_param(claim_val.get("relayerFeeXbux")).unwrap_or(U256::ZERO);
            let Some(deadline) = parse_u256_param(claim_val.get("deadline")) else {
                return (
                    vec![json!({ "id": id, "result": false, "error": { "code": -32602, "message": "Invalid deadline in claimData" } })],
                    None,
                );
            };

            if relayer_fee < state.config.min_relayer_fee_wei {
                return (
                    vec![json!({
                        "id": id,
                        "result": false,
                        "error": { "code": -32006, "message": format!("Relayer fee below minimum pool threshold ({})", state.config.min_relayer_fee_wei) }
                    })],
                    None,
                );
            }
            if deadline < U256::from(now_sec()) {
                return (
                    vec![json!({
                        "id": id,
                        "result": false,
                        "error": { "code": -32006, "message": "Permit claim deadline expired" }
                    })],
                    None,
                );
            }

            let mut proof_vec = Vec::with_capacity(proof_vals.len());
            for item in proof_vals {
                let Some(hex_s) = item.as_str() else {
                    return (
                        vec![json!({ "id": id, "result": false, "error": { "code": -32602, "message": "Invalid proof element" } })],
                        None,
                    );
                };
                let Ok(b) = parse_hex_exact::<32>(hex_s) else {
                    return (
                        vec![json!({ "id": id, "result": false, "error": { "code": -32602, "message": "Invalid 32-byte Merkle proof element" } })],
                        None,
                    );
                };
                proof_vec.push(B256::from(b));
            }
            let Ok(sig_bytes) = hex::decode(sig_hex.trim_start_matches("0x")) else {
                return (
                    vec![json!({ "id": id, "result": false, "error": { "code": -32602, "message": "Invalid signature hex" } })],
                    None,
                );
            };
            if sig_bytes.is_empty() || sig_bytes.len() > 512 {
                return (
                    vec![json!({ "id": id, "result": false, "error": { "code": -32602, "message": "Invalid signature length" } })],
                    None,
                );
            }

            let permit = PermitClaim {
                miner,
                relayer: relayer_addr,
                roundId: round_id,
                grossReward: gross_reward,
                relayerFeeXbux: relayer_fee,
                deadline,
            };

            match relayer
                .relay_claim_permit(permit, proof_vec, Bytes::from(sig_bytes))
                .await
            {
                Ok(tx_hash) => (
                    vec![json!({
                        "id": id,
                        "result": {
                            "success": true,
                            "txHash": format!("{:#x}", tx_hash)
                        },
                        "error": null
                    })],
                    None,
                ),
                Err(err_msg) => (
                    vec![json!({
                        "id": id,
                        "result": false,
                        "error": { "code": -32006, "message": format!("Relay failed: {}", err_msg) }
                    })],
                    None,
                ),
            }
        }

        "pool.relay_finder_permit" => {
            let now = Instant::now();
            if now.duration_since(session.last_relay_reset) > Duration::from_secs(10) {
                session.relay_count = 0;
                session.last_relay_reset = now;
            }
            session.relay_count += 1;
            if session.relay_count > 3 {
                return (
                    vec![json!({
                        "id": id,
                        "result": false,
                        "error": { "code": -32008, "message": "Permit relay rate limit exceeded (max 3 per 10s)" }
                    })],
                    None,
                );
            }
            let Some(relayer) = state.relayer.get() else {
                return (
                    vec![json!({
                        "id": id,
                        "result": false,
                        "error": { "code": -32005, "message": "Relayer not enabled on coordinator" }
                    })],
                    None,
                );
            };
            if !relayer.has_signer() {
                return (
                    vec![json!({
                        "id": id,
                        "result": false,
                        "error": { "code": -32005, "message": "Relayer signer not configured (read-only mode)" }
                    })],
                    None,
                );
            }

            let claim_obj = params.and_then(|p| p.first());
            let sig_str = params.and_then(|p| p.get(1)).and_then(|v| v.as_str());

            let (Some(claim_val), Some(sig_hex)) = (claim_obj, sig_str) else {
                return (
                    vec![json!({
                        "id": id,
                        "result": false,
                        "error": { "code": -32602, "message": "Missing/invalid parameters: [claimData, signature]" }
                    })],
                    None,
                );
            };

            let Some(finder) = parse_address(claim_val.get("finder")) else {
                return (
                    vec![json!({ "id": id, "result": false, "error": { "code": -32602, "message": "Invalid finder in claimData" } })],
                    None,
                );
            };
            let relayer_addr = parse_address(claim_val.get("relayer")).unwrap_or(Address::ZERO);
            if relayer_addr == Address::ZERO || relayer_addr != relayer.signer_address {
                return (
                    vec![json!({
                        "id": id,
                        "result": false,
                        "error": { "code": -32602, "message": "Invalid relayer address (must match active pool relayer)" }
                    })],
                    None,
                );
            }
            let Some(round_id) = parse_u256_param(claim_val.get("roundId")) else {
                return (
                    vec![json!({ "id": id, "result": false, "error": { "code": -32602, "message": "Invalid roundId in claimData" } })],
                    None,
                );
            };
            let Some(gross_reward) = parse_u256_param(claim_val.get("grossReward")) else {
                return (
                    vec![json!({ "id": id, "result": false, "error": { "code": -32602, "message": "Invalid grossReward in claimData" } })],
                    None,
                );
            };
            let relayer_fee = parse_u256_param(claim_val.get("relayerFeeXbux")).unwrap_or(U256::ZERO);
            let Some(deadline) = parse_u256_param(claim_val.get("deadline")) else {
                return (
                    vec![json!({ "id": id, "result": false, "error": { "code": -32602, "message": "Invalid deadline in claimData" } })],
                    None,
                );
            };

            if relayer_fee < state.config.min_relayer_fee_wei {
                return (
                    vec![json!({
                        "id": id,
                        "result": false,
                        "error": { "code": -32006, "message": format!("Relayer fee below minimum pool threshold ({})", state.config.min_relayer_fee_wei) }
                    })],
                    None,
                );
            }
            if deadline < U256::from(now_sec()) {
                return (
                    vec![json!({
                        "id": id,
                        "result": false,
                        "error": { "code": -32006, "message": "Finder permit deadline expired" }
                    })],
                    None,
                );
            }

            let Ok(sig_bytes) = hex::decode(sig_hex.trim_start_matches("0x")) else {
                return (
                    vec![json!({ "id": id, "result": false, "error": { "code": -32602, "message": "Invalid signature hex" } })],
                    None,
                );
            };
            if sig_bytes.is_empty() || sig_bytes.len() > 512 {
                return (
                    vec![json!({ "id": id, "result": false, "error": { "code": -32602, "message": "Invalid signature length" } })],
                    None,
                );
            }

            let permit = FinderPermitClaim {
                finder,
                relayer: relayer_addr,
                roundId: round_id,
                grossReward: gross_reward,
                relayerFeeXbux: relayer_fee,
                deadline,
            };

            match relayer
                .relay_finder_claim_permit(permit, Bytes::from(sig_bytes))
                .await
            {
                Ok(tx_hash) => (
                    vec![json!({
                        "id": id,
                        "result": {
                            "success": true,
                            "txHash": format!("{:#x}", tx_hash)
                        },
                        "error": null
                    })],
                    None,
                ),
                Err(err_msg) => (
                    vec![json!({
                        "id": id,
                        "result": false,
                        "error": { "code": -32006, "message": format!("Finder relay failed: {}", err_msg) }
                    })],
                    None,
                ),
            }
        }

        // --- Live Shadow Mode Mirroring RPCs ---
        "shadow.set_job" if state.config.shadow_mode => {
            state.shadow_frames_received.fetch_add(1, Ordering::Relaxed);
            let round_opt = params.and_then(|p| parse_u64_param(p.first()));
            let seed_opt = params
                .and_then(|p| p.get(1))
                .and_then(|v| v.as_str())
                .and_then(|s| parse_hex_exact::<32>(s).ok())
                .map(B256::from);
            let chain_opt = params.and_then(|p| parse_u64_param(p.get(2)));
            let token_opt = params.and_then(|p| parse_address(p.get(3)));

            if let (Some(round), Some(seed)) = (round_opt, seed_opt) {
                state.update_job(round, seed, chain_opt, token_opt);
                return (vec![json!({ "id": id, "result": true, "error": null })], None);
            }
            (
                vec![json!({
                    "id": id,
                    "result": false,
                    "error": { "code": -32602, "message": "Invalid params for shadow.set_job" }
                })],
                None,
            )
        }

        "shadow.mirror_authorize" if state.config.shadow_mode => {
            state.shadow_frames_received.fetch_add(1, Ordering::Relaxed);
            let miner_opt = params.and_then(|p| parse_address(p.first()));
            let wid_opt = params.and_then(|p| parse_u64_param(p.get(1))).map(|v| v as u32);
            if let Some(miner) = miner_opt {
                let mut ledger = state.ledger.write().expect("ledger lock");
                let wid = match wid_opt {
                    Some(w) if w > 0 => {
                        ledger.force_set_worker_id(miner, w);
                        w
                    }
                    _ => ledger.get_or_create_worker_id(miner),
                };
                return (
                    vec![json!({ "id": id, "result": true, "workerId": wid, "error": null })],
                    None,
                );
            }
            (
                vec![json!({ "id": id, "result": false, "error": { "code": -32602, "message": "Invalid miner" } })],
                None,
            )
        }

        "shadow.mirror_submit" if state.config.shadow_mode => {
            state.shadow_frames_received.fetch_add(1, Ordering::Relaxed);
            handle_mining_submit(id, params, session, state, true).await
        }

        "shadow.mark_round_submitted" if state.config.shadow_mode => {
            state.shadow_frames_received.fetch_add(1, Ordering::Relaxed);
            if let Some(round) = params.and_then(|p| parse_u64_param(p.first())) {
                state.job.write().expect("job lock").submitted_rounds.insert(round);
                return (vec![json!({ "id": id, "result": true, "error": null })], None);
            }
            (vec![json!({ "id": id, "result": false, "error": { "code": -32602, "message": "Invalid round" } })], None)
        }

        _ => (
            vec![json!({
                "id": id,
                "error": { "code": -32601, "message": format!("Method not found: {}", method) }
            })],
            None,
        ),
    }
}

async fn handle_mining_submit(
    id: Value,
    params: Option<&Vec<Value>>,
    session: &mut ClientSession,
    state: &Arc<AppState>,
    is_shadow_mirror: bool,
) -> (Vec<Value>, Option<&'static str>) {
    let miner_opt = params.and_then(|p| parse_address(p.first()));
    let round_opt = params.and_then(|p| parse_u64_param(p.get(1)));
    let nonce_val = params.and_then(|p| p.get(2));
    let solution_hex = params
        .and_then(|p| p.get(3))
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .to_string();
    let claimed_digest_hex = params
        .and_then(|p| p.get(4))
        .and_then(|v| v.as_str())
        .map(|s| s.to_string());
    let mirrored_worker_id = if is_shadow_mirror {
        params.and_then(|p| parse_u64_param(p.get(5))).map(|w| w as u32)
    } else {
        None
    };

    if !is_shadow_mirror {
        let now = Instant::now();
        if now.duration_since(session.last_submit_reset) > Duration::from_secs(5) {
            session.submit_count = 0;
            session.last_submit_reset = now;
        }
        session.submit_count += 1;
        if session.submit_count > 10 {
            state.total_shares_rejected.fetch_add(1, Ordering::Relaxed);
            return (
                vec![json!({
                    "id": id,
                    "result": false,
                    "error": { "code": -32008, "message": "Submission rate limit exceeded (max 10 per 5s)" }
                })],
                None,
            );
        }

        if !session.authorized || miner_opt.is_none() {
            state.total_shares_rejected.fetch_add(1, Ordering::Relaxed);
            return (
                vec![json!({
                    "id": id,
                    "result": false,
                    "error": { "code": -32000, "message": "Unauthorized miner" }
                })],
                None,
            );
        }
    }

    let Some(miner_addr) = miner_opt else {
        state.total_shares_rejected.fetch_add(1, Ordering::Relaxed);
        return (
            vec![json!({
                "id": id,
                "result": false,
                "error": { "code": -32000, "message": "Unauthorized miner" }
            })],
            None,
        );
    };

    if miner_addr == Address::ZERO {
        state.total_shares_rejected.fetch_add(1, Ordering::Relaxed);
        return (
            vec![json!({
                "id": id,
                "result": false,
                "error": { "code": -32000, "message": "Zero address cannot submit shares" }
            })],
            None,
        );
    }

    if !is_shadow_mirror && session.miner_address != Some(miner_addr) {
        state.total_shares_rejected.fetch_add(1, Ordering::Relaxed);
        return (
            vec![json!({
                "id": id,
                "result": false,
                "error": { "code": -32007, "message": "Miner address does not match authorized session" }
            })],
            None,
        );
    }

    let Some(round) = round_opt else {
        state.total_shares_rejected.fetch_add(1, Ordering::Relaxed);
        return (
            vec![json!({
                "id": id,
                "result": false,
                "error": { "code": -32001, "message": "Stale round share" }
            })],
            None,
        );
    };

    let (current_round, current_challenge, is_round_submitted) = {
        let job = state.job.read().expect("job lock");
        (
            job.current_round,
            job.current_challenge,
            job.submitted_rounds.contains(&round),
        )
    };

    if (round as i64) != current_round {
        state.total_shares_rejected.fetch_add(1, Ordering::Relaxed);
        return (
            vec![json!({
                "id": id,
                "result": false,
                "error": { "code": -32001, "message": "Stale round share" }
            })],
            None,
        );
    }

    if is_round_submitted {
        state.total_shares_rejected.fetch_add(1, Ordering::Relaxed);
        return (
            vec![json!({
                "id": id,
                "result": false,
                "error": { "code": -32009, "message": "Round closed for share submission (work already submitted on-chain)" }
            })],
            None,
        );
    }

    let Some(nonce) = parse_u64_param(nonce_val) else {
        state.total_shares_rejected.fetch_add(1, Ordering::Relaxed);
        return (
            vec![json!({
                "id": id,
                "result": false,
                "error": { "code": -32602, "message": "Invalid nonce format: must be an integer" }
            })],
            None,
        );
    };

    let expected_worker_id: u32 = if is_shadow_mirror {
        let mut ledger = state.ledger.write().expect("ledger lock");
        if let Some(wid) = mirrored_worker_id {
            if wid > 0 {
                ledger.force_set_worker_id(miner_addr, wid);
            }
            wid
        } else {
            ledger.get_or_create_worker_id(miner_addr)
        }
    } else {
        session.worker_id
    };

    if !is_shadow_mirror && ((nonce >> 32) as u32) != expected_worker_id {
        state.total_shares_rejected.fetch_add(1, Ordering::Relaxed);
        return (
            vec![json!({
                "id": id,
                "result": false,
                "error": {
                    "code": -32005,
                    "message": format!(
                        "Nonce slice violation: upper 32 bits ({}) do not match assigned worker ID ({})",
                        nonce >> 32,
                        expected_worker_id
                    )
                }
            })],
            None,
        );
    }

    let share_diff = state.config.share_difficulty.max(1);
    let protocol_max_digest = U256::MAX >> 12;
    let max_share_digest = state
        .config
        .max_share_digest
        .unwrap_or_else(|| U256::MAX / U256::from(share_diff))
        .min(protocol_max_digest);
    let protocol_min_digest = U256::from(1u64) << 64;

    let sol_for_verify = solution_hex.clone();
    let verify_res = {
        let Ok(_permit) = state.verify_semaphore.clone().acquire_owned().await else {
            return (
                vec![json!({
                    "id": id,
                    "result": false,
                    "error": { "code": -32011, "message": "Pool verifier busy, retry shortly" }
                })],
                None,
            );
        };
        match tokio::task::spawn_blocking(move || {
            verify_share(current_challenge, nonce, &sol_for_verify, Some(max_share_digest))
        })
        .await
        {
            Ok(r) => r,
            Err(_) => {
                return (
                    vec![json!({
                        "id": id,
                        "result": false,
                        "error": { "code": -32603, "message": "Internal verifier error" }
                    })],
                    None,
                );
            }
        }
    };
    if !verify_res.valid {
        state.total_shares_rejected.fetch_add(1, Ordering::Relaxed);
        if verify_res.below_difficulty {
            return (
                vec![json!({
                    "id": id,
                    "result": false,
                    "error": {
                        "code": -32010,
                        "message": verify_res.error.unwrap_or_else(|| "Share digest exceeds pool difficulty target".to_string())
                    }
                })],
                None,
            );
        }
        if !is_shadow_mirror {
            session.consecutive_invalid += 1;
            if session.consecutive_invalid >= 5 {
                return (
                    Vec::new(),
                    Some("Terminated: 5 consecutive invalid collision proofs"),
                );
            }
        }
        return (
            vec![json!({
                "id": id,
                "result": false,
                "error": {
                    "code": -32002,
                    "message": verify_res.error.unwrap_or_else(|| "Invalid PoW solution".to_string())
                }
            })],
            None,
        );
    }
    session.consecutive_invalid = 0;

    let digest_b256 = verify_res.digest_b256.expect("valid verify_share sets digest_b256");
    let digest_hex = verify_res.digest_hex.expect("valid verify_share sets digest_hex");
    if U256::from_be_bytes(digest_b256.0) < protocol_min_digest {
        state.total_shares_rejected.fetch_add(1, Ordering::Relaxed);
        return (
            vec![json!({
                "id": id,
                "result": false,
                "error": { "code": -32010, "message": "Share digest below protocol MIN_DIGEST" }
            })],
            None,
        );
    }

    if let Some(claimed) = claimed_digest_hex {
        if claimed.to_lowercase() != digest_hex.to_lowercase() {
            state.total_shares_rejected.fetch_add(1, Ordering::Relaxed);
            return (
                vec![json!({
                    "id": id,
                    "result": false,
                    "error": { "code": -32003, "message": "Claimed digest does not match verified digest" }
                })],
                None,
            );
        }
    }

    let zero_bits = count_leading_zero_bits(digest_b256);
    let (share_multiplier, bonus_tier) =
        compute_roast_share_bonus(zero_bits, state.config.solo_floor_bits);
    let effective_diff = share_diff.saturating_mul(share_multiplier);

    if let Some(pg) = &state.pg {
        if !is_shadow_mirror && !pg.has_queue_capacity() {
            state.total_shares_rejected.fetch_add(1, Ordering::Relaxed);
            return (
                vec![json!({
                    "id": id,
                    "result": false,
                    "error": { "code": -32011, "message": "Pool busy, retry shortly" }
                })],
                None,
            );
        }
    }

    let rec_info = {
        let mut ledger = state.ledger.write().expect("ledger lock");
        ledger.record_share(round, miner_addr, nonce, solution_hex.clone(), digest_b256, effective_diff)
    };

    if rec_info.is_duplicate {
        state.total_shares_rejected.fetch_add(1, Ordering::Relaxed);
        return (
            vec![json!({
                "id": id,
                "result": false,
                "error": { "code": -32004, "message": rec_info.error.unwrap_or_else(|| "Duplicate share".to_string()) }
            })],
            None,
        );
    }

    state.total_shares_accepted.fetch_add(1, Ordering::Relaxed);

    // Allocate worker_id & persist/register only after first valid Equi-X PoW share (CRITICAL-02)
    let mut newly_assigned_notify: Option<Value> = None;
    if !is_shadow_mirror && session.worker_id == 0 {
        let assigned_id = state
            .ledger
            .write()
            .expect("ledger lock")
            .get_or_create_worker_id(miner_addr);
        session.worker_id = assigned_id;
        if let Some(pg) = &state.pg {
            let pg_clone = Arc::clone(pg);
            let checksum = miner_addr.to_checksum(None);
            tokio::spawn(async move {
                let _ = pg_clone.upsert_worker_id(&checksum, assigned_id, now_ms()).await;
            });
        }
        // On-chain registration is strictly serialized by Tier-2 sync_pending_workers_to_chain (R3-HIGH-01)
        let job = state.job.read().expect("job lock");
        if job.current_round >= 0 && job.current_seed != B256::ZERO {
            newly_assigned_notify = Some(json!({
                "id": null,
                "method": "mining.notify",
                "params": [
                    job.current_round,
                    format!("0x{}", hex::encode(job.current_seed.as_slice())),
                    format!("0x{}", hex::encode(job.current_challenge.as_slice())),
                    state.config.vault_address.to_checksum(None),
                    state.config.share_difficulty.max(1),
                    assigned_id
                ]
            }));
        }
    }

    if let Some(pg) = &state.pg {
        let checksum = miner_addr.to_checksum(None);
        pg.enqueue_share(round, &checksum, nonce, &solution_hex, &digest_hex, effective_diff, now_ms());
    }

    let mut out_replies = vec![json!({
        "id": id,
        "result": {
            "accepted": true,
            "digest": digest_hex,
            "zeroBits": zero_bits,
            "shareMultiplier": share_multiplier,
            "effectiveDifficulty": effective_diff,
            "bonusTier": bonus_tier,
            "isTop8": rec_info.is_top8,
            "isMotherlode": rec_info.is_motherlode,
            "rank": rec_info.current_rank
        },
        "error": null
    })];
    if let Some(notify) = newly_assigned_notify {
        out_replies.push(notify);
    }
    (out_replies, None)
}

async fn build_round_manifest(state: &AppState, round_num: u64) -> Option<Value> {
    if let Some(cached) = get_cached_manifest(state, round_num) {
        return Some(cached);
    }
    let mut tree_opt = get_cached_proof_tree(state, round_num);
    let (ml_winner, ml_winners) = {
        let ledger = state.ledger.read().expect("ledger lock");
        let ml_w = ledger.get_motherlode_winner(round_num);
        let ml_ws = ledger.get_motherlode_winners(round_num);
        (ml_w, ml_ws)
    };

    let mut total_wei = U256::ZERO;
    let mut leaves_json: Vec<Value> = Vec::new();

    if tree_opt.is_none() {
        if let Some(pg) = &state.pg {
            if let Ok(all) = pg.get_all_round_settlements(round_num).await {
                if !all.is_empty() {
                    let elements: Vec<MerkleElement> = all
                        .into_iter()
                        .map(|s| MerkleElement {
                            miner: s.miner,
                            amount: s.amount_wei,
                        })
                        .collect();
                    let built = MerkleTree::new(elements);
                    insert_cached_proof_tree(state, round_num, built.clone());
                    tree_opt = Some(built);
                }
            }
        }
    }

    let tree = tree_opt?;
    for (i, elem) in tree.leaves.iter().enumerate() {
        total_wei += elem.amount;
        let proof_hex: Vec<String> = tree
            .get_proof(i)
            .ok()?
            .into_iter()
            .map(|p| format!("0x{}", hex::encode(p.as_slice())))
            .collect();
        leaves_json.push(json!({
            "index": i,
            "miner": elem.miner.to_checksum(None),
            "amountWei": elem.amount.to_string(),
            "proof": proof_hex
        }));
    }

    let finders_json: Vec<Value> = ml_winners
        .iter()
        .map(|w| {
            json!({
                "miner": w.miner,
                "nonce": w.nonce.to_string(),
                "digest": w.digest_hex
            })
        })
        .collect();

    let manifest = json!({
        "version": "xbux-manifest/v1",
        "payoutScheme": state.config.payout_scheme,
        "round": round_num,
        "vaultAddress": state.config.vault_address.to_checksum(None),
        "tokenAddress": state.config.token_address.to_checksum(None),
        "merkleRoot": format!("0x{}", hex::encode(tree.root.as_slice())),
        "totalMiners": leaves_json.len(),
        "poolDistributableWei": total_wei.to_string(),
        "motherlode": {
            "hit": ml_winner.is_some(),
            "finder": ml_winner.as_ref().map(|w| w.miner.clone()),
            "nonce": ml_winner.as_ref().map(|w| w.nonce.to_string()),
            "digest": ml_winner.as_ref().map(|w| w.digest_hex.clone()),
            "goldenCount": ml_winners.len(),
            "finders": finders_json
        },
        "settledAt": now_ms(),
        "leaves": leaves_json
    });
    insert_cached_manifest(state, round_num, manifest.clone());
    Some(manifest)
}
