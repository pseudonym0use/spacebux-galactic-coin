use std::collections::{HashMap, HashSet};
use std::str::FromStr;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::Arc;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use alloy_primitives::{keccak256, Address, Bytes, B256, U256};
use alloy_rlp::{Encodable, Header, EMPTY_LIST_CODE};
use alloy_sol_types::{sol, SolCall};
use k256::ecdsa::SigningKey;
use serde_json::{json, Value};
use tokio::sync::Mutex;

use crate::crypto::compute_challenge;
use crate::ledger::{motherlode_target, Top8Entry};
use crate::postgres::PostgresStore;
use crate::shadow::{AppState, BroadcastEvent};

sol! {
    // SpaceBucksToken / SpaceBuxSqrtEma ABI
    function currentRound() external view returns (uint256);
    function closedRounds() external view returns (uint256);
    function seed(uint256 r) external view returns (bytes32);
    function weightOf(uint256 r, address recipient) external view returns (uint256);
    function totalRoundWeight(uint256 r) external view returns (uint256);
    function roundEmission(uint256 r) external view returns (uint256);
    function roundSparkBounty(uint256 r) external view returns (uint256);
    function roundRoutineRain(uint256 r) external view returns (uint256);
    function roundSettledRoutine(uint256 r) external view returns (uint256);
    function hasMotherlode(uint256 r, address recipient) external view returns (bool);
    function motherlodeHits(uint256 r, address recipient) external view returns (uint256);
    function roundMotherlodePayoutPerWinner(uint256 r) external view returns (uint256);
    function totalGoldenNonces(uint256 r) external view returns (uint256);
    function lastSettledMotherlodeRound() external view returns (uint256);
    function previewReward(uint256 r, address recipient) external view returns (uint256 routineReward, uint256 motherlodeReward);
    function roundDuration() external view returns (uint256);
    function genesis() external view returns (uint256);
    function submissionGracePeriod() external view returns (uint256);
    function pokeSeed() external;
    function settleMotherlodeBatch(uint256 maxRounds) external;

    // XBUXPoolVaultV2 / V3 ABI
    function guardian() external view returns (address);
    function nextWorkerId() external view returns (uint32);
    function getWorkerId(address miner) external view returns (uint32);
    function getWorkerAddress(uint32 workerId) external view returns (address);
    function registerWorkerFor(address miner) external returns (uint32);
    function submitWork(uint256 r, uint256[8] calldata _nonces, bytes[8] calldata solutions) external;
    function submitWorkWithRegistration(
        uint256 r,
        uint256[8] calldata _nonces,
        bytes[8] calldata solutions,
        address[] calldata minersToRegister,
        uint32[] calldata expectedWorkerIds
    ) external;
    function settleRound(uint256 r, bytes32 root) external;
    function settleRound(uint256 r, bytes32 root, address finder) external;
    function settlements(uint256 r) external view returns (
        bytes32 merkleRoot,
        uint256 routineTokensClaimable,
        uint256 motherlodePotTotal,
        uint256 finderBountyAmount,
        address motherlodeFinder,
        bool settled,
        bool finderClaimed
    );

    struct PermitClaim {
        address miner;
        address relayer;
        uint256 roundId;
        uint256 grossReward;
        uint256 relayerFeeXbux;
        uint256 deadline;
    }
    function claimWithPermit(PermitClaim calldata claimData, bytes32[] calldata proof, bytes calldata signature) external;

    struct FinderPermitClaim {
        address finder;
        address relayer;
        uint256 roundId;
        uint256 grossReward;
        uint256 relayerFeeXbux;
        uint256 deadline;
    }
    function claimFinderBountyWithPermit(FinderPermitClaim calldata claimData, bytes calldata signature) external;
}

#[derive(Debug, Clone)]
pub struct RelayerConfig {
    pub rpc_urls: Vec<String>,
    pub chain_id: u64,
    pub token_address: Address,
    pub vault_address: Address,
    pub private_key_hex: String,
    pub keep_last_rounds: u64,
    pub permit_only: bool,
}

#[derive(Debug, Clone)]
pub struct ContractTiming {
    pub genesis: u64,
    pub round_duration: u64,
    pub submission_grace_period: u64,
}

/// Pooled async Ethereum JSON-RPC client using reqwest (rustls-tls) with RPC failover.
#[derive(Clone)]
pub struct JsonRpcClient {
    urls: Vec<String>,
    http: reqwest::Client,
    req_id: Arc<AtomicU64>,
}

impl JsonRpcClient {
    pub fn new(urls: Vec<String>) -> Self {
        let cleaned: Vec<String> = urls
            .into_iter()
            .map(|u| u.trim().to_string())
            .filter(|u| !u.is_empty())
            .collect();
        let http = reqwest::Client::builder()
            .connect_timeout(Duration::from_secs(5))
            .timeout(Duration::from_secs(15))
            .pool_max_idle_per_host(16)
            .build()
            .unwrap_or_else(|_| reqwest::Client::new());
        Self {
            urls: if cleaned.is_empty() {
                vec!["https://sepolia.base.org".to_string()]
            } else {
                cleaned
            },
            http,
            req_id: Arc::new(AtomicU64::new(1)),
        }
    }

    pub async fn request(&self, method: &str, params: Value) -> Result<Value, String> {
        let id = self.req_id.fetch_add(1, Ordering::Relaxed);
        let body = json!({
            "jsonrpc": "2.0",
            "id": id,
            "method": method,
            "params": params
        })
        .to_string();

        let mut last_err = String::from("No RPC URLs configured");
        for url in &self.urls {
            match self.post_single(url, &body).await {
                Ok(resp_str) => {
                    let parsed: Value = match serde_json::from_str(&resp_str) {
                        Ok(v) => v,
                        Err(e) => {
                            let preview: String = resp_str.chars().take(200).collect();
                            last_err = format!("RPC JSON parse error from {}: {} (body={})", url, e, preview);
                            continue;
                        }
                    };
                    if let Some(err_obj) = parsed.get("error").filter(|v| !v.is_null()) {
                        let code = err_obj.get("code").and_then(|v| v.as_i64()).unwrap_or(0);
                        let msg = err_obj
                            .get("message")
                            .and_then(|v| v.as_str())
                            .unwrap_or("Unknown RPC error");
                        let data = err_obj.get("data").and_then(|v| v.as_str()).unwrap_or("");
                        let full = if data.is_empty() {
                            format!("RPC error on {}: {}", method, msg)
                        } else {
                            format!("RPC error on {}: {} ({})", method, msg, data)
                        };
                        let msg_lower = msg.to_ascii_lowercase();
                        let is_deterministic_revert = code == 3
                            || msg_lower.contains("execution reverted")
                            || msg_lower.contains("revert")
                            || msg_lower.contains("already known")
                            || msg_lower.contains("nonce too low");
                        if is_deterministic_revert {
                            return Err(full);
                        }
                        last_err = full;
                        continue;
                    }
                    if let Some(res) = parsed.get("result") {
                        return Ok(res.clone());
                    }
                    last_err = format!("Missing result field from {}", url);
                }
                Err(e) => {
                    last_err = e;
                }
            }
        }
        Err(last_err)
    }

    async fn post_single(&self, url: &str, body: &str) -> Result<String, String> {
        let resp = self
            .http
            .post(url)
            .header("Content-Type", "application/json")
            .body(body.to_owned())
            .send()
            .await
            .map_err(|e| format!("HTTP POST {} failed: {}", url, e))?;

        let status = resp.status();
        let text = resp
            .text()
            .await
            .map_err(|e| format!("HTTP body read error from {}: {}", url, e))?;

        if !status.is_success() && text.is_empty() {
            return Err(format!("HTTP POST {} failed with status {}", url, status));
        }
        Ok(text)
    }

    pub async fn eth_call(&self, to: Address, calldata: &[u8]) -> Result<Vec<u8>, String> {
        let call_obj = json!({
            "to": format!("{:#x}", to),
            "data": format!("0x{}", hex::encode(calldata))
        });
        let res = self.request("eth_call", json!([call_obj, "latest"])).await?;
        let hex_str = res
            .as_str()
            .ok_or_else(|| "eth_call did not return hex string".to_string())?;
        hex::decode(hex_str.trim_start_matches("0x"))
            .map_err(|e| format!("Invalid eth_call return hex: {}", e))
    }

    pub async fn eth_call_from(
        &self,
        from: Address,
        to: Address,
        calldata: &[u8],
    ) -> Result<Vec<u8>, String> {
        let call_obj = json!({
            "from": format!("{:#x}", from),
            "to": format!("{:#x}", to),
            "data": format!("0x{}", hex::encode(calldata))
        });
        let res = self.request("eth_call", json!([call_obj, "latest"])).await?;
        let hex_str = res
            .as_str()
            .ok_or_else(|| "eth_call did not return hex string".to_string())?;
        hex::decode(hex_str.trim_start_matches("0x"))
            .map_err(|e| format!("Invalid eth_call return hex: {}", e))
    }

    pub async fn get_transaction_count_pending(&self, addr: Address) -> Result<u64, String> {
        let res = self
            .request(
                "eth_getTransactionCount",
                json!([format!("{:#x}", addr), "pending"]),
            )
            .await?;
        parse_rpc_u64(&res)
    }

    pub async fn estimate_gas(
        &self,
        from: Address,
        to: Address,
        calldata: &[u8],
    ) -> Result<u64, String> {
        let call_obj = json!({
            "from": format!("{:#x}", from),
            "to": format!("{:#x}", to),
            "value": "0x0",
            "data": format!("0x{}", hex::encode(calldata))
        });
        let res = self.request("eth_estimateGas", json!([call_obj])).await?;
        parse_rpc_u64(&res)
    }

    pub async fn get_fee_params(&self, bump_pct: u128) -> Result<(u128, u128), String> {
        let blk = self
            .request("eth_getBlockByNumber", json!(["latest", false]))
            .await?;
        let base_fee = blk
            .get("baseFeePerGas")
            .and_then(|v| v.as_str())
            .and_then(|s| parse_hex_u128(s).ok())
            .unwrap_or(1_000_000);

        let prio_res = self.request("eth_maxPriorityFeePerGas", json!([])).await;
        let base_prio = prio_res
            .ok()
            .and_then(|v| v.as_str().and_then(|s| parse_hex_u128(s).ok()))
            .unwrap_or(1_000_000)
            .max(100_000);

        let priority_fee = (base_prio * bump_pct) / 100;
        let max_fee = ((base_fee * 2 + base_prio) * bump_pct) / 100;
        Ok((priority_fee.max(100_000), max_fee.max(priority_fee)))
    }

    pub async fn send_raw_transaction(&self, raw_tx: &[u8]) -> Result<B256, String> {
        let hex_tx = format!("0x{}", hex::encode(raw_tx));
        let res = self.request("eth_sendRawTransaction", json!([hex_tx])).await?;
        let hash_str = res
            .as_str()
            .ok_or_else(|| "eth_sendRawTransaction missing hash".to_string())?;
        B256::from_str(hash_str).map_err(|e| format!("Invalid tx hash '{}': {}", hash_str, e))
    }

    pub async fn wait_for_receipt(
        &self,
        tx_hash: B256,
        timeout_secs: u64,
    ) -> Result<B256, String> {
        let hash_hex = format!("{:#x}", tx_hash);
        let deadline = tokio::time::Instant::now() + Duration::from_secs(timeout_secs);
        loop {
            if let Ok(res) = self
                .request("eth_getTransactionReceipt", json!([&hash_hex]))
                .await
            {
                if !res.is_null() {
                    let status_ok = res
                        .get("status")
                        .and_then(|v| v.as_str())
                        .map(|s| parse_hex_u64(s).unwrap_or(0) == 1)
                        .unwrap_or(false);
                    if !status_ok {
                        return Err(format!("Transaction reverted on-chain (tx: {})", hash_hex));
                    }
                    return Ok(tx_hash);
                }
            }
            if tokio::time::Instant::now() >= deadline {
                return Err(format!(
                    "Transaction confirmation timed out after {}s (tx: {})",
                    timeout_secs, hash_hex
                ));
            }
            tokio::time::sleep(Duration::from_millis(1200)).await;
        }
    }
}

fn parse_hex_u64(s: &str) -> Result<u64, String> {
    u64::from_str_radix(s.trim_start_matches("0x"), 16)
        .map_err(|e| format!("Bad hex u64 '{}': {}", s, e))
}

fn parse_hex_u128(s: &str) -> Result<u128, String> {
    u128::from_str_radix(s.trim_start_matches("0x"), 16)
        .map_err(|e| format!("Bad hex u128 '{}': {}", s, e))
}

fn parse_rpc_u64(val: &Value) -> Result<u64, String> {
    if let Some(s) = val.as_str() {
        return parse_hex_u64(s);
    }
    val.as_u64()
        .ok_or_else(|| format!("Expected hex/int u64, got {}", val))
}

/// Pure-Rust EIP-1559 Type-2 (0x02) transaction signer using secp256k1 + alloy-rlp.
pub fn derive_address(signing_key: &SigningKey) -> Address {
    let verifying = signing_key.verifying_key();
    let uncompressed = verifying.to_encoded_point(false);
    let hash = keccak256(&uncompressed.as_bytes()[1..]);
    Address::from_slice(&hash[12..])
}

#[allow(clippy::too_many_arguments)]
pub fn sign_eip1559_tx(
    signing_key: &SigningKey,
    chain_id: u64,
    nonce: u64,
    max_priority_fee_per_gas: u128,
    max_fee_per_gas: u128,
    gas_limit: u64,
    to: Address,
    value: U256,
    data: &[u8],
) -> Result<Vec<u8>, String> {
    let mut fields_buf = Vec::new();
    chain_id.encode(&mut fields_buf);
    nonce.encode(&mut fields_buf);
    max_priority_fee_per_gas.encode(&mut fields_buf);
    max_fee_per_gas.encode(&mut fields_buf);
    gas_limit.encode(&mut fields_buf);
    to.encode(&mut fields_buf);
    value.encode(&mut fields_buf);
    data.encode(&mut fields_buf);
    fields_buf.push(EMPTY_LIST_CODE); // empty EIP-2930 accessList []

    let mut unsigned_tx = Vec::with_capacity(1 + 4 + fields_buf.len());
    unsigned_tx.push(0x02);
    Header {
        list: true,
        payload_length: fields_buf.len(),
    }
    .encode(&mut unsigned_tx);
    unsigned_tx.extend_from_slice(&fields_buf);

    let sighash = keccak256(&unsigned_tx);
    let (sig, recid) = signing_key
        .sign_prehash_recoverable(sighash.as_slice())
        .map_err(|e| format!("secp256k1 sign failed: {}", e))?;

    let y_parity: u8 = if recid.is_y_odd() { 1 } else { 0 };
    let r = U256::from_be_slice(&sig.r().to_bytes());
    let s = U256::from_be_slice(&sig.s().to_bytes());

    let mut sig_buf = fields_buf;
    y_parity.encode(&mut sig_buf);
    r.encode(&mut sig_buf);
    s.encode(&mut sig_buf);

    let mut signed_tx = Vec::with_capacity(1 + 4 + sig_buf.len());
    signed_tx.push(0x02);
    Header {
        list: true,
        payload_length: sig_buf.len(),
    }
    .encode(&mut signed_tx);
    signed_tx.extend_from_slice(&sig_buf);

    Ok(signed_tx)
}

pub struct PoolRelayer {
    pub config: RelayerConfig,
    pub signer_address: Address,
    signing_key: Option<SigningKey>,
    pub rpc: JsonRpcClient,
    pg: Option<Arc<PostgresStore>>,
    priority_lock: Mutex<()>,
    nonce_lock: Mutex<Option<u64>>,
    in_flight_permits: Mutex<HashSet<(u64, Address)>>,
    recent_permit_attempts: Mutex<HashMap<(u64, Address), Instant>>,
    last_poked_round: AtomicU64,
    is_syncing: AtomicBool,
    supports_worker_registry: AtomicBool,
    supports_v3_vault: AtomicBool,
}

impl PoolRelayer {
    pub fn new(
        config: RelayerConfig,
        pg: Option<Arc<PostgresStore>>,
    ) -> Result<Self, String> {
        let rpc = JsonRpcClient::new(config.rpc_urls.clone());
        let key_trimmed = config.private_key_hex.trim().trim_start_matches("0x");
        let (signing_key, signer_address) = if key_trimmed.is_empty() {
            (None, Address::ZERO)
        } else {
            let key_bytes = hex::decode(key_trimmed)
                .map_err(|e| format!("Invalid relayer private key hex: {}", e))?;
            let sk = SigningKey::from_slice(&key_bytes)
                .map_err(|e| format!("Invalid secp256k1 private key: {}", e))?;
            let addr = derive_address(&sk);
            (Some(sk), addr)
        };

        Ok(Self {
            config,
            signer_address,
            signing_key,
            rpc,
            pg,
            priority_lock: Mutex::new(()),
            nonce_lock: Mutex::new(None),
            in_flight_permits: Mutex::new(HashSet::new()),
            recent_permit_attempts: Mutex::new(HashMap::new()),
            last_poked_round: AtomicU64::new(u64::MAX),
            is_syncing: AtomicBool::new(false),
            supports_worker_registry: AtomicBool::new(true),
            supports_v3_vault: AtomicBool::new(false),
        })
    }

    pub fn has_signer(&self) -> bool {
        self.signing_key.is_some()
    }

    pub fn has_coordinator_signer(&self) -> bool {
        self.signing_key.is_some() && !self.config.permit_only
    }

    async fn send_tx_serialized(&self, to: Address, calldata: Vec<u8>) -> Result<B256, String> {
        let sk = self
            .signing_key
            .as_ref()
            .ok_or_else(|| "Relayer private key not configured (read-only mode)".to_string())?;

        // Pre-flight eth_estimateGas catches reverts & determines exact gas limit before assigning nonce
        let estimated = self.rpc.estimate_gas(self.signer_address, to, &calldata).await?;
        let gas_limit = ((estimated as u128 * 125) / 100).max(50_000) as u64;

        let max_retries = 2u128;
        let mut last_err = String::from("Transaction dispatch failed");

        for attempt in 0..=max_retries {
            let bump_pct = 100 + (attempt * 20);
            let tx_hash_res = {
                let mut nonce_guard = self.nonce_lock.lock().await;
                let chain_pending = self
                    .rpc
                    .get_transaction_count_pending(self.signer_address)
                    .await?;
                let nonce = match *nonce_guard {
                    Some(n) if n > chain_pending => n,
                    _ => chain_pending,
                };
                let (prio_fee, max_fee) = self.rpc.get_fee_params(bump_pct).await?;
                let raw = sign_eip1559_tx(
                    sk,
                    self.config.chain_id,
                    nonce,
                    prio_fee,
                    max_fee,
                    gas_limit,
                    to,
                    U256::ZERO,
                    &calldata,
                )?;
                match self.rpc.send_raw_transaction(&raw).await {
                    Ok(h) => {
                        *nonce_guard = Some(nonce + 1);
                        Ok(h)
                    }
                    Err(e) => {
                        *nonce_guard = None;
                        Err(e)
                    }
                }
            };

            match tx_hash_res {
                Ok(h) => return self.rpc.wait_for_receipt(h, 60).await,
                Err(e) => {
                    let lower = e.to_ascii_lowercase();
                    let retryable = lower.contains("nonce too low")
                        || lower.contains("replacement transaction underpriced")
                        || lower.contains("replacement fee too low")
                        || lower.contains("already known");
                    last_err = e;
                    if attempt < max_retries && retryable {
                        tokio::time::sleep(Duration::from_millis((250 * (attempt + 1)) as u64)).await;
                        continue;
                    }
                    return Err(last_err);
                }
            }
        }
        Err(last_err)
    }

    pub async fn fetch_contract_timing(&self) -> Result<ContractTiming, String> {
        let mut last_err = String::from("Timing fetch failed");
        for attempt in 1..=3 {
            let dur_res = self
                .rpc
                .eth_call(self.config.token_address, &roundDurationCall {}.abi_encode())
                .await;
            let gen_res = self
                .rpc
                .eth_call(self.config.token_address, &genesisCall {}.abi_encode())
                .await;
            let grace_res = self
                .rpc
                .eth_call(
                    self.config.token_address,
                    &submissionGracePeriodCall {}.abi_encode(),
                )
                .await;

            match (dur_res, gen_res, grace_res) {
                (Ok(d_raw), Ok(g_raw), Ok(gr_raw)) => {
                    let dur = roundDurationCall::abi_decode_returns(&d_raw)
                        .map_err(|e| format!("ABI decode roundDuration: {}", e))?;
                    let gen = genesisCall::abi_decode_returns(&g_raw)
                        .map_err(|e| format!("ABI decode genesis: {}", e))?;
                    let grace = submissionGracePeriodCall::abi_decode_returns(&gr_raw)
                        .map_err(|e| format!("ABI decode submissionGracePeriod: {}", e))?;
                    let gen_u64 = gen.to::<u64>();
                    if gen_u64 == 0 {
                        return Err("Invalid on-chain genesis == 0".to_string());
                    }
                    return Ok(ContractTiming {
                        genesis: gen_u64,
                        round_duration: dur.to::<u64>(),
                        submission_grace_period: grace.to::<u64>(),
                    });
                }
                (r1, r2, r3) => {
                    last_err = format!(
                        "attempt {}/3 failed (dur={:?}, gen={:?}, grace={:?})",
                        attempt, r1.err(), r2.err(), r3.err()
                    );
                    if attempt < 3 {
                        tokio::time::sleep(Duration::from_millis(1500)).await;
                    }
                }
            }
        }
        Err(last_err)
    }

    /// Reads XBUXPoolVaultV2 on-chain worker registry (`1..nextWorkerId`) and hydrates both RAM and Postgres.
    /// Automatically detects V1 vaults without worker registry and disables redundant registry calls.
    pub async fn sync_onchain_workers(&self, state: &AppState) -> Result<usize, String> {
        let raw_next = match self
            .rpc
            .eth_call(self.config.vault_address, &nextWorkerIdCall {}.abi_encode())
            .await
        {
            Ok(b) => b,
            Err(_) => {
                self.supports_worker_registry.store(false, Ordering::Relaxed);
                println!("[Relayer-RS] Notice: Vault does not implement V2 worker registry; using Postgres worker IDs");
                return Ok(0);
            }
        };
        let next_id = nextWorkerIdCall::abi_decode_returns(&raw_next)
            .map_err(|e| format!("ABI decode nextWorkerId: {}", e))?;

        if let Ok(raw_guardian) = self
            .rpc
            .eth_call(self.config.vault_address, &guardianCall {}.abi_encode())
            .await
        {
            if let Ok(g_addr) = guardianCall::abi_decode_returns(&raw_guardian) {
                if g_addr != Address::ZERO {
                    self.supports_v3_vault.store(true, Ordering::Relaxed);
                    println!(
                        "[Relayer-RS] XBUXPoolVaultV3 detected (guardian={:?}); atomic submitWorkWithRegistration enabled.",
                        g_addr
                    );
                }
            }
        }

        let mut count = 0usize;
        let now = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap_or_default()
            .as_millis() as u64;

        for wid in 1..next_id {
            let call = getWorkerAddressCall { workerId: wid }.abi_encode();
            if let Ok(raw_addr) = self.rpc.eth_call(self.config.vault_address, &call).await {
                if let Ok(addr) = getWorkerAddressCall::abi_decode_returns(&raw_addr) {
                    if addr != Address::ZERO {
                        state
                            .ledger
                            .write()
                            .expect("ledger lock")
                            .force_set_worker_id(addr, wid);
                        if let Some(ref pg) = self.pg {
                            let _ = pg.upsert_worker_id(&addr.to_checksum(None), wid, now).await;
                        }
                        count += 1;
                    }
                }
            }
        }
        Ok(count)
    }

    pub async fn get_current_round_and_seed(&self) -> Result<(u64, B256), String> {
        let raw_r = self
            .rpc
            .eth_call(self.config.token_address, &currentRoundCall {}.abi_encode())
            .await?;
        let cur_round = currentRoundCall::abi_decode_returns(&raw_r)
            .map_err(|e| format!("ABI decode currentRound: {}", e))?;

        let raw_s = self
            .rpc
            .eth_call(
                self.config.token_address,
                &seedCall { r: cur_round }.abi_encode(),
            )
            .await?;
        let seed_val = seedCall::abi_decode_returns(&raw_s)
            .map_err(|e| format!("ABI decode seed: {}", e))?;

        Ok((cur_round.to::<u64>(), seed_val))
    }

    pub async fn check_and_poke_seed(&self) -> Result<bool, String> {
        let _guard = self.priority_lock.lock().await;
        let (cur_round, seed_val) = self.get_current_round_and_seed().await?;
        if seed_val != B256::ZERO {
            return Ok(false);
        }
        if self.last_poked_round.load(Ordering::Relaxed) == cur_round {
            return Ok(false);
        }

        println!("[Relayer-RS] Round #{} is unseeded. Broadcasting pokeSeed()...", cur_round);
        let tx_hash = self
            .send_tx_serialized(self.config.token_address, pokeSeedCall {}.abi_encode())
            .await?;
        println!("[Relayer-RS] pokeSeed confirmed in tx: {:#x}", tx_hash);
        self.last_poked_round.store(cur_round, Ordering::Relaxed);
        Ok(true)
    }

    pub async fn get_worker_id_onchain(&self, miner: Address) -> Result<u32, String> {
        if !self.supports_worker_registry.load(Ordering::Relaxed) {
            return Ok(1);
        }
        let raw = self
            .rpc
            .eth_call(
                self.config.vault_address,
                &getWorkerIdCall { miner }.abi_encode(),
            )
            .await?;
        getWorkerIdCall::abi_decode_returns(&raw)
            .map_err(|e| format!("ABI decode getWorkerId: {}", e))
    }

    pub async fn ensure_worker_registered(&self, miner: Address) -> Result<u32, String> {
        if !self.supports_worker_registry.load(Ordering::Relaxed) {
            return Ok(1);
        }
        let current_id = self.get_worker_id_onchain(miner).await?;
        if current_id > 0 {
            return Ok(current_id);
        }
        println!("[Relayer-RS] Registering worker {:?} on-chain in XBUXPoolVaultV2/V3...", miner);
        let calldata = registerWorkerForCall { miner }.abi_encode();
        let tx_hash = self.send_tx_serialized(self.config.vault_address, calldata).await?;
        println!("[Relayer-RS] Worker {:?} registered in tx: {:#x}", miner, tx_hash);
        self.get_worker_id_onchain(miner).await
    }

    /// Continuously registers PoW-verified Postgres workers on-chain in strict ascending `worker_id`
    /// order so on-chain `nextWorkerId` stays synchronized with Postgres without out-of-order drift (R2-CRITICAL-02).
    pub async fn sync_pending_workers_to_chain(
        &self,
        state: &AppState,
        max_per_tick: usize,
    ) -> Result<usize, String> {
        if !self.has_coordinator_signer() || !self.supports_worker_registry.load(Ordering::Relaxed) {
            return Ok(0);
        }
        let _guard = self.priority_lock.lock().await;
        let raw_next = self
            .rpc
            .eth_call(self.config.vault_address, &nextWorkerIdCall {}.abi_encode())
            .await?;
        let next_onchain_id = nextWorkerIdCall::abi_decode_returns(&raw_next)
            .map_err(|e| format!("ABI decode nextWorkerId: {}", e))?;

        let has_next_in_ram = state
            .ledger
            .read()
            .expect("ledger lock")
            .worker_id_to_miner
            .contains_key(&next_onchain_id);
        if !has_next_in_ram {
            if let Some(ref pg) = self.pg {
                if let Ok(workers) = pg.load_workers().await {
                    let mut ledger = state.ledger.write().expect("ledger lock");
                    for (addr, wid) in workers {
                        if wid >= next_onchain_id {
                            ledger.force_set_worker_id(addr, wid);
                        }
                    }
                }
            }
        }

        let mut pending: Vec<(u32, Address)> = Vec::new();
        {
            let ledger = state.ledger.read().expect("ledger lock");
            for offset in 0..(max_per_tick as u32) {
                let wid = next_onchain_id.saturating_add(offset);
                let Some(&addr) = ledger.worker_id_to_miner.get(&wid) else {
                    break;
                };
                if addr == Address::ZERO {
                    break;
                }
                pending.push((wid, addr));
            }
        }

        let mut registered = 0usize;
        for (wid, addr) in pending {
            let existing = self.get_worker_id_onchain(addr).await.unwrap_or(0);
            if existing > 0 {
                if existing != wid {
                    eprintln!(
                        "[Relayer-RS] Worker ID mismatch detected: addr={:?} postgres_id={} onchain_id={}",
                        addr, wid, existing
                    );
                }
                break;
            }
            println!(
                "[Relayer-RS] Syncing worker #{} ({:?}) sequentially to on-chain vault...",
                wid, addr
            );
            match self.ensure_worker_registered(addr).await {
                Ok(assigned) if assigned == wid => registered += 1,
                Ok(assigned) => {
                    eprintln!(
                        "[Relayer-RS] Sequential worker sync drift: expected #{} got #{} for {:?}",
                        wid, assigned, addr
                    );
                    break;
                }
                Err(e) => {
                    eprintln!("[Relayer-RS] Sequential worker sync error for #{}: {}", wid, e);
                    break;
                }
            }
        }
        Ok(registered)
    }

    pub async fn weight_of(&self, round: u64) -> Result<U256, String> {
        let raw = self
            .rpc
            .eth_call(
                self.config.token_address,
                &weightOfCall {
                    r: U256::from(round),
                    recipient: self.config.vault_address,
                }
                .abi_encode(),
            )
            .await?;
        weightOfCall::abi_decode_returns(&raw)
            .map_err(|e| format!("ABI decode weightOf: {}", e))
    }

    pub async fn closed_rounds(&self) -> Result<u64, String> {
        let raw = self
            .rpc
            .eth_call(self.config.token_address, &closedRoundsCall {}.abi_encode())
            .await?;
        let val = closedRoundsCall::abi_decode_returns(&raw)
            .map_err(|e| format!("ABI decode closedRounds: {}", e))?;
        Ok(val.to::<u64>())
    }

    pub async fn is_vault_settled_onchain(&self, round: u64) -> Result<bool, String> {
        let raw = self
            .rpc
            .eth_call(
                self.config.vault_address,
                &settlementsCall { r: U256::from(round) }.abi_encode(),
            )
            .await?;
        let decoded = settlementsCall::abi_decode_returns(&raw)
            .map_err(|e| format!("ABI decode settlements: {}", e))?;
        Ok(decoded.settled)
    }

    pub async fn submit_pool_work(
        &self,
        round: u64,
        top8: &[Top8Entry],
        worker_id_to_miner: &std::collections::HashMap<u32, Address>,
    ) -> Result<B256, String> {
        let _guard = self.priority_lock.lock().await;
        if top8.len() != 8 {
            return Err(format!("submit_pool_work requires 8 solutions (got {})", top8.len()));
        }

        // Guarantee strict ascending digest order matching SpaceBucksToken.sol
        let mut sorted = top8.to_vec();
        sorted.sort_by_key(|e| e.digest_u256);

        let ml_target = motherlode_target();
        let mut unregistered_finders: Vec<(u32, Address)> = Vec::new();
        for entry in &sorted {
            if entry.digest_u256 > ml_target {
                break;
            }
            let wid = (entry.nonce >> 32) as u32;
            if wid > 0
                && !unregistered_finders.iter().any(|(_, a)| *a == entry.miner_addr)
                && self.get_worker_id_onchain(entry.miner_addr).await.unwrap_or(0) == 0
            {
                unregistered_finders.push((wid, entry.miner_addr));
            }
        }

        let mut atomic_miners: Vec<Address> = Vec::new();
        let mut atomic_expected_ids: Vec<u32> = Vec::new();
        let mut use_v3_atomic = false;

        if !unregistered_finders.is_empty() {
            let is_v3 = self.supports_v3_vault.load(Ordering::Relaxed);
            if is_v3 {
                if let Ok(raw_next) = self
                    .rpc
                    .eth_call(self.config.vault_address, &nextWorkerIdCall {}.abi_encode())
                    .await
                {
                    if let Ok(next_onchain_id) = nextWorkerIdCall::abi_decode_returns(&raw_next) {
                        let max_wid = unregistered_finders.iter().map(|(w, _)| *w).max().unwrap_or(0);
                        if max_wid >= next_onchain_id {
                            let mut seq: Vec<(u32, Address)> = Vec::new();
                            let mut complete = true;
                            for id in next_onchain_id..=max_wid {
                                if let Some(&addr) = worker_id_to_miner.get(&id) {
                                    seq.push((id, addr));
                                } else if let Some((_, addr)) = unregistered_finders.iter().find(|(w, _)| *w == id) {
                                    seq.push((id, *addr));
                                } else {
                                    complete = false;
                                    break;
                                }
                            }
                            if complete && !seq.is_empty() {
                                if seq.len() <= 8 {
                                    for (wid, addr) in seq {
                                        atomic_expected_ids.push(wid);
                                        atomic_miners.push(addr);
                                    }
                                    use_v3_atomic = !atomic_miners.is_empty();
                                } else if seq.len() <= 32 {
                                    // Register strictly in ascending sequential order (capped at 24 pre-registrations)
                                    let pre_count = seq.len() - 8;
                                    let mut seq_ok = true;
                                    for (wid, addr) in &seq[..pre_count] {
                                        println!(
                                            "[Relayer-RS] Pre-registering gap worker #{} ({:?}) sequentially before V3 atomic batch...",
                                            wid, addr
                                        );
                                        match self.ensure_worker_registered(*addr).await {
                                            Ok(assigned) if assigned == *wid => {}
                                            _ => {
                                                seq_ok = false;
                                                break;
                                            }
                                        }
                                    }
                                    if seq_ok {
                                        for (wid, addr) in &seq[pre_count..] {
                                            atomic_expected_ids.push(*wid);
                                            atomic_miners.push(*addr);
                                        }
                                        use_v3_atomic = !atomic_miners.is_empty();
                                    }
                                } else {
                                    eprintln!(
                                        "[Relayer-RS] WARNING: {} unregistered gap workers before Round #{} Motherlode; refusing out-of-order V3 registration to prevent ID corruption.",
                                        seq.len(), round
                                    );
                                }
                            } else {
                                eprintln!(
                                    "[Relayer-RS] WARNING: Non-contiguous worker ID sequence for Round #{} Motherlode; refusing out-of-order V3 registration.",
                                    round
                                );
                            }
                        }
                    }
                }
            } else {
                for (wid, addr) in &unregistered_finders {
                    println!(
                        "[Relayer-RS] MOTHERLODE HIT: Pre-registering worker #{} ({:?}) on-chain before submitWork...",
                        wid, addr
                    );
                    let _ = self.ensure_worker_registered(*addr).await;
                }
            }
        }

        let mut nonces = [U256::ZERO; 8];
        let mut solutions: [Bytes; 8] = std::array::from_fn(|_| Bytes::new());
        for (i, entry) in sorted.iter().enumerate() {
            nonces[i] = U256::from(entry.nonce);
            let sol_bytes = hex::decode(entry.solution.trim_start_matches("0x"))
                .map_err(|e| format!("Bad Top-8 solution hex: {}", e))?;
            solutions[i] = Bytes::from(sol_bytes);
        }

        let calldata = if use_v3_atomic {
            println!(
                "[Relayer-RS] Submitting 8 solutions + {} atomic V3 worker registration(s) for vault {:#x} on Round #{}...",
                atomic_miners.len(), self.config.vault_address, round
            );
            submitWorkWithRegistrationCall {
                r: U256::from(round),
                _nonces: nonces,
                solutions,
                minersToRegister: atomic_miners,
                expectedWorkerIds: atomic_expected_ids,
            }
            .abi_encode()
        } else {
            println!(
                "[Relayer-RS] Submitting 8 solutions for vault {:#x} on Round #{}...",
                self.config.vault_address, round
            );
            submitWorkCall {
                r: U256::from(round),
                _nonces: nonces,
                solutions,
            }
            .abi_encode()
        };

        let tx_hash = self
            .send_tx_serialized(self.config.vault_address, calldata)
            .await?;
        println!(
            "[Relayer-RS] submitWork confirmed for Round #{} in tx: {:#x}",
            round, tx_hash
        );

        if let Some(ref pg) = self.pg {
            let _ = pg.mark_round_submitted(round, &format!("{:#x}", tx_hash)).await;
        }
        Ok(tx_hash)
    }

    pub async fn ensure_motherlode_settled(&self, round: u64) -> Result<(), String> {
        let required = U256::from(round + 1);
        let raw_last = self
            .rpc
            .eth_call(
                self.config.token_address,
                &lastSettledMotherlodeRoundCall {}.abi_encode(),
            )
            .await?;
        let mut current_last = lastSettledMotherlodeRoundCall::abi_decode_returns(&raw_last)
            .map_err(|e| format!("ABI decode lastSettledMotherlodeRound: {}", e))?;

        if current_last < required {
            println!(
                "[Relayer-RS] lastSettledMotherlodeRound ({}) < required ({}). Calling settleMotherlodeBatch(150)...",
                current_last, required
            );
            while current_last < required {
                let calldata = settleMotherlodeBatchCall {
                    maxRounds: U256::from(150),
                }
                .abi_encode();
                let _ = self
                    .send_tx_serialized(self.config.token_address, calldata)
                    .await?;
                let raw_again = self
                    .rpc
                    .eth_call(
                        self.config.token_address,
                        &lastSettledMotherlodeRoundCall {}.abi_encode(),
                    )
                    .await?;
                current_last = lastSettledMotherlodeRoundCall::abi_decode_returns(&raw_again)
                    .map_err(|e| format!("ABI decode lastSettledMotherlodeRound: {}", e))?;
                println!("[Relayer-RS] Caught up token Motherlode settlement to {}", current_last);
            }
        }
        Ok(())
    }

    pub async fn calculate_vault_reward(&self, round: u64) -> Result<(U256, U256), String> {
        let r_u256 = U256::from(round);
        let preview_call = previewRewardCall {
            r: r_u256,
            recipient: self.config.vault_address,
        }
        .abi_encode();

        if let Ok(raw_p) = self.rpc.eth_call(self.config.token_address, &preview_call).await {
            if let Ok(dec) = previewRewardCall::abi_decode_returns(&raw_p) {
                return Ok((dec.routineReward, dec.motherlodeReward));
            }
        }

        // Manual fallback matching server.js:_calculateVaultReward
        let total_w = totalRoundWeightCall::abi_decode_returns(
            &self
                .rpc
                .eth_call(self.config.token_address, &totalRoundWeightCall { r: r_u256 }.abi_encode())
                .await?,
        )
        .map_err(|e| e.to_string())?;
        let v_weight = self.weight_of(round).await?;
        if total_w.is_zero() || v_weight.is_zero() {
            return Ok((U256::ZERO, U256::ZERO));
        }

        let settled_routine = self
            .rpc
            .eth_call(
                self.config.token_address,
                &roundSettledRoutineCall { r: r_u256 }.abi_encode(),
            )
            .await
            .ok()
            .and_then(|b| roundSettledRoutineCall::abi_decode_returns(&b).ok())
            .filter(|v| !v.is_zero());

        let base_routine = match settled_routine {
            Some(sr) => sr,
            None => {
                let round_em = roundEmissionCall::abi_decode_returns(
                    &self
                        .rpc
                        .eth_call(self.config.token_address, &roundEmissionCall { r: r_u256 }.abi_encode())
                        .await?,
                )
                .map_err(|e| e.to_string())?;
                let spark = self
                    .rpc
                    .eth_call(self.config.token_address, &roundSparkBountyCall { r: r_u256 }.abi_encode())
                    .await
                    .ok()
                    .and_then(|b| roundSparkBountyCall::abi_decode_returns(&b).ok())
                    .unwrap_or(U256::ZERO);
                let siphon = (round_em * U256::from(10)) / U256::from(100);
                round_em.saturating_sub(siphon).saturating_sub(spark)
            }
        };

        let rain = self
            .rpc
            .eth_call(self.config.token_address, &roundRoutineRainCall { r: r_u256 }.abi_encode())
            .await
            .ok()
            .and_then(|b| roundRoutineRainCall::abi_decode_returns(&b).ok())
            .unwrap_or(U256::ZERO);

        let routine_reward = ((base_routine + rain) * v_weight) / total_w;

        let has_ml = hasMotherlodeCall::abi_decode_returns(
            &self
                .rpc
                .eth_call(
                    self.config.token_address,
                    &hasMotherlodeCall {
                        r: r_u256,
                        recipient: self.config.vault_address,
                    }
                    .abi_encode(),
                )
                .await?,
        )
        .unwrap_or(false);

        let mut ml_reward = U256::ZERO;
        if has_ml {
            let per_hit = roundMotherlodePayoutPerWinnerCall::abi_decode_returns(
                &self
                    .rpc
                    .eth_call(
                        self.config.token_address,
                        &roundMotherlodePayoutPerWinnerCall { r: r_u256 }.abi_encode(),
                    )
                    .await?,
            )
            .unwrap_or(U256::ZERO);
            let hits = self
                .rpc
                .eth_call(
                    self.config.token_address,
                    &motherlodeHitsCall {
                        r: r_u256,
                        recipient: self.config.vault_address,
                    }
                    .abi_encode(),
                )
                .await
                .ok()
                .and_then(|b| motherlodeHitsCall::abi_decode_returns(&b).ok())
                .filter(|v| !v.is_zero())
                .unwrap_or(U256::from(1));
            ml_reward = per_hit * hits;
        }

        Ok((routine_reward, ml_reward))
    }

    /// Settles round on XBUXPoolVaultV2 (2-arg settleRound) or V1 fallback (3-arg settleRound).
    pub async fn settle_round_with_guard(
        &self,
        round: u64,
        root: B256,
        finder: Address,
    ) -> Result<B256, String> {
        let _guard = self.priority_lock.lock().await;
        let closed = self.closed_rounds().await?;
        if closed < round + 1 {
            return Err(format!(
                "Round {} transit buffer has not expired yet (closedRounds={}, required={})",
                round,
                closed,
                round + 1
            ));
        }
        self.ensure_motherlode_settled(round).await?;

        let v2_calldata = settleRound_0Call {
            r: U256::from(round),
            root,
        }
        .abi_encode();

        let calldata = if self
            .rpc
            .estimate_gas(self.signer_address, self.config.vault_address, &v2_calldata)
            .await
            .is_ok()
        {
            println!(
                "[Relayer-RS] Settling Round #{} on XBUXPoolVaultV2 {:#x} with root: {:#x}",
                round, self.config.vault_address, root
            );
            v2_calldata
        } else {
            println!(
                "[Relayer-RS] V2 2-arg settleRound unavailable; using V1 3-arg settleRound(r, root, finder={:#x}) on vault {:#x}",
                finder, self.config.vault_address
            );
            settleRound_1Call {
                r: U256::from(round),
                root,
                finder,
            }
            .abi_encode()
        };

        let tx_hash = self
            .send_tx_serialized(self.config.vault_address, calldata)
            .await?;
        println!(
            "[Relayer-RS] settleRound confirmed for Round #{} in tx: {:#x}",
            round, tx_hash
        );

        if let Some(ref pg) = self.pg {
            let _ = pg.mark_round_settled(round, &format!("{:#x}", tx_hash)).await;
        }
        Ok(tx_hash)
    }

    async fn acquire_permit_slot(&self, round: u64, addr: Address) -> Result<(), String> {
        let key = (round, addr);
        let mut inflight = self.in_flight_permits.lock().await;
        if inflight.contains(&key) {
            return Err("Permit relay already in flight for this round and address".to_string());
        }
        let mut recent = self.recent_permit_attempts.lock().await;
        let now = Instant::now();
        recent.retain(|_, t| now.duration_since(*t) < Duration::from_secs(60));
        if let Some(prev) = recent.get(&key) {
            if now.duration_since(*prev) < Duration::from_secs(60) {
                return Err("Permit relay cooldown active (wait 60s before retry)".to_string());
            }
        }
        inflight.insert(key);
        recent.insert(key, now);
        Ok(())
    }

    async fn release_permit_slot(&self, round: u64, addr: Address) {
        let mut inflight = self.in_flight_permits.lock().await;
        inflight.remove(&(round, addr));
    }

    pub async fn relay_claim_permit(
        &self,
        claim: PermitClaim,
        proof: Vec<B256>,
        signature: Bytes,
    ) -> Result<B256, String> {
        let round_u64 = claim.roundId.to::<u64>();
        let miner_addr = claim.miner;

        self.acquire_permit_slot(round_u64, miner_addr).await?;
        let res = async {
            if let Some(ref pg) = self.pg {
                if let Ok(Some(row)) = pg.get_settlement(round_u64, miner_addr).await {
                    if row.claimed {
                        return Err(format!("Round #{} already claimed in pool ledger", round_u64));
                    }
                }
            }

            let calldata = claimWithPermitCall {
                claimData: claim,
                proof,
                signature,
            }
            .abi_encode();

            // Pre-flight eth_call simulation guards relayer ETH from invalid permits (ARGON-09)
            self.rpc
                .eth_call_from(self.signer_address, self.config.vault_address, &calldata)
                .await
                .map_err(|e| format!("Static simulation rejected permit claim: {}", e))?;

            let tx_hash = self
                .send_tx_serialized(self.config.vault_address, calldata)
                .await?;

            if let Some(ref pg) = self.pg {
                let _ = pg
                    .mark_settlement_claimed(round_u64, miner_addr, &format!("{:#x}", tx_hash))
                    .await;
            }
            Ok(tx_hash)
        }
        .await;
        self.release_permit_slot(round_u64, miner_addr).await;
        res
    }

    pub async fn relay_finder_claim_permit(
        &self,
        claim: FinderPermitClaim,
        signature: Bytes,
    ) -> Result<B256, String> {
        let round_u64 = claim.roundId.to::<u64>();
        let finder_addr = claim.finder;

        self.acquire_permit_slot(round_u64, finder_addr).await?;
        let res = async {
            let calldata = claimFinderBountyWithPermitCall {
                claimData: claim,
                signature,
            }
            .abi_encode();

            self.rpc
                .eth_call_from(self.signer_address, self.config.vault_address, &calldata)
                .await
                .map_err(|e| format!("Static simulation rejected finder permit claim: {}", e))?;

            self.send_tx_serialized(self.config.vault_address, calldata)
                .await
        }
        .await;
        self.release_permit_slot(round_u64, finder_addr).await;
        res
    }
}

pub async fn run_relayer_sync_loop(
    state: Arc<AppState>,
    relayer: Arc<PoolRelayer>,
) {
    let mut interval = tokio::time::interval(Duration::from_millis(3500));
    interval.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
    println!("[Relayer-RS] Autonomous Base L2 keeper loop active.");

    loop {
        interval.tick().await;
        if relayer.is_syncing.swap(true, Ordering::SeqCst) {
            continue;
        }

        let tick_res = execute_keeper_tick(&state, &relayer).await;
        if let Err(e) = tick_res {
            eprintln!("[Relayer-RS] Keeper tick notice: {}", e);
        }

        relayer.is_syncing.store(false, Ordering::SeqCst);
    }
}

async fn execute_keeper_tick(state: &AppState, relayer: &PoolRelayer) -> Result<(), String> {
    // 1. Current round & seed synchronization
    let (cur_round, mut cur_seed) = relayer.get_current_round_and_seed().await?;
    if cur_seed == B256::ZERO {
        if relayer.has_coordinator_signer() {
            let _ = relayer.check_and_poke_seed().await;
            let (_, refreshed_seed) = relayer.get_current_round_and_seed().await?;
            cur_seed = refreshed_seed;
        }
        if cur_seed == B256::ZERO {
            return Ok(());
        }
    }

    // 2. Round rollover detection & post-rollover transit grace Top-8 submission
    let closed_count = relayer.closed_rounds().await?;
    let previous_round_opt = {
        let mut job = state.job.write().expect("job lock");
        let prev = job.current_round;
        if prev != cur_round as i64 || job.current_seed != cur_seed {
            let challenge = compute_challenge(
                state.config.chain_id,
                state.config.token_address,
                cur_round,
                cur_seed,
                state.config.vault_address,
            );
            job.current_round = cur_round as i64;
            job.current_seed = cur_seed;
            job.current_challenge = challenge;
            let _ = state.notify_tx.send(BroadcastEvent::NewJob);
            if prev >= 0 {
                Some(prev as u64)
            } else {
                None
            }
        } else {
            None
        }
    };

    // Prune old in-memory round sets on every rollover (R3-MED-03)
    if previous_round_opt.is_some() {
        state
            .ledger
            .write()
            .expect("ledger lock")
            .prune_old_rounds(cur_round, relayer.config.keep_last_rounds);
    }

    // Retry submitWork across the full transit grace window (cur_round > 0 && closed_count <= cur_round - 1)
    let pending_submit_round = if previous_round_opt.is_some() {
        previous_round_opt
    } else if cur_round > 0 && closed_count <= cur_round - 1 {
        Some(cur_round - 1)
    } else {
        None
    };

    if let Some(prev_r) = pending_submit_round {
        let already_submitted = state
            .job
            .read()
            .expect("job lock")
            .submitted_rounds
            .contains(&prev_r);
        if !already_submitted && relayer.has_coordinator_signer() {
            if let Some(ref pg) = state.pg {
                pg.flush_now().await;
            }
            if state.ledger.read().expect("ledger lock").get_total_round_shares(prev_r) == 0 {
                if let Some(ref pg) = state.pg {
                    if let Ok(rows) = pg.load_round_shares(prev_r).await {
                        let mut ledger = state.ledger.write().expect("ledger lock");
                        for (miner, nonce, sol, digest, diff) in rows {
                            let _ = ledger.record_share(prev_r, miner, nonce, sol, digest, diff);
                        }
                    }
                }
            }
            let prev_top8 = state.ledger.read().expect("ledger lock").get_top8(prev_r);
            if prev_top8.len() == 8 {
                let on_chain_w = relayer.weight_of(prev_r).await.unwrap_or(U256::ZERO);
                if on_chain_w > U256::ZERO {
                    state
                        .job
                        .write()
                        .expect("job lock")
                        .submitted_rounds
                        .insert(prev_r);
                } else {
                    let worker_map = state
                        .ledger
                        .read()
                        .expect("ledger lock")
                        .worker_id_to_miner
                        .clone();
                    match relayer.submit_pool_work(prev_r, &prev_top8, &worker_map).await {
                        Ok(_) => {
                            state
                                .job
                                .write()
                                .expect("job lock")
                                .submitted_rounds
                                .insert(prev_r);
                        }
                        Err(e) => {
                            eprintln!("[Relayer-RS] Rollover submitWork error (Round #{}): {}", prev_r, e);
                            if e.contains("Already submitted") || e.contains("AlreadyDone") {
                                state
                                    .job
                                    .write()
                                    .expect("job lock")
                                    .submitted_rounds
                                    .insert(prev_r);
                            }
                        }
                    }
                }
            }
        }
    }

    // 3. Autonomous settlement of closed rounds whose transit grace expired (process up to 1 per tick)
    let scan_start = cur_round.saturating_sub(64);
    for r in scan_start..closed_count {
        let already_settled = state
            .job
            .read()
            .expect("job lock")
            .settled_rounds
            .contains(&r);
        if already_settled {
            continue;
        }

        // Also submit work if daemon restarted mid-transit and previous round is now closed without weight check
        if relayer.is_vault_settled_onchain(r).await.unwrap_or(false) {
            state.job.write().expect("job lock").settled_rounds.insert(r);
            continue;
        }

        let v_weight = relayer.weight_of(r).await.unwrap_or(U256::ZERO);
        if v_weight.is_zero() {
            state.job.write().expect("job lock").settled_rounds.insert(r);
            continue;
        }

        if !relayer.has_coordinator_signer() {
            break;
        }

        // Flush any buffered shares in Postgres queue before finalizing round settlement
        if let Some(ref pg) = state.pg {
            pg.flush_now().await;
        }

        // Ensure round shares exist in RAM ledger (hydrate from Postgres if restarted)
        let has_shares_in_ram = state.ledger.read().expect("ledger lock").get_total_round_shares(r) > 0;
        if !has_shares_in_ram {
            if let Some(ref pg) = state.pg {
                if let Ok(rows) = pg.load_round_shares(r).await {
                    let mut ledger = state.ledger.write().expect("ledger lock");
                    for (miner, nonce, sol, digest, diff) in rows {
                        let _ = ledger.record_share(r, miner, nonce, sol, digest, diff);
                    }
                }
            }
        }

        relayer.ensure_motherlode_settled(r).await?;
        let (routine_amt, ml_amt) = relayer.calculate_vault_reward(r).await?;

        let mut effective_finder_bps = state.config.finder_bounty_bps;
        let ml_winners = if ml_amt > U256::ZERO {
            state.ledger.read().expect("ledger lock").get_motherlode_winners(r)
        } else {
            Vec::new()
        };
        let raw_ml = if !ml_winners.is_empty() {
            Some(ml_winners[0].clone())
        } else if ml_amt > U256::ZERO {
            state.ledger.read().expect("ledger lock").get_motherlode_winner(r)
        } else {
            None
        };

        let mut resolved_finder = Address::ZERO;
        if !ml_winners.is_empty() {
            for w in &ml_winners {
                let wid = (w.nonce >> 32) as u32;
                if wid > 0
                    && relayer.get_worker_id_onchain(w.miner_addr).await.unwrap_or(0) == wid
                    && resolved_finder == Address::ZERO
                {
                    resolved_finder = w.miner_addr;
                }
            }
            if resolved_finder == Address::ZERO {
                println!(
                    "[Relayer-RS] Round #{} Motherlode winner(s) unregistered or zero-slice; rolling 100% ML into routine pool.",
                    r
                );
                effective_finder_bps = 0;
            }
        } else if let Some(ref ml) = raw_ml {
            let wid = (ml.nonce >> 32) as u32;
            if wid > 0 && relayer.get_worker_id_onchain(ml.miner_addr).await.unwrap_or(0) == wid {
                resolved_finder = ml.miner_addr;
            } else {
                println!(
                    "[Relayer-RS] Round #{} Motherlode winner {:?} unregistered or zero-slice; rolling 100% ML into routine pool.",
                    r, ml.miner_addr
                );
                effective_finder_bps = 0;
            }
        }

        // Exact on-chain parity with XBUXPoolVaultV3.sol:439-459 using on-chain totalGoldenNonces & payout per winner (R3-HIGH-03)
        let mut routine_for_pplns = routine_amt;
        let mut ml_for_pplns = ml_amt;
        let mut reported_finder_bounty_override: Option<U256> = None;
        if ml_amt > U256::ZERO && relayer.supports_v3_vault.load(Ordering::Relaxed) {
            let onchain_g = relayer
                .rpc
                .eth_call(
                    relayer.config.vault_address,
                    &totalGoldenNoncesCall { r: U256::from(r) }.abi_encode(),
                )
                .await
                .ok()
                .and_then(|b| totalGoldenNoncesCall::abi_decode_returns(&b).ok())
                .unwrap_or(U256::ZERO);
            let onchain_per_hit = relayer
                .rpc
                .eth_call(
                    relayer.config.token_address,
                    &roundMotherlodePayoutPerWinnerCall { r: U256::from(r) }.abi_encode(),
                )
                .await
                .ok()
                .and_then(|b| roundMotherlodePayoutPerWinnerCall::abi_decode_returns(&b).ok())
                .unwrap_or(U256::ZERO);
            if onchain_g > U256::from(1u64) && onchain_per_hit > U256::ZERO {
                let onchain_raw = (onchain_per_hit * U256::from(state.config.finder_bounty_bps)) / U256::from(10_000u64);
                let mut onchain_finder_bounty = (onchain_raw / onchain_g) * onchain_g;
                let total_minted = routine_amt + ml_amt;
                if onchain_finder_bounty > total_minted {
                    onchain_finder_bounty = total_minted;
                }
                routine_for_pplns = total_minted.saturating_sub(onchain_finder_bounty);
                ml_for_pplns = U256::ZERO;
                effective_finder_bps = 0;
                reported_finder_bounty_override = Some(onchain_finder_bounty);
                eprintln!(
                    "[Relayer-RS] Vault V3 multi-hit exact on-chain parity (Round #{}): onchain_g={} onchain_finder_bounty={} routine_pool={}",
                    r, onchain_g, onchain_finder_bounty, routine_for_pplns
                );
            } else if onchain_g.is_zero() {
                routine_for_pplns = routine_amt + ml_amt;
                ml_for_pplns = U256::ZERO;
                effective_finder_bps = 0;
                reported_finder_bounty_override = Some(U256::ZERO);
            }
        }

        let pplns = state.ledger.write().expect("ledger lock").compute_pplns_allocation(
            r,
            routine_for_pplns,
            effective_finder_bps,
            ml_for_pplns,
        );
        let reported_finder_bounty = reported_finder_bounty_override.unwrap_or(pplns.finder_bounty);

        if pplns.root == B256::ZERO {
            eprintln!("[Relayer-RS] Round #{} has zero recorded off-chain shares; skipping vault settlement.", r);
            break;
        }

        let settle_tx = relayer.settle_round_with_guard(r, pplns.root, resolved_finder).await?;
        let settle_tx_hex = format!("{:#x}", settle_tx);
        if let Some(ref pg) = state.pg {
            let _ = pg
                .save_settlements(
                    r,
                    &format!("{:#x}", pplns.root),
                    &pplns.allocations,
                    Some(&settle_tx_hex),
                )
                .await;
        }
        state.job.write().expect("job lock").settled_rounds.insert(r);

        let _ = state.notify_tx.send(BroadcastEvent::RoundSettled {
            round: r,
            merkle_root: format!("{:#x}", pplns.root),
            routine_tokens_total: routine_amt.to_string(),
            motherlode_tokens_total: ml_amt.to_string(),
            motherlode_finder: format!("{:#x}", resolved_finder),
            finder_bounty_wei: reported_finder_bounty.to_string(),
        });

        break; // Settle at most 1 round per tick
    }

    // 3b. Sequential Tier-2 on-chain worker registration sync AFTER submit/settle (never blocks grace window, R3-HIGH-01)
    if pending_submit_round.is_none() && relayer.has_coordinator_signer() {
        if let Err(e) = relayer.sync_pending_workers_to_chain(state, 4).await {
            eprintln!("[Relayer-RS] Sequential worker sync notice: {}", e);
        }
    }

    // 4. Periodic Postgres & RAM share cleanup for older settled rounds
    if cur_round > 20 && cur_round % 10 == 0 {
        state
            .ledger
            .write()
            .expect("ledger lock")
            .prune_old_rounds(cur_round, relayer.config.keep_last_rounds);
        if let Some(ref pg) = state.pg {
            pg.prune_old_shares(cur_round, relayer.config.keep_last_rounds).await;
        }
    }

    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_sol_abi_selectors_match_solidity() {
        // Verify ABI function selectors match canonical EVM signatures exactly
        assert_eq!(
            &settleRound_0Call::SELECTOR,
            &keccak256(b"settleRound(uint256,bytes32)")[..4]
        );
        assert_eq!(
            &settleRound_1Call::SELECTOR,
            &keccak256(b"settleRound(uint256,bytes32,address)")[..4]
        );
        assert_eq!(
            &submitWorkCall::SELECTOR,
            &keccak256(b"submitWork(uint256,uint256[8],bytes[8])")[..4]
        );
        assert_eq!(
            &guardianCall::SELECTOR,
            &keccak256(b"guardian()")[..4]
        );
        assert_eq!(
            &submitWorkWithRegistrationCall::SELECTOR,
            &keccak256(b"submitWorkWithRegistration(uint256,uint256[8],bytes[8],address[],uint32[])")[..4]
        );
        assert_eq!(
            &pokeSeedCall::SELECTOR,
            &keccak256(b"pokeSeed()")[..4]
        );
        assert_eq!(
            &settleMotherlodeBatchCall::SELECTOR,
            &keccak256(b"settleMotherlodeBatch(uint256)")[..4]
        );
        assert_eq!(
            &registerWorkerForCall::SELECTOR,
            &keccak256(b"registerWorkerFor(address)")[..4]
        );
        assert_eq!(
            &claimWithPermitCall::SELECTOR,
            &keccak256(b"claimWithPermit((address,address,uint256,uint256,uint256,uint256),bytes32[],bytes)")[..4]
        );
        assert_eq!(
            &claimFinderBountyWithPermitCall::SELECTOR,
            &keccak256(b"claimFinderBountyWithPermit((address,address,uint256,uint256,uint256,uint256),bytes)")[..4]
        );
    }

    #[test]
    fn test_eip1559_signing_and_address_derivation() {
        // Hardhat account #0 test vector
        let pk_bytes = hex::decode("ac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80").unwrap();
        let sk = SigningKey::from_slice(&pk_bytes).unwrap();
        let addr = derive_address(&sk);
        assert_eq!(
            addr.to_checksum(None),
            "0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266"
        );

        let to: Address = "0xA283b25AA4a08f8571590255e117aA6a862c86cD".parse().unwrap();
        let raw = sign_eip1559_tx(
            &sk,
            84532,
            0,
            1_000_000,
            2_000_000,
            100_000,
            to,
            U256::ZERO,
            &pokeSeedCall {}.abi_encode(),
        )
        .expect("sign eip1559");

        assert_eq!(raw[0], 0x02);
        assert!(raw.len() > 80);
    }
}
