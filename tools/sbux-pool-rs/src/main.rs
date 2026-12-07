mod crypto;
mod ledger;
mod merkle;
mod postgres;
mod relayer;
mod shadow;
mod stratum;

use std::io::Read;
use std::sync::Arc;

use alloy_primitives::{Address, B256, U256};
use serde::{Deserialize, Serialize};

use crate::crypto::{
    claim_permit_struct_hash, compute_challenge, eip712_domain_separator, eip712_signing_digest,
    finder_claim_permit_struct_hash, parse_hex_exact, verify_share,
};
use crate::ledger::PoolLedger;
use crate::merkle::{hash_leaf, MerkleElement, MerkleTree};
use crate::postgres::PostgresStore;
use crate::shadow::{build_shadow_router, AppState, CoordinatorConfig};
use crate::stratum::run_stratum_server;

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct ParityInput {
    #[serde(default)]
    verify_vectors: Vec<VerifyVectorIn>,
    #[serde(default)]
    pplns_cases: Vec<PplnsCaseIn>,
    #[serde(default)]
    merkle_cases: Vec<MerkleCaseIn>,
    #[serde(default)]
    eip712_cases: Vec<Eip712CaseIn>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct VerifyVectorIn {
    challenge: String,
    nonce: String,
    solution: String,
    #[serde(default)]
    max_share_digest: Option<String>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct VerifyVectorOut {
    valid: bool,
    below_difficulty: bool,
    digest_hex: Option<String>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct PplnsShareIn {
    miner: String,
    nonce: String,
    solution: String,
    digest: String,
    difficulty: u64,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct PplnsCaseIn {
    round: u64,
    gross_routine_reward_wei: String,
    finder_bounty_bps: u64,
    motherlode_pot_wei: String,
    shares: Vec<PplnsShareIn>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct PplnsCaseOut {
    round: u64,
    total_shares: u64,
    pool_distributable_wei: String,
    finder_bounty_wei: String,
    motherlode_finder: String,
    root: String,
    top8: Vec<ledger::Top8Entry>,
    allocations: Vec<ledger::AllocationRow>,
    proofs: Vec<Vec<String>>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct MerkleElementIn {
    miner: String,
    amount_wei: String,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct MerkleCaseIn {
    elements: Vec<MerkleElementIn>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct MerkleCaseOut {
    root: String,
    leaves: Vec<String>,
    proofs: Vec<Vec<String>>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Eip712CaseIn {
    chain_id: u64,
    verifying_contract: String,
    is_finder: bool,
    primary: String,
    relayer: String,
    round_id: String,
    gross_reward: String,
    relayer_fee_xbux: String,
    deadline: String,
    nonce: String,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct Eip712CaseOut {
    domain_separator: String,
    struct_hash: String,
    signing_digest: String,
}

fn run_parity_stdin() {
    let mut input_str = String::new();
    std::io::stdin()
        .read_to_string(&mut input_str)
        .expect("Failed to read stdin");
    let input: ParityInput = serde_json::from_str(&input_str).expect("Invalid parity JSON");

    let verify_out: Vec<VerifyVectorOut> = input
        .verify_vectors
        .into_iter()
        .map(|v| {
            let chal = B256::from(parse_hex_exact::<32>(&v.challenge).expect("bad challenge"));
            let Ok(nonce_u64) = v.nonce.parse::<u64>() else {
                return VerifyVectorOut {
                    valid: false,
                    below_difficulty: false,
                    digest_hex: None,
                };
            };
            let ceiling = v
                .max_share_digest
                .as_deref()
                .map(|s| U256::from_str_radix(s, 10).expect("bad maxShareDigest"));
            let res = verify_share(chal, nonce_u64, &v.solution, ceiling);
            VerifyVectorOut {
                valid: res.valid,
                below_difficulty: res.below_difficulty,
                digest_hex: res.digest_hex,
            }
        })
        .collect();

    let pplns_out: Vec<PplnsCaseOut> = input
        .pplns_cases
        .into_iter()
        .map(|case| {
            let mut ledger = PoolLedger::new();
            for s in case.shares {
                let addr: Address = s.miner.parse().expect("bad miner addr");
                let nonce: u64 = s.nonce.parse().expect("bad nonce");
                let digest = B256::from(parse_hex_exact::<32>(&s.digest).expect("bad digest"));
                let _ = ledger.record_share(case.round, addr, nonce, s.solution, digest, s.difficulty);
            }
            let routine = U256::from_str_radix(&case.gross_routine_reward_wei, 10).expect("bad routine wei");
            let ml = U256::from_str_radix(&case.motherlode_pot_wei, 10).expect("bad ml wei");
            let top8 = ledger.get_top8(case.round);
            let res = ledger.compute_pplns_allocation(case.round, routine, case.finder_bounty_bps, ml);
            let proofs: Vec<Vec<String>> = (0..res.merkle_tree.leaves.len())
                .map(|i| {
                    res.merkle_tree
                        .get_proof(i)
                        .expect("proof")
                        .into_iter()
                        .map(|p| format!("0x{}", hex::encode(p.as_slice())))
                        .collect()
                })
                .collect();

            PplnsCaseOut {
                round: res.round,
                total_shares: res.total_shares,
                pool_distributable_wei: res.pool_distributable.to_string(),
                finder_bounty_wei: res.finder_bounty.to_string(),
                motherlode_finder: res.motherlode_finder.to_checksum(None),
                root: format!("0x{}", hex::encode(res.root.as_slice())),
                top8,
                allocations: res.allocations,
                proofs,
            }
        })
        .collect();

    let merkle_out: Vec<MerkleCaseOut> = input
        .merkle_cases
        .into_iter()
        .map(|case| {
            let elems: Vec<MerkleElement> = case
                .elements
                .into_iter()
                .map(|e| MerkleElement {
                    miner: e.miner.parse().expect("bad miner"),
                    amount: U256::from_str_radix(&e.amount_wei, 10).expect("bad amount"),
                })
                .collect();
            let leaves: Vec<String> = elems
                .iter()
                .map(|e| format!("0x{}", hex::encode(hash_leaf(e.miner, e.amount).as_slice())))
                .collect();
            let tree = MerkleTree::new(elems);
            let proofs: Vec<Vec<String>> = (0..tree.leaves.len())
                .map(|i| {
                    tree.get_proof(i)
                        .expect("proof")
                        .into_iter()
                        .map(|p| format!("0x{}", hex::encode(p.as_slice())))
                        .collect()
                })
                .collect();
            MerkleCaseOut {
                root: format!("0x{}", hex::encode(tree.root.as_slice())),
                leaves,
                proofs,
            }
        })
        .collect();

    let eip712_out: Vec<Eip712CaseOut> = input
        .eip712_cases
        .into_iter()
        .map(|c| {
            let vc: Address = c.verifying_contract.parse().expect("bad verifyingContract");
            let primary: Address = c.primary.parse().expect("bad primary");
            let relayer: Address = c.relayer.parse().expect("bad relayer");
            let round_id = U256::from_str_radix(&c.round_id, 10).expect("bad roundId");
            let gross = U256::from_str_radix(&c.gross_reward, 10).expect("bad gross");
            let fee = U256::from_str_radix(&c.relayer_fee_xbux, 10).expect("bad fee");
            let deadline = U256::from_str_radix(&c.deadline, 10).expect("bad deadline");
            let nonce = U256::from_str_radix(&c.nonce, 10).expect("bad nonce");

            let domain = eip712_domain_separator(c.chain_id, vc);
            let sh = if c.is_finder {
                finder_claim_permit_struct_hash(primary, relayer, round_id, gross, fee, deadline, nonce)
            } else {
                claim_permit_struct_hash(primary, relayer, round_id, gross, fee, deadline, nonce)
            };
            let digest = eip712_signing_digest(domain, sh);
            Eip712CaseOut {
                domain_separator: format!("0x{}", hex::encode(domain.as_slice())),
                struct_hash: format!("0x{}", hex::encode(sh.as_slice())),
                signing_digest: format!("0x{}", hex::encode(digest.as_slice())),
            }
        })
        .collect();

    let out = serde_json::json!({
        "verifyResults": verify_out,
        "pplnsResults": pplns_out,
        "merkleResults": merkle_out,
        "eip712Results": eip712_out,
    });
    println!("{}", serde_json::to_string(&out).expect("serialize parity out"));
}

#[tokio::main]
async fn main() {
    let args: Vec<String> = std::env::args().collect();
    if args.iter().any(|a| a == "--parity-stdin") {
        run_parity_stdin();
        return;
    }

    let get_arg = |flag: &str| -> Option<String> {
        args.windows(2).find(|w| w[0] == flag).map(|w| w[1].clone())
    };

    let ws_port: u16 = get_arg("--ws-port")
        .or_else(|| std::env::var("SBUX_WS_PORT").ok())
        .and_then(|s| s.parse().ok())
        .unwrap_or(3335);
    let http_port: u16 = get_arg("--http-port")
        .or_else(|| std::env::var("SBUX_HTTP_PORT").ok())
        .and_then(|s| s.parse().ok())
        .unwrap_or(3336);
    let max_clients: usize = get_arg("--max-clients")
        .or_else(|| std::env::var("SBUX_MAX_CLIENTS").ok())
        .and_then(|s| s.parse().ok())
        .unwrap_or(2500);
    let chain_id: u64 = get_arg("--chain-id")
        .or_else(|| std::env::var("SBUX_CHAIN_ID").ok())
        .and_then(|s| s.parse().ok())
        .unwrap_or(84532);
    let token_address: Address = get_arg("--token")
        .or_else(|| std::env::var("SBUX_TOKEN_ADDRESS").ok())
        .and_then(|s| s.parse().ok())
        .unwrap_or_else(|| "0x747B93eCc70aC3F7e8Da655aa20Beee3e51aDb8E".parse().unwrap());
    let vault_address: Address = get_arg("--vault")
        .or_else(|| std::env::var("SBUX_VAULT_ADDRESS").ok())
        .and_then(|s| s.parse().ok())
        .unwrap_or_else(|| "0xBB05D8eA307C06F5325C32303f058aE3d909d41b".parse().unwrap());
    let share_difficulty: u64 = get_arg("--share-difficulty")
        .or_else(|| std::env::var("SBUX_SHARE_DIFFICULTY").ok())
        .and_then(|s| s.parse().ok())
        .unwrap_or(4096);
    let solo_floor_bits: u32 = get_arg("--solo-floor-bits")
        .or_else(|| std::env::var("SBUX_SOLO_FLOOR_BITS").ok())
        .and_then(|s| s.parse().ok())
        .unwrap_or(12);
    let finder_bounty_bps: u64 = get_arg("--finder-bounty-bps")
        .or_else(|| std::env::var("SBUX_FINDER_BOUNTY_BPS").ok())
        .and_then(|s| s.parse().ok())
        .unwrap_or(2000);
    let payout_scheme = get_arg("--payout-scheme").unwrap_or_else(|| "prop".to_string());
    let min_relayer_fee_wei: U256 = get_arg("--min-relayer-fee-wei")
        .or_else(|| std::env::var("SBUX_MIN_RELAYER_FEE_WEI").ok())
        .and_then(|s| U256::from_str_radix(&s, 10).ok())
        .unwrap_or(U256::ZERO);
    let keep_last_rounds: u64 = get_arg("--keep-last-rounds")
        .or_else(|| std::env::var("SBUX_KEEP_LAST_ROUNDS").ok())
        .and_then(|s| s.parse().ok())
        .unwrap_or(12);
    let shadow_mode = args.iter().any(|a| a == "--shadow")
        || std::env::var("SBUX_SHADOW_MODE").ok().as_deref() == Some("1");
    let permit_only = args.iter().any(|a| a == "--permit-only");
    let mut genesis: u64 = get_arg("--genesis")
        .or_else(|| std::env::var("SBUX_GENESIS").ok())
        .and_then(|s| s.parse().ok())
        .unwrap_or(0);
    let database_url = get_arg("--database-url").or_else(|| std::env::var("DATABASE_URL").ok());

    let rpc_urls_raw = get_arg("--rpc-url")
        .or_else(|| std::env::var("BASE_RPC_URL").ok())
        .or_else(|| std::env::var("BASE_SEPOLIA_RPC_URL").ok())
        .unwrap_or_else(|| "https://sepolia.base.org".to_string());
    let rpc_urls: Vec<String> = rpc_urls_raw
        .split(',')
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .collect();
    let relayer_key = std::env::var("SBUX_RELAYER_KEY_FILE")
        .or_else(|_| std::env::var("RELAYER_PRIVATE_KEY_FILE"))
        .ok()
        .and_then(|path| std::fs::read_to_string(path.trim()).ok())
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .or_else(|| std::env::var("SBUX_RELAYER_KEY").ok())
        .or_else(|| std::env::var("RELAYER_PRIVATE_KEY").ok())
        .unwrap_or_default();

    let pg_store = match database_url {
        Some(url) if url.starts_with("postgres://") || url.starts_with("postgresql://") => {
            match PostgresStore::connect(&url).await {
                Ok(store) => {
                    println!("[Postgres] Connected successfully (batched ingestion + schema ready).");
                    Some(Arc::new(store))
                }
                Err(e) => {
                    eprintln!("[Postgres] FATAL: Connection failed ({}).", e);
                    if !shadow_mode {
                        std::process::exit(1);
                    }
                    None
                }
            }
        }
        Some(url) if !url.is_empty() => {
            eprintln!("[Postgres] Unsupported DATABASE_URL scheme '{}'; expected postgres://", url);
            None
        }
        _ => None,
    };

    // In primary mode, initialize Relayer first so we can fetch authoritative on-chain timing/genesis
    let relayer_opt = if !shadow_mode {
        let rel_cfg = relayer::RelayerConfig {
            rpc_urls: rpc_urls.clone(),
            chain_id,
            token_address,
            vault_address,
            private_key_hex: relayer_key,
            keep_last_rounds,
            permit_only,
        };
        match relayer::PoolRelayer::new(rel_cfg, pg_store.clone()) {
            Ok(rel) => {
                if rel.has_coordinator_signer() {
                    println!("[Relayer-RS] Active Signer Address: {:#x}", rel.signer_address);
                } else if rel.has_signer() {
                    println!(
                        "[Relayer-RS] Active Permit-Only Edge Signer: {:#x} (coordinator keeper tx disabled)",
                        rel.signer_address
                    );
                } else {
                    println!("[Relayer-RS] No relayer private key set; running in read-only RPC sync mode.");
                }
                if genesis == 0 {
                    match rel.fetch_contract_timing().await {
                        Ok(timing) => {
                            genesis = timing.genesis;
                            println!(
                                "[Stratum-RS] Contract timing loaded: Genesis={}, RoundDuration={}s, GracePeriod={}s",
                                timing.genesis, timing.round_duration, timing.submission_grace_period
                            );
                        }
                        Err(e) => {
                            eprintln!("[Stratum-RS] FATAL: Failed to fetch on-chain timing/genesis: {}", e);
                            std::process::exit(1);
                        }
                    }
                }
                Some(Arc::new(rel))
            }
            Err(e) => {
                eprintln!("[Relayer-RS] FATAL: Initialization failed: {}", e);
                std::process::exit(1);
            }
        }
    } else {
        None
    };

    // Enforce immutable contract deployment scope in PostgreSQL
    if let (Some(ref pg), true) = (&pg_store, genesis > 0) {
        if let Err(err) = pg
            .ensure_contract_scope(chain_id, token_address, vault_address, genesis)
            .await
        {
            eprintln!("[Postgres] {}", err);
            std::process::exit(1);
        }
        println!(
            "[Postgres] Contract scope verified (chain={}, token={:#x}, vault={:#x}, genesis={}).",
            chain_id, token_address, vault_address, genesis
        );
    }

    let config = CoordinatorConfig {
        ws_port,
        http_port,
        max_clients,
        chain_id,
        token_address,
        vault_address,
        share_difficulty,
        max_share_digest: None,
        solo_floor_bits,
        finder_bounty_bps,
        payout_scheme,
        shadow_mode,
        min_relayer_fee_wei,
    };

    let state = AppState::new(config, pg_store.clone());

    // Hydrate workers & round states from Postgres on startup
    if let Some(ref pg) = pg_store {
        if let Ok(workers) = pg.load_workers().await {
            let mut ledger = state.ledger.write().expect("ledger lock");
            for (addr, wid) in &workers {
                ledger.force_set_worker_id(*addr, *wid);
            }
            if !workers.is_empty() {
                println!("[Postgres] Hydrated {} worker IDs from database.", workers.len());
            }
        }
        if let Ok((submitted, settled)) = pg.load_round_statuses().await {
            let mut job = state.job.write().expect("job lock");
            for r in submitted {
                job.submitted_rounds.insert(r);
            }
            for r in settled {
                job.settled_rounds.insert(r);
            }
            println!(
                "[Postgres] Hydrated {} submitted and {} settled round flags.",
                job.submitted_rounds.len(),
                job.settled_rounds.len()
            );
        }
    }

    // Wire Relayer, sync on-chain worker registry & active round job/shares, and launch keeper loop
    if let Some(rel_arc) = relayer_opt {
        let _ = state.relayer.set(Arc::clone(&rel_arc));

        match rel_arc.sync_onchain_workers(&state).await {
            Ok(cnt) if cnt > 0 => {
                println!("[Relayer-RS] Synchronized {} registered workers from on-chain vault.", cnt);
            }
            Ok(_) => {}
            Err(e) => {
                eprintln!("[Relayer-RS] Worker registry sync notice: {}", e);
            }
        }

        if let Ok((cur_round, cur_seed)) = rel_arc.get_current_round_and_seed().await {
            if let Some(ref pg) = pg_store {
                for r in [cur_round.saturating_sub(1), cur_round] {
                    if let Ok(rows) = pg.load_round_shares(r).await {
                        if !rows.is_empty() {
                            let mut ledger = state.ledger.write().expect("ledger lock");
                            for (miner, nonce, sol, digest, diff) in rows {
                                let _ = ledger.record_share(r, miner, nonce, sol, digest, diff);
                            }
                            println!("[Postgres] Hydrated shares for Round #{} into RAM ledger.", r);
                        }
                    }
                }
            }
            if let Ok(w) = rel_arc.weight_of(cur_round).await {
                if !w.is_zero() {
                    state.job.write().expect("job lock").submitted_rounds.insert(cur_round);
                }
            }
            state.update_job(cur_round, cur_seed, None, None);
            println!("[Stratum-RS] Initialized active job: Round #{} (seed={:#x}).", cur_round, cur_seed);
        }

        let st = Arc::clone(&state);
        tokio::spawn(async move {
            relayer::run_relayer_sync_loop(st, rel_arc).await;
        });
    } else if let (Some(round_str), Some(seed_hex)) = (get_arg("--init-round"), get_arg("--init-seed")) {
        // Optional initial job seed from flags/env for standalone tests
        if let (Ok(round), Ok(seed_bytes)) = (round_str.parse::<u64>(), parse_hex_exact::<32>(&seed_hex)) {
            state.update_job(round, B256::from(seed_bytes), None, None);
        }
    } else {
        // Compute challenge for round 0 if zero seed isn't used; otherwise zero until shadow.set_job
        let _ = compute_challenge(chain_id, token_address, 0, B256::ZERO, vault_address);
    }

    let http_router = build_shadow_router(Arc::clone(&state));
    let http_addr = format!("127.0.0.1:{}", http_port);
    let http_listener = tokio::net::TcpListener::bind(&http_addr)
        .await
        .expect("Failed to bind shadow HTTP port");
    println!("[Shadow HTTP] Listening on http://{}", http_addr);

    tokio::select! {
        res = axum::serve(http_listener, http_router) => {
            if let Err(e) = res {
                eprintln!("[Shadow HTTP] Error: {}", e);
            }
        }
        res = run_stratum_server(state) => {
            if let Err(e) = res {
                eprintln!("[Stratum-RS] Error: {}", e);
            }
        }
    }
}
