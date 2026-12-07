# SpaceBux ($XBUX)

Decentralized, browser-based Proof-of-Work cryptocurrency on **Base L2** (`Chain ID: 8453`) with zero pre-mine, zero protocol fees, no admin keys on the token contract, and a hard supply cap of **21,000,000,000 `$XBUX`**.

---

## Core Protocol Design

* **Algorithm:** Memory-hard **Equi-X** (`equix-core` compiled to WebAssembly) running locally in browser WebWorkers, verified on-chain via `EquiXVerifier.sol` using EVM precompile `0x09` (BLAKE2F).
* **Epochs ("Proof-of-Roast"):** 8-hour rounds (`28,800s`) with a 15-minute (`900s`) transit grace settlement window.
* **The Smoother Curve:**
  * Era 1 emits 33.333% of supply (`7,000,000,000 $XBUX`) across `4,380` rounds (~4 years).
  * Emissions decay by 1/3 each era ($\sum_{e=0}^{63} \frac{1}{3}(2/3)^e \to 21\text{B Cap}$), followed by a perpetual Era 65+ Hydrological Reservoir tail.
* **Adaptive Throttling (`SqrtEmaThrottle.sol`):** Concave square-root throttle (2% floor, 100% at `100,000` phone-equivalents) + 30-day asymmetric `2 * emaWeight` ramp cap to blunt sudden hashrate spikes.
* **90% / 10% Emission Split & Motherlode:** 90% goes to the Top-8 KMV routine work pool each round; 10% siphons into the **Motherlode** vault, unlocked on rare digests (`d <= type(uint256).max >> 44`).

---

## Mining Modes

1. **Solo Brewing:** Submit Top-8 proofs directly on-chain (`SpaceBuxToken.sol`) via EOA, Session Gas Tank, or Paymaster.
2. **Syndicate Pool (`XBUXPoolVaultV3` · 20/80):** Zero-fee pooled mining with cryptographic Merkle share proofs; 80% of any Motherlode hit is shared proportionally via PPLNS and 20% goes to the finder.
3. **Hunter Pool (`XBUXPoolVaultV3` · 100/0):** Zero-fee pooled mining for routine rewards with 100% of any Motherlode bounty awarded directly to the finder.

---

## Repository Layout

* `contracts/` — Solidity contracts (`SpaceBuxToken.sol`, `SqrtEmaThrottle.sol`, `EquiXVerifier.sol`, `XBUXPoolVaultV3.sol`), deployment scripts, and Hardhat tests.
* `web/` — Static Web3 frontend, WebAssembly Equi-X worker (`miner-worker.js`, `equix_core.wasm`), and IndexedDB proof cache.
* `tools/equix-core/` — Rust Equi-X solver/verifier core.
* `tools/sbux-pool-rs/` — Rust + PostgreSQL Stratum-Lite WebSocket coordinator & Merkle settler.

---

## Verification & Testing

```bash
# Smart contracts
cd contracts && npm install && npx hardhat test

# Frontend & adversarial state-machine tests
node tools/test_wallet_modal.js
NODE_PATH=contracts/node_modules node tools/test_adversarial_gauntlet.js

# Rust pool unit tests
cd tools/sbux-pool-rs && cargo test
```
