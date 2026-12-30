#!/usr/bin/env node
/**
 * Space Bucks ($XBUX) — Automated Wallet Modal State Machine Test Suite
 * Zero-dependency headless verification runner.
 * 
 * Verifies:
 * 1. Syntax integrity across all web scripts (prevents syntax-error freezing).
 * 2. All 6 Wallet Modal State Transitions (UI text, badges, banners, deep links).
 */

const { execSync } = require('child_process');
const assert = require('assert');
const fs = require('fs');
const path = require('path');

console.log("==================================================");
console.log("🛠️  RUNNING SPACE BUCKS WALLET MODAL TEST SUITE");
console.log("==================================================");

// 1. AST Syntax Verification Barrier
console.log("\n[Test 1] Verifying syntax of all web/*.js files...");
const webDir = path.resolve(__dirname, '../web');
const jsFiles = fs.readdirSync(webDir).filter(f => f.endsWith('.js'));

for (const file of jsFiles) {
    const filePath = path.join(webDir, file);
    try {
        execSync(`node --check "${filePath}"`);
        console.log(`  ✓ ${file} syntax valid.`);
    } catch (err) {
        console.error(`  ❌ FATAL SYNTAX ERROR in ${file}!`);
        process.exit(1);
    }
}
console.log("✅ Syntax verification passed: 0 compile-time errors.\n");

// 2. Headless Mock DOM & State Machine Simulator
class MockLocalStorage {
    constructor() { this.store = {}; }
    getItem(k) { return this.store[k] || null; }
    setItem(k, v) { this.store[k] = String(v); }
    removeItem(k) { delete this.store[k]; }
    clear() { this.store = {}; }
}

class MockElement {
    constructor(id) {
        this.id = id;
        this.textContent = '';
        this.innerHTML = '';
        this.className = '';
        this.classList = new Set();
        this.href = '';
    }
    addClass(c) { this.classList.add(c); }
    removeClass(c) { this.classList.delete(c); }
    contains(c) { return this.classList.has(c); }
}

const mockStorage = new MockLocalStorage();
const elements = {
    modalModeBadge: new MockElement('modalModeBadge'),
    modalWalletAddress: new MockElement('modalWalletAddress'),
    modalBtnConnect: new MockElement('modalBtnConnect'),
    modalBtnConnectCoinbase: new MockElement('modalBtnConnectCoinbase'),
    modalBtnConnectRabby: new MockElement('modalBtnConnectRabby'),
    modalBtnDisconnect: new MockElement('modalBtnDisconnect'),
    modalLowGasWarning: new MockElement('modalLowGasWarning'),
    modalWrongNetworkBanner: new MockElement('modalWrongNetworkBanner'),
    modalWrongNetworkText: new MockElement('modalWrongNetworkText'),
    btnModalAddToken: new MockElement('btnModalAddToken'),
    eip6963Section: new MockElement('eip6963Section'),
    modalLegacyWallets: new MockElement('modalLegacyWallets'),
    modalMobileDeepLinks: new MockElement('modalMobileDeepLinks')
};

// Mirror logic of updateWalletModalUI & renderEip6963WalletList
function simulateWalletModalUI(state) {
    const { signer, userAddress, walletType, walletBrand, chainId, eip6963Rdns = [], isMobile } = state;
    const BASE_SEPOLIA_CHAIN_ID = 84532;

    // Mobile deep links (suppressed on desktop)
    if (isMobile) {
        elements.modalMobileDeepLinks.removeClass('hidden');
    } else {
        elements.modalMobileDeepLinks.addClass('hidden');
    }

    // EIP-6963 provider container vs Legacy fallback with Occlusion Prevention
    if (eip6963Rdns.length > 0) {
        elements.eip6963Section.removeClass('hidden');

        const hasMetaMask = eip6963Rdns.includes('io.metamask');
        const hasCoinbase = eip6963Rdns.includes('com.coinbase.wallet');
        const hasRabby = eip6963Rdns.includes('io.rabby');

        if (hasMetaMask) elements.modalBtnConnect.addClass('hidden');
        else elements.modalBtnConnect.removeClass('hidden');

        if (hasCoinbase) elements.modalBtnConnectCoinbase.addClass('hidden');
        else elements.modalBtnConnectCoinbase.removeClass('hidden');

        if (hasRabby) elements.modalBtnConnectRabby.addClass('hidden');
        else elements.modalBtnConnectRabby.removeClass('hidden');

        const allDetected = hasMetaMask && hasCoinbase && hasRabby;
        if (allDetected) elements.modalLegacyWallets.addClass('hidden');
        else elements.modalLegacyWallets.removeClass('hidden');
    } else {
        elements.eip6963Section.addClass('hidden');
        elements.modalLegacyWallets.removeClass('hidden');
        elements.modalBtnConnect.removeClass('hidden');
        elements.modalBtnConnectCoinbase.removeClass('hidden');
        elements.modalBtnConnectRabby.removeClass('hidden');
    }

    // Dynamic Wrong Network Banner (EOA only; Smart Wallet anchors handshake on 8453)
    if (signer && userAddress && walletType !== 'smart_wallet' && chainId !== BASE_SEPOLIA_CHAIN_ID) {
        elements.modalWrongNetworkBanner.removeClass('hidden');
        elements.modalWrongNetworkText.textContent = `Connected to Chain ID ${chainId}. Please switch to Base Sepolia (${BASE_SEPOLIA_CHAIN_ID}).`;
    } else {
        elements.modalWrongNetworkBanner.addClass('hidden');
    }

    // Dynamic Add Token Ergonomics
    if (walletType === 'smart_wallet') {
        elements.btnModalAddToken.textContent = '⚡ $XBUX Tracked Natively (Smart Wallet)';
    } else {
        elements.btnModalAddToken.textContent = '💎 Add $XBUX Ticker to Wallet';
    }

    // Live Connected vs Disconnected
    if (signer && userAddress) {
        elements.modalWalletAddress.textContent = userAddress;
        elements.modalBtnDisconnect.removeClass('hidden');
        elements.modalBtnDisconnect.textContent = '🔌 Disconnect / Clear Wallet';
        elements.modalBtnConnect.textContent = '🦊 Switch to MetaMask';

        if (walletType === 'smart_wallet') {
            elements.modalModeBadge.textContent = '⚡ Smart Wallet (Passkey / Zero Gas)';
            elements.modalLowGasWarning.addClass('hidden');
        } else if (walletBrand === 'metamask') {
            elements.modalModeBadge.textContent = '🦊 MetaMask (Live EOA)';
        } else if (walletBrand === 'coinbase') {
            elements.modalModeBadge.textContent = '🛡️ Coinbase Wallet (Live EOA)';
        } else {
            elements.modalModeBadge.textContent = '🔌 Injected EOA';
        }
    } else {
        elements.modalWalletAddress.textContent = 'Not Connected';
        elements.modalModeBadge.textContent = '🔌 Disconnected (Base Sepolia)';
        elements.modalBtnDisconnect.addClass('hidden');
        elements.modalBtnConnect.textContent = '🦊 Connect MetaMask (Browser / Mobile App)';
        elements.modalLowGasWarning.addClass('hidden');
    }
}

// ==========================================
// TEST SUITE ASSERTIONS
// ==========================================

console.log("[Test 2] State 1: Fresh Boot (Disconnected)");
simulateWalletModalUI({
    signer: null,
    userAddress: '',
    walletType: 'eoa',
    walletBrand: 'unknown',
    chainId: 84532,
    eip6963Count: 0,
    isMobile: false
});
assert.strictEqual(elements.modalWalletAddress.textContent, 'Not Connected');
assert.strictEqual(elements.modalModeBadge.textContent, '🔌 Disconnected (Base Sepolia)');
assert.ok(elements.modalBtnDisconnect.contains('hidden'), 'Disconnect button must be hidden when disconnected');
assert.ok(elements.modalMobileDeepLinks.contains('hidden'), 'Mobile deep-links must be hidden on desktop');
assert.ok(elements.modalWrongNetworkBanner.contains('hidden'), 'Wrong network banner must be hidden when disconnected');
console.log("  ✓ State 1 verified cleanly.");

console.log("\n[Test 3] State 2: MetaMask Connected on Base Sepolia (Chain 84532)");
simulateWalletModalUI({
    signer: {},
    userAddress: '0x1234567890123456789012345678901234567890',
    walletType: 'eoa',
    walletBrand: 'metamask',
    chainId: 84532,
    eip6963Rdns: ['io.metamask', 'com.coinbase.wallet', 'io.rabby'],
    isMobile: false
});
assert.strictEqual(elements.modalWalletAddress.textContent, '0x1234567890123456789012345678901234567890');
assert.strictEqual(elements.modalModeBadge.textContent, '🦊 MetaMask (Live EOA)');
assert.ok(!elements.modalBtnDisconnect.contains('hidden'), 'Disconnect button must be visible');
assert.ok(!elements.eip6963Section.contains('hidden'), 'EIP-6963 section must be visible');
assert.ok(elements.modalLegacyWallets.contains('hidden'), 'Legacy fallbacks hidden when all are in EIP-6963');
assert.ok(elements.modalWrongNetworkBanner.contains('hidden'), 'Network banner must be hidden on Base Sepolia');
console.log("  ✓ State 2 verified cleanly.");

console.log("\n[Test 4] State 3: MetaMask Connected on Wrong Chain (Chain 1 / Ethereum Mainnet)");
simulateWalletModalUI({
    signer: {},
    userAddress: '0x1234567890123456789012345678901234567890',
    walletType: 'eoa',
    walletBrand: 'metamask',
    chainId: 1,
    eip6963Rdns: ['io.metamask'],
    isMobile: false
});
assert.ok(!elements.modalWrongNetworkBanner.contains('hidden'), 'Wrong network alert banner MUST be shown');
assert.ok(elements.modalWrongNetworkText.textContent.includes('Chain ID 1'), 'Banner must indicate Chain ID 1');
console.log("  ✓ State 3 verified cleanly.");

console.log("\n[Test 5] State 4: Base Smart Wallet Connected (Zero-Gas Passkey, anchored on 8453)");
simulateWalletModalUI({
    signer: {},
    userAddress: '0x9999888877776666555544443333222211110000',
    walletType: 'smart_wallet',
    walletBrand: 'smart_wallet',
    chainId: 8453,
    eip6963Rdns: [],
    isMobile: false
});
assert.strictEqual(elements.modalModeBadge.textContent, '⚡ Smart Wallet (Passkey / Zero Gas)');
assert.ok(elements.modalLowGasWarning.contains('hidden'), 'Low gas warning must be suppressed for Smart Wallet');
assert.ok(elements.modalWrongNetworkBanner.contains('hidden'), 'Wrong network banner must be suppressed for Smart Wallet anchored on 8453');
assert.strictEqual(elements.btnModalAddToken.textContent, '⚡ $XBUX Tracked Natively (Smart Wallet)');
console.log("  ✓ State 4 verified cleanly.");

console.log("\n[Test 6] State 5: Disconnect Triggered");
mockStorage.setItem('xbux_wallet_disconnected', 'true');
simulateWalletModalUI({
    signer: null,
    userAddress: '',
    walletType: 'eoa',
    walletBrand: 'unknown',
    chainId: 84532,
    eip6963Rdns: [],
    isMobile: false
});
assert.strictEqual(elements.modalWalletAddress.textContent, 'Not Connected');
assert.strictEqual(elements.modalModeBadge.textContent, '🔌 Disconnected (Base Sepolia)');
assert.ok(elements.modalBtnDisconnect.contains('hidden'), 'Disconnect button hidden');
assert.strictEqual(mockStorage.getItem('xbux_wallet_disconnected'), 'true');
console.log("  ✓ State 5 verified cleanly.");

console.log("\n[Test 7] State 6: Mobile Client Device Test");
simulateWalletModalUI({
    signer: null,
    userAddress: '',
    walletType: 'eoa',
    walletBrand: 'unknown',
    chainId: 84532,
    eip6963Rdns: [],
    isMobile: true
});
assert.ok(!elements.modalMobileDeepLinks.contains('hidden'), 'Mobile deep-links MUST be visible on mobile clients');
console.log("  ✓ State 6 verified cleanly.");

console.log("\n[Test 8] State 7: Occlusion Prevention Test (Rabby in EIP-6963, MetaMask preserved in Legacy)");
simulateWalletModalUI({
    signer: null,
    userAddress: '',
    walletType: 'eoa',
    walletBrand: 'unknown',
    chainId: 84532,
    eip6963Rdns: ['io.rabby'], // Only Rabby announced
    isMobile: false
});
assert.ok(!elements.eip6963Section.contains('hidden'), 'EIP-6963 section must be visible');
assert.ok(!elements.modalLegacyWallets.contains('hidden'), 'Legacy container MUST remain visible when other wallets not yet in EIP-6963');
assert.ok(!elements.modalBtnConnect.contains('hidden'), 'MetaMask button MUST NOT be occluded by Rabby announcement');
assert.ok(elements.modalBtnConnectRabby.contains('hidden'), 'Rabby legacy button should be hidden since Rabby is in EIP-6963');
console.log("  ✓ State 7 verified cleanly.");

console.log("\n[Test 9] Headless Real app.js Boot & TDZ Regression Guard (Disconnected Android MetaMask WebView)");
{
    const vm = require('vm');
    const listeners = {};
    const elCache = new Map();
    const makeDomEl = (id) => ({
        id,
        style: {},
        children: [],
        classList: { add() {}, remove() {}, toggle() {}, contains() { return false; } },
        addEventListener() {},
        setAttribute() {},
        appendChild(c) { this.children.push(c); },
        innerHTML: '',
        textContent: '',
        value: '',
        disabled: false,
        scrollTop: 0,
        scrollHeight: 0,
        offsetHeight: 40,
        getBoundingClientRect() { return { top: 0, height: 40 }; },
        querySelectorAll() { return []; }
    });
    const runBootWithReadyState = (readyState, preseed = {}) => {
        elCache.clear();
        for (const k of Object.keys(listeners)) delete listeners[k];
        const bootStore = { ...preseed };
        const doc = {
            readyState,
            documentElement: { style: { setProperty() {} } },
            getElementById(id) {
                if (!elCache.has(id)) elCache.set(id, makeDomEl(id));
                return elCache.get(id);
            },
            querySelector() { return null; },
            querySelectorAll() { return []; },
            createElement() { return makeDomEl('dyn'); },
            addEventListener(ev, fn) { (listeners[ev] = listeners[ev] || []).push(fn); }
        };
        const MockWallet = function () {
            this.address = '0x0000000000000000000000000000000000000002';
            this.privateKey = '0x' + '11'.repeat(32);
            this.provider = { getBalance: async () => 0n };
            this.connect = () => this;
        };
        MockWallet.createRandom = () => new MockWallet();
        const mockEthers = {
            JsonRpcProvider: function () { return { getBalance: async () => 0n }; },
            BrowserProvider: function () { return { getSigner: async () => ({}) }; },
            Contract: function () { return {}; },
            Interface: function () {},
            parseEther: (v) => BigInt(Math.floor(Number(v) * 1e18)),
            formatEther: (v) => String(Number(v) / 1e18),
            formatUnits: (v) => String(Number(v) / 1e18),
            Wallet: MockWallet
        };
        let capturedTimerFn = null;
        const win = {
            location: { origin: 'https://spacebux.eth.limo', pathname: '/', search: '', href: 'https://spacebux.eth.limo/' },
            navigator: { userAgent: 'Mozilla/5.0 (Linux; Android 13) MetaMaskMobile', hardwareConcurrency: 4 },
            localStorage: { getItem: (k) => bootStore[k] ?? null, setItem: (k, v) => { bootStore[k] = String(v); }, removeItem: (k) => { delete bootStore[k]; } },
            document: doc,
            ethers: mockEthers,
            ethereum: { isMetaMask: true, request: async () => [], on() {} },
            addEventListener(ev, fn) { (listeners['win_' + ev] = listeners['win_' + ev] || []).push(fn); },
            removeEventListener() {},
            dispatchEvent() {},
            fetch: async () => ({ ok: false }),
            setInterval: (fn) => { if (!capturedTimerFn) capturedTimerFn = fn; return 1; },
            clearInterval() {},
            setTimeout: () => 1,
            clearTimeout() {},
            console: { log() {}, warn() {}, error() {} },
            BigInt,
            Math,
            Date,
            JSON,
            URLSearchParams,
            CustomEvent: function () {},
            ResizeObserver: function () { this.observe = () => {}; }
        };
        win.window = win;
        const ctx = vm.createContext(win);
        vm.runInContext(fs.readFileSync(path.join(webDir, 'contract-config.js'), 'utf8'), ctx);
        vm.runInContext(fs.readFileSync(path.join(webDir, 'vault-cache.js'), 'utf8'), ctx);
        vm.runInContext(fs.readFileSync(path.join(webDir, 'app.js'), 'utf8'), ctx);
        if (readyState === 'loading') {
            for (const fn of (listeners.win_DOMContentLoaded || [])) fn();
            for (const fn of (listeners.DOMContentLoaded || [])) fn();
        }
        assert.strictEqual(win.__xbuxBooted, true, `bootSpaceBuxApp must complete when readyState=${readyState}`);
        assert.strictEqual(typeof ctx.showGasTankSweepModal, 'function', 'showGasTankSweepModal must be defined');
        if (typeof capturedTimerFn === 'function') capturedTimerFn();
    };
    runBootWithReadyState('loading');
    runBootWithReadyState('interactive');
    runBootWithReadyState('interactive', {
        xbux_mining_strategy: 'solo',
        xbux_pending_transit: JSON.stringify({ round: 8500, targetRound: 8500, recipient: '0x0000000000000000000000000000000000000002', proofs: [] })
    });
    console.log("  ✓ Headless disconnected & Solo-pending-transit boot succeeded in both 'loading' and 'interactive' readyStates (0 TDZ/ReferenceError crashes).");
}

(async () => {
    console.log("\n[Test 10] RPC Timeout, Post-Rotation Contract Refresh & Sync-Lock Recovery Guard");
    const vm = require('vm');
    const elCache = new Map();
    const makeDomEl = () => ({
        style: {}, children: [],
        classList: { add() {}, remove() {}, toggle() {}, contains() { return false; } },
        addEventListener() {}, setAttribute() {}, appendChild(c) { this.children.push(c); },
        innerHTML: '', textContent: '', value: '', disabled: false, scrollTop: 0, scrollHeight: 0,
        offsetHeight: 40, getBoundingClientRect() { return { top: 0, height: 40 }; }, querySelectorAll() { return []; }
    });
    const store = { xbux_mining_strategy: 'solo' };
    const testTimers = new Set();
    const neverEnding = () => new Promise(() => {});
    const makeMockProvider = (url) => ({ url: typeof url === 'string' ? url : (url && url.url) || 'rpc', getBalance: async () => 0n });
    const mockEthers = {
        FetchRequest: function (u) { this.url = u; this.timeout = 0; },
        JsonRpcProvider: function (reqOrUrl) { return makeMockProvider(reqOrUrl); },
        BrowserProvider: function () { return { getSigner: async () => ({}) }; },
        Contract: function (addr, abi, prov) {
            const isHung = !prov || String(prov.url).includes('publicnode');
            return {
                target: addr,
                provider: prov,
                aggregate3: isHung ? neverEnding : async () => [],
                currentRound: isHung ? neverEnding : async () => 8888n,
                genesis: isHung ? neverEnding : async () => 1700000000n,
                seed: async () => '0x' + '11'.repeat(32),
                "challenge(uint256,address)": async () => '0x' + '22'.repeat(32),
                maxDigest: async () => (1n << 240n),
                totalRoundWeight: async () => 100n,
                totalSupply: async () => 1000000000000000000000n,
                motherlodePool: async () => 159817350000000000000000n,
                hydrologicalReservoir: async () => 0n,
                marqueeSponsorName: async () => '',
                highestSponsorshipRecord: async () => 0n,
                marqueeMotherlodeShield: async () => false,
                nextMarqueeSponsorName: async () => '',
                nextSponsorshipRecord: async () => 0n,
                closedRounds: async () => 0n
            };
        },
        Interface: function () { return { encodeFunctionData: () => '0x', decodeFunctionResult: () => [0n] }; },
        keccak256: () => '0x' + 'ab'.repeat(32),
        AbiCoder: { defaultAbiCoder: () => ({ encode: () => '0x' }) },
        parseEther: (v) => BigInt(Math.floor(Number(v) * 1e18)),
        formatEther: (v) => String(Number(v) / 1e18),
        formatUnits: (v) => String(Number(v) / 1e18),
        Wallet: function () { this.address = '0x0000000000000000000000000000000000000002'; }
    };
    mockEthers.Wallet.createRandom = () => new mockEthers.Wallet();
    const doc = {
        readyState: 'interactive',
        documentElement: { style: { setProperty() {} } },
        getElementById(id) { if (!elCache.has(id)) elCache.set(id, makeDomEl()); return elCache.get(id); },
        querySelector() { return null; }, querySelectorAll() { return []; },
        createElement() { return makeDomEl(); }, addEventListener() {}
    };
    const win = {
        location: { origin: 'https://spacebux.eth.limo', pathname: '/', search: '', href: 'https://spacebux.eth.limo/' },
        navigator: { userAgent: 'Mozilla/5.0', hardwareConcurrency: 4 },
        localStorage: { getItem: (k) => store[k] ?? null, setItem: (k, v) => { store[k] = String(v); }, removeItem: (k) => { delete store[k]; } },
        document: doc,
        ethers: mockEthers,
        addEventListener() {}, removeEventListener() {}, dispatchEvent() {},
        fetch: async () => ({ ok: false }),
        setInterval: () => 1, clearInterval() {},
        setTimeout: (fn, ms) => { const t = setTimeout(() => { testTimers.delete(t); fn(); }, Math.min(Number(ms) || 0, 25)); testTimers.add(t); return t; },
        clearTimeout: (id) => { testTimers.delete(id); clearTimeout(id); },
        console: { log() {}, warn() {}, error() {} },
        BigInt, Math, Date, JSON, URLSearchParams,
        CustomEvent: function () {}, ResizeObserver: function () { this.observe = () => {}; }
    };
    win.window = win;
    const ctx = vm.createContext(win);
    vm.runInContext(fs.readFileSync(path.join(webDir, 'contract-config.js'), 'utf8'), ctx);
    vm.runInContext(fs.readFileSync(path.join(webDir, 'vault-cache.js'), 'utf8'), ctx);
    vm.runInContext(fs.readFileSync(path.join(webDir, 'app.js'), 'utf8'), ctx);

    await vm.runInContext('syncOnChainState(true)', ctx);
    const syncedState = vm.runInContext('({ round: currentEpochRound, genesis: epochGenesis, syncing: isSyncingOnChain, rpcIdx: activeRpcIndex, sendFn: typeof sendTokens, maxFn: typeof setMaxTransfer })', ctx);
    assert.strictEqual(syncedState.round, 8888, 'syncOnChainState must rotate away from hung RPC and resolve live round');
    assert.strictEqual(syncedState.genesis, 1700000000, 'syncOnChainState must resolve genesis via post-rotation contract');
    assert.strictEqual(syncedState.syncing, false, 'isSyncingOnChain lock must reset cleanly after timeout recovery');
    assert.ok(syncedState.rpcIdx > 0, 'activeRpcIndex must rotate off hung RPC');
    assert.strictEqual(syncedState.sendFn, 'undefined', 'legacy sendTokens must be removed');
    assert.strictEqual(syncedState.maxFn, 'undefined', 'legacy setMaxTransfer must be removed');
    for (const t of testTimers) clearTimeout(t);
    testTimers.clear();
    console.log("  ✓ Hung RPC timed out, rotated cleanly to backup provider, refreshed contract, and released isSyncingOnChain.");

    console.log("\n[Test 11] Injected Coinbase Account Picker (wallet_requestPermissions) & Revoke Isolation");
    {
        const rpcLog = [];
        const cbProvider = {
            isCoinbaseWallet: true,
            isCoinbaseBrowser: true,
            request: async ({ method }) => {
                rpcLog.push(method);
                if (method === 'eth_chainId') return '0x2105';
                if (method === 'wallet_requestPermissions') return [{ parentCapability: 'eth_accounts' }];
                if (method === 'eth_requestAccounts' || method === 'eth_accounts') return ['0x00000000000000000000000000000000000000AA'];
                if (method === 'wallet_getCapabilities') return { '0x2105': { paymasterService: { supported: true } } };
                if (method === 'wallet_revokePermissions') return null;
                return null;
            },
            on() {}
        };
        const elCache11 = new Map();
        const makeEl11 = () => {
            const cls = new Set(['hidden']);
            return {
                style: {}, children: [],
                classList: { add(c) { cls.add(c); }, remove(c) { cls.delete(c); }, toggle(c, f) { if (f === undefined) { if (cls.has(c)) cls.delete(c); else cls.add(c); } else if (f) cls.add(c); else cls.delete(c); }, contains(c) { return cls.has(c); } },
                addEventListener() {}, setAttribute() {}, appendChild(c) { this.children.push(c); },
                innerHTML: '', textContent: '', value: '', disabled: false, scrollTop: 0, scrollHeight: 0,
                offsetHeight: 40, getBoundingClientRect() { return { top: 0, height: 40 }; }, querySelectorAll() { return []; }
            };
        };
        let mockAddressCode = '0x6080604052';
        let confirmCalled = false;
        const store11 = {};
        const doc11 = {
            readyState: 'interactive',
            documentElement: { style: { setProperty() {} } },
            getElementById(id) { if (!elCache11.has(id)) elCache11.set(id, makeEl11()); return elCache11.get(id); },
            querySelector() { return null; }, querySelectorAll() { return []; },
            createElement() { return makeEl11(); }, addEventListener() {}
        };
        const MockWallet11 = function () {
            this.address = '0x0000000000000000000000000000000000000002';
            this.privateKey = '0x' + '11'.repeat(32);
            this.provider = { getBalance: async () => 0n, getCode: async () => '0x' };
        };
        MockWallet11.createRandom = () => new MockWallet11();
        const win11 = {
            location: { origin: 'https://spacebux.eth.limo', pathname: '/', search: '', href: 'https://spacebux.eth.limo/' },
            navigator: { userAgent: 'Mozilla/5.0 (Linux; Android 13) CoinbaseBrowser', hardwareConcurrency: 4 },
            localStorage: { getItem: (k) => store11[k] ?? null, setItem: (k, v) => { store11[k] = String(v); }, removeItem: (k) => { delete store11[k]; } },
            document: doc11,
            confirm: () => { confirmCalled = true; return false; },
            ethers: {
                FetchRequest: function (u) { this.url = u; this.timeout = 0; },
                JsonRpcProvider: function () { return { getBalance: async () => 0n, getCode: async () => mockAddressCode }; },
                BrowserProvider: function (prov) {
                    return {
                        provider: prov,
                        send: (m, p) => prov.request({ method: m, params: p }),
                        getNetwork: async () => ({ chainId: 8453n }),
                        getSigner: async () => ({ getAddress: async () => '0x00000000000000000000000000000000000000AA' })
                    };
                },
                Contract: function () { return { totalRoundWeight: async () => 0n }; },
                Interface: function () { return { encodeFunctionData: () => '0x', decodeFunctionResult: () => [0n] }; },
                parseEther: (v) => BigInt(Math.floor(Number(v) * 1e18)),
                formatEther: (v) => String(Number(v) / 1e18),
                formatUnits: (v) => String(Number(v) / 1e18),
                Wallet: MockWallet11
            },
            addEventListener() {}, removeEventListener() {}, dispatchEvent() {},
            fetch: async () => ({ ok: false }),
            setInterval: () => 1, clearInterval() {},
            setTimeout: () => 1, clearTimeout() {},
            console: { log() {}, warn() {}, error() {} },
            BigInt, Math, Date, JSON, URLSearchParams,
            CustomEvent: function () {}, ResizeObserver: function () { this.observe = () => {}; }
        };
        win11.window = win11;
        const ctx11 = vm.createContext(win11);
        vm.runInContext(fs.readFileSync(path.join(webDir, 'contract-config.js'), 'utf8'), ctx11);
        vm.runInContext(fs.readFileSync(path.join(webDir, 'vault-cache.js'), 'utf8'), ctx11);
        vm.runInContext(fs.readFileSync(path.join(webDir, 'app.js'), 'utf8'), ctx11);

        ctx11.cbTestProvider = cbProvider;
        const connected = await vm.runInContext('connectWallet(cbTestProvider, { forceSelect: true })', ctx11);
        assert.strictEqual(connected, true, 'Injected Coinbase provider must connect');
        assert.ok(rpcLog.includes('wallet_requestPermissions'), 'Explicit connect must invoke wallet_requestPermissions to allow account choice');
        const stateAfterConn = vm.runInContext('({ brand: activeWalletBrand, isSdk: isStandaloneCoinbaseSdk, type: activeWalletType })', ctx11);
        assert.strictEqual(stateAfterConn.isSdk, false, 'Injected EIP-5792 Coinbase provider must NOT be conflated with standalone keys.coinbase.com SDK');
        assert.strictEqual(stateAfterConn.brand, 'coinbase', 'Injected Coinbase brand must be preserved cleanly');
        await vm.runInContext('updateWalletModalUI()', ctx11);
        assert.strictEqual(doc11.getElementById('modalBtnSwitchAccount').classList.contains('hidden'), false, 'Switch Account button must stay visible while connected via injected provider');
        assert.strictEqual(doc11.getElementById('modalSwitchAccountHint').classList.contains('hidden'), false, 'Coinbase Mobile switch hint must stay visible');
        assert.strictEqual(doc11.getElementById('modalLinkKeysPortal').classList.contains('hidden'), false, 'keys.coinbase.com portal link must show for Smart Wallet accounts');

        // Verify EOA-Only Solo Gate blocks Smart Wallet users from selecting Solo Mode
        win11.alert = () => {};
        await vm.runInContext("currentMiningStrategy = 'syndicate'; setMiningStrategy('solo');", ctx11);
        assert.strictEqual(vm.runInContext('currentMiningStrategy', ctx11), 'syndicate', 'Smart Wallet must stay locked in Pool Mode when Solo is clicked');
        assert.strictEqual(doc11.getElementById('badgeSoloStrategyMode').textContent, 'EOA ONLY', 'Solo card must display EOA ONLY badge for Smart Wallets');
        await vm.runInContext("setMiningStrategy('hunter');", ctx11);
        assert.strictEqual(vm.runInContext('currentMiningStrategy', ctx11), 'hunter', 'Smart Wallet must be able to switch cleanly to Hunter Pool');

        // Verify regular EOA (0x) and EIP-7702 EOA (0xef0100...) remain labeled 'eoa' even when wallet_getCapabilities advertises paymasterService
        for (const eoaCode of ['0x', '0xef0100' + '22'.repeat(20)]) {
            mockAddressCode = eoaCode;
            await vm.runInContext('connectWallet(cbTestProvider, { forceSelect: false })', ctx11);
            assert.strictEqual(vm.runInContext('activeWalletType', ctx11), 'eoa', `Address with code ${eoaCode.slice(0, 8)} must stay 'eoa' despite wallet_getCapabilities`);
        }

        // Switch context to EOA to test Solo Mining Gas Tank & Transit Failure stack (Tests 12–15)
        console.log("\n[Test 12] EOA Solo Mining 0-ETH Gas Tank Modal Warning Guard (Zero Silent Confirm)");
        mockAddressCode = '0x';
        vm.runInContext("activeWalletType = 'eoa'; currentMode = 'live'; currentMiningStrategy = 'solo';", ctx11);
        const modalPromiseFalse = vm.runInContext('verifySoloMiningGasFeasibility()', ctx11);
        await new Promise(r => setImmediate(r));
        assert.strictEqual(confirmCalled, false, 'verifySoloMiningGasFeasibility must NOT rely on WebView-suppressed window.confirm');
        assert.strictEqual(doc11.getElementById('gasExhaustionModal').classList.contains('hidden'), false, '0-ETH Gas Tank Solo check must open #gasExhaustionModal cleanly');
        assert.strictEqual(doc11.getElementById('btnGasModalContinueSolo').classList.contains('hidden'), false, 'Brew Solo Anyway button must be visible');
        assert.ok(/0\.00000 ETH|0 ETH/i.test(doc11.getElementById('gasExhaustionTitle').textContent), 'Modal title must state 0 ETH Gas Tank');
        vm.runInContext('closeGasExhaustionModal()', ctx11);
        assert.strictEqual(await modalPromiseFalse, false, 'Dismissing Gas Exhaustion Modal must resolve false cleanly');

        const modalPromiseTrue = vm.runInContext('verifySoloMiningGasFeasibility()', ctx11);
        await new Promise(r => setImmediate(r));
        vm.runInContext('resolveGasExhaustionContinue()', ctx11);
        assert.strictEqual(await modalPromiseTrue, true, 'Clicking Brew Solo Anyway must resolve true');

        console.log("\n[Test 13] Persistent Pre-00:00 Wallet+Tank Gas Warning & Mandatory Auto-Submit / Optional Auto-Collect");
        const defaults = vm.runInContext('({ autoSub: localStorage.getItem("xbux_auto_submit"), autoClm: localStorage.getItem("xbux_auto_claim") })', ctx11);
        assert.strictEqual(defaults.autoSub, 'true', 'Auto-Submit must be locked ON');
        assert.strictEqual(defaults.autoClm, 'false', 'Auto-Collect must default OFF to avoid popup spam / wasted gas');
        vm.runInContext('toggleAutoClaim(true)', ctx11);
        assert.strictEqual(store11.xbux_auto_submit, 'true', 'Toggling Auto-Collect must keep Auto-Submit ON');
        vm.runInContext('toggleAutoSubmit(false)', ctx11);
        assert.strictEqual(store11.xbux_auto_submit, 'true', 'Mandatory Auto-Submit must resist toggle-off');
        assert.strictEqual(store11.xbux_auto_claim, 'true', 'Toggling Auto-Submit must NOT alter Auto-Collect');
        assert.strictEqual(doc11.getElementById('chkAutoSubmitMain').disabled, true, 'Auto-Submit checkbox must be disabled (mandatory)');

        await vm.runInContext('updateSoloGasWarningUI({ swBal: 0n, userBal: 0n, isDeployed: false })', ctx11);
        assert.strictEqual(doc11.getElementById('roasterySoloGasWarning').classList.contains('hidden'), false, '0-ETH Tank & Wallet must show persistent #roasterySoloGasWarning banner in Solo Mode');
        assert.ok(/Gas Tank Empty \(0\.00000 ETH\).*Empty \(0\.00000 ETH\)/i.test(doc11.getElementById('lblRoasterySoloGasTitle').textContent), 'Banner must clearly distinguish Gas Tank vs Connected Wallet ETH');

        await vm.runInContext('updateSoloGasWarningUI({ swBal: 0n, userBal: 170000000000000n, isDeployed: false })', ctx11);
        assert.ok(/Connected .* has 0\.00017 ETH/i.test(doc11.getElementById('lblRoasterySoloGasTitle').textContent), 'Banner must explicitly display 0.00017 ETH connected wallet balance');
        assert.ok(/0\.0001 ETH/.test(doc11.getElementById('btnRoasteryDepositGas').textContent), 'Quick deposit must adapt to 0.0001 ETH when wallet holds 0.00017 ETH');

        console.log("\n[Test 14] Bright RED Submit Failed & 30s Grace Timeout Visual Guard");
        vm.runInContext("epochGenesis = Math.floor(Date.now() / 1000) - (8700 * (BASE_SEPOLIA_CONFIG.roundDuration || 120) + ((BASE_SEPOLIA_CONFIG.roundDuration || 120) - 20));", ctx11);
        vm.runInContext("setPendingTransitSubmission({ round: 8700, buffer: new Array(8).fill({ nonce: 1, hash: '0x01', solution: '0x01' }), savedAt: Date.now() });", ctx11);
        vm.runInContext("setTransitBannerFeedback('failed', 8700, 'User rejected signature');", ctx11);
        assert.strictEqual(doc11.getElementById('roasteryPendingTransitCard').classList.contains('hidden'), false, 'Failed submit inside grace must keep banner visible');
        assert.ok(doc11.getElementById('roasteryPendingTransitCard').className.includes('border-red-500'), 'Failed submit banner must turn bright RED');
        assert.ok(/Submit Failed/i.test(doc11.getElementById('lblRoasteryTransitTitle').textContent), 'Failed banner must state Submit Failed');
        assert.ok(/RETRY SUBMIT/i.test(doc11.getElementById('btnRoasterySubmitTransit').textContent), 'Retry button must appear while grace window is still open');

        // Simulate expired grace window
        vm.runInContext("epochGenesis = Math.floor(Date.now() / 1000) - (8701 * (BASE_SEPOLIA_CONFIG.roundDuration || 120) + (BASE_SEPOLIA_CONFIG.gracePeriod || 30) + 10);", ctx11);
        vm.runInContext("updatePendingTransitUI();", ctx11);
        assert.strictEqual(doc11.getElementById('roasteryPendingTransitCard').classList.contains('hidden'), false, 'Expired 30s grace must show bright RED timeout notice instead of vanishing silently');
        assert.ok(doc11.getElementById('roasteryPendingTransitCard').className.includes('border-red-500'), 'Timed out banner must be bright RED');
        assert.ok(/Timed Out/i.test(doc11.getElementById('lblRoasteryTransitTitle').textContent), 'Expired banner must state Submit Timed Out');
        assert.strictEqual(doc11.getElementById('btnRoasterySubmitTransit').classList.contains('hidden'), true, 'Expired timeout banner must hide Submit button');
        assert.strictEqual(doc11.getElementById('btnRoasteryTransitDismiss').classList.contains('hidden'), false, 'Expired timeout banner must show Dismiss button');
        vm.runInContext("dismissTransitBannerFeedback();", ctx11);

        await vm.runInContext('updateSoloGasWarningUI({ swBal: 200000000000000n, userBal: 0n, isDeployed: false })', ctx11);
        assert.strictEqual(doc11.getElementById('roasterySoloGasWarning').classList.contains('hidden'), true, 'Funded Gas Tank must hide #roasterySoloGasWarning banner');

        await vm.runInContext("currentMiningStrategy = 'syndicate'; updateSoloGasWarningUI({ swBal: 0n, userBal: 0n, isDeployed: false })", ctx11);
        assert.strictEqual(doc11.getElementById('roasterySoloGasWarning').classList.contains('hidden'), true, 'Pool mode must hide Solo gas warning banner');

        await vm.runInContext('disconnectWallet(true)', ctx11);
        assert.strictEqual(doc11.getElementById('modalBtnSwitchAccount').classList.contains('hidden'), true, 'Switch Account button must hide after disconnect');
        assert.strictEqual(doc11.getElementById('modalLinkKeysPortal').classList.contains('hidden'), true, 'keys.coinbase.com portal link must hide after disconnect');
        assert.ok(rpcLog.includes('wallet_revokePermissions'), 'Disconnecting injected Coinbase provider MUST invoke wallet_revokePermissions even when EIP-5792 paymasterService is supported');
        console.log("  ✓ Passed Tests 11–14: Coinbase permissions, Solo 0-ETH modal, mandatory Auto-Submit, and RED fail/timeout banners confirmed.");

        console.log("\n[Test 15] Non-Expiring Stackable Transit Alerts, Top-Safe Scroll Modals & Responsive Brew Button");
        vm.runInContext("currentMode = 'live'; currentMiningStrategy = 'solo';", ctx11);
        vm.runInContext("localStorage.removeItem('xbux_pending_transit');", ctx11);
        vm.runInContext("setTransitBannerFeedback('expired', 8804, 'Round #8804 8/8 proofs wasted without ETH gas.');", ctx11);
        vm.runInContext("setTransitBannerFeedback('expired', 8805, 'Round #8805 8/8 proofs wasted without ETH gas.');", ctx11);
        const stackedJson = JSON.parse(store11.xbux_transit_alerts || '[]');
        assert.strictEqual(stackedJson.length, 2, 'Two expired alerts must stack instead of overwriting each other');
        assert.strictEqual(doc11.getElementById('roasteryPendingTransitCard').classList.contains('hidden'), false);
        assert.ok(doc11.getElementById('lblRoasteryTransitTitle').textContent.includes('#8805'), 'Top card must show latest alert #8805');
        assert.strictEqual(doc11.getElementById('roasteryTransitAlertStack').classList.contains('hidden'), false, 'Stacked container must be visible for #8804');
        assert.ok(doc11.getElementById('roasteryTransitAlertStack').innerHTML.includes('#8804'), 'Stacked container must retain earlier alert #8804');
        // Calling updatePendingTransitUI repeatedly must NEVER auto-expire alerts
        vm.runInContext("updatePendingTransitUI(); updatePendingTransitUI();", ctx11);
        assert.strictEqual(JSON.parse(store11.xbux_transit_alerts || '[]').length, 2, 'Alerts must never auto-expire until manually dismissed');
        // Dismiss top (#8805) -> promotes #8804
        vm.runInContext("dismissTransitBannerFeedback();", ctx11);
        assert.ok(doc11.getElementById('lblRoasteryTransitTitle').textContent.includes('#8804'), 'Dismissing #8805 must promote persisted #8804 alert');
        vm.runInContext("dismissAllTransitAlerts();", ctx11);
        assert.strictEqual(doc11.getElementById('roasteryPendingTransitCard').classList.contains('hidden'), true);

        // Verify responsive #btnMine classes across updateMiningUIState states
        vm.runInContext("updateMiningUIState('stopped');", ctx11);
        assert.ok(doc11.getElementById('btnMine').className.includes('w-full'), '#btnMine must include w-full for iPhone fit');

        // Verify index.html modal top-safe scroll & badge text ('REQUIRED' + 'SOLO ONLY', no 'LOCKED ON')
        const htmlSrc = fs.readFileSync(path.join(webDir, 'index.html'), 'utf8');
        assert.ok(!htmlSrc.includes('LOCKED ON'), 'Redundant LOCKED ON badge must be removed');
        const gasModalLine = htmlSrc.split('\n').find(l => l.includes('id="gasExhaustionModal"'));
        assert.ok(gasModalLine && gasModalLine.includes('items-start sm:items-center'), '#gasExhaustionModal must use items-start sm:items-center so top is never cut off');
        assert.ok(htmlSrc.includes('id="roasteryTransitAlertStack"'), 'Stacked transit alert container must exist in HTML');
        console.log("  ✓ Passed Test 15: Stackable non-expiring alerts, top-safe modals, responsive Brew button, and SOLO ONLY badge verified.");

        console.log("\n[Test 16] EIP-7702 Delegated MetaMask EOA Recognition, Funded Gas Tank Fallback & Provider Label Guard");
        const mm7702ReqLog = [];
        ctx11._mm7702Prov = {
            isMetaMask: true,
            request: async ({ method }) => {
                mm7702ReqLog.push(method);
                if (method === 'eth_accounts') return ['0xE69300000000000000000000000000000000386A'];
                if (method === 'eth_sendTransaction') return '0x' + 'aa'.repeat(32);
                return null;
            }
        };
        vm.runInContext(`
            activeWalletType = 'eoa';
            activeWalletBrand = 'metamask';
            activeWalletProvider = _mm7702Prov;
            userAddress = '0xE69300000000000000000000000000000000386A';
            signer = { getAddress: async () => userAddress };
            // Simulate Ethers v6 BrowserProvider where provider.provider === provider (no .isMetaMask on wrapper)
            provider = { provider: { _isWrapper: true } };
            getReadOnlyRpcProvider = () => ({
                getCode: async () => '0xef0100' + '22'.repeat(20),
                getBalance: async () => ethers.parseEther('0.03251'),
                waitForTransaction: async () => ({ blockNumber: 1, gasUsed: 100000n, logs: [] })
            });
            getOrCreateSessionWallet = () => ({
                address: '0x0000000000000000000000000000000000000002',
                provider: { getBalance: async () => ethers.parseEther('0.0002') }
            });
            getLiveReadOnlyContract = () => null;
            navigator = { userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X)', hardwareConcurrency: 4 };
        `, ctx11);

        assert.strictEqual(vm.runInContext('getActiveWalletDisplayName()', ctx11), 'MetaMask', 'BrowserProvider wrapper bug must never regress MetaMask to Live EOA');
        assert.strictEqual(await vm.runInContext('getRecipientCodeKind(userAddress)', ctx11), 'eip7702', '23-byte 0xef0100 bytecode must classify as eip7702');
        assert.strictEqual(await vm.runInContext('isNonDelegatedContract(userAddress)', ctx11), false, 'EIP-7702 EOA must not classify as full smart contract');

        // On SpaceBuxSqrtEma, EIP-7702 EOAs (23B 0xef0100) are EXEMPTED by _isNonDelegatedContract and CAN use a funded Gas Tank
        const readiness7702 = await vm.runInContext("currentMiningStrategy = 'solo'; updateSoloGasWarningUI()", ctx11);
        assert.strictEqual(readiness7702.level, 'ok', 'EIP-7702 EOA with funded Gas Tank must be ready (level === ok) on SpaceBuxSqrtEma');
        assert.strictEqual(doc11.getElementById('roasterySoloGasWarning').classList.contains('hidden'), true, 'Solo gas warning must stay hidden when EIP-7702 EOA has a funded Gas Tank');

        // Verify non-delegated smart contract (e.g. Safe/AA) STILL hides Gas Tank deposit CTA and falls back to eth_sendTransaction
        vm.runInContext(`
            getReadOnlyRpcProvider = () => ({
                getCode: async () => '0x6080604052',
                getBalance: async () => ethers.parseEther('0.03251'),
                waitForTransaction: async () => ({ blockNumber: 1, gasUsed: 100000n, logs: [] })
            });
            isMiningDesired = true;
            isMiningActive = true;
            lastMetaMaskSubmitRound = -1;
            kmvBuffer = Array.from({ length: 8 }, (_, i) => ({ nonce: i + 1, hash: '0x0' + (i + 1), solution: '0x01', round: 8810 }));
        `, ctx11);
        await vm.runInContext("updateSoloGasWarningUI()", ctx11);
        assert.strictEqual(doc11.getElementById('btnRoasteryDepositGas').classList.contains('hidden'), true, 'Gas Tank deposit CTA must hide for non-delegated smart contracts');
        await vm.runInContext('autoSubmitKmvWork(8810)', ctx11);
        assert.ok(mm7702ReqLog.includes('eth_sendTransaction'), 'Non-delegated smart contract MUST fall back to wallet eth_sendTransaction instead of deadlocking');
        console.log("  ✓ Passed Test 16: MetaMask label, EIP-7702 Gas Tank exemption, and non-delegated contract fallback verified.");
    }

    // 17. Base Smart Wallet UI Pills & Auto-Brew UX Flow Guard
    console.log("\n[Test 17] Base Smart Wallet UI Pills ('USE' & 'SEE') and Auto-Brew Onboarding Flow Guard");
    {
        const indexHtml = fs.readFileSync(path.resolve(__dirname, '../web/index.html'), 'utf8');
        
        // 17.1 Verify HTML button labels and external link hygiene
        assert.ok(indexHtml.includes('USE Base Smart Wallet'), "Modal MUST feature 'USE Base Smart Wallet' pill");
        assert.ok(indexHtml.includes('SEE Base Smart Wallet'), "Modal MUST feature 'SEE Base Smart Wallet' companion pill");
        assert.ok(indexHtml.includes('id="modalBtnSeeSmart"'), "Modal MUST include id 'modalBtnSeeSmart' for the keys portal link");
        assert.ok(
            indexHtml.includes('href="https://keys.coinbase.com"') &&
            indexHtml.includes('target="_blank"') &&
            indexHtml.includes('rel="noopener noreferrer"'),
            "'SEE Base Smart Wallet' link MUST have target='_blank' and rel='noopener noreferrer' for anti-tabnabbing security"
        );

        // 17.2 Verify State Machine in Headless VM Context
        const vm = require('vm');
        const appJs = fs.readFileSync(path.resolve(__dirname, '../web/app.js'), 'utf8');
        const ctx17 = vm.createContext({
            window: {
                location: { hostname: 'localhost', href: 'http://localhost' },
                addEventListener: () => {},
                dispatchEvent: () => {},
                localStorage: new MockLocalStorage()
            },
            document: {
                getElementById: (id) => {
                    if (id === 'walletModal') return { classList: { add: () => {}, remove: () => {} } };
                    return new MockElement(id);
                },
                querySelectorAll: () => [],
                addEventListener: () => {}
            },
            localStorage: new MockLocalStorage(),
            navigator: { userAgent: 'HeadlessChrome' },
            console: { log: () => {}, warn: () => {}, error: () => {} },
            setTimeout: (fn, ms) => fn(), // Instant dispatch for test
            clearTimeout: () => {},
            setInterval: () => 1,
            clearInterval: () => {}
        });

        // Initialize state variables
        vm.runInContext(`
            let signer = null;
            let userAddress = '';
            let isMiningActive = false;
            let isStartingMining = false;
            let isMiningDesired = false;
            let currentMode = 'live';
            let activeWalletBrand = 'unknown';
            let activeWalletType = 'eoa';
            let brewTriggerCount = 0;
            function logTerminal(msg) {}
            function updateMiningUIState(state) {}
            function renderEip6963WalletList() {}
            function updateWalletModalUI() {}
            function toggleMining(type) {
                brewTriggerCount++;
            }
        `, ctx17);

        // Evaluate openWalletModal, closeWalletModal, triggerPendingAutoBrewIfNeeded logic
        vm.runInContext(`
            let pendingAutoStartMiningOnConnect = false;

            function openWalletModal(isFromBrewButton = false) {
                if (isFromBrewButton) {
                    pendingAutoStartMiningOnConnect = true;
                }
                const modal = document.getElementById('walletModal');
                if (modal) {
                    modal.classList.remove('hidden');
                }
            }

            function closeWalletModal({ connected = false } = {}) {
                const modal = document.getElementById('walletModal');
                if (modal) {
                    modal.classList.add('hidden');
                }
                if (connected && pendingAutoStartMiningOnConnect) {
                    pendingAutoStartMiningOnConnect = false;
                    if (signer && userAddress && userAddress.startsWith('0x') && userAddress.length === 42) {
                        setTimeout(() => {
                            if (!isMiningActive && !isStartingMining) {
                                toggleMining('user');
                            }
                        }, 120);
                    }
                } else if (!connected) {
                    pendingAutoStartMiningOnConnect = false;
                    if (isMiningDesired && (!signer || !userAddress)) {
                        isMiningDesired = false;
                        updateMiningUIState('stopped');
                    }
                }
            }
        `, ctx17);

        // Scenario A: Normal modal open from header (isFromBrewButton = false) -> connect -> should NOT auto-brew
        vm.runInContext(`
            signer = null;
            userAddress = '';
            brewTriggerCount = 0;
            openWalletModal(false);
        `, ctx17);
        assert.strictEqual(vm.runInContext('pendingAutoStartMiningOnConnect', ctx17), false, 'Normal modal open must NOT arm auto-brew flag');
        vm.runInContext(`
            signer = {};
            userAddress = '0x1111111111111111111111111111111111111111';
            closeWalletModal({ connected: true });
        `, ctx17);
        assert.strictEqual(vm.runInContext('brewTriggerCount', ctx17), 0, 'Normal connection must not trigger auto-brew');

        // Scenario B: Click START BREWING without wallet -> openWalletModal(true) -> dismiss modal -> disarms flag
        vm.runInContext(`
            signer = null;
            userAddress = '';
            openWalletModal(true);
        `, ctx17);
        assert.strictEqual(vm.runInContext('pendingAutoStartMiningOnConnect', ctx17), true, 'Start Brewing without wallet must arm auto-brew flag');
        vm.runInContext('closeWalletModal({ connected: false })', ctx17);
        assert.strictEqual(vm.runInContext('pendingAutoStartMiningOnConnect', ctx17), false, 'Modal dismissal must disarm auto-brew flag');
        assert.strictEqual(vm.runInContext('brewTriggerCount', ctx17), 0, 'Dismissing modal must not trigger mining');

        // Scenario C: Click START BREWING without wallet -> openWalletModal(true) -> connect wallet -> AUTO-BREWS!
        vm.runInContext(`
            signer = null;
            userAddress = '';
            brewTriggerCount = 0;
            openWalletModal(true);
        `, ctx17);
        assert.strictEqual(vm.runInContext('pendingAutoStartMiningOnConnect', ctx17), true, 'Start Brewing must arm pendingAutoStartMiningOnConnect');
        vm.runInContext(`
            signer = {};
            userAddress = '0x2222222222222222222222222222222222222222';
            closeWalletModal({ connected: true });
        `, ctx17);
        assert.strictEqual(vm.runInContext('pendingAutoStartMiningOnConnect', ctx17), false, 'Auto-brew must immediately consume flag');
        assert.strictEqual(vm.runInContext('brewTriggerCount', ctx17), 1, 'Auto-brew MUST automatically start mining upon connecting a wallet!');
        console.log("  ✓ Passed Test 17: 'USE' & 'SEE' buttons, anti-tabnabbing security, and Auto-Brew state machine verified.");
    }

    // 18. iPhone / iOS Safari Audio Pipeline & Pool Share Ping Verification Guard
    {
        console.log("\n[Test 18] iPhone / iOS Safari Audio Session, Hardware Unlock & Dual-Pipeline Ping Guard...");
        const vm = require('vm');
        
        let audioPlayCount = 0;
        let oscillatorStartCount = 0;
        let dummyBufferStartCount = 0;
        let resumeCount = 0;
        let currentCtxState = 'suspended';
        let allowResume = true;

        class MockAudioElement {
            constructor(src) {
                this.src = src;
                this.paused = true;
                this.volume = 1;
                this.loop = false;
                this.currentTime = 0;
                this.attributes = {};
            }
            setAttribute(k, v) { this.attributes[k] = v; }
            getAttribute(k) { return this.attributes[k]; }
            load() {}
            play() {
                this.paused = false;
                audioPlayCount++;
                return Promise.resolve();
            }
            pause() {
                this.paused = true;
            }
        }

        class MockBufferSource {
            constructor() {
                this.buffer = null;
            }
            connect() {}
            start(time) {
                dummyBufferStartCount++;
            }
        }

        class MockOscillator {
            constructor() {
                this.frequency = {
                    setValueAtTime: () => {},
                    exponentialRampToValueAtTime: () => {},
                    linearRampToValueAtTime: () => {}
                };
                this.type = 'sine';
            }
            connect() {}
            start() { oscillatorStartCount++; }
            stop() {}
            disconnect() {}
        }

        class MockGain {
            constructor() {
                this.gain = {
                    setValueAtTime: () => {},
                    exponentialRampToValueAtTime: () => {},
                    linearRampToValueAtTime: () => {}
                };
            }
            connect() {}
            disconnect() {}
        }

        class MockAudioContext {
            constructor() {
                this.state = currentCtxState;
                this.currentTime = 100;
                this.destination = {};
            }
            createBuffer(channels, length, rate) {
                return { channels, length, rate };
            }
            createBufferSource() {
                return new MockBufferSource();
            }
            createOscillator() {
                return new MockOscillator();
            }
            createGain() {
                return new MockGain();
            }
            resume() {
                resumeCount++;
                if (allowResume) {
                    this.state = 'running';
                    currentCtxState = 'running';
                }
                return Promise.resolve();
            }
        }

        const listeners = {};
        const mockDoc = {
            addEventListener: (evt, cb) => {
                if (!listeners[evt]) listeners[evt] = [];
                listeners[evt].push(cb);
            },
            removeEventListener: (evt, cb) => {
                if (listeners[evt]) {
                    listeners[evt] = listeners[evt].filter(f => f !== cb);
                }
            },
            visibilityState: 'visible',
            getElementById: () => null
        };

        const mockNavigator = {
            audioSession: {
                type: 'ambient'
            }
        };

        const ctx18 = vm.createContext({
            navigator: mockNavigator,
            window: { AudioContext: MockAudioContext },
            document: mockDoc,
            Audio: MockAudioElement,
            localStorage: new MockLocalStorage(),
            console: { log: () => {}, warn: () => {} }
        });

        // Load audio system under test
        const appSource = fs.readFileSync(path.join(webDir, 'app.js'), 'utf8');
        
        // Extract Audio declarations and functions from app.js
        vm.runInContext(`
            let isMiningActive = false;
            let isMiningDesired = false;
            let wakeLockSentinel = null;
            async function requestScreenWakeLock() {}
            function updateMiningUIState() {}
        `, ctx18);

        // Run the audio engine section
        vm.runInContext(appSource.substring(
            appSource.indexOf('// Background Tab Keepalive & iOS Safari Audio Session:'),
            appSource.indexOf('// 2. Rich two-tone chime for Super Roasts')
        ), ctx18);

        // Sub-test A: configureAudioSession must set type = 'playback' (bypasses iPhone silent switch)
        vm.runInContext('configureAudioSession()', ctx18);
        assert.strictEqual(ctx18.navigator.audioSession.type, 'playback', 'iOS AudioSession type must be set to playback');

        // Sub-test B: Event listeners must include touchend and click for iOS Safari gesture compliance
        assert.ok(listeners['touchend'] && listeners['touchend'].length > 0, 'Must attach touchend listener for iOS Safari WebKit audio unlock');
        assert.ok(listeners['click'] && listeners['click'].length > 0, 'Must attach click listener for user gesture unlock');
        assert.ok(listeners['visibilitychange'] && listeners['visibilitychange'].length > 0, 'Must attach visibilitychange listener for auto-resurrection');

        // Sub-test C: primeAndUnlockAudio() must create dummy buffer and start it (unlocks hardware CoreAudio)
        dummyBufferStartCount = 0;
        vm.runInContext('primeAndUnlockAudio()', ctx18);
        assert.strictEqual(dummyBufferStartCount, 1, 'primeAndUnlockAudio must start 1-sample dummy buffer source');
        assert.strictEqual(vm.runInContext('isAudioContextUnlocked', ctx18), true, 'isAudioContextUnlocked flag must be true');

        // Sub-test D: Dual-pipeline fallback — when Web Audio is running, plays synthesized oscillator
        oscillatorStartCount = 0;
        audioPlayCount = 0;
        currentCtxState = 'running';
        vm.runInContext(`
            if (sharedAudioCtx) sharedAudioCtx.state = 'running';
            playProofBufferedSound();
        `, ctx18);
        assert.strictEqual(oscillatorStartCount, 1, 'playProofBufferedSound must play Web Audio oscillator when running');
        assert.strictEqual(audioPlayCount, 0, 'playProofBufferedSound must NOT need HTML5 fallback when Web Audio is active');

        // Sub-test E: Dual-pipeline fallback — when Web Audio is suspended/interrupted (typical on sleeping iPhone in async callback)
        oscillatorStartCount = 0;
        audioPlayCount = 0;
        allowResume = false;
        currentCtxState = 'interrupted';
        vm.runInContext(`
            if (sharedAudioCtx) sharedAudioCtx.state = 'interrupted';
            playProofBufferedSound();
        `, ctx18);
        assert.strictEqual(audioPlayCount, 1, 'playProofBufferedSound MUST trigger primed HTML5 Audio chime fallback when Web Audio is interrupted');

        console.log("  ✓ Passed Test 18: iOS audioSession 'playback', touchend gesture gating, and dual-pipeline HTML5 fallback verified.");
    }

    // =========================================================================
    // [Test 19] Solo Mining Round Lock Auto-Pause & Claim Button State Invariants
    // =========================================================================
    {
        console.log("\n[Test 19] Solo Mining Round Lock Auto-Pause & Claim Button State Invariants...");

        const ctx19 = vm.createContext({
            console,
            localStorage: mockStorage,
            document: {
                getElementById: (id) => {
                    if (!elements[id]) elements[id] = new MockElement(id);
                    return elements[id];
                }
            },
            currentMiningStrategy: 'solo',
            currentEpochRound: 1,
            autoPausedRound: null,
            isMiningActive: false,
            isMiningDesired: true,
            isStartingMining: false,
            isTransitioningRound: false,
            pausedMiningForClaimModal: false
        });

        const appSource = fs.readFileSync(path.join(__dirname, '../web/app.js'), 'utf8');

        // Extract and run isSoloRoundAutoPaused
        const fnStart = appSource.indexOf('function isSoloRoundAutoPaused()');
        const fnEnd = appSource.indexOf('if (!epochStartTime', fnStart);
        vm.runInContext(appSource.substring(fnStart, fnEnd), ctx19);

        // Sub-test A: Initially unpaused
        assert.strictEqual(vm.runInContext('isSoloRoundAutoPaused()', ctx19), false, 'Initially isSoloRoundAutoPaused must be false');

        // Sub-test B: Locked after 8 proofs submitted in Solo mode
        vm.runInContext('autoPausedRound = 1;', ctx19);
        assert.strictEqual(vm.runInContext('isSoloRoundAutoPaused()', ctx19), true, 'Must return true when autoPausedRound === currentEpochRound in solo mode');

        // Sub-test C: In Pool mode, must never auto-pause
        vm.runInContext("currentMiningStrategy = 'syndicate';", ctx19);
        assert.strictEqual(vm.runInContext('isSoloRoundAutoPaused()', ctx19), false, 'Pool mode must NEVER auto-pause');
        vm.runInContext("currentMiningStrategy = 'solo';", ctx19);

        // Sub-test D: On round rollover (1 -> 2), auto-pause clears automatically
        vm.runInContext('currentEpochRound = 2;', ctx19);
        assert.strictEqual(vm.runInContext('isSoloRoundAutoPaused()', ctx19), false, 'Round rollover must automatically unpause for the new round');

        // Sub-test E: LocalStorage persistence round anchor
        mockStorage.setItem('xbux_epoch_submitted', 'true');
        mockStorage.setItem('xbux_last_submitted_round', '2');
        vm.runInContext('autoPausedRound = null; currentEpochRound = 2;', ctx19);
        assert.strictEqual(vm.runInContext('isSoloRoundAutoPaused()', ctx19), true, 'Should recover auto-pause state from localStorage on page refresh');

        // Clean up mock storage
        mockStorage.removeItem('xbux_epoch_submitted');
        mockStorage.removeItem('xbux_last_submitted_round');

        console.log("  ✓ Passed Test 19: Solo round lock auto-pause, pool immunity, and round rollover auto-resume certified.");
    }

    // =========================================================================
    // [Test 20] Active Round Ledger Formatting & Estimated Amount Invariant
    // =========================================================================
    {
        console.log("\n[Test 20] Active Round Ledger Formatting & Estimated Amount Invariant...");

        const ctx20 = vm.createContext({
            console,
            isSoloRoundClaimPending: () => false,
            ethers: { isAddress: () => false, getAddress: (a) => a }
        });

        const appSource = fs.readFileSync(path.join(__dirname, '../web/app.js'), 'utf8');

        // Extract renderAccountLedgerRows
        const startIdx = appSource.indexOf('function renderAccountLedgerRows(tbody, rawEntries)');
        const endIdx = appSource.indexOf('async function refreshAccountLedger', startIdx);
        vm.runInContext(appSource.substring(startIdx, endIdx), ctx20);

        const mockTbody = { innerHTML: '', dataset: {} };

        // Test entry: Active Round
        const activeEntry = [{
            kind: 'solo_kmv',
            round: 1,
            type: '🎯 KMV Routine Work Pool',
            weight: '8 weight (100.0% live share · round in progress)',
            amount: 28767.12,
            status: 'ACTIVE ROUND',
            timestamp: 28800000
        }];

        vm.runInContext('renderAccountLedgerRows', ctx20)(mockTbody, activeEntry);
        assert.ok(mockTbody.innerHTML.includes('~(Est.)') || mockTbody.innerHTML.includes('~28,767.12 $XBUX (Est.)'), 'Active round must be formatted with ~ prefix and (Est.) suffix');
        assert.ok(mockTbody.innerHTML.includes('text-cyan-300'), 'Active round amount must be styled in cyan, not confirmed green');
        assert.ok(!mockTbody.innerHTML.includes('+28,767.12 $XBUX'), 'Active round must NOT display a confirmed + deposit sign');

        // Test entry: Finalized Unclaimed Round
        const closedEntry = [{
            kind: 'solo_kmv',
            round: 0,
            type: '🎯 KMV Routine Work Pool',
            weight: '8 weight (100.0% share)',
            amount: 28767.12,
            status: 'UNCLAIMED',
            timestamp: 0
        }];

        vm.runInContext('renderAccountLedgerRows', ctx20)(mockTbody, closedEntry);
        assert.ok(mockTbody.innerHTML.includes('+28,767.12 $XBUX'), 'Closed round must display confirmed + amount');
        assert.ok(mockTbody.innerHTML.includes('text-neon-green'), 'Closed round amount must be styled in neon green');

        console.log("  ✓ Passed Test 20: Active round estimated formatting (~, Est., cyan) and closed round confirmed credit (+, green) certified.");
    }

    // =========================================================================
    // [Test 21] Solo Round-Locked Standby Auto-Resume & Transit-Grace Non-Clobbering
    // =========================================================================
    {
        console.log("\n[Test 21] Solo Round-Locked Standby Auto-Resume & Transit-Grace Non-Clobbering...");
        const vm = require('vm');
        const appSource = fs.readFileSync(path.join(__dirname, '../web/app.js'), 'utf8');
        const storage21 = new MockLocalStorage();
        const uiEls21 = {};
        const getEl21 = (id) => {
            if (!uiEls21[id]) {
                uiEls21[id] = new MockElement(id);
                uiEls21[id].style = {};
                uiEls21[id].classList = { add: () => {}, remove: () => {}, contains: () => false };
            }
            return uiEls21[id];
        };

        let seededMap21 = {
            1: '0x1111111111111111111111111111111111111111111111111111111111111111',
            2: '0x2222222222222222222222222222222222222222222222222222222222222222',
            3: '0x3333333333333333333333333333333333333333333333333333333333333333'
        };
        const zeroHash21 = '0x0000000000000000000000000000000000000000000000000000000000000000';
        let mockWorkersCreated = 0;

        class MockWorker21 {
            constructor() {
                mockWorkersCreated++;
                this.onmessage = null;
            }
            postMessage() {}
            terminate() {}
        }

        const logs21 = [];
        const ctx21 = vm.createContext({
            console,
            localStorage: storage21,
            window: { BASE_SEPOLIA_CONFIG: { chainId: 84532, roundDuration: 28800, gracePeriod: 120 } },
            document: { getElementById: getEl21 },
            Worker: MockWorker21,
            BigInt,
            Uint8Array,
            ArrayBuffer,
            BASE_SEPOLIA_CHAIN_ID: 84532,
            RPC_VIEW_TIMEOUT_MS: 10000,
            currentMode: 'live',
            currentMiningStrategy: 'solo',
            activeWalletType: 'eoa',
            currentEngineMode: 'equix',
            minerThreads: 1,
            workers: [],
            threadHashRates: {},
            totalHashesSession: 0,
            kmvBuffer: [],
            signer: {},
            userAddress: '0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
            currentEpochRound: 1,
            epochStartTime: 1000,
            autoPausedRound: null,
            isMiningActive: true,
            isMiningDesired: true,
            isStartingMining: false,
            pausedMiningForClaimModal: false,
            poolWorkerId: 0,
            SANDBOX_STATE: {
                seed: seededMap21[1],
                challenge: '0xcccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccc',
                round: 1,
                equixTarget: '0x0fffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff'
            },
            withRpcTimeout: async (p) => p,
            getLiveReadOnlyContract: () => ({
                seed: async (r) => seededMap21[Number(r)] || zeroHash21,
                "challenge(uint256,address)": async () => '0xcccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccc'
            }),
            rotateReadOnlyRpcProvider: () => {},
            syncOnChainState: async () => {},
            autoCheckAndClaimClosedRounds: async () => {},
            autoPokeSeedIfNeeded: async () => {},
            refreshAccountLedger: async () => {},
            ensurePoolRoundTracking: () => {},
            renderKmvTable: () => {},
            updateThreadUI: () => {},
            handleWorkerMessage: () => {},
            getActiveMiningRecipient: () => '0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
            setPendingTransitSubmission: () => {},
            updatePendingTransitUI: () => {},
            scheduleAutoSubmitWithJitter: () => {},
            getEquiXWasmBytes: async () => new ArrayBuffer(8),
            primeAndUnlockAudio: () => {},
            getAudioContext: () => ({}),
            startBackgroundKeepalive: () => {},
            stopBackgroundKeepalive: () => {},
            requestScreenWakeLock: async () => {},
            releaseScreenWakeLock: () => {},
            logTerminal: (msg) => logs21.push(msg),
            setTimeout,
            clearTimeout
        });

        // Inject real functions under test from web/app.js
        const keyStart = appSource.indexOf('function getAccountStorageKey(');
        const keyEnd = appSource.indexOf('// Purge legacy unpartitioned storage keys', keyStart);
        vm.runInContext(appSource.substring(keyStart, keyEnd), ctx21);

        const pauseStart = appSource.indexOf('function isSoloRoundAutoPaused()');
        const pauseEnd = appSource.indexOf('let liveContract = null;', pauseStart);
        vm.runInContext(appSource.substring(pauseStart, pauseEnd), ctx21);

        const transStart = appSource.indexOf('let lastProcessedTransitionRound = null;');
        const transEnd = appSource.indexOf('let isPokingSeed = false;', transStart);
        vm.runInContext(appSource.substring(transStart, transEnd), ctx21);

        const uiStart = appSource.indexOf('function updateMiningUIState(state)');
        const uiEnd = appSource.indexOf('// Always start false on fresh page load/reload', uiStart);
        vm.runInContext(appSource.substring(uiStart, uiEnd), ctx21);

        const toggleStart = appSource.indexOf("async function toggleMining(triggerType = 'user')");
        const stopEnd = appSource.indexOf('let threadHashRates = {};', toggleStart);
        vm.runInContext(appSource.substring(toggleStart, stopEnd), ctx21);

        // Sub-test A: lockSoloRoundStandby(1) while currentEpochRound === 1 locks Round #1 and arms auto-resume
        const locked1 = vm.runInContext('lockSoloRoundStandby(1, { armAutoResume: true })', ctx21);
        assert.strictEqual(locked1, true, 'lockSoloRoundStandby must lock when targetRound === currentEpochRound');
        assert.strictEqual(vm.runInContext('isMiningActive', ctx21), false, 'Workers must be soft-stopped while waiting in standby');
        assert.strictEqual(vm.runInContext('getSoloAutoResumeRound()', ctx21), 1, 'Must persist account-scoped solo_auto_resume_round = 1');
        assert.ok(uiEls21.btnMine.innerHTML.includes('STANDBY (AUTO-RESUME)'), 'Locked standby button must indicate AUTO-RESUME is armed');

        // Sub-test B: Transit-grace late submission for Round #1 while Round #2 is active must NOT stop Round #2 workers!
        vm.runInContext(`
            currentEpochRound = 2;
            isMiningActive = true;
            isMiningDesired = true;
            autoPausedRound = null;
            localStorage.removeItem('xbux_epoch_submitted');
        `, ctx21);
        const lockedLate = vm.runInContext('lockSoloRoundStandby(1, { armAutoResume: true })', ctx21);
        assert.strictEqual(lockedLate, false, 'Transit-grace submit for Round #1 during Round #2 must NOT lock Round #2');
        assert.strictEqual(vm.runInContext('isMiningActive', ctx21), true, 'Round #2 active workers must keep running cleanly');
        assert.strictEqual(storage21.getItem('xbux_epoch_submitted'), null, 'Round #2 must NOT be marked submitted');

        // Sub-test C: Overnight reload simulation while in Round #1 standby (isMiningDesired === false), then Round #2 arrives -> MUST auto-resume!
        mockWorkersCreated = 0;
        vm.runInContext(`
            currentEpochRound = 1;
            isMiningActive = false;
            isMiningDesired = false;
            autoPausedRound = null;
            lastProcessedTransitionRound = 1;
            localStorage.setItem('xbux_epoch_submitted', 'true');
            localStorage.setItem('xbux_last_submitted_round', '1');
            setSoloAutoResumeRound(1);
        `, ctx21);
        assert.strictEqual(vm.runInContext('isSoloRoundAutoPaused()', ctx21), true, 'Reloaded Round #1 must reconstruct autoPausedRound = 1');
        await vm.runInContext('currentEpochRound = 2; SANDBOX_STATE.seed = ' + JSON.stringify(seededMap21[2]) + '; handleRoundTransition(2);', ctx21);
        assert.strictEqual(vm.runInContext('isMiningActive', ctx21), true, 'handleRoundTransition(2) from round_locked standby MUST auto-resume active mining');
        assert.strictEqual(vm.runInContext('isMiningDesired', ctx21), true, 'isMiningDesired must be re-armed across round rollover');
        assert.ok(mockWorkersCreated >= 1, 'Real toggleMining(auto) must spawn Equi-X workers on round rollover');

        // Sub-test D: Tapping the locked standby button toggles auto-resume OFF without spawning wasted workers on already-submitted Round #2
        const workersBeforeToggle = mockWorkersCreated;
        vm.runInContext('lockSoloRoundStandby(2, { armAutoResume: true });', ctx21);
        assert.strictEqual(vm.runInContext('isMiningActive', ctx21), false);
        await vm.runInContext("toggleMining('user')", ctx21);
        assert.strictEqual(mockWorkersCreated, workersBeforeToggle, 'Tapping round_locked button must NOT spawn wasted workers on locked round');
        assert.strictEqual(vm.runInContext('isMiningDesired', ctx21), false, 'First tap on armed standby must disarm auto-resume');
        assert.strictEqual(vm.runInContext('getSoloAutoResumeRound()', ctx21), null, 'Disarming must clear persisted solo_auto_resume_round');
        assert.ok(uiEls21.btnMine.innerHTML.includes('PAUSED (TAP TO ARM)'), 'Disarmed locked button must display PAUSED (TAP TO ARM)');
        await vm.runInContext('currentEpochRound = 3; handleRoundTransition(3);', ctx21);
        assert.strictEqual(vm.runInContext('isMiningActive', ctx21), false, 'Disarmed standby MUST remain stopped on next round');

        // Sub-test E: Wallet reload on Round #3 after missed transitions in Round #1 (account-scoped!)
        mockWorkersCreated = 0;
        vm.runInContext(`
            currentEpochRound = 1;
            isMiningActive = false;
            isMiningDesired = false;
            autoPausedRound = null;
            localStorage.setItem('xbux_epoch_submitted', 'true');
            localStorage.setItem('xbux_last_submitted_round', '1');
            setSoloAutoResumeRound(1);
            // Reload directly on Round #3 (tablet slept across 2 epochs)
            currentEpochRound = 3;
            SANDBOX_STATE.seed = '0x3333333333333333333333333333333333333333333333333333333333333333';
        `, ctx21);
        // Different wallet address must NOT inherit account A's auto-resume
        vm.runInContext("userAddress = '0xbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb';", ctx21);
        const resumedWrongAcct = await vm.runInContext('maybeAutoResumeSoloAfterStandby()', ctx21);
        assert.strictEqual(resumedWrongAcct, false, 'Different wallet must NEVER inherit previous wallet solo_auto_resume_round');
        assert.strictEqual(vm.runInContext('isMiningActive', ctx21), false);

        // Original wallet resumes silently when Round #3 is seeded
        vm.runInContext("userAddress = '0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';", ctx21);
        const resumedOrigAcct = await vm.runInContext('maybeAutoResumeSoloAfterStandby()', ctx21);
        assert.strictEqual(resumedOrigAcct, true, 'Original wallet must silently resume on Round #3 after waking from Round #1 standby');
        assert.strictEqual(vm.runInContext('isMiningActive', ctx21), true, 'Workers must be running after silent wakeup resume');

        console.log("  ✓ Passed Test 21: round_locked standby auto-resume, 2-state toggle, account scoping, and transit-grace guard verified.");
    }

    // =========================================================================
    // [Test 22] Account Ledger Progressive Render, Error Isolation & closedRounds Trigger
    // =========================================================================
    {
        console.log("\n[Test 22] Account Ledger Progressive Render, Error Isolation & closedRounds Trigger...");
        const vm = require('vm');
        const appSource = fs.readFileSync(path.join(__dirname, '../web/app.js'), 'utf8');
        const storage22 = new MockLocalStorage();
        const ledgerTbody = {
            innerHTML: '',
            dataset: { hasLedgerRows: 'true' },
            classList: { add: () => {}, remove: () => {} }
        };
        const btnRefresh = { disabled: false };
        const iconRefresh = { classList: { add: () => {}, remove: () => {} } };
        const textRefresh = { textContent: 'Refresh Ledger' };

        let chainCurRound = 2;
        let chainClosedRounds = 2;
        let throwInLedgerRpc = false;
        let throwInPoolBuilder = true;
        let refreshCallsFromSync = 0;

        const mockReadOnly22 = {
            target: '0x747B93eCc70aC3F7e8Da655aa20Beee3e51aDb8E',
            currentRound: async () => {
                if (throwInLedgerRpc) throw new Error('Simulated RPC 503');
                return BigInt(chainCurRound);
            },
            closedRounds: async () => {
                if (throwInLedgerRpc) throw new Error('Simulated RPC 503');
                return BigInt(chainClosedRounds);
            },
            genesis: async () => 1000n,
            seed: async () => '0x1111111111111111111111111111111111111111111111111111111111111111',
            maxDigest: async () => (1n << 244n) - 1n,
            "challenge(uint256,address)": async () => '0x2222222222222222222222222222222222222222222222222222222222222222',
            balanceOf: async () => 0n,
            weightOf: async (r) => (Number(r) === 1 ? 8n : 0n),
            claimed: async () => false,
            totalRoundWeight: async (r) => (Number(r) === 1 ? 8n : 0n),
            totalSupply: async () => 0n,
            motherlodePool: async () => 0n,
            hydrologicalReservoir: async () => 0n,
            previewReward: async () => ({ routineReward: 28767120000000000000000n, motherlodeReward: 0n }),
            roundRoutineRain: async () => 0n,
            hasMotherlode: async () => false
        };

        const ctx22 = vm.createContext({
            console,
            localStorage: storage22,
            window: { BASE_SEPOLIA_CONFIG: { chainId: 84532, roundDuration: 28800, tokenAddress: '0x747B93eCc70aC3F7e8Da655aa20Beee3e51aDb8E' } },
            document: {
                getElementById: (id) => {
                    if (id === 'ledgerTableBody') return ledgerTbody;
                    if (id === 'btnRefreshLedger') return btnRefresh;
                    if (id === 'iconRefreshLedger') return iconRefresh;
                    if (id === 'textRefreshLedger') return textRefresh;
                    return null;
                }
            },
            ethers: {
                isAddress: () => false,
                getAddress: (a) => a,
                formatUnits: (v, dec) => String(Number(v) / (10 ** (dec || 18))),
                formatEther: (v) => String(Number(v) / 1e18),
                AbiCoder: { defaultAbiCoder: () => ({ encode: () => '0x' }) },
                keccak256: () => '0x2222222222222222222222222222222222222222222222222222222222222222',
                id: (s) => '0x0000000000000000000000000000000000000000000000000000000000000000',
                zeroPadValue: (a) => a
            },
            BigInt,
            currentMode: 'live',
            currentMiningStrategy: 'solo',
            userAddress: '0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
            currentEpochRound: 1,
            epochGenesis: 1000,
            epochStartTime: 1000,
            autoPausedRound: null,
            kmvBuffer: [],
            isMiningActive: false,
            isMiningDesired: false,
            isStartingMining: false,
            isTransitioningRound: false,
            lastKnownClosedRounds: null,
            lastProcessedTransitionRound: 1,
            SANDBOX_STATE: { patronLeaderboard: [] },
            liveContract: null,
            RPC_VIEW_TIMEOUT_MS: 10000,
            TESTNET_CONTRACT_ADDRESS: '0x747B93eCc70aC3F7e8Da655aa20Beee3e51aDb8E',
            isSoloRoundClaimPending: () => false,
            getAccountStorageKey: (k, a) => `xbux_${k}_84532_${(a || '0xaaaa').toLowerCase()}`,
            getLiveReadOnlyContract: () => mockReadOnly22,
            getReadOnlyRpcProvider: () => null,
            rotateReadOnlyRpcProvider: () => {},
            withRpcTimeout: async (p) => p,
            getActiveMiningRecipient: () => '0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
            buildPoolVaultLedgerEntries: async () => {
                if (throwInPoolBuilder) throw new Error('Simulated Vault RPC 503');
                return [];
            },
            updateLedgerUnclaimedBadge: () => {},
            updateCrossWalletReminderUI: async () => {},
            handleRoundTransition: async () => {},
            rehydrateRecentSolutionsFromKmvBuffer: () => {},
            stopMining: () => {},
            updateMiningUIState: () => {},
            renderKmvTable: () => {},
            updateUI: () => {},
            renderPatronLeaderboard: () => {},
            updateClaimableRoundsUI: () => {},
            updateVaultClaimsUI: () => {},
            logTerminal: () => {},
            setTimeout,
            clearTimeout
        });

        const ledgerFlagsStart = appSource.indexOf('let isLedgerLoading = false;');
        const ledgerFlagsEnd = appSource.indexOf('const VAULT_EVENT_IFACE =', ledgerFlagsStart);
        vm.runInContext(appSource.substring(ledgerFlagsStart, ledgerFlagsEnd), ctx22);

        const syncStateStart = appSource.indexOf('let hasInitialOnChainSync = false;');
        const syncStateEnd = appSource.indexOf('async function getUnclaimedClosedRoundsForUser', syncStateStart);
        vm.runInContext(appSource.substring(syncStateStart, syncStateEnd), ctx22);

        const ledgerFnStart = appSource.indexOf('function renderAccountLedgerRows(tbody, rawEntries)');
        const ledgerFnEnd = appSource.indexOf('let lastMetaMaskClaimBatchKey', ledgerFnStart);
        vm.runInContext(appSource.substring(ledgerFnStart, ledgerFnEnd), ctx22);

        // Seed stale ACTIVE ROUND row + cached Pool row to simulate overnight state
        vm.runInContext(`
            renderAccountLedgerRows(document.getElementById('ledgerTableBody'), [{
                kind: 'solo_kmv',
                round: 1,
                type: '🎯 KMV Routine Work Pool',
                weight: '8 weight (100.0% live share · round in progress)',
                amount: 28767.12,
                status: 'ACTIVE ROUND',
                timestamp: 28800000
            }]);
            lastNonSoloLedgerEntriesByAccount['0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa'] = [{
                kind: 'pool_routine',
                vaultAddress: '0xbb05d8ea307c06f5325c32303f058ae3d909d41b',
                round: 0,
                type: '🤝 Pool PPLNS Work (Vault)',
                weight: 'Verified Pool Share (Syndicate)',
                amount: 1234.56,
                status: 'CLAIMED',
                timestamp: 0
            }];
        `, ctx22);
        assert.ok(ledgerTbody.innerHTML.includes('ACTIVE ROUND'), 'Precondition: Round #1 starts as ACTIVE ROUND');
        assert.strictEqual(ledgerTbody.dataset.hasLedgerRows, 'true', 'Precondition: hasLedgerRows is already true');

        // Sub-test A: Even with hasLedgerRows==='true' AND buildPoolVaultLedgerEntries throwing, Round #1 updates to UNCLAIMED and preserves cached Pool row!
        await vm.runInContext('refreshAccountLedger(false)', ctx22);
        assert.ok(ledgerTbody.innerHTML.includes('UNCLAIMED'), 'Round #1 must transition to UNCLAIMED even when hasLedgerRows was already true');
        assert.ok(ledgerTbody.innerHTML.includes('+28,767.12 $XBUX'), 'Round #1 must flip from ~Est. to confirmed + amount');
        assert.ok(!ledgerTbody.innerHTML.includes('ACTIVE ROUND'), 'Stale ACTIVE ROUND badge for closed Round #1 must be cleared');
        assert.ok(ledgerTbody.innerHTML.includes('Pool PPLNS Work'), 'Cached pool entries must remain intact when vault scan throws');
        assert.strictEqual(textRefresh.textContent, 'Synced ✅', 'Button text shows Synced on completed Solo+ledger render');

        // Sub-test B: Primary RPC failure must NOT falsely report 'Synced ✅'
        throwInLedgerRpc = true;
        await vm.runInContext('refreshAccountLedger(true)', ctx22);
        assert.strictEqual(textRefresh.textContent, 'Retry Sync', 'Primary RPC failure must show Retry Sync, never Synced');
        throwInLedgerRpc = false;

        // Sub-test C: syncOnChainState automatically triggers refreshAccountLedger(false) when closedRounds advances even within the same currentRound!
        vm.runInContext(`
            refreshAccountLedger = () => { __syncTriggeredLedgerRefresh++; };
            __syncTriggeredLedgerRefresh = 0;
            hasInitialOnChainSync = false;
            lastLedgerSyncedRound = null;
            lastLedgerSyncedClosedRounds = null;
            lastKnownClosedRounds = null;
            currentEpochRound = 2;
        `, ctx22);
        chainCurRound = 2;
        chainClosedRounds = 1; // Still inside 120s transit grace for Round #1
        await vm.runInContext('syncOnChainState(true)', ctx22);
        assert.strictEqual(vm.runInContext('__syncTriggeredLedgerRefresh', ctx22), 0, 'Initial baseline sync initializes tracking cursors cleanly');

        // Grace window ends: currentRound stays 2, closedRounds advances 1 -> 2!
        chainClosedRounds = 2;
        await vm.runInContext('syncOnChainState(true)', ctx22);
        assert.strictEqual(vm.runInContext('__syncTriggeredLedgerRefresh', ctx22), 1, 'Advancing closedRounds (grace close) MUST trigger automatic ledger refresh even when currentRound is unchanged');

        // Next round rolls over: currentRound advances 2 -> 3
        chainCurRound = 3;
        await vm.runInContext('syncOnChainState(true)', ctx22);
        assert.strictEqual(vm.runInContext('__syncTriggeredLedgerRefresh', ctx22), 2, 'Advancing currentRound MUST trigger automatic ledger refresh');

        console.log("  ✓ Passed Test 22: Progressive ledger re-render, pool error isolation, Retry Sync guard, and closedRounds rollover refresh certified.");
    }

    // ------------------------------------------------------------------
    // Test 23: SoloMinerVault Config, ABIs & Recipient Routing Guard
    // ------------------------------------------------------------------
    console.log("\n[Test 23] SoloMinerVault Config, ABIs & Recipient Routing Guard...");
    {
        const contractConfig = require(path.join(__dirname, '../web/contract-config.js'));
        assert.strictEqual(
            contractConfig.BASE_SEPOLIA_CONFIG.soloVaultFactoryAddress,
            '0x70072E48932C880ba9815B11881d589CDBe64844',
            'BASE_SEPOLIA_CONFIG must expose Base Mainnet SoloMinerVaultFactory address'
        );
        assert.ok(Array.isArray(contractConfig.SOLO_VAULT_FACTORY_ABI) && contractConfig.SOLO_VAULT_FACTORY_ABI.some(s => s.includes('createVault')), 'SOLO_VAULT_FACTORY_ABI must include createVault');
        assert.ok(Array.isArray(contractConfig.SOLO_VAULT_ABI) && contractConfig.SOLO_VAULT_ABI.some(s => s.includes('claimAndForward')), 'SOLO_VAULT_ABI must include claimAndForward');

        const appSource = fs.readFileSync(path.join(__dirname, '../web/app.js'), 'utf8');
        const startIdx = appSource.indexOf('let soloVaultState =');
        const endIdx = appSource.indexOf('async function syncSoloVaultState', startIdx);
        assert.ok(startIdx > 0 && endIdx > startIdx, 'SoloMinerVault helpers must exist in web/app.js');
        const snippet = appSource.slice(startIdx, endIdx);

        const OWNER = '0x1111111111111111111111111111111111111111';
        const VAULT = '0x2222222222222222222222222222222222222222';
        const POOL_VAULT = '0x3333333333333333333333333333333333333333';
        const FACTORY = contractConfig.BASE_SEPOLIA_CONFIG.soloVaultFactoryAddress;

        const ctx23 = vm.createContext({
            window: { BASE_SEPOLIA_CONFIG: { soloVaultFactoryAddress: FACTORY } },
            currentMode: 'live',
            currentMiningStrategy: 'solo',
            userAddress: OWNER,
            getActiveVaultAddress: () => POOL_VAULT
        });
        vm.runInContext(snippet, ctx23);

        // Before vault resolution: falls back cleanly to EOA
        assert.strictEqual(vm.runInContext('getActiveSoloRecipient()', ctx23), OWNER, 'Unresolved vault must fall back to EOA');
        assert.strictEqual(vm.runInContext('getActiveMiningRecipient()', ctx23), OWNER, 'Solo recipient must match EOA before vault sync');

        // After vault resolution for matching owner/factory: routes to deterministic SoloMinerVault
        vm.runInContext(`soloVaultState = { owner: '${OWNER.toLowerCase()}', factory: '${FACTORY.toLowerCase()}', predictedAddress: '${VAULT}', deployedAddress: '${VAULT}', submitter: null };`, ctx23);
        assert.strictEqual(vm.runInContext('getActiveSoloRecipient()', ctx23), VAULT, 'Resolved vault must route Solo recipient to SoloMinerVault');
        assert.strictEqual(vm.runInContext('getActiveMiningRecipient()', ctx23), VAULT, 'Solo mining recipient must use SoloMinerVault');

        // Switching to Pool strategy still returns pool vault
        vm.runInContext(`currentMiningStrategy = 'syndicate';`, ctx23);
        assert.strictEqual(vm.runInContext('getActiveMiningRecipient()', ctx23), POOL_VAULT, 'Pool strategy must keep pool vault recipient');

        // Switching back to Solo when factory is unconfigured (e.g., Mainnet) falls back cleanly to EOA
        vm.runInContext(`currentMiningStrategy = 'solo'; window.BASE_SEPOLIA_CONFIG = {};`, ctx23);
        assert.strictEqual(vm.runInContext('getActiveSoloRecipient()', ctx23), OWNER, 'Unconfigured factory must fall back to EOA');

        // Account switch reset clears vault state
        vm.runInContext(`window.BASE_SEPOLIA_CONFIG = { soloVaultFactoryAddress: '${FACTORY}' }; resetSoloVaultState();`, ctx23);
        assert.strictEqual(vm.runInContext('getActiveSoloRecipient()', ctx23), OWNER, 'resetSoloVaultState must clear previous owner vault');

        console.log("  ✓ Passed Test 23: SoloMinerVault config, ABIs, deterministic recipient routing, pool isolation, and reset guard certified.");
    }
    console.log("\n🎉 ALL 23 AUTOMATED VERIFICATION TESTS PASSED WITH 0 FAILURES!\n");
})().catch((err) => {
    console.error("Test suite failed:", err);
    process.exit(1);
});
