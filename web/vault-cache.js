/**
 * Space Bucks ($XBUX) Vault Cache & Offline Claim Engine
 * Failsafe 1: Browser-native IndexedDB persistence for mining shares and Merkle settlement receipts.
 * Guarantees miners can verify, audit, and claim their earned pool rewards directly
 * on-chain via MetaMask or Smart Wallet, even if the pool coordinator server is offline or unreachable.
 */

(function () {
    const DB_NAME = 'sbux_vault_cache_v1';
    const DB_VERSION = 1;

    let dbPromise = null;

    function getDB() {
        if (dbPromise) return dbPromise;

        dbPromise = new Promise((resolve, reject) => {
            if (typeof window === 'undefined' || !window.indexedDB) {
                console.warn("[VaultCache] IndexedDB not available in this environment");
                resolve(null);
                return;
            }

            const request = window.indexedDB.open(DB_NAME, DB_VERSION);

            request.onupgradeneeded = (event) => {
                const db = event.target.result;

                // 1. Settled Merkle Receipts Store
                if (!db.objectStoreNames.contains('settled_receipts')) {
                    const receiptStore = db.createObjectStore('settled_receipts', { keyPath: 'id' });
                    receiptStore.createIndex('by_miner', 'miner', { unique: false });
                    receiptStore.createIndex('by_round', 'round', { unique: false });
                    receiptStore.createIndex('by_claimed', 'claimed', { unique: false });
                    receiptStore.createIndex('by_miner_claimed', ['miner', 'claimed'], { unique: false });
                }

                // 2. In-Flight Active Shares Store
                if (!db.objectStoreNames.contains('active_shares')) {
                    const shareStore = db.createObjectStore('active_shares', { keyPath: 'id' });
                    shareStore.createIndex('by_round', 'round', { unique: false });
                    shareStore.createIndex('by_miner', 'miner', { unique: false });
                    shareStore.createIndex('by_timestamp', 'timestamp', { unique: false });
                }
            };

            request.onsuccess = (event) => {
                resolve(event.target.result);
            };

            request.onerror = (event) => {
                console.error("[VaultCache] IndexedDB open error:", event.target.error);
                resolve(null);
            };
        });

        return dbPromise;
    }

    /**
     * Request persistent storage to protect against aggressive browser eviction (iOS Safari / Chrome)
     */
    async function requestPersistence() {
        if (typeof navigator !== 'undefined' && navigator.storage && navigator.storage.persist) {
            try {
                const isPersisted = await navigator.storage.persist();
                console.log(`[VaultCache] Persistent storage granted: ${isPersisted}`);
                return isPersisted;
            } catch (e) {
                console.warn("[VaultCache] Error requesting storage persistence:", e);
            }
        }
        return false;
    }

    /**
     * Make canonical composite key for a settled receipt
     */
    function makeReceiptKey(vaultAddress, round, miner) {
        return `${(vaultAddress || '').toLowerCase()}_${round}_${(miner || '').toLowerCase()}`;
    }

    /**
     * Save or update a settled Merkle proof receipt without clobbering prior claim status
     */
    async function saveReceipt(receipt) {
        const db = await getDB();
        if (!db) return false;

        const normVault = (receipt.vaultAddress || '').toLowerCase();
        const normMiner = (receipt.miner || '').toLowerCase();
        const roundNum = Number(receipt.round);
        const key = makeReceiptKey(normVault, roundNum, normMiner);

        return new Promise((resolve) => {
            try {
                const tx = db.transaction('settled_receipts', 'readwrite');
                const store = tx.objectStore('settled_receipts');
                const existingReq = store.get(key);

                existingReq.onsuccess = () => {
                    const existing = existingReq.result || null;
                    const alreadyClaimed = Boolean(existing && existing.claimed);
                    const incomingClaimed = Boolean(receipt.claimed);

                    const record = {
                        id: key,
                        round: roundNum,
                        vaultAddress: normVault,
                        tokenAddress: (receipt.tokenAddress || (existing && existing.tokenAddress) || '').toLowerCase(),
                        miner: normMiner,
                        amountWei: (alreadyClaimed && existing.amountWei && existing.amountWei !== '0')
                            ? existing.amountWei
                            : (receipt.amountWei || receipt.amount || (existing && existing.amountWei) || '0'),
                        grossAmountWei: receipt.grossAmountWei || (existing && existing.grossAmountWei) || receipt.amountWei || receipt.amount || (existing && existing.amountWei) || '0',
                        relayerFeeWei: receipt.relayerFeeWei || (existing && existing.relayerFeeWei) || '0',
                        merkleProof: Array.isArray(receipt.merkleProof) && receipt.merkleProof.length > 0
                            ? receipt.merkleProof
                            : (Array.isArray(receipt.proof) && receipt.proof.length > 0
                                ? receipt.proof
                                : ((existing && existing.merkleProof) || [])),
                        merkleRoot: receipt.merkleRoot || (existing && existing.merkleRoot) || '',
                        claimed: alreadyClaimed || incomingClaimed,
                        claimType: (existing && existing.claimType) || receipt.claimType || null,
                        claimedAt: (existing && existing.claimedAt) || receipt.claimedAt || null,
                        timestamp: (existing && existing.timestamp) || receipt.timestamp || Date.now(),
                        txHash: (existing && existing.txHash && /^0x[0-9a-fA-F]{64}$/.test(existing.txHash))
                            ? existing.txHash
                            : (receipt.txHash || (existing && existing.txHash) || null)
                    };
                    store.put(record);
                };

                tx.oncomplete = () => resolve(true);
                tx.onerror = (err) => {
                    console.warn("[VaultCache] Error saving receipt:", err);
                    resolve(false);
                };
            } catch (err) {
                console.warn("[VaultCache] Transaction error:", err);
                resolve(false);
            }
        });
    }

    /**
     * Get all receipts (both claimed and unclaimed) for a specific miner
     */
    async function getAllReceipts(miner, vaultAddress = null) {
        const db = await getDB();
        if (!db || !miner) return [];

        const normMiner = miner.toLowerCase();
        const normVault = vaultAddress ? vaultAddress.toLowerCase() : null;

        return new Promise((resolve) => {
            try {
                const tx = db.transaction('settled_receipts', 'readonly');
                const store = tx.objectStore('settled_receipts');
                const index = store.index('by_miner');
                const req = index.getAll(normMiner);

                req.onsuccess = () => {
                    const records = (req.result || []).filter(r => {
                        if (normVault && r.vaultAddress !== normVault) return false;
                        return true;
                    });
                    records.sort((a, b) => b.round - a.round);
                    resolve(records);
                };

                req.onerror = () => resolve([]);
            } catch (e) {
                resolve([]);
            }
        });
    }

    /**
     * Get all unclaimed receipts for a specific miner
     */
    async function getUnclaimedReceipts(miner, vaultAddress = null) {
        const all = await getAllReceipts(miner, vaultAddress);
        return all.filter(r => !r.claimed);
    }

    /**
     * Discover unclaimed pool receipts for any other miner addresses cached in this browser.
     * Used for Cross-Wallet Unclaimed Pool Bounty UX reminder banners.
     */
    async function getUnclaimedReceiptsForOtherMiners(currentMiner, allowedVaults = null) {
        const db = await getDB();
        if (!db) return [];
        const normCurrent = (currentMiner || '').toLowerCase();
        const allowedSet = Array.isArray(allowedVaults) && allowedVaults.length > 0
            ? new Set(allowedVaults.map(v => (v || '').toLowerCase()).filter(Boolean))
            : null;

        return new Promise((resolve) => {
            try {
                const tx = db.transaction('settled_receipts', 'readonly');
                const store = tx.objectStore('settled_receipts');
                const req = store.getAll();

                req.onsuccess = () => {
                    const records = req.result || [];
                    const summaryMap = new Map();

                    for (const r of records) {
                        const m = (r.miner || '').toLowerCase();
                        if (!m || m === normCurrent) continue;
                        if (r.claimed) continue;
                        if (allowedSet) {
                            const rv = (r.vaultAddress || '').toLowerCase();
                            if (!rv || !allowedSet.has(rv)) continue;
                        }

                        if (!summaryMap.has(m)) {
                            summaryMap.set(m, {
                                miner: m,
                                count: 0,
                                totalAmountWei: 0n,
                                rounds: [],
                                vaultAddress: r.vaultAddress || ''
                            });
                        }
                        const entry = summaryMap.get(m);
                        entry.count++;
                        if (!entry.rounds.includes(r.round)) {
                            entry.rounds.push(r.round);
                        }
                        try {
                            entry.totalAmountWei += BigInt(r.amountWei || '0');
                        } catch (_) {}
                    }

                    const list = Array.from(summaryMap.values()).map(s => ({
                        miner: s.miner,
                        count: s.count,
                        totalAmountWei: s.totalAmountWei.toString(),
                        rounds: s.rounds.sort((a, b) => b - a),
                        vaultAddress: s.vaultAddress
                    }));
                    // Sort by total amount descending
                    list.sort((a, b) => (BigInt(b.totalAmountWei) > BigInt(a.totalAmountWei) ? 1 : -1));
                    resolve(list);
                };

                req.onerror = () => resolve([]);
            } catch (e) {
                resolve([]);
            }
        });
    }

    /**
     * Mark a receipt as claimed (and upsert if missing when fallbackDetails are provided)
     */
    async function markClaimed(round, miner, vaultAddress, txHash = null, fallbackDetails = null) {
        const db = await getDB();
        if (!db || !miner || !vaultAddress) return false;

        const normVault = vaultAddress.toLowerCase();
        const normMiner = miner.toLowerCase();
        const roundNum = Number(round);
        const key = makeReceiptKey(normVault, roundNum, normMiner);
        const isRealTxHash = typeof txHash === 'string' && /^0x[0-9a-fA-F]{64}$/.test(txHash);

        return new Promise((resolve) => {
            try {
                const tx = db.transaction('settled_receipts', 'readwrite');
                const store = tx.objectStore('settled_receipts');
                const req = store.get(key);

                req.onsuccess = () => {
                    const record = req.result;
                    const details = fallbackDetails || {};
                    if (record) {
                        record.claimed = true;
                        record.claimedAt = record.claimedAt || Date.now();
                        if (details.claimType) record.claimType = details.claimType;
                        if (details.amountWei) record.amountWei = details.amountWei;
                        if (details.grossAmountWei) record.grossAmountWei = details.grossAmountWei;
                        if (details.relayerFeeWei !== undefined) record.relayerFeeWei = details.relayerFeeWei;
                        if (isRealTxHash || (!record.txHash && txHash)) {
                            record.txHash = txHash;
                        }
                        store.put(record);
                    } else if (details.amountWei || isRealTxHash || txHash) {
                        store.put({
                            id: key,
                            round: roundNum,
                            vaultAddress: normVault,
                            tokenAddress: (details.tokenAddress || '').toLowerCase(),
                            miner: normMiner,
                            amountWei: details.amountWei || '0',
                            grossAmountWei: details.grossAmountWei || details.amountWei || '0',
                            relayerFeeWei: details.relayerFeeWei || '0',
                            merkleProof: Array.isArray(details.merkleProof) ? details.merkleProof : [],
                            merkleRoot: details.merkleRoot || '',
                            claimed: true,
                            claimType: details.claimType || 'direct',
                            claimedAt: Date.now(),
                            timestamp: details.timestamp || Date.now(),
                            txHash: txHash || null
                        });
                    }
                };

                tx.oncomplete = () => resolve(true);
                tx.onerror = () => resolve(false);
            } catch (e) {
                resolve(false);
            }
        });
    }

    /**
     * Cache an accepted in-flight mining share
     */
    async function saveActiveShare(share) {
        const db = await getDB();
        if (!db) return false;

        const roundNum = Number(share.round);
        const nonceStr = String(share.nonce);
        const record = {
            id: `${roundNum}_${nonceStr}`,
            round: roundNum,
            miner: (share.miner || '').toLowerCase(),
            nonce: nonceStr,
            solution: share.solution || '',
            digest: share.digest || '',
            isTop8: !!share.isTop8,
            isMotherlode: !!share.isMotherlode,
            rank: share.rank || 0,
            timestamp: share.timestamp || Date.now()
        };

        const saved = await new Promise((resolve) => {
            try {
                const tx = db.transaction('active_shares', 'readwrite');
                const store = tx.objectStore('active_shares');
                store.put(record);
                tx.oncomplete = () => resolve(true);
                tx.onerror = () => resolve(false);
            } catch (e) {
                resolve(false);
            }
        });
        if (roundNum > 3) {
            pruneActiveShares(roundNum - 3).catch(() => {});
        }
        return saved;
    }

    /**
     * Prune old active_shares entries to prevent IndexedDB quota exhaustion (R3-LOW-01)
     */
    async function pruneActiveShares(minRoundToKeep) {
        const db = await getDB();
        if (!db || !Number.isFinite(minRoundToKeep) || minRoundToKeep <= 0) return 0;
        return new Promise((resolve) => {
            let deleted = 0;
            try {
                const tx = db.transaction('active_shares', 'readwrite');
                const store = tx.objectStore('active_shares');
                const index = store.index('by_round');
                const range = IDBKeyRange.upperBound(minRoundToKeep, true);
                const req = index.openCursor(range);
                req.onsuccess = (event) => {
                    const cursor = event.target.result;
                    if (cursor) {
                        cursor.delete();
                        deleted++;
                        cursor.continue();
                    }
                };
                tx.oncomplete = () => resolve(deleted);
                tx.onerror = () => resolve(deleted);
            } catch (e) {
                resolve(deleted);
            }
        });
    }

    /**
     * Autonomous on-chain claim execution via ethers.js (Air-Gapped / Server-Down Mode)
     */
    const VAULT_CLAIM_ABI = [
        "function claimShare(uint256 r, uint256 amount, bytes32[] calldata proof) external",
        "function claimShareBatch(uint256[] calldata rounds, uint256[] calldata amounts, bytes32[][] calldata proofs) external",
        "function claimFinderBounty(uint256 r) external",
        "function hasClaimedRoutine(uint256 r, address miner) view returns (bool)",
        "function finderGoldenCount(uint256 r, address finder) view returns (uint256)",
        "function totalGoldenNonces(uint256 r) view returns (uint256)",
        "function hasClaimedFinder(uint256 r, address finder) view returns (bool)",
        "function settlements(uint256 r) view returns (bytes32 merkleRoot, uint256 routineTokensClaimable, uint256 motherlodePotTotal, uint256 finderBountyAmount, address motherlodeFinder, bool settled, bool finderClaimed)"
    ];

    async function executeDirectClaim(signer, vaultAddress, receipt, readProvider = null) {
        if (!signer) throw new Error("No signer connected");
        const readVault = new ethers.Contract(vaultAddress, VAULT_CLAIM_ABI, readProvider || signer);
        const vault = new ethers.Contract(vaultAddress, VAULT_CLAIM_ABI, signer);
        const userAddr = await signer.getAddress();

        // Pre-flight checks: must be settled on-chain and not yet claimed
        const [isAlreadyClaimed, settlement] = await Promise.all([
            readVault.hasClaimedRoutine(receipt.round, userAddr),
            readVault.settlements(receipt.round)
        ]);
        if (isAlreadyClaimed) {
            await markClaimed(receipt.round, userAddr, vaultAddress, null, {
                amountWei: receipt.amountWei,
                merkleProof: receipt.merkleProof,
                claimType: 'direct'
            });
            throw new Error(`Round #${receipt.round} is already claimed on-chain`);
        }
        if (!settlement || !settlement.settled) {
            throw new Error(`Round #${receipt.round} is not yet settled on-chain`);
        }

        const tx = await vault.claimShare(receipt.round, receipt.amountWei, receipt.merkleProof);
        const rec = await tx.wait();
        await markClaimed(receipt.round, userAddr, vaultAddress, rec.hash, {
            amountWei: receipt.amountWei,
            merkleProof: receipt.merkleProof,
            claimType: 'direct'
        });
        return rec;
    }

    async function executeDirectClaimBatch(signer, vaultAddress, receipts, readProvider = null) {
        if (!signer) throw new Error("No signer connected");
        if (!receipts || receipts.length === 0) return null;

        const normVault = (vaultAddress || '').toLowerCase();
        const readVault = new ethers.Contract(vaultAddress, VAULT_CLAIM_ABI, readProvider || signer);
        const vault = new ethers.Contract(vaultAddress, VAULT_CLAIM_ABI, signer);
        const userAddr = await signer.getAddress();

        const rounds = [];
        const amounts = [];
        const proofs = [];
        const receiptByRound = new Map();

        for (const r of receipts) {
            if (r.vaultAddress && r.vaultAddress.toLowerCase() !== normVault) {
                continue;
            }
            const [isAlreadyClaimed, settlement] = await Promise.all([
                readVault.hasClaimedRoutine(r.round, userAddr),
                readVault.settlements(r.round)
            ]);
            if (isAlreadyClaimed) {
                await markClaimed(r.round, userAddr, vaultAddress, null, {
                    amountWei: r.amountWei,
                    merkleProof: r.merkleProof,
                    claimType: 'direct'
                });
                continue;
            }
            if (!settlement || !settlement.settled) {
                continue;
            }
            rounds.push(r.round);
            amounts.push(r.amountWei);
            proofs.push(r.merkleProof);
            receiptByRound.set(Number(r.round), r);
        }

        if (rounds.length === 0) {
            throw new Error("No settled, unclaimed rounds found on-chain for this vault yet.");
        }

        const CHUNK_SIZE = 50;
        let lastRec = null;
        for (let start = 0; start < rounds.length; start += CHUNK_SIZE) {
            const cRounds = rounds.slice(start, start + CHUNK_SIZE);
            const cAmounts = amounts.slice(start, start + CHUNK_SIZE);
            const cProofs = proofs.slice(start, start + CHUNK_SIZE);
            let tx;
            if (cRounds.length === 1) {
                tx = await vault.claimShare(cRounds[0], cAmounts[0], cProofs[0]);
            } else {
                tx = await vault.claimShareBatch(cRounds, cAmounts, cProofs);
            }

            const rec = await tx.wait();
            lastRec = rec;
            for (const rnd of cRounds) {
                const orig = receiptByRound.get(Number(rnd));
                await markClaimed(rnd, userAddr, vaultAddress, rec.hash, orig ? {
                    amountWei: orig.amountWei,
                    merkleProof: orig.merkleProof,
                    claimType: 'direct'
                } : { claimType: 'direct' });
            }
        }
        return lastRec;
    }

    /**
     * Direct on-chain Motherlode Finder Bounty claim (claimFinderBounty(r))
     */
    async function executeDirectFinderClaim(signer, vaultAddress, round, readProvider = null) {
        if (!signer) throw new Error("No signer connected");
        const readVault = new ethers.Contract(vaultAddress, VAULT_CLAIM_ABI, readProvider || signer);
        const vault = new ethers.Contract(vaultAddress, VAULT_CLAIM_ABI, signer);
        const userAddr = await signer.getAddress();

        const settlement = await readVault.settlements(round);
        if (!settlement || !settlement.settled) {
            throw new Error(`Round #${round} is not yet settled on-chain`);
        }
        if (!settlement.finderBountyAmount || BigInt(settlement.finderBountyAmount) === 0n) {
            throw new Error(`Round #${round} has 0 Finder Bounty on-chain`);
        }
        if (settlement.finderClaimed) {
            throw new Error(`Round #${round} Finder Bounty is already claimed on-chain`);
        }

        // Multi-finder V3 support (R2-MEDIUM-02): check finderGoldenCount & hasClaimedFinder before falling back to motherlodeFinder
        let expectedBounty = BigInt(settlement.finderBountyAmount);
        let usedMultiFinder = false;
        try {
            const [count, totalHits, alreadyClaimedFinder] = await Promise.all([
                readVault.finderGoldenCount(round, userAddr),
                readVault.totalGoldenNonces(round),
                readVault.hasClaimedFinder(round, userAddr)
            ]);
            usedMultiFinder = true;
            if (alreadyClaimedFinder) {
                throw new Error(`Round #${round} Finder Bounty is already claimed by ${userAddr}`);
            }
            if (BigInt(count) === 0n) {
                throw new Error(`Wallet ${userAddr} is not a Motherlode finder for Round #${round}`);
            }
            if (BigInt(totalHits) > 0n) {
                expectedBounty = (BigInt(settlement.finderBountyAmount) * BigInt(count)) / BigInt(totalHits);
            }
        } catch (mfErr) {
            const isMissingMethod = mfErr && (mfErr.code === 'CALL_EXCEPTION' || mfErr.code === 'BAD_DATA');
            if (usedMultiFinder || !isMissingMethod) throw mfErr;
            // Legacy V1/V2 fallback only when contract does not implement multi-finder views
            if (!settlement.motherlodeFinder || settlement.motherlodeFinder.toLowerCase() !== userAddr.toLowerCase()) {
                throw new Error(`Wallet ${userAddr} is not the Motherlode finder for Round #${round}`);
            }
        }

        const tx = await vault.claimFinderBounty(round);
        const rec = await tx.wait();
        return {
            hash: rec.hash,
            receipt: rec,
            amountWei: expectedBounty.toString()
        };
    }

    // Attach to global window object
    if (typeof window !== 'undefined') {
        window.VaultCache = {
            VAULT_CLAIM_ABI,
            requestPersistence,
            saveReceipt,
            getAllReceipts,
            getUnclaimedReceipts,
            getUnclaimedReceiptsForOtherMiners,
            markClaimed,
            saveActiveShare,
            pruneActiveShares,
            executeDirectClaim,
            executeDirectClaimBatch,
            executeDirectFinderClaim
        };
    }
})();
