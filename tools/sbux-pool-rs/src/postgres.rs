use std::collections::HashMap;
use std::sync::Arc;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use alloy_primitives::{Address, B256, U256};
use tokio::sync::{mpsc, oneshot, RwLock};
use tokio_postgres::{Client, NoTls};

use crate::crypto::parse_hex_exact;
use crate::ledger::AllocationRow;

/// Canonical immutable contract deployment scope bound into Postgres `ledger_meta`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ContractScope {
    pub chain_id: String,
    pub token_address: String,
    pub vault_address: String,
    pub genesis: String,
}

impl ContractScope {
    pub fn new(
        chain_id: u64,
        token_address: Address,
        vault_address: Address,
        genesis: u64,
    ) -> Result<Self, String> {
        if chain_id == 0 {
            return Err("Invalid chain_id for contract scope: must be > 0".to_string());
        }
        if token_address == Address::ZERO {
            return Err("Invalid token_address for contract scope: must be non-zero".to_string());
        }
        if vault_address == Address::ZERO {
            return Err("Invalid vault_address for contract scope: must be non-zero".to_string());
        }
        if genesis == 0 {
            return Err("Invalid genesis for contract scope: must be > 0".to_string());
        }
        Ok(Self {
            chain_id: chain_id.to_string(),
            token_address: format!("{:#x}", token_address).to_lowercase(),
            vault_address: format!("{:#x}", vault_address).to_lowercase(),
            genesis: genesis.to_string(),
        })
    }

    pub fn verify_rows(&self, rows: &[(String, String)]) -> Result<(), String> {
        let mut map = HashMap::new();
        for (k, v) in rows {
            map.insert(k.as_str(), v.to_lowercase());
        }
        let expected = [
            ("chain_id", self.chain_id.to_lowercase()),
            ("token_address", self.token_address.to_lowercase()),
            ("vault_address", self.vault_address.to_lowercase()),
            ("genesis", self.genesis.to_lowercase()),
        ];
        for (k, exp) in &expected {
            match map.get(k) {
                Some(actual) if actual == exp => {}
                actual => {
                    return Err(format!(
                        "FATAL: Postgres ledger_meta scope mismatch for key '{}': stored={:?}, expected='{}'",
                        k, actual, exp
                    ));
                }
            }
        }
        Ok(())
    }
}

#[derive(Debug, Clone)]
pub struct PgSettlement {
    pub round: u64,
    pub miner: Address,
    pub amount_wei: U256,
    pub leaf_index: u32,
    pub claimed: bool,
    pub claim_tx: Option<String>,
}

#[derive(Debug, Clone)]
pub struct PgRoundMeta {
    pub round: u64,
    pub status: String,
    pub merkle_root: Option<String>,
    pub submit_tx: Option<String>,
    pub settle_tx: Option<String>,
}

#[derive(Debug, Clone)]
struct QueuedShare {
    round: i64,
    miner: String,
    nonce: String,
    solution: String,
    digest_hex: String,
    difficulty: i64,
    timestamp_ms: i64,
}

enum FlushCmd {
    Share(QueuedShare),
    FlushNow(oneshot::Sender<()>),
}

/// High-scale async PostgreSQL persistence client with batched share ingestion & auto-reconnect.
pub struct PostgresStore {
    database_url: String,
    client: Arc<RwLock<Arc<Client>>>,
    tx: mpsc::Sender<FlushCmd>,
}

impl PostgresStore {
    async fn connect_raw(database_url: &str) -> Result<Arc<Client>, tokio_postgres::Error> {
        let (client, connection) = tokio_postgres::connect(database_url, NoTls).await?;
        tokio::spawn(async move {
            if let Err(e) = connection.await {
                eprintln!("[Postgres] Connection closed: {}", e);
            }
        });
        Ok(Arc::new(client))
    }

    pub async fn connect(database_url: &str) -> Result<Self, tokio_postgres::Error> {
        let client = Self::connect_raw(database_url).await?;
        let client_slot = Arc::new(RwLock::new(Arc::clone(&client)));
        let (tx, rx) = mpsc::channel(10_000);

        let store = Self {
            database_url: database_url.to_string(),
            client: Arc::clone(&client_slot),
            tx,
        };

        if let Err(e) = store.init_schema().await {
            eprintln!("[Postgres] Schema initialization warning: {}", e);
        }

        let db_url_bg = store.database_url.clone();
        tokio::spawn(async move {
            run_batch_flusher(db_url_bg, client_slot, rx).await;
        });

        Ok(store)
    }

    async fn get_client(&self) -> Result<Arc<Client>, String> {
        let current = Arc::clone(&*self.client.read().await);
        if !current.is_closed() {
            return Ok(current);
        }
        let mut guard = self.client.write().await;
        if !guard.is_closed() {
            return Ok(Arc::clone(&*guard));
        }
        let fresh = Self::connect_raw(&self.database_url)
            .await
            .map_err(|e| format!("Postgres reconnect failed: {}", e))?;
        *guard = Arc::clone(&fresh);
        Ok(fresh)
    }

    async fn init_schema(&self) -> Result<(), String> {
        let client = self.get_client().await?;
        client
            .batch_execute(
                r#"
                CREATE TABLE IF NOT EXISTS ledger_meta (
                    key TEXT PRIMARY KEY,
                    value TEXT NOT NULL
                );

                CREATE TABLE IF NOT EXISTS miners (
                    address TEXT PRIMARY KEY,
                    worker_id INTEGER UNIQUE,
                    total_shares BIGINT DEFAULT 0,
                    last_seen BIGINT
                );

                CREATE TABLE IF NOT EXISTS shares (
                    id BIGSERIAL PRIMARY KEY,
                    round BIGINT NOT NULL,
                    miner TEXT NOT NULL,
                    nonce TEXT NOT NULL,
                    solution TEXT NOT NULL,
                    digest TEXT NOT NULL,
                    difficulty BIGINT NOT NULL,
                    timestamp BIGINT NOT NULL,
                    UNIQUE(round, nonce),
                    UNIQUE(round, digest)
                );

                CREATE INDEX IF NOT EXISTS idx_shares_round ON shares(round);
                CREATE INDEX IF NOT EXISTS idx_shares_round_miner ON shares(round, miner);

                CREATE TABLE IF NOT EXISTS rounds (
                    round BIGINT PRIMARY KEY,
                    status TEXT NOT NULL,
                    total_shares BIGINT DEFAULT 0,
                    total_miners INTEGER DEFAULT 0,
                    merkle_root TEXT,
                    submit_tx TEXT,
                    settle_tx TEXT,
                    settled_at BIGINT
                );

                CREATE TABLE IF NOT EXISTS settlements (
                    round BIGINT NOT NULL,
                    miner TEXT NOT NULL,
                    amount_wei TEXT NOT NULL,
                    leaf_index INTEGER DEFAULT 0,
                    claimed BOOLEAN DEFAULT FALSE,
                    claim_tx TEXT,
                    PRIMARY KEY (round, miner)
                );
                "#,
            )
            .await
            .map_err(|e| format!("Schema init error: {}", e))?;

        Ok(())
    }

    /// Ensures the Postgres ledger is permanently bound to `(chain_id, token_address, vault_address, genesis)`.
    /// Concurrent-safe (`INSERT ... ON CONFLICT DO NOTHING` + re-`SELECT` verify) and fails closed on mismatch.
    pub async fn ensure_contract_scope(
        &self,
        chain_id: u64,
        token_address: Address,
        vault_address: Address,
        genesis: u64,
    ) -> Result<(), String> {
        let scope = ContractScope::new(chain_id, token_address, vault_address, genesis)?;
        let client = self.get_client().await?;

        client
            .batch_execute(
                "CREATE TABLE IF NOT EXISTS ledger_meta (
                    key TEXT PRIMARY KEY,
                    value TEXT NOT NULL
                );",
            )
            .await
            .map_err(|e| format!("Failed to ensure ledger_meta table: {}", e))?;

        let entries = [
            ("chain_id", scope.chain_id.as_str()),
            ("token_address", scope.token_address.as_str()),
            ("vault_address", scope.vault_address.as_str()),
            ("genesis", scope.genesis.as_str()),
        ];

        for (k, v) in entries {
            client
                .execute(
                    "INSERT INTO ledger_meta (key, value) VALUES ($1, $2) ON CONFLICT (key) DO NOTHING",
                    &[&k, &v],
                )
                .await
                .map_err(|e| format!("Failed to stamp ledger_meta '{}': {}", k, e))?;
        }

        let rows = client
            .query(
                "SELECT key, value FROM ledger_meta WHERE key IN ('chain_id', 'token_address', 'vault_address', 'genesis')",
                &[],
            )
            .await
            .map_err(|e| format!("Failed to query ledger_meta: {}", e))?;

        let pairs: Vec<(String, String)> = rows
            .into_iter()
            .map(|r| (r.get::<_, String>(0), r.get::<_, String>(1)))
            .collect();

        scope.verify_rows(&pairs)
    }

    /// Non-blocking O(1) capacity check so Stratum can apply backpressure before crediting RAM (R3-MED-03).
    pub fn has_queue_capacity(&self) -> bool {
        self.tx.capacity() > 0
    }

    /// Non-blocking O(1) enqueue of verified share for batched UNNEST flush into PostgreSQL.
    #[allow(clippy::too_many_arguments)]
    pub fn enqueue_share(
        &self,
        round: u64,
        miner: &str,
        nonce: u64,
        solution: &str,
        digest_hex: &str,
        difficulty: u64,
        timestamp_ms: u64,
    ) {
        if self.tx.try_send(FlushCmd::Share(QueuedShare {
            round: round as i64,
            miner: miner.to_string(),
            nonce: nonce.to_string(),
            solution: solution.to_string(),
            digest_hex: digest_hex.to_string(),
            difficulty: difficulty as i64,
            timestamp_ms: timestamp_ms as i64,
        })).is_err() {
            eprintln!("[Postgres] Share ingestion queue full (10,000); dropping buffered share for Round #{}", round);
        }
    }

    /// Forces immediate flush of all queued shares to PostgreSQL before critical settlement steps.
    pub async fn flush_now(&self) {
        let (ack_tx, ack_rx) = oneshot::channel();
        if self.tx.send(FlushCmd::FlushNow(ack_tx)).await.is_ok() {
            let _ = ack_rx.await;
        }
    }

    pub async fn upsert_worker_id(
        &self,
        miner: &str,
        worker_id: u32,
        timestamp_ms: u64,
    ) -> Result<(), String> {
        let client = self.get_client().await?;
        client
            .execute(
                "INSERT INTO miners (address, worker_id, total_shares, last_seen)
                 VALUES ($1, $2, 0, $3)
                 ON CONFLICT (address) DO UPDATE SET
                   worker_id = COALESCE(miners.worker_id, EXCLUDED.worker_id),
                   last_seen = EXCLUDED.last_seen",
                &[&miner, &(worker_id as i32), &(timestamp_ms as i64)],
            )
            .await
            .map_err(|e| format!("upsert_worker_id failed: {}", e))?;
        Ok(())
    }

    /// Hydrates all miner addresses and deterministic worker IDs from PostgreSQL on startup.
    pub async fn load_workers(&self) -> Result<Vec<(Address, u32)>, String> {
        let client = self.get_client().await?;
        let rows = client
            .query(
                "SELECT address, worker_id FROM miners WHERE worker_id IS NOT NULL ORDER BY worker_id ASC",
                &[],
            )
            .await
            .map_err(|e| format!("load_workers failed: {}", e))?;

        let mut out = Vec::with_capacity(rows.len());
        for r in rows {
            let addr_str: String = r.get(0);
            let wid: i32 = r.get(1);
            if wid > 0 {
                if let Ok(addr) = addr_str.parse::<Address>() {
                    out.push((addr, wid as u32));
                }
            }
        }
        Ok(out)
    }

    /// Hydrates shares for a round on startup so a mid-round restart preserves Top-8 & PPLNS weights.
    pub async fn load_round_shares(
        &self,
        round: u64,
    ) -> Result<Vec<(Address, u64, String, B256, u64)>, String> {
        let client = self.get_client().await?;
        let rows = client
            .query(
                "SELECT miner, nonce, solution, digest, difficulty FROM shares WHERE round = $1 ORDER BY id ASC",
                &[&(round as i64)],
            )
            .await
            .map_err(|e| format!("load_round_shares failed: {}", e))?;

        let mut out = Vec::with_capacity(rows.len());
        for r in rows {
            let miner_str: String = r.get(0);
            let nonce_str: String = r.get(1);
            let sol_str: String = r.get(2);
            let digest_str: String = r.get(3);
            let diff: i64 = r.get(4);

            let Ok(addr) = miner_str.parse::<Address>() else { continue };
            let Ok(nonce) = nonce_str.parse::<u64>() else { continue };
            let Ok(dig_bytes) = parse_hex_exact::<32>(&digest_str) else { continue };
            out.push((addr, nonce, sol_str, B256::from(dig_bytes), diff.max(1) as u64));
        }
        Ok(out)
    }

    /// Loads round submission & settlement tracking states from Postgres `rounds`.
    pub async fn load_round_statuses(&self) -> Result<(Vec<u64>, Vec<u64>), String> {
        let client = self.get_client().await?;
        let rows = client
            .query(
                "SELECT round, status, submit_tx, settle_tx FROM rounds ORDER BY round ASC",
                &[],
            )
            .await
            .map_err(|e| format!("load_round_statuses failed: {}", e))?;

        let mut submitted = Vec::new();
        let mut settled = Vec::new();
        for r in rows {
            let round_i: i64 = r.get(0);
            if round_i < 0 {
                continue;
            }
            let round_u = round_i as u64;
            let status: String = r.get(1);
            let submit_tx: Option<String> = r.get(2);
            let settle_tx: Option<String> = r.get(3);

            if status.eq_ignore_ascii_case("settled") || settle_tx.is_some() {
                submitted.push(round_u);
                settled.push(round_u);
            } else if status.eq_ignore_ascii_case("submitted") || submit_tx.is_some() {
                submitted.push(round_u);
            } else if status.eq_ignore_ascii_case("unsubmitted") {
                settled.push(round_u);
            }
        }
        Ok((submitted, settled))
    }

    pub async fn mark_round_submitted(&self, round: u64, tx_hash: &str) -> Result<(), String> {
        let client = self.get_client().await?;
        client
            .execute(
                "INSERT INTO rounds (round, status, submit_tx)
                 VALUES ($1, 'submitted', $2)
                 ON CONFLICT (round) DO UPDATE SET
                   status = CASE WHEN rounds.status = 'settled' THEN 'settled' ELSE 'submitted' END,
                   submit_tx = COALESCE(NULLIF($2, ''), rounds.submit_tx)",
                &[&(round as i64), &tx_hash],
            )
            .await
            .map_err(|e| format!("mark_round_submitted failed: {}", e))?;
        Ok(())
    }

    pub async fn mark_round_settled(&self, round: u64, tx_hash: &str) -> Result<(), String> {
        let client = self.get_client().await?;
        let now_sec = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap_or_default()
            .as_secs() as i64;
        client
            .execute(
                "INSERT INTO rounds (round, status, settle_tx, settled_at)
                 VALUES ($1, 'settled', $2, $3)
                 ON CONFLICT (round) DO UPDATE SET
                   status = 'settled',
                   settle_tx = EXCLUDED.settle_tx,
                   settled_at = COALESCE(rounds.settled_at, EXCLUDED.settled_at)",
                &[&(round as i64), &tx_hash, &now_sec],
            )
            .await
            .map_err(|e| format!("mark_round_settled failed: {}", e))?;
        Ok(())
    }

    pub async fn save_settlements(
        &self,
        round: u64,
        merkle_root: &str,
        allocations: &[AllocationRow],
        settle_tx: Option<&str>,
    ) -> Result<(), String> {
        let mut client = self.get_client().await?;
        let mut guard = client;
        // tokio_postgres::Client::transaction requires &mut Client; create a short-lived dedicated client if shared Arc has >1 refs
        let mut temp_client_opt = None;
        if Arc::strong_count(&guard) > 1 {
            let fresh = Self::connect_raw(&self.database_url)
                .await
                .map_err(|e| format!("save_settlements connection error: {}", e))?;
            temp_client_opt = Some(fresh);
        }
        let client_ref = temp_client_opt.as_ref().unwrap_or(&guard);
        let now_sec = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap_or_default()
            .as_secs() as i64;

        let total_shares: i64 = allocations.iter().map(|a| a.shares as i64).sum();
        let total_miners: i32 = allocations.len() as i32;

        client_ref
            .execute(
                "INSERT INTO rounds (round, status, total_shares, total_miners, merkle_root, settle_tx, settled_at)
                 VALUES ($1, 'settled', $2, $3, $4, $5, $6)
                 ON CONFLICT (round) DO UPDATE SET
                   status = 'settled',
                   total_shares = EXCLUDED.total_shares,
                   total_miners = EXCLUDED.total_miners,
                   merkle_root = EXCLUDED.merkle_root,
                   settle_tx = COALESCE(EXCLUDED.settle_tx, rounds.settle_tx),
                   settled_at = EXCLUDED.settled_at",
                &[
                    &(round as i64),
                    &total_shares,
                    &total_miners,
                    &merkle_root,
                    &settle_tx,
                    &now_sec,
                ],
            )
            .await
            .map_err(|e| format!("save_settlements rounds upsert failed: {}", e))?;

        if !allocations.is_empty() {
            let mut rounds_arr: Vec<i64> = Vec::with_capacity(allocations.len());
            let mut miners_arr: Vec<String> = Vec::with_capacity(allocations.len());
            let mut amounts_arr: Vec<String> = Vec::with_capacity(allocations.len());
            let mut indices_arr: Vec<i32> = Vec::with_capacity(allocations.len());

            for (idx, a) in allocations.iter().enumerate() {
                rounds_arr.push(round as i64);
                miners_arr.push(a.miner.clone());
                amounts_arr.push(a.amount_wei.clone());
                indices_arr.push(idx as i32);
            }

            client_ref
                .execute(
                    "INSERT INTO settlements (round, miner, amount_wei, leaf_index, claimed, claim_tx)
                     SELECT r, m, a, idx, FALSE, NULL
                     FROM UNNEST($1::BIGINT[], $2::TEXT[], $3::TEXT[], $4::INTEGER[]) AS t(r, m, a, idx)
                     ON CONFLICT (round, miner) DO UPDATE SET
                       amount_wei = EXCLUDED.amount_wei,
                       leaf_index = EXCLUDED.leaf_index",
                    &[&rounds_arr, &miners_arr, &amounts_arr, &indices_arr],
                )
                .await
                .map_err(|e| format!("save_settlements UNNEST failed: {}", e))?;
        }

        // keep drop explicit
        let _ = &mut guard;
        Ok(())
    }

    pub async fn get_settlement(
        &self,
        round: u64,
        miner: Address,
    ) -> Result<Option<PgSettlement>, String> {
        let client = self.get_client().await?;
        let miner_str = miner.to_checksum(None);
        let row_opt = client
            .query_opt(
                "SELECT round, miner, amount_wei, leaf_index, claimed, claim_tx
                 FROM settlements
                 WHERE round = $1 AND LOWER(miner) = LOWER($2)",
                &[&(round as i64), &miner_str],
            )
            .await
            .map_err(|e| format!("get_settlement failed: {}", e))?;

        let Some(r) = row_opt else {
            return Ok(None);
        };
        let r_round: i64 = r.get(0);
        let r_miner: String = r.get(1);
        let r_amt: String = r.get(2);
        let r_leaf: i32 = r.get(3);
        let r_claimed: bool = r.get(4);
        let r_claim_tx: Option<String> = r.get(5);

        Ok(Some(PgSettlement {
            round: r_round.max(0) as u64,
            miner: r_miner.parse::<Address>().unwrap_or(miner),
            amount_wei: U256::from_str_radix(&r_amt, 10).unwrap_or(U256::ZERO),
            leaf_index: r_leaf.max(0) as u32,
            claimed: r_claimed,
            claim_tx: r_claim_tx,
        }))
    }

    pub async fn get_all_round_settlements(&self, round: u64) -> Result<Vec<PgSettlement>, String> {
        let client = self.get_client().await?;
        let rows = client
            .query(
                "SELECT round, miner, amount_wei, leaf_index, claimed, claim_tx
                 FROM settlements
                 WHERE round = $1
                 ORDER BY leaf_index ASC",
                &[&(round as i64)],
            )
            .await
            .map_err(|e| format!("get_all_round_settlements failed: {}", e))?;

        let mut out = Vec::with_capacity(rows.len());
        for r in rows {
            let r_round: i64 = r.get(0);
            let r_miner: String = r.get(1);
            let r_amt: String = r.get(2);
            let r_leaf: i32 = r.get(3);
            let r_claimed: bool = r.get(4);
            let r_claim_tx: Option<String> = r.get(5);

            if let Ok(addr) = r_miner.parse::<Address>() {
                out.push(PgSettlement {
                    round: r_round.max(0) as u64,
                    miner: addr,
                    amount_wei: U256::from_str_radix(&r_amt, 10).unwrap_or(U256::ZERO),
                    leaf_index: r_leaf.max(0) as u32,
                    claimed: r_claimed,
                    claim_tx: r_claim_tx,
                });
            }
        }
        Ok(out)
    }

    pub async fn get_round_metadata(&self, round: u64) -> Result<Option<PgRoundMeta>, String> {
        let client = self.get_client().await?;
        let row_opt = client
            .query_opt(
                "SELECT round, status, merkle_root, submit_tx, settle_tx FROM rounds WHERE round = $1",
                &[&(round as i64)],
            )
            .await
            .map_err(|e| format!("get_round_metadata failed: {}", e))?;

        Ok(row_opt.map(|r| PgRoundMeta {
            round: r.get::<_, i64>(0).max(0) as u64,
            status: r.get(1),
            merkle_root: r.get(2),
            submit_tx: r.get(3),
            settle_tx: r.get(4),
        }))
    }

    pub async fn mark_settlement_claimed(
        &self,
        round: u64,
        miner: Address,
        tx_hash: &str,
    ) -> Result<(), String> {
        let client = self.get_client().await?;
        let miner_str = miner.to_checksum(None);
        client
            .execute(
                "UPDATE settlements
                 SET claimed = TRUE, claim_tx = $1
                 WHERE round = $2 AND LOWER(miner) = LOWER($3)",
                &[&tx_hash, &(round as i64), &miner_str],
            )
            .await
            .map_err(|e| format!("mark_settlement_claimed failed: {}", e))?;
        Ok(())
    }

    pub async fn prune_old_shares(&self, current_round: u64, keep_last_rounds: u64) {
        if current_round <= keep_last_rounds {
            return;
        }
        let cutoff = (current_round - keep_last_rounds) as i64;
        if let Ok(client) = self.get_client().await {
            let _ = client
                .execute(
                    "DELETE FROM shares
                     WHERE round < $1 AND round IN (SELECT round FROM rounds WHERE status IN ('settled', 'unsubmitted'))",
                    &[&cutoff],
                )
                .await;
        }
    }
}

async fn run_batch_flusher(
    database_url: String,
    client_slot: Arc<RwLock<Arc<Client>>>,
    mut rx: mpsc::Receiver<FlushCmd>,
) {
    let mut buffer: Vec<QueuedShare> = Vec::with_capacity(512);
    let mut tick = tokio::time::interval(Duration::from_secs(1));
    tick.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);

    loop {
        let mut force_acks: Vec<oneshot::Sender<()>> = Vec::new();
        tokio::select! {
            maybe_cmd = rx.recv() => {
                match maybe_cmd {
                    None => {
                        if !buffer.is_empty() {
                            flush_batch(&database_url, &client_slot, &mut buffer).await;
                        }
                        break;
                    }
                    Some(FlushCmd::Share(s)) => {
                        buffer.push(s);
                        while buffer.len() < 500 {
                            match rx.try_recv() {
                                Ok(FlushCmd::Share(more)) => buffer.push(more),
                                Ok(FlushCmd::FlushNow(ack)) => force_acks.push(ack),
                                Err(_) => break,
                            }
                        }
                        if buffer.len() >= 500 || !force_acks.is_empty() {
                            flush_batch(&database_url, &client_slot, &mut buffer).await;
                            for ack in force_acks {
                                let _ = ack.send(());
                            }
                        }
                    }
                    Some(FlushCmd::FlushNow(ack)) => {
                        while let Ok(cmd) = rx.try_recv() {
                            match cmd {
                                FlushCmd::Share(more) => buffer.push(more),
                                FlushCmd::FlushNow(a2) => force_acks.push(a2),
                            }
                        }
                        if !buffer.is_empty() {
                            flush_batch(&database_url, &client_slot, &mut buffer).await;
                        }
                        let _ = ack.send(());
                        for a2 in force_acks {
                            let _ = a2.send(());
                        }
                    }
                }
            }
            _ = tick.tick() => {
                if !buffer.is_empty() {
                    flush_batch(&database_url, &client_slot, &mut buffer).await;
                }
            }
        }
    }
}

async fn flush_batch(
    database_url: &str,
    client_slot: &Arc<RwLock<Arc<Client>>>,
    buffer: &mut Vec<QueuedShare>,
) {
    if buffer.is_empty() {
        return;
    }

    let mut client = Arc::clone(&*client_slot.read().await);
    if client.is_closed() {
        match PostgresStore::connect_raw(database_url).await {
            Ok(fresh) => {
                *client_slot.write().await = Arc::clone(&fresh);
                client = fresh;
            }
            Err(e) => {
                eprintln!("[Postgres] Flush reconnect failed (keeping {} shares buffered): {}", buffer.len(), e);
                if buffer.len() > 25_000 {
                    buffer.drain(..buffer.len() - 25_000);
                }
                return;
            }
        }
    }

    let n = buffer.len();
    let mut rounds: Vec<i64> = Vec::with_capacity(n);
    let mut miners: Vec<String> = Vec::with_capacity(n);
    let mut nonces: Vec<String> = Vec::with_capacity(n);
    let mut solutions: Vec<String> = Vec::with_capacity(n);
    let mut digests: Vec<String> = Vec::with_capacity(n);
    let mut diffs: Vec<i64> = Vec::with_capacity(n);
    let mut timestamps: Vec<i64> = Vec::with_capacity(n);

    let mut miner_deltas: HashMap<String, (i64, i64)> = HashMap::new();

    for s in buffer.iter() {
        rounds.push(s.round);
        miners.push(s.miner.clone());
        nonces.push(s.nonce.clone());
        solutions.push(s.solution.clone());
        digests.push(s.digest_hex.clone());
        diffs.push(s.difficulty);
        timestamps.push(s.timestamp_ms);

        let entry = miner_deltas.entry(s.miner.clone()).or_insert((0, 0));
        entry.0 += 1;
        if s.timestamp_ms > entry.1 {
            entry.1 = s.timestamp_ms;
        }
    }

    if let Err(e) = client
        .execute(
            "INSERT INTO shares (round, miner, nonce, solution, digest, difficulty, timestamp)
             SELECT * FROM UNNEST($1::BIGINT[], $2::TEXT[], $3::TEXT[], $4::TEXT[], $5::TEXT[], $6::BIGINT[], $7::BIGINT[])
             ON CONFLICT DO NOTHING",
            &[&rounds, &miners, &nonces, &solutions, &digests, &diffs, &timestamps],
        )
        .await
    {
        eprintln!("[Postgres] Batched share insert error: {}", e);
        return;
    }

    let mut agg_miners: Vec<String> = Vec::with_capacity(miner_deltas.len());
    let mut agg_counts: Vec<i64> = Vec::with_capacity(miner_deltas.len());
    let mut agg_ts: Vec<i64> = Vec::with_capacity(miner_deltas.len());
    for (m, (cnt, ts)) in miner_deltas {
        agg_miners.push(m);
        agg_counts.push(cnt);
        agg_ts.push(ts);
    }

    if let Err(e) = client
        .execute(
            "INSERT INTO miners (address, total_shares, last_seen)
             SELECT * FROM UNNEST($1::TEXT[], $2::BIGINT[], $3::BIGINT[])
             ON CONFLICT (address) DO UPDATE SET
               total_shares = miners.total_shares + EXCLUDED.total_shares,
               last_seen = GREATEST(COALESCE(miners.last_seen, 0), EXCLUDED.last_seen)",
            &[&agg_miners, &agg_counts, &agg_ts],
        )
        .await
    {
        eprintln!("[Postgres] Batched miner upsert error: {}", e);
        return;
    }

    buffer.clear();
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_contract_scope_validation_and_mismatch() {
        let token: Address = "0x747B93eCc70aC3F7e8Da655aa20Beee3e51aDb8E".parse().unwrap();
        let vault: Address = "0xBB05D8eA307C06F5325C32303f058aE3d909d41b".parse().unwrap();
        let scope = ContractScope::new(84532, token, vault, 1795223279).unwrap();

        assert_eq!(scope.token_address, "0x747b93ecc70ac3f7e8da655aa20beee3e51adb8e");
        assert_eq!(scope.vault_address, "0xbb05d8ea307c06f5325c32303f058ae3d909d41b");

        let matching = vec![
            ("chain_id".to_string(), "84532".to_string()),
            ("token_address".to_string(), "0x747B93eCc70aC3F7e8Da655aa20Beee3e51aDb8E".to_string()),
            ("vault_address".to_string(), "0xbb05d8ea307c06f5325c32303f058ae3d909d41b".to_string()),
            ("genesis".to_string(), "1795223279".to_string()),
        ];
        assert!(scope.verify_rows(&matching).is_ok());

        let mismatched = vec![
            ("chain_id".to_string(), "84532".to_string()),
            ("token_address".to_string(), scope.token_address.clone()),
            ("vault_address".to_string(), scope.vault_address.clone()),
            ("genesis".to_string(), "1793336255".to_string()),
        ];
        assert!(scope.verify_rows(&mismatched).is_err());
    }
}
