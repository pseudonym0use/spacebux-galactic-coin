// Space Bucks ($XBUX) Web Mining Worker
// Engine: Tevador's Authentic Equi-X Memory-Hard Wagner Collision Search (equix_core.wasm)
// Architecture: Static WebAssembly, Memory Bounded < 32 MB Heap

let wasmInstance = null;
let wasmExports = null;
let challengePtr = 0;
let solutionPtr = 0;
let digestPtr = 0;
let isWasmReady = false;

// Initialize Static WebAssembly Core (equix_core.wasm)
async function initEquiXWasm(providedBytes) {
    if (isWasmReady) return true;
    try {
        let bytes = providedBytes;
        if (!bytes) {
            if (typeof fetch !== 'undefined') {
                const response = await fetch('equix_core.wasm?v=2.2', { credentials: 'same-origin' });
                if (!response.ok) throw new Error(`HTTP ${response.status}: ${response.statusText}`);
                bytes = await response.arrayBuffer();
            } else if (typeof require !== 'undefined') {
                const fs = require('fs');
                const path = require('path');
                bytes = fs.readFileSync(path.join(__dirname, 'equix_core.wasm'));
            }
        }

        if (!bytes || bytes.byteLength === 0) {
            throw new Error("No Wasm bytes available to instantiate");
        }

        const wasmModule = await WebAssembly.instantiate(bytes, { env: {} });
        wasmInstance = wasmModule.instance;
        wasmExports = wasmInstance.exports;

        challengePtr = wasmExports.equix_alloc(32);
        solutionPtr = wasmExports.equix_alloc(16);
        digestPtr = wasmExports.equix_alloc(32);
        isWasmReady = true;
        return true;
    } catch (err) {
        console.error("[WORKER] Failed to instantiate equix_core.wasm:", err);
        self.postMessage({
            type: 'error',
            message: 'WebAssembly instantiation error: ' + (err.message || err)
        });
        return false;
    }
}

let isMining = false;

self.onmessage = async function (e) {
    const { action, challengeHex, minerHex, targetHex, startNonce, threadId, wasmBytes, workerId } = e.data;

    if (action === 'start') {
        isMining = true;

        if (!isWasmReady) {
            const ok = await initEquiXWasm(wasmBytes);
            if (!ok) {
                isMining = false;
                return;
            }
        }

        mineLoop(challengeHex, minerHex, targetHex, BigInt(startNonce), threadId, workerId ? Number(workerId) : 0);
    } else if (action === 'stop') {
        isMining = false;
    }
};

function hexToBytes(hex) {
    if (hex.startsWith('0x') || hex.startsWith('0X')) hex = hex.slice(2);
    const bytes = new Uint8Array(hex.length / 2);
    for (let i = 0; i < bytes.length; i++) {
        bytes[i] = parseInt(hex.substr(i * 2, 2), 16);
    }
    return bytes;
}

function mineLoop(challengeHex, minerHex, targetHex, startNonce, threadId, workerId = 0) {
    const challengeBytes = hexToBytes(challengeHex);
    const targetBigInt = BigInt(targetHex);

    // Deterministic 64-bit Nonce Slicing (REC-38 / Phase 1)
    let baseNonce = 0n;
    let localCounter = startNonce & 0xffffffffn;
    if (workerId && workerId > 0) {
        baseNonce = BigInt(workerId) << 32n;
    }
    let nonce = baseNonce | localCounter;

    let hashesSinceReport = 0;
    let lastReportTime = performance.now();

    // Prepare Wasm challenge memory in Equi-X mode
    if (!isWasmReady) {
        self.postMessage({
            type: 'error',
            message: 'Fatal: equix_core.wasm not ready in mining loop',
            threadId: threadId
        });
        isMining = false;
        return;
    }
    new Uint8Array(wasmExports.memory.buffer, challengePtr, 32).set(challengeBytes);

    function batch() {
        if (!isMining) return;

        // Execute batch of nonces in tight loop before cooperative event loop yield (CHAOS-06)
        const BATCH_SIZE = 16;
        for (let step = 0; step < BATCH_SIZE; step++) {
            let digestBigInt = 0n;
            let solHex = "0x";

            const nonceU64 = nonce & 0xffffffffffffffffn;
            // Attempt authentic Wagner collision search
            const foundCollision = wasmExports.equix_solve(challengePtr, nonceU64, solutionPtr);
            if (foundCollision === 1) {
                // Verify and compute PoW digest via BLAKE2F precompile emulation
                const valid = wasmExports.equix_verify(challengePtr, nonceU64, solutionPtr, digestPtr);
                if (valid === 1) {
                    const dBytes = new Uint8Array(wasmExports.memory.buffer, digestPtr, 32);
                    const sBytes = new Uint8Array(wasmExports.memory.buffer, solutionPtr, 16);

                    for (let b = 0; b < 32; b++) {
                        digestBigInt = (digestBigInt << 8n) | BigInt(dBytes[b]);
                    }
                    solHex = '0x' + Array.from(sBytes).map(b => b.toString(16).padStart(2, '0')).join('');
                }
            }

            // Check if solution satisfies target difficulty
            if (digestBigInt > 0n && digestBigInt < targetBigInt) {
                const hashHex = '0x' + digestBigInt.toString(16).padStart(64, '0');
                self.postMessage({
                    type: 'found',
                    nonce: nonce.toString(),
                    hash: hashHex,
                    solution: solHex,
                    challenge: challengeHex,
                    threadId: threadId
                });
                // Continuous Mining: Do NOT stop worker! Continue advancing nonces smoothly.
            }

            if (workerId && workerId > 0) {
                localCounter = (localCounter + 1n) & 0xffffffffn;
                nonce = baseNonce | localCounter;
            } else {
                nonce++;
            }
            hashesSinceReport++;

            if (!isMining) break;
        }

        const now = performance.now();
        if (now - lastReportTime >= 500) {
            const dt = (now - lastReportTime) / 1000;
            const hps = hashesSinceReport / dt;
            self.postMessage({
                type: 'telemetry',
                hashes: hashesSinceReport,
                hps: hps,
                threadId: threadId
            });
            hashesSinceReport = 0;
            lastReportTime = now;
        }

        // Cooperative yield to event loop
        setTimeout(batch, 0);
    }

    batch();
}
