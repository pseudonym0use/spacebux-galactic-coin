// SpaceBux ($XBUX) Testnet Application & Mining Controller

let currentMode = 'live'; // Canonical Base Sepolia Testnet (Chain ID 84532)
let currentEngineMode = 'equix'; // Authentic Equi-X Asymmetric Memory-Hard PoW by Tevador
let isMiningActive = false;
let workers = [];
let totalHashesSession = 0;
let minedBlocksSession = 0;
let userAddress = '';
let provider = null;
let signer = null;
let wakeLockSentinel = null;

function escapeHtml(str) {
    if (str === null || str === undefined) return '';
    return String(str)
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
}

// Screen Wake-Lock Controller (Prevents iOS/Android Sleep Throttling during mining)
async function requestScreenWakeLock() {
    if ('wakeLock' in navigator) {
        try {
            wakeLockSentinel = await navigator.wakeLock.request('screen');
            logTerminal(`📱 [POWER] Screen Wake Lock active. Device will not sleep while brewing.`);
            wakeLockSentinel.addEventListener('release', () => {
                wakeLockSentinel = null;
            });
        } catch (err) {
            console.warn('Wake Lock request error:', err);
        }
    }
}

function releaseScreenWakeLock() {
    if (wakeLockSentinel) {
        try {
            wakeLockSentinel.release();
        } catch (e) {}
        wakeLockSentinel = null;
        logTerminal(`📱 [POWER] Screen Wake Lock released.`);
    }
}

// Background Tab Keepalive & iOS Safari Audio Session:
// 1. Looping silent HTML5 audio element (signals Chrome Media Session daemon to exempt tab from Timer Clamping; keeps iOS CoreAudio warm)
// 2. Web Audio sub-audible carrier oscillator to prevent WebKit idle auto-suspension
// 3. Dedicated Worker Heartbeat to drive consensus clock even when DOM timers are deprioritized
let keepaliveOsc = null;
let keepaliveGain = null;
let silentAudioElement = null;
let timerHeartbeatWorker = null;
let isAudioContextUnlocked = false;
let primedHtml5Chime = null;

// iOS Safari / WebKit Audio Session Configuration
// Sets audioSession.type = 'playback' so chimes play even when iPhone physical silent switch is engaged
function configureAudioSession() {
    try {
        if (typeof navigator !== 'undefined' && 'audioSession' in navigator) {
            navigator.audioSession.type = 'playback';
        }
    } catch (_) {}
}

// Valid 0.5-second 8kHz mono 8-bit silent WAV URI (4000 samples of true 0x80 midpoint PCM silence — zero DC offset/clicks)
const VALID_SILENT_WAV_URI = "data:audio/wav;base64,UklGRsQPAABXQVZFZm10IBAAAAABAAEAQB8AAEAfAAABAAgAZGF0YaAPAACA" + "gICA".repeat(1333);

// Pre-synthesized 0.14s coffee-bean chirp WAV (B5 987.77 Hz -> E6 1318.51 Hz, 22050 Hz 8-bit)
// Used as primed HTML5 Audio fallback when Web Audio API is suspended/interrupted in background or async WebSocket callbacks
const CHIME_CHIRP_WAV_URI = "data:audio/wav;base64,UklGRjMMAABXQVZFZm10IBAAAAABAAEAIlYAACJWAAABAAgAZGF0YQ8MAACAnLXL2uPj3M25oIRoTjgoHh0jMUVeeZWvxtfh493QvKSJbFI7KiAdIzBDXHeTrcTV4OLd0LykiW1SOyogHiQxRV55la/G1uDh2825oIRoTjkpIB8nNUpkgJu1ytng4NfHsZd8YEczJiAiLD1UboqmvdDc4NzQvqaLb1Q9LCIgJzRJYn2Zs8jX397WxrCVel5GMiYhJDBCWXSRq8LT3d/YyrWcgGVLNygiJC0+VXCMp77Q297Zy7efg2dOOSojJC0+VW+Lpr7Q293YyradgmZNOCojJS9AWHKOqcDR29zWx7KYfWFJNSgkJzNGXnmVr8XU3NvRwaqQdFlCMCYlKzpPaYSguMvX3NfKt56DZ045KyUoMkRcd5Otw9La2dC/qY5yWEEwJyYuPlRuiqW8ztja08SvlnpfRzQpJiw6T2iEn7fK1tnUx7OZfmJKNysnLDlNZoKdtsnV2dTHs5p+Y0o3KyctOk5ng563ydXY08Wwl3tgSDYrKC89UmyIo7rM1tfQwKqQdFpDMyoqM0NadJCqwM/X1cu5oYZrUT0vKS05TGWAm7TH09bRw66UeV5HNSwrM0NZc4+pv87V08m3n4RoTzsvKy89UWqGobjK09TMvKaMcFZBMisuOUxkgJuzxtLUzr+qkHRaRDQsLjhKYn2YscTQ1M7Aq5F2W0U1LS44SmJ9mLHE0NPNv6mPdFpENC0wOk1lgJu0xtDSy7uli29WQTMuMj5Sa4ehuMnR0Me1nYNnTzwxLzVFW3WQqr/M0c3ArJN4XUc3LzE8TmaBnLTGz9DHt6CFalE+MjA2RVt1kKq+zNDLvqmQdFtFNjAzQFNsh6K4yM/NwrCXfGJLOjEyPE5mgZyzxc7OxbOcgWZOPTMyO0xjfpiww83OxbWeg2hQPjQzO0tifZiwwszNxbSdgmhQPjQzPE1kf5qxw8zMw7Gaf2VNPDQ1P1FphJ61xczKv6yUeV9JOjQ3Q1dwi6W5x8zHuqWLcFhENzQ7SmB6la2/ysvCspuAZk8+NTdBVGyGoLbFy8e7po1yWUU5NTxLYXuVrb/JycCvl31jTT02OUVYcYylucbKxLWfhWtTQTg4QVNrhZ+1w8nFuKSLcFhEOTc/UGeBm7HByMa6po5zWkc6OD9OZX+ZsMDIxrqnjnRbRzs4P09lf5mwwMfFuaaNclpHOzlBUWiCnLLBx8O2oolvV0U7OkRVbYegtcLHwbKcg2lSQjo8SFt0jqe5xMW9rJR6YUw/OkBOZH6Xrr7Fw7ejinBYRjw8RldviaK2wsW+rpd9ZE9AO0BOZH2Xrb3EwbWhiG5XRj0+SFtzjaW4wsO6qZF3X0s/PURUa4WessDDva6YfmVQQj1CUGZ/mK69w7+xnINqVEQ+QU5ie5Wru8K/s5+GbFZGPkFNYXmTqrrBv7Ofh21XRj9BTWF6k6q6wb6ynoVsVkY/Qk9jfJWrusG9sJuCaVRFQERSZ4CZrrzAu6yWfWRQQ0BHV22GnrK9v7emj3ZeTEJCS111jqW2v72yn4dtV0hBRVJmf5esur+5qpV8ZFBEQkpacYqitL29s6CIb1lJQkVSZn6XrLm+uKmTemJPRENMXnWOpLW9u6+bg2tWSENJV22FnbC7vLOhinJbS0RHU2d/l6y5vLWmkHdgTkVGUGN7k6i3vLeok3tjUUZGT2F4kKa1u7eqlX1lUkdGTmB3j6W0u7eqlX1lU0dGT2B3j6W0uraplHxkUkhHUGJ5kae1urWmkXliUEdIU2Z9lam2ubKijXReTkdKV2uCmqy3uK+dh29aTEdNXHGJn7C4tqqWf2hVSklSY3mRprS4sqOOdmBQSUtYbIOarLa2rJqDbFhMSVFhd46jsreypI93YVFKTFlsg5qstbWrmIFqV0xKU2R6kaWytq+ginNeT0pPXXKJn6+1sqWRemRTS01ZbIOZq7SzqZaAaVdNTFZnfpWns7SrmoRtWk5MVGR6kaWxtK2dh3BcUExTY3iPo7C0rZ6Jcl5RTVNid46ir7OtnolyXlFNU2J3jqKvs6ydiHFeUU5UZHmPo6+yq5uGb1xQTlZmfJKlsLGpmIJsWlBPWWqAlqewsKWTfWhXT1Fdb4abqrGuoY13Y1VPVGJ2jKCtsKqbhnBeUlBYaX6Tpa+vpZN+aVhRU15xh5uqsKueinRhVFFXZnuRo62uppWAalpSU15xhpqpr6udinRhVVJZaH2So62to5J9aFlSVWJ1ip2qrqiZhG9eVFNdboOXp62qnot1YlZTWml9kqOsrKGQe2dZU1hleI2fqqyklH9rW1RWYnWKnamspZaCbl1VVmFyh5qorKaYhHBfVVZgcYaZp6ummYVxYFZWYHGFmKarppiFcWBWV2Bxhpmmq6WXhHBfV1dhc4eapqqkloJuXldYY3WJm6epopN/bF1XWmZ5jZ6oqJ+Pe2hbV1xqfZGgqKecinZlWlhfb4KVo6ikl4VxYVlaZHWImqWooJF+a15YXGl8j5+nppuKd2VbWWFxhJajp6KUgm9gWVxneYydpqacjHlnXFphcIOVoqahlIJvYVpdaHqNnaWkm4p3ZlxbY3KFlqKln5F/bV9bX2x+kJ+lopeFc2NcXWd4ipqkpJuLeGhdXGRzhZaipJ6PfWxgXGFvgZKfpJ+TgW9iXGBsfY+do6GVhHJkXV9qeoybo6GXh3VmXl9oeIqZoqGYiHZnXl9od4mYoaGYiXdoX19od4iYoaGYiXhoX19od4mYoaGYiXdoYGBpeImYoKCXh3ZnYGFqeouZoJ+VhXRmYGJsfI2aoJ6Tg3JlYGNvf5CcoJyQf29kYGVyg5KdoJmMe2xiYWh2h5aenpaHd2lhY2x7jJmfnJKCcmZhZXGBkJufmYx8bWRiaXaHlZ2dlYZ2aWJkbn2NmZ6aj39wZWJodISTnJ2ViHhrY2RufIyYnZqPgHFmY2l1hJObnJWHd2pkZW99jZicmI1+cGZka3eHlJubkoR1aWRocoGPmZuViXptZWZufIuWm5iNf3FnZWt4h5OamZGDdGllaXSDkJmak4Z4bGZocn+Ol5qViXtuZ2dwfYuWmpaLfXBoZ257iZSZl41/cmlnbXmHk5mXjoBzamdteIaSmJeOgXRqaGx4hZGYl4+CdGtobXiFkZeWjoJ0a2hteIWRl5aOgXRraW55hpGXlY2Ac2tpb3qHkpeUi39ya2pwfIiTl5OKfXFqa3J+ipOWkod7cGpsdICMlJaQhXhuam13g46VlI2Cdm1rb3qGkJWTin5zbGxyfYmSlZGHe3FsbXWBjJOUjoN3bmxweYWPlJKKfnRtbXN+iZKUj4V6cGxvd4ONk5KLgHZubXJ8iJCTj4Z7cm1vd4KMkpKLgXZvbnN8h5CSj4Z7cm5weIKMkpGKgHZvb3R+iJCSjYV6cm5xeoSNkZCIfnVvcHaAipCRi4J4cW90fYeOkY2Fe3NvcnqEjJCPiH51cHF3gYqPj4qBd3FwdX6IjpCLg3lycHR8ho2PjIV7dHFzeoSMj42GfXVxc3mCio+Nh392cnJ4gYmOjoiAd3JyeICIjY6JgHhzc3d/h42NiYF5c3N3f4eMjYmBeXRzd3+HjI2JgXl0c3d/h4yNiIF5dHR4f4eMjIiBeXR0eH+Hi4yHgHl1dXmAh4uLh395dXV6gYiLi4Z/eHV2e4KIi4qEfnh1d3yDiYuJg3x3dXh+hImLiIJ7d3Z5f4WKioaAenZ2eoGHiomFf3l2eHyCiIqIg314d3l+hIiJhoF7d3d6gIWJiIV/end4fIKHiYeDfXl3en6EiIiFgHt4eHyBhYiHg356eHp+g4eIhoF8eXl7gIWHh4R/e3l6foKGh4WBfXp5fICEh4aDf3t5en6ChoeFgX16enyAhIaGg397ent/g4WGhIB9ent9gYSGhYJ+e3t8gIOFhYN/fHt8foKEhYOAfXt7fYGDhYSBfnx7fYCDhISCf318fX+ChISDgH58fH6Bg4SDgX59fH6AgoSDgX99fX6AgoODgX9+fX5/gYODgoB+fX5/gYKDgoB+fn5/gYKCgoB/fn5/gIKCgoB/fn5/gIGCgYB/f35/gIGBgYB/f39/gIGBgYCAf39/gIGBgYCAf3+AgICBgICAgICAgICAgICAgICAgIA=";

function ensureSilentAudioLoop() {
    try {
        if (!silentAudioElement && typeof Audio !== 'undefined') {
            silentAudioElement = new Audio(VALID_SILENT_WAV_URI);
            silentAudioElement.setAttribute('playsinline', '');
            silentAudioElement.setAttribute('webkit-playsinline', '');
            silentAudioElement.loop = true;
            silentAudioElement.volume = 0.01;
        }
        if (silentAudioElement && silentAudioElement.paused) {
            silentAudioElement.play().catch(() => {});
        }
    } catch (_) {}
}

function ensurePrimedHtml5Chime() {
    try {
        if (!primedHtml5Chime && typeof Audio !== 'undefined') {
            primedHtml5Chime = new Audio(CHIME_CHIRP_WAV_URI);
            primedHtml5Chime.setAttribute('playsinline', '');
            primedHtml5Chime.setAttribute('webkit-playsinline', '');
            primedHtml5Chime.volume = 0.25;
            primedHtml5Chime.load();
        }
    } catch (_) {}
}

function playHtml5Chime() {
    try {
        ensurePrimedHtml5Chime();
        if (primedHtml5Chime) {
            primedHtml5Chime.currentTime = 0;
            primedHtml5Chime.play().catch(() => {});
        }
    } catch (_) {}
}

function ensureKeepaliveCarrier(ctx) {
    try {
        if (!ctx || ctx.state !== 'running') return;
        if (!keepaliveOsc) {
            keepaliveOsc = ctx.createOscillator();
            keepaliveGain = ctx.createGain();
            // Zero-gain connected oscillator keeps CoreAudio pipeline active without audible hum/static
            keepaliveOsc.frequency.setValueAtTime(15, ctx.currentTime);
            keepaliveGain.gain.setValueAtTime(0, ctx.currentTime);
            keepaliveOsc.connect(keepaliveGain);
            keepaliveGain.connect(ctx.destination);
            keepaliveOsc.start();
        }
    } catch (_) {}
}

function startBackgroundKeepalive() {
    primeAndUnlockAudio();
}

function stopBackgroundKeepalive() {
    try {
        if (silentAudioElement) {
            silentAudioElement.pause();
        }
        if (keepaliveOsc) {
            try { keepaliveOsc.stop(); } catch (_) {}
            try { keepaliveOsc.disconnect(); } catch (_) {}
            keepaliveOsc = null;
            keepaliveGain = null;
        }
    } catch (e) {}
}

function initWorkerHeartbeat() {
    try {
        if (timerHeartbeatWorker) return;
        const blobCode = `
            setInterval(() => {
                postMessage('tick');
            }, 1000);
        `;
        const blob = new Blob([blobCode], { type: 'application/javascript' });
        timerHeartbeatWorker = new Worker(URL.createObjectURL(blob));
        timerHeartbeatWorker.onmessage = () => {
            updateEpochTimer();
        };
    } catch (e) {
        console.warn("Worker heartbeat not supported, falling back to window interval:", e);
    }
}

// --- Web Audio API Synthesizer (Singleton Context & Zero External Assets) ---
let sharedAudioCtx = null;

function getAudioContext() {
    try {
        if (!sharedAudioCtx) {
            const AudioCtxClass = typeof window !== 'undefined' ? (window.AudioContext || window.webkitAudioContext) : null;
            if (AudioCtxClass) {
                sharedAudioCtx = new AudioCtxClass();
            }
        }
        // Recover from BOTH 'suspended' and iOS WebKit 'interrupted' states
        if (sharedAudioCtx && (sharedAudioCtx.state === 'suspended' || sharedAudioCtx.state === 'interrupted')) {
            sharedAudioCtx.resume().catch(() => {});
        }
        return sharedAudioCtx;
    } catch (e) {
        return null;
    }
}

/**
 * @notice Canonical iOS Safari Web Audio Hardware Priming & Unlock
 * Must be invoked inside a direct user gesture callstack (touchend, click).
 */
function primeAndUnlockAudio() {
    configureAudioSession();
    ensurePrimedHtml5Chime();
    ensureSilentAudioLoop();

    const ctx = getAudioContext();
    if (!ctx) return;

    if (ctx.state !== 'running') {
        ctx.resume().catch(() => {});
    }

    // 1-sample dummy buffer source to unlock iOS hardware CoreAudio routing
    try {
        const buffer = ctx.createBuffer(1, 1, 22050);
        const source = ctx.createBufferSource();
        source.buffer = buffer;
        source.connect(ctx.destination);
        source.start(0);
        isAudioContextUnlocked = true;
    } catch (_) {}

    // Sub-audible carrier to prevent idle auto-suspension
    ensureKeepaliveCarrier(ctx);
}

if (typeof document !== 'undefined') {
    const unlockAudioOnGesture = () => {
        if (!isAudioMuted()) {
            primeAndUnlockAudio();
        }
    };
    // Include touchend, click, pointerup, keydown (touchend & click are the primary ones honored by iOS Safari)
    ['click', 'touchend', 'pointerup', 'keydown'].forEach((evt) => {
        document.addEventListener(evt, unlockAudioOnGesture, { passive: true });
    });

    // Auto-resurrect on tab visibility restoration (e.g. returning from Passkey / Face ID prompt or locked screen)
    let lastVisibilitySyncAt = 0;
    document.addEventListener('visibilitychange', async () => {
        if (document.visibilityState === 'hidden') {
            if (pendingJitterTimeout && typeof lastScheduledJitterRound === 'number' && !autoSubmitAttemptedRounds.has(lastScheduledJitterRound)) {
                logTerminal(`⚡ [TAB HIDDEN] Flushing pending jitter dispatch immediately to protect background consensus...`);
                clearTimeout(pendingJitterTimeout);
                pendingJitterTimeout = null;
                autoSubmitKmvWork(lastScheduledJitterRound);
            }
            return;
        }

        if (document.visibilityState === 'visible') {
            configureAudioSession();
            const ctx = getAudioContext();
            if (ctx && ctx.state !== 'running') {
                ctx.resume().catch(() => {});
            }
            if (!isAudioMuted() && (isMiningActive || isMiningDesired)) {
                ensureKeepaliveCarrier(ctx);
                ensureSilentAudioLoop();
            }
            if ((isMiningActive || isMiningDesired) && !wakeLockSentinel) {
                await requestScreenWakeLock();
            }
            if (typeof ensurePoolWebSocketHealthy === 'function') {
                ensurePoolWebSocketHealthy();
            }

            // URGENT FOREGROUND WAKE-UP: If returning to visible with an unsubmitted 8-proof transit buffer, dispatch immediately!
            try {
                const pending = typeof getPendingTransitSubmission === 'function' ? getPendingTransitSubmission() : null;
                if (pending && typeof pending.round === 'number' && Array.isArray(pending.buffer) && pending.buffer.length === 8) {
                    if (typeof isRoundTransitWindowOpen === 'function' && isRoundTransitWindowOpen(pending.round)) {
                        logTerminal(`🚀 [TAB FOREGROUNDED] Recovering pending Round #${pending.round} (grace open)! Immediate auto-submit triggered.`);
                        if (typeof scheduleAutoSubmitWithJitter === 'function') {
                            scheduleAutoSubmitWithJitter(pending.round, pending.buffer);
                        } else if (typeof autoSubmitKmvWork === 'function') {
                            autoSubmitKmvWork(pending.round, pending.buffer);
                        }
                    }
                }
            } catch (_) {}

            if (typeof currentMode !== 'undefined' && currentMode === 'live' && typeof syncOnChainState === 'function') {
                const now = Date.now();
                if (now - lastVisibilitySyncAt >= 15000) {
                    lastVisibilitySyncAt = now;
                    syncOnChainState(true).then(() => {
                        if (typeof userAddress !== 'undefined' && userAddress && userAddress.startsWith('0x') && userAddress.length === 42 && typeof refreshAccountLedger === 'function') {
                            refreshAccountLedger(false);
                        }
                        if (typeof backgroundWorkerCheck === 'function') {
                            backgroundWorkerCheck().catch(() => {});
                        }
                    }).catch(() => {});
                }
            }
        }
    });
}

function isAudioMuted() {
    return localStorage.getItem('xbux_audio_muted') === 'true';
}

function toggleAudio() {
    const currentlyMuted = isAudioMuted();
    const newMuted = !currentlyMuted;
    localStorage.setItem('xbux_audio_muted', newMuted ? 'true' : 'false');
    updateAudioUI();
    if (!newMuted) {
        primeAndUnlockAudio();
        playProofBufferedSound();
    }
}

function updateAudioUI() {
    const btn = document.getElementById('btnAudioToggle');
    const icon = document.getElementById('audioIcon');
    const lbl = document.getElementById('audioLabel');
    const muted = isAudioMuted();
    if (icon) icon.textContent = muted ? '🔊' : '🔇';
    if (lbl) lbl.textContent = muted ? 'Audio' : 'Mute';
    if (btn) {
        btn.title = muted ? 'Click to turn ON Audio' : 'Click to turn ON Mute';
        btn.className = muted
            ? 'absolute top-2.5 right-2.5 px-2 py-1 rounded-lg bg-cosmic-800 text-gray-400 hover:text-white border border-cosmic-700 text-xs font-mono flex items-center space-x-1 transition cursor-pointer active:scale-95 z-10'
            : 'absolute top-2.5 right-2.5 px-2 py-1 rounded-lg bg-cosmic-700 hover:bg-cosmic-600 text-amber-300 border border-cosmic-600 text-xs font-mono flex items-center space-x-1 transition cursor-pointer active:scale-95 z-10';
    }
}

// 1. Subtle, crisp acoustic ping when a valid proof is discovered and buffered into KMV
function playProofBufferedSound() {
    if (isAudioMuted()) return;
    try {
        configureAudioSession();
        const ctx = getAudioContext();
        if (ctx && ctx.state === 'running') {
            const now = ctx.currentTime;
            const osc = ctx.createOscillator();
            const gain = ctx.createGain();
            osc.type = 'sine';
            // Gentle coffee-bean / water-drop upward chirp: B5 (987.77 Hz) -> E6 (1318.51 Hz)
            osc.frequency.setValueAtTime(987.77, now);
            osc.frequency.exponentialRampToValueAtTime(1318.51, now + 0.08);
            gain.gain.setValueAtTime(0.12, now);
            gain.gain.exponentialRampToValueAtTime(0.001, now + 0.12);
            osc.connect(gain);
            gain.connect(ctx.destination);
            osc.onended = () => { try { osc.disconnect(); gain.disconnect(); } catch (e) {} };
            osc.start(now);
            osc.stop(now + 0.13);
        } else {
            // Dual-pipeline fallback: When Web Audio is suspended/interrupted on iOS during async WebSocket callback
            if (ctx && (ctx.state === 'suspended' || ctx.state === 'interrupted')) {
                ctx.resume().catch(() => {});
            }
            playHtml5Chime();
        }
    } catch (e) {
        playHtml5Chime();
    }
}

// 2. Rich two-tone chime for Super Roasts (17-43 zero bits)
function playSuperProofSound() {
    if (isAudioMuted()) return;
    try {
        configureAudioSession();
        const ctx = getAudioContext();
        if (ctx && ctx.state === 'running') {
            const now = ctx.currentTime;
            const osc = ctx.createOscillator();
            const gain = ctx.createGain();
            osc.type = 'triangle';
            osc.frequency.setValueAtTime(587.33, now); // D5
            osc.frequency.exponentialRampToValueAtTime(880, now + 0.12); // A5
            gain.gain.setValueAtTime(0.20, now);
            gain.gain.exponentialRampToValueAtTime(0.005, now + 0.35);
            osc.connect(gain);
            gain.connect(ctx.destination);
            osc.onended = () => { try { osc.disconnect(); gain.disconnect(); } catch (e) {} };
            osc.start(now);
            osc.stop(now + 0.36);
        } else {
            if (ctx && (ctx.state === 'suspended' || ctx.state === 'interrupted')) {
                ctx.resume().catch(() => {});
            }
            playHtml5Chime();
        }
    } catch (e) {
        playHtml5Chime();
    }
}

// 3. Audio Chime Synthesizer for round settlements, claims, submissions
function playChime(success = true) {
    if (isAudioMuted()) return;
    try {
        configureAudioSession();
        const ctx = getAudioContext();
        if (!ctx) return;
        const now = ctx.currentTime;
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.connect(gain);
        gain.connect(ctx.destination);
        osc.onended = () => { try { osc.disconnect(); gain.disconnect(); } catch (e) {} };
        if (success) {
            osc.frequency.setValueAtTime(587.33, now); // D5
            osc.frequency.exponentialRampToValueAtTime(880, now + 0.15); // A5
            gain.gain.setValueAtTime(0.25, now);
            gain.gain.exponentialRampToValueAtTime(0.01, now + 0.4);
            osc.start(now);
            osc.stop(now + 0.4);
        } else {
            // Lockout / Error Buzz
            osc.type = 'sawtooth';
            osc.frequency.setValueAtTime(180, now);
            osc.frequency.linearRampToValueAtTime(100, now + 0.25);
            gain.gain.setValueAtTime(0.20, now);
            gain.gain.linearRampToValueAtTime(0.01, now + 0.3);
            osc.start(now);
            osc.stop(now + 0.3);
        }
    } catch (e) {}
}

/**
 * @notice Web Audio API synthesized Motherlode Victory Cascade.
 *         Triumphant ascending arpeggio fanfare for the winning mobile miner.
 *         Repeats 10 times on the winner's device.
 */
function playMotherlodeWinningSound(repeats = 10) {
    if (isAudioMuted()) return;
    try {
        configureAudioSession();
        const ctx = getAudioContext();
        if (!ctx) {
            playHtml5Chime();
            return;
        }

        const scheduleFanfare = () => {
            // Ascending Golden Arpeggio Cascade: C5 -> E5 -> G5 -> C6 -> E6 -> G6 -> C7
            const notes = [523.25, 659.25, 783.99, 1046.50, 1318.51, 1567.98, 2093.00];
            const loopInterval = 1.45; // Repeat spacing in seconds

            for (let r = 0; r < repeats; r++) {
                const startOffset = r * loopInterval;
                notes.forEach((freq, idx) => {
                    const noteTime = ctx.currentTime + startOffset + (idx * 0.12);
                    const osc = ctx.createOscillator();
                    const gain = ctx.createGain();
                    osc.type = 'triangle';
                    osc.frequency.setValueAtTime(freq, noteTime);
                    gain.gain.setValueAtTime(0, noteTime);
                    gain.gain.linearRampToValueAtTime(0.25, noteTime + 0.02);
                    gain.gain.exponentialRampToValueAtTime(0.001, noteTime + 0.65);
                    osc.connect(gain);
                    gain.connect(ctx.destination);
                    osc.start(noteTime);
                    osc.stop(noteTime + 0.70);
                });
            }
        };

        if (ctx.state === 'running') {
            scheduleFanfare();
        } else {
            ctx.resume().then(() => {
                if (ctx.state === 'running') scheduleFanfare();
                else playHtml5Chime();
            }).catch(() => playHtml5Chime());
            playHtml5Chime();
        }
    } catch (e) {
        playHtml5Chime();
    }
}

/**
 * @notice Ambient shockwave and ticker animation when another miner strikes the Motherlode.
 */
function triggerMotherlodeShockwave(solverName, amount) {
    if (!isAudioMuted()) {
        try {
            // Deep cosmic resonance pulse (gentle non-jarring rumble)
            const ctx = getAudioContext();
            if (ctx) {
                const now = ctx.currentTime;
                const osc = ctx.createOscillator();
                const gain = ctx.createGain();
                osc.type = 'sine';
                osc.frequency.setValueAtTime(110, now);
                osc.frequency.exponentialRampToValueAtTime(45, now + 0.8);
                gain.gain.setValueAtTime(0.20, now);
                gain.gain.exponentialRampToValueAtTime(0.001, now + 0.8);
                osc.connect(gain);
                gain.connect(ctx.destination);
                osc.start(now);
                osc.stop(now + 0.85);
            }
        } catch (e) {}
    }

    // Visual pulse on motherlode card
    const card = document.getElementById('motherlodeVaultCard');
    if (card) {
        card.classList.add('ring-4', 'ring-amber-400', 'scale-[1.01]');
        setTimeout(() => {
            card.classList.remove('ring-4', 'ring-amber-400', 'scale-[1.01]');
        }, 12000);
    }

    // Full-viewport flashing golden frame overlay (visible regardless of scroll position)
    if (typeof document !== 'undefined' && document.body) {
        const existingOverlay = document.getElementById('motherlodeViewportFlash');
        if (existingOverlay) existingOverlay.remove();
        const overlay = document.createElement('div');
        overlay.id = 'motherlodeViewportFlash';
        overlay.className = 'pointer-events-none fixed inset-0 z-[9999] border-[6px] border-amber-400 shadow-[inset_0_0_90px_rgba(251,191,36,0.75)] animate-pulse transition-opacity duration-500';
        document.body.appendChild(overlay);
        setTimeout(() => {
            overlay.style.opacity = '0';
            setTimeout(() => overlay.remove(), 500);
        }, 12000);
    }

    // Top ticker flash
    const ticker = document.getElementById('patronLiveTicker');
    if (ticker) {
        ticker.innerHTML = `<span class="text-amber-300 font-bold animate-pulse">🚨 MOTHERLODE STRUCK! Solver ${escapeHtml(solverName)} won ${escapeHtml(amount.toLocaleString())} $XBUX! (Presented by ${escapeHtml(SANDBOX_STATE.marqueeSponsor)})</span>`;
    }
}

// Active Network Details (Base Sepolia 84532 or Base Mainnet 8453)
const BASE_SEPOLIA_CHAIN_ID = (typeof window !== 'undefined' && window.BASE_SEPOLIA_CONFIG) ? window.BASE_SEPOLIA_CONFIG.chainId : 84532;
function isMainnetActive() {
    return Number(BASE_SEPOLIA_CHAIN_ID) === 8453;
}
function getActiveNetworkName() {
    return (typeof window !== 'undefined' && window.BASE_SEPOLIA_CONFIG && window.BASE_SEPOLIA_CONFIG.networkName)
        || (isMainnetActive() ? 'Base Mainnet' : 'Base Sepolia');
}
function getActiveExplorerUrl() {
    return (typeof window !== 'undefined' && window.BASE_SEPOLIA_CONFIG && window.BASE_SEPOLIA_CONFIG.explorerUrl)
        || (isMainnetActive() ? 'https://basescan.org' : 'https://sepolia.basescan.org');
}
const BASE_SEPOLIA_RPC = (typeof window !== 'undefined' && window.BASE_SEPOLIA_CONFIG && window.BASE_SEPOLIA_CONFIG.rpcUrl) ? window.BASE_SEPOLIA_CONFIG.rpcUrl : 'https://base-sepolia-rpc.publicnode.com';
const BASE_SEPOLIA_RPC_POOL = (typeof window !== 'undefined' && window.BASE_SEPOLIA_CONFIG && Array.isArray(window.BASE_SEPOLIA_CONFIG.fallbackRpcUrls))
    ? window.BASE_SEPOLIA_CONFIG.fallbackRpcUrls
    : [
        'https://base-sepolia-rpc.publicnode.com',
        'https://base-sepolia.drpc.org',
        'https://sepolia.base.org'
    ];
const TESTNET_CONTRACT_ADDRESS = (typeof window !== 'undefined' && window.BASE_SEPOLIA_CONFIG && window.BASE_SEPOLIA_CONFIG.tokenAddress) ? window.BASE_SEPOLIA_CONFIG.tokenAddress : '';

// Reset cached round/buffer/vault localStorage if the active Testnet contract was redeployed
if (typeof localStorage !== 'undefined') {
    const activeCacheStamp = `${TESTNET_CONTRACT_ADDRESS}_v3_clean1`;
    const prevContract = localStorage.getItem('xbux_active_contract');
    if (prevContract !== activeCacheStamp) {
        localStorage.setItem('xbux_active_contract', activeCacheStamp);
        [
            'xbux_user_submitted_rounds',
            'xbux_user_resolved_rounds',
            'xbux_user_spark_bounties',
            'xbux_user_burn_events',
            'xbux_kmv_buffer',
            'xbux_epoch_submitted',
            'xbux_last_submitted_round',
            'xbux_epoch_round',
            'xbux_balance',
            'xbux_blocks',
            'xbux_supply',
            'xbux_motherlode',
            'xbux_reservoir',
            'xbux_marquee_sponsor',
            'xbux_marquee_record',
            'xbux_marquee_shield',
            'xbux_ondeck_sponsor',
            'xbux_ondeck_record'
        ].forEach(k => localStorage.removeItem(k));
        try {
            const preserveKeys = new Set([
                'xbux_active_contract',
                'xbux_audio_muted',
                'xbux_session_key',
                'xbux_address',
                'xbux_wallet_type',
                'xbux_wallet_brand',
                'xbux_wallet_disconnected',
                'xbux_preferred_provider',
                'xbux_mining_strategy',
                'xbux_relay_endpoint',
                'xbux_21bn_migrated'
            ]);
            Object.keys(localStorage).forEach(k => {
                if (k.startsWith('xbux_') && !preserveKeys.has(k)) {
                    localStorage.removeItem(k);
                }
            });
        } catch (_) {}
        if (typeof indexedDB !== 'undefined' && typeof indexedDB.deleteDatabase === 'function') {
            try { indexedDB.deleteDatabase('sbux_vault_cache_v1'); } catch (_) {}
        }
    }
}

// Sandbox In-Memory & LocalStorage State (Namespaced to xbux_ for fresh genesis)
const SANDBOX_STATE = {
    balance: parseFloat(localStorage.getItem('xbux_balance') || '0.0'),
    blocksMined: parseInt(localStorage.getItem('xbux_blocks') || '0'),
    totalSupply: parseFloat(localStorage.getItem('xbux_supply') || '0.0'),
    motherlodeVault: parseFloat(localStorage.getItem('xbux_motherlode') || '0.00'),
    reservoir: parseFloat(localStorage.getItem('xbux_reservoir') || '0.0'),
    marqueeSponsor: (localStorage.getItem('xbux_marquee_sponsor') === 'Space Bucks x Satoshi Nakamoto x The EVM' ? 'Satoshi Nakamoto x The EVM' : (localStorage.getItem('xbux_marquee_sponsor') || 'Satoshi Nakamoto x The EVM')),
    marqueeUrl: localStorage.getItem('xbux_marquee_url') || 'https://ethereum.org',
    marqueeRecord: parseFloat(localStorage.getItem('xbux_marquee_record') || '0.0'),
    marqueeShield: localStorage.getItem('xbux_marquee_shield') === 'true',
    onDeckSponsor: localStorage.getItem('xbux_ondeck_sponsor') || '',
    onDeckRecord: parseFloat(localStorage.getItem('xbux_ondeck_record') || '0.0'),
    patronLeaderboard: [],
    challenge: '0x' + Array.from({length: 64}, () => Math.floor(Math.random() * 16).toString(16)).join(''),
    // Difficulty targets:
    // Equi-X canonical target: 16 bits of zeroes on Base Sepolia
    equixTarget: '0x0003ffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff'
};

let minerThreads = (() => {
    try {
        const saved = parseInt(localStorage.getItem('xbux_miner_threads'), 10);
        if (!isNaN(saved) && saved >= 1 && saved <= 4) return saved;
    } catch (_) {}
    return 1;
})();

// ============================================================================
// MINING STRATEGY & CENTRALIZED POOL SHARD REGISTRY
// ============================================================================
const POOL_REGISTRY = {
    syndicate: {
        id: 'syndicate',
        label: 'Syndicate Pool',
        shortLabel: 'Syndicate',
        tag: 'S',
        vaultAddress: (typeof BASE_SEPOLIA_CONFIG !== 'undefined' && BASE_SEPOLIA_CONFIG.syndicateVaultAddress) || '',
        wsPort: 3333,
        wsPath: '/pool/syndicate',
        color: 'amber',
        btnId: 'btnStrategySyndicate',
        description: 'Proportional PPLNS routine shares + 20% Motherlode bounty'
    },
    hunter: {
        id: 'hunter',
        label: 'Hunter Pool',
        shortLabel: 'Hunter',
        tag: 'H',
        vaultAddress: (typeof BASE_SEPOLIA_CONFIG !== 'undefined' && BASE_SEPOLIA_CONFIG.hunterVaultAddress) || '',
        wsPort: 3334,
        wsPath: '/pool/hunter',
        color: 'purple',
        btnId: 'btnStrategyHunter',
        description: '100% Motherlode Finder Pot + proportional routine shares'
    }
};

// Deep freeze to guarantee client memory immutability against malicious extensions
Object.values(POOL_REGISTRY).forEach(Object.freeze);
Object.freeze(POOL_REGISTRY);

// Backward-compatible exports & lookup arrays
const SYNDICATE_VAULT_ADDRESS = POOL_REGISTRY.syndicate.vaultAddress;
const HUNTER_VAULT_ADDRESS = POOL_REGISTRY.hunter.vaultAddress;
const KNOWN_POOL_VAULTS = Object.freeze(Object.values(POOL_REGISTRY).map(p => Object.freeze({
    address: p.vaultAddress,
    label: p.label,
    id: p.id,
    tag: p.tag
})));

let currentMiningStrategy = (typeof localStorage !== 'undefined' ? localStorage.getItem('xbux_mining_strategy') : null) || 'syndicate';
let poolSharesHistory = [];

function getPoolMeta(strategyOrAddress) {
    if (!strategyOrAddress) return null;
    if (typeof strategyOrAddress === 'string') {
        const key = strategyOrAddress.toLowerCase();
        if (POOL_REGISTRY[key]) return POOL_REGISTRY[key];
        const match = Object.values(POOL_REGISTRY).find(p => p.vaultAddress.toLowerCase() === key);
        if (match) return match;
    }
    return null;
}

function getVaultDisplayLabel(vaultAddress) {
    if (!vaultAddress) return 'Pool Vault';
    const norm = vaultAddress.toLowerCase();
    const match = Object.values(POOL_REGISTRY).find(p => p.vaultAddress.toLowerCase() === norm);
    return match ? match.label : 'Pool Vault';
}

function getActiveVaultAddress() {
    if (typeof currentMiningStrategy !== 'undefined' && POOL_REGISTRY[currentMiningStrategy]) {
        return POOL_REGISTRY[currentMiningStrategy].vaultAddress;
    }
    return SYNDICATE_VAULT_ADDRESS;
}

let soloVaultState = { owner: null, factory: null, predictedAddress: null, deployedAddress: null, submitter: null };
let _soloVaultLoggedKey = null;

function resetSoloVaultState() {
    soloVaultState = { owner: null, factory: null, predictedAddress: null, deployedAddress: null, submitter: null };
    _soloVaultLoggedKey = null;
    if (typeof updateSoloVaultUI === 'function') updateSoloVaultUI();
}

function getSoloVaultFactoryAddress() {
    if (typeof currentMode !== 'undefined' && currentMode !== 'live') return null;
    const addr = (typeof window !== 'undefined' && window.BASE_SEPOLIA_CONFIG && window.BASE_SEPOLIA_CONFIG.soloVaultFactoryAddress) || null;
    return (typeof addr === 'string' && /^0x[0-9a-fA-F]{40}$/.test(addr)) ? addr : null;
}

function getActiveSoloRecipient() {
    const factoryAddr = getSoloVaultFactoryAddress();
    const isValidUser = (typeof userAddress !== 'undefined' && userAddress && userAddress.startsWith('0x') && userAddress.length === 42);
    if (!isValidUser) return '0x0000000000000000000000000000000000000001';
    if (factoryAddr &&
        soloVaultState &&
        soloVaultState.owner === userAddress.toLowerCase() &&
        soloVaultState.factory === factoryAddr.toLowerCase() &&
        soloVaultState.predictedAddress &&
        soloVaultState.predictedAddress.startsWith('0x') &&
        soloVaultState.predictedAddress.length === 42) {
        return soloVaultState.predictedAddress;
    }
    return userAddress;
}

function getActiveMiningRecipient() {
    if (typeof currentMiningStrategy !== 'undefined' && currentMiningStrategy !== 'solo') {
        return getActiveVaultAddress();
    }
    return getActiveSoloRecipient();
}

async function syncSoloVaultState(force = false) {
    const factoryAddr = getSoloVaultFactoryAddress();
    const isValidUser = (typeof userAddress !== 'undefined' && userAddress && userAddress.startsWith('0x') && userAddress.length === 42);
    if (!factoryAddr || !isValidUser) {
        resetSoloVaultState();
        return null;
    }
    const ownerLower = userAddress.toLowerCase();
    const factoryLower = factoryAddr.toLowerCase();
    if (!force &&
        soloVaultState.owner === ownerLower &&
        soloVaultState.factory === factoryLower &&
        soloVaultState.predictedAddress) {
        return soloVaultState;
    }
    try {
        const readProvider = (typeof getReadOnlyRpcProvider === 'function') ? getReadOnlyRpcProvider() : null;
        if (!readProvider || typeof ethers === 'undefined') return null;
        const factoryAbi = (typeof window !== 'undefined' && window.SOLO_VAULT_FACTORY_ABI) || (typeof SOLO_VAULT_FACTORY_ABI !== 'undefined' ? SOLO_VAULT_FACTORY_ABI : null);
        const vaultAbi = (typeof window !== 'undefined' && window.SOLO_VAULT_ABI) || (typeof SOLO_VAULT_ABI !== 'undefined' ? SOLO_VAULT_ABI : null);
        if (!factoryAbi) return null;
        const factory = new ethers.Contract(factoryAddr, factoryAbi, readProvider);
        const timeoutMs = typeof RPC_VIEW_TIMEOUT_MS !== 'undefined' ? RPC_VIEW_TIMEOUT_MS : 6000;
        const [predicted, deployed] = await withRpcTimeout(
            Promise.all([factory.predictVault(userAddress), factory.vaultOf(userAddress)]),
            timeoutMs,
            'soloVault lookup'
        );
        const zero = '0x0000000000000000000000000000000000000000';
        let deployedAddress = null;
        let submitter = null;
        if (deployed && deployed.toLowerCase() !== zero) {
            deployedAddress = deployed;
            if (vaultAbi) {
                try {
                    const vault = new ethers.Contract(deployed, vaultAbi, readProvider);
                    submitter = await withRpcTimeout(vault.submitter(), timeoutMs, 'soloVault submitter');
                } catch (_) {}
            }
        }
        soloVaultState = {
            owner: ownerLower,
            factory: factoryLower,
            predictedAddress: predicted,
            deployedAddress,
            submitter
        };
        const logKey = `${ownerLower}:${factoryLower}:${deployedAddress ? '1' : '0'}`;
        if (_soloVaultLoggedKey !== logKey && typeof logTerminal === 'function') {
            _soloVaultLoggedKey = logKey;
            logTerminal(`🛡️ [SOLO VAULT] Personal anti-griefing vault: ${predicted} (${deployedAddress ? 'Deployed' : 'Deploys on Start Brewing'})`);
        }
        if (typeof updateSoloVaultUI === 'function') updateSoloVaultUI();
        return soloVaultState;
    } catch (e) {
        console.warn('[SOLO VAULT] syncSoloVaultState notice:', e.message || e);
        return soloVaultState.predictedAddress ? soloVaultState : null;
    }
}

async function ensureSoloVaultReadyForSubmit() {
    const factoryAddr = getSoloVaultFactoryAddress();
    if (!factoryAddr || !userAddress || !userAddress.startsWith('0x') || userAddress.length !== 42) {
        return { useVault: false, recipient: userAddress, submitterAuthorized: false };
    }
    await syncSoloVaultState(true);
    if (!soloVaultState.predictedAddress) {
        return { useVault: false, recipient: userAddress, submitterAuthorized: false };
    }
    const sw = (typeof getOrCreateSessionWallet === 'function') ? getOrCreateSessionWallet() : null;
    const desiredSubmitter = (sw && sw.address) ? sw.address : '0x0000000000000000000000000000000000000000';
    const factoryAbi = (typeof window !== 'undefined' && window.SOLO_VAULT_FACTORY_ABI) || SOLO_VAULT_FACTORY_ABI;

    if (!soloVaultState.deployedAddress) {
        logTerminal(`🛡️ [SOLO VAULT] Deploying your personal anti-griefing vault clone (Gas Tank authorized)...`);
        if (activeWalletType === 'smart_wallet' && coinbaseSmartProvider) {
            const factoryIface = new ethers.Interface(factoryAbi);
            const data = factoryIface.encodeFunctionData("createVault", [desiredSubmitter]);
            const chainHex = '0x' + BASE_SEPOLIA_CHAIN_ID.toString(16);
            const paymasterUrl = window.BASE_SEPOLIA_CONFIG && window.BASE_SEPOLIA_CONFIG.paymasterRpcUrl;
            const sendCreate = async (usePaymaster) => {
                const paramsObj = {
                    version: '1.0',
                    chainId: chainHex,
                    from: userAddress,
                    calls: [{ to: factoryAddr, value: '0x0', data }]
                };
                if (usePaymaster && paymasterUrl) {
                    paramsObj.capabilities = { paymasterService: { url: paymasterUrl } };
                }
                return await coinbaseSmartProvider.request({
                    method: 'wallet_sendCalls',
                    params: [paramsObj]
                });
            };
            let createSent = false;
            if (paymasterUrl) {
                try {
                    await sendCreate(true);
                    createSent = true;
                } catch (pmErr) {
                    if (classifySmartWalletCallError(pmErr) === 'rejected') throw pmErr;
                }
            }
            if (!createSent) {
                await sendCreate(false);
            }
            for (let i = 0; i < 15; i++) {
                await new Promise(r => setTimeout(r, 1500));
                await syncSoloVaultState(true);
                if (soloVaultState.deployedAddress) break;
            }
            if (!soloVaultState.deployedAddress) {
                throw new Error('SoloMinerVault deployment pending confirmation — please retry in a few seconds.');
            }
        } else if (signer) {
            const factoryWithSigner = new ethers.Contract(factoryAddr, factoryAbi, signer);
            const tx = await factoryWithSigner.createVault(desiredSubmitter);
            logTerminal(`⏳ [SOLO VAULT TX] Deploy Hash: ${tx.hash}`);
            if (typeof waitForReceiptSafe === 'function') {
                await waitForReceiptSafe(tx.hash, 45000);
            } else {
                await tx.wait();
            }
            await syncSoloVaultState(true);
        } else {
            throw new Error('Connect your wallet to deploy your personal SoloMinerVault on first submit.');
        }
        logTerminal(`🛡️ [SOLO VAULT DEPLOYED] Created personal vault ${soloVaultState.deployedAddress} (Gas Tank authorized as submitter)`);
    }

    const submitterAuthorized = Boolean(
        soloVaultState.submitter &&
        desiredSubmitter &&
        desiredSubmitter !== '0x0000000000000000000000000000000000000000' &&
        soloVaultState.submitter.toLowerCase() === desiredSubmitter.toLowerCase()
    );
    return {
        useVault: true,
        vaultAddress: soloVaultState.deployedAddress,
        submitterAuthorized
    };
}

function updateSoloVaultUI() {
    if (typeof document === 'undefined') return;
    const factoryAddr = getSoloVaultFactoryAddress();
    const isSolo = (typeof currentMiningStrategy === 'undefined' || currentMiningStrategy === 'solo');
    const isValidUser = (typeof userAddress !== 'undefined' && userAddress && userAddress.startsWith('0x') && userAddress.length === 42);

    const isSmartWallet = (typeof activeWalletType !== 'undefined' && activeWalletType === 'smart_wallet');
    const badgeMode = document.getElementById('badgeSoloStrategyMode');
    if (badgeMode && !isSmartWallet) {
        badgeMode.textContent = factoryAddr ? '🛡️ Vault Clone' : 'Direct L2';
    }
    const lblFooter = document.getElementById('lblSoloFooterMode');
    if (lblFooter && !isSmartWallet) {
        lblFooter.textContent = factoryAddr ? 'Anti-Griefing Vault' : 'On-Chain Direct';
    }
    if (isSolo) {
        const lblPoolWsStatus = document.getElementById('lblPoolWsStatus');
        if (lblPoolWsStatus) {
            lblPoolWsStatus.textContent = factoryAddr ? 'Solo Mining (🛡️ Vault)' : 'Solo Mining (Direct)';
        }
    }

    const bar = document.getElementById('soloVaultStatusBar');
    if (!bar) return;
    if (!isSolo || !factoryAddr || !isValidUser) {
        bar.classList.add('hidden');
        return;
    }
    bar.classList.remove('hidden');

    const linkAddr = document.getElementById('linkSoloVaultAddr');
    const badgeState = document.getElementById('badgeSoloVaultState');
    const badgeTank = document.getElementById('badgeSoloVaultTank');
    const btnDeploy = document.getElementById('btnDeploySoloVaultNow');
    const btnLink = document.getElementById('btnLinkSoloVaultTank');

    const targetAddr = soloVaultState.deployedAddress || soloVaultState.predictedAddress;
    if (linkAddr) {
        if (targetAddr && targetAddr.startsWith('0x') && targetAddr.length === 42) {
            linkAddr.textContent = `${targetAddr.slice(0, 6)}...${targetAddr.slice(-4)}`;
            const explorer = (typeof getActiveExplorerUrl === 'function') ? getActiveExplorerUrl() : 'https://basescan.org';
            linkAddr.href = `${explorer}/address/${targetAddr}`;
        } else {
            linkAddr.textContent = 'Syncing...';
            linkAddr.href = '#';
        }
    }

    const isDeployed = Boolean(soloVaultState.deployedAddress);
    if (badgeState) {
        if (isDeployed) {
            badgeState.textContent = 'Deployed ✓';
            badgeState.className = 'px-1.5 py-0.5 rounded bg-neon-green/15 text-neon-green border border-neon-green/35 font-bold';
        } else {
            badgeState.textContent = 'Not Deployed (Deploys on Brew)';
            badgeState.className = 'px-1.5 py-0.5 rounded bg-amber-500/15 text-amber-300 border border-amber-500/35 font-bold';
        }
    }

    let tankAddr = null;
    try {
        if (typeof getOrCreateSessionWallet === 'function') {
            const sw = getOrCreateSessionWallet();
            tankAddr = sw && sw.address ? sw.address : null;
        }
    } catch (_) {}
    const tankMatched = Boolean(
        isDeployed &&
        soloVaultState.submitter &&
        tankAddr &&
        soloVaultState.submitter.toLowerCase() === tankAddr.toLowerCase()
    );

    if (badgeTank) {
        if (isDeployed && tankMatched) {
            badgeTank.textContent = 'Gas Tank Linked ✓';
            badgeTank.className = 'px-1.5 py-0.5 rounded bg-neon-green/15 text-neon-green border border-neon-green/35';
        } else if (isDeployed) {
            badgeTank.textContent = 'Gas Tank Unlinked';
            badgeTank.className = 'px-1.5 py-0.5 rounded bg-amber-500/15 text-amber-300 border border-amber-500/35';
        } else {
            badgeTank.textContent = 'Gas Tank auto-linked on deploy';
            badgeTank.className = 'px-1.5 py-0.5 rounded bg-neon-cyan/10 text-neon-cyan border border-neon-cyan/30';
        }
    }

    if (btnDeploy) {
        if (!isDeployed) {
            btnDeploy.classList.remove('hidden');
        } else {
            btnDeploy.classList.add('hidden');
        }
    }
    if (btnLink) {
        if (isDeployed && !tankMatched && tankAddr) {
            btnLink.classList.remove('hidden');
        } else {
            btnLink.classList.add('hidden');
        }
    }
}

async function deploySoloVaultNow() {
    const btn = document.getElementById('btnDeploySoloVaultNow');
    const origHtml = btn ? btn.innerHTML : '';
    try {
        if (!getSoloVaultFactoryAddress()) {
            alert('SoloMinerVaultFactory is not configured on this network yet.');
            return;
        }
        if (!userAddress || !userAddress.startsWith('0x') || (!signer && !(activeWalletType === 'smart_wallet' && coinbaseSmartProvider))) {
            if (typeof openWalletModal === 'function') openWalletModal();
            return;
        }
        if (btn) {
            btn.disabled = true;
            btn.classList.add('opacity-70', 'cursor-wait');
            btn.innerHTML = `<span class="animate-spin inline-block mr-1">⌛</span>Deploying...`;
        }
        const ready = await ensureSoloVaultReadyForSubmit();
        if (typeof syncOnChainState === 'function') await syncOnChainState(true);
        updateSoloVaultUI();
        if (ready && ready.useVault && ready.vaultAddress) {
            alert(`🛡️ SoloMinerVault deployed!\n\nVault Address: ${ready.vaultAddress}\n\nYour Gas Tank is linked as the authorized submitter for zero-popup Auto-Pilot.`);
        }
    } catch (err) {
        const msg = err.reason || err.shortMessage || err.message || 'Vault deploy cancelled or failed';
        if (typeof logTerminal === 'function') logTerminal(`⚠️ [SOLO VAULT DEPLOY] ${msg}`);
        alert(`Solo Vault Deploy: ${msg}`);
    } finally {
        if (btn) {
            btn.disabled = false;
            btn.classList.remove('opacity-70', 'cursor-wait');
            btn.innerHTML = origHtml || '⚡ Deploy Vault Now';
        }
        updateSoloVaultUI();
    }
}

async function syncSoloVaultGasTank() {
    const btn = document.getElementById('btnLinkSoloVaultTank');
    const origHtml = btn ? btn.innerHTML : '';
    try {
        await syncSoloVaultState(true);
        if (!soloVaultState.deployedAddress) {
            return deploySoloVaultNow();
        }
        const sw = getOrCreateSessionWallet();
        if (!sw || !sw.address) {
            throw new Error('Could not initialize local Gas Tank wallet.');
        }
        const vaultAbi = (typeof window !== 'undefined' && window.SOLO_VAULT_ABI) || SOLO_VAULT_ABI;
        if (btn) {
            btn.disabled = true;
            btn.classList.add('opacity-70', 'cursor-wait');
            btn.innerHTML = `<span class="animate-spin inline-block mr-1">⌛</span>Linking...`;
        }
        logTerminal(`⛽ [SOLO VAULT] Authorizing Gas Tank ${sw.address.slice(0, 6)}...${sw.address.slice(-4)} on vault ${soloVaultState.deployedAddress.slice(0, 6)}...`);
        if (activeWalletType === 'smart_wallet' && coinbaseSmartProvider) {
            const vIface = new ethers.Interface(vaultAbi);
            const data = vIface.encodeFunctionData("setSubmitter", [sw.address]);
            const chainHex = '0x' + BASE_SEPOLIA_CHAIN_ID.toString(16);
            const paymasterUrl = window.BASE_SEPOLIA_CONFIG && window.BASE_SEPOLIA_CONFIG.paymasterRpcUrl;
            const paramsObj = {
                version: '1.0',
                chainId: chainHex,
                from: userAddress,
                calls: [{ to: soloVaultState.deployedAddress, value: '0x0', data }]
            };
            if (paymasterUrl) paramsObj.capabilities = { paymasterService: { url: paymasterUrl } };
            await coinbaseSmartProvider.request({ method: 'wallet_sendCalls', params: [paramsObj] }).catch(async (pmErr) => {
                if (classifySmartWalletCallError(pmErr) === 'rejected') throw pmErr;
                if (!paymasterUrl) throw pmErr;
                delete paramsObj.capabilities;
                return coinbaseSmartProvider.request({ method: 'wallet_sendCalls', params: [paramsObj] });
            });
            for (let i = 0; i < 15; i++) {
                await new Promise(r => setTimeout(r, 1500));
                await syncSoloVaultState(true);
                if (soloVaultState.submitter && soloVaultState.submitter.toLowerCase() === sw.address.toLowerCase()) break;
            }
        } else if (signer) {
            const vaultWithSigner = new ethers.Contract(soloVaultState.deployedAddress, vaultAbi, signer);
            const tx = await vaultWithSigner.setSubmitter(sw.address);
            logTerminal(`⏳ [SOLO VAULT TX] Link Gas Tank Hash: ${tx.hash}`);
            if (typeof waitForReceiptSafe === 'function') {
                await waitForReceiptSafe(tx.hash, 45000);
            } else {
                await tx.wait();
            }
            await syncSoloVaultState(true);
        } else {
            throw new Error('Connect your wallet to update the vault submitter.');
        }
        updateSoloVaultUI();
        logTerminal(`✅ [SOLO VAULT] Gas Tank ${sw.address.slice(0, 6)}...${sw.address.slice(-4)} linked as authorized submitter!`);
    } catch (err) {
        const msg = err.reason || err.shortMessage || err.message || 'Link Gas Tank cancelled or failed';
        if (typeof logTerminal === 'function') logTerminal(`⚠️ [SOLO VAULT LINK] ${msg}`);
        alert(`Link Gas Tank: ${msg}`);
    } finally {
        if (btn) {
            btn.disabled = false;
            btn.classList.remove('opacity-70', 'cursor-wait');
            btn.innerHTML = origHtml || '⛽ Link Gas Tank';
        }
        updateSoloVaultUI();
    }
}

if (typeof window !== 'undefined') {
    window.deploySoloVaultNow = deploySoloVaultNow;
    window.syncSoloVaultGasTank = syncSoloVaultGasTank;
    window.updateSoloVaultUI = updateSoloVaultUI;
}

// Consensus Epoch State (3-Minute Sandbox Epochs; 8-Hour on Mainnet)
const EPOCH_DURATION_SEC = 180;
let epochStartTime = parseInt(localStorage.getItem('xbux_epoch_start') || '0');
let currentEpochRound = parseInt(localStorage.getItem('xbux_epoch_round') || '1');
let epochGenesis = parseInt(localStorage.getItem('xbux_epoch_genesis') || '0', 10) || 0;
let autoPausedRound = null;

function isSoloRoundAutoPaused() {
    const isSolo = (typeof currentMiningStrategy === 'undefined' || currentMiningStrategy === 'solo');
    if (!isSolo) return false;
    if (autoPausedRound !== null && Number(autoPausedRound) === Number(currentEpochRound)) {
        return true;
    }
    if (localStorage.getItem('xbux_epoch_submitted') === 'true' &&
        localStorage.getItem('xbux_last_submitted_round') === String(currentEpochRound)) {
        autoPausedRound = currentEpochRound;
        return true;
    }
    return false;
}

if (!epochStartTime || epochStartTime <= 0) {
    epochStartTime = Math.floor(Date.now() / 1000);
    localStorage.setItem('xbux_epoch_start', epochStartTime.toString());
}

let hasUserGestureThisSession = false;
let autoResumeFailureCount = 0;
let lastAutoResumeFailureTime = 0;

function getSoloAutoResumeRound(addr = userAddress) {
    if (!addr || typeof addr !== 'string' || !addr.startsWith('0x') || addr.length !== 42) return null;
    try {
        const raw = localStorage.getItem(getAccountStorageKey('solo_auto_resume_round', addr));
        if (raw === null || raw === '') return null;
        const parsed = parseInt(raw, 10);
        return (Number.isInteger(parsed) && parsed >= 0) ? parsed : null;
    } catch (_) {
        return null;
    }
}

function setSoloAutoResumeRound(round, addr = userAddress) {
    if (!addr || typeof addr !== 'string' || !addr.startsWith('0x') || addr.length !== 42) return;
    const num = Number(round);
    if (!Number.isInteger(num) || num < 0) return;
    try {
        localStorage.setItem(getAccountStorageKey('solo_auto_resume_round', addr), String(num));
    } catch (_) {}
}

function clearSoloAutoResumeRound(addr = userAddress) {
    try {
        localStorage.removeItem('xbux_solo_auto_resume_round');
        if (addr && typeof addr === 'string' && addr.startsWith('0x') && addr.length === 42) {
            localStorage.removeItem(getAccountStorageKey('solo_auto_resume_round', addr));
        }
    } catch (_) {}
}

function isSoloAutoResumeArmedForCurrentRound() {
    if (typeof isMiningDesired !== 'undefined' && isMiningDesired) return true;
    const armedRound = getSoloAutoResumeRound();
    return armedRound !== null && Number(armedRound) === Number(currentEpochRound);
}

function hasPendingSoloAutoResumeForRound(targetRound) {
    const isSolo = (typeof currentMiningStrategy === 'undefined' || currentMiningStrategy === 'solo');
    if (!isSolo) return false;
    const armedRound = getSoloAutoResumeRound();
    return armedRound !== null && Number(targetRound) > Number(armedRound);
}

function lockSoloRoundStandby(targetRound, { armAutoResume = true } = {}) {
    const isSolo = (typeof currentMiningStrategy === 'undefined' || currentMiningStrategy === 'solo');
    const safeTarget = Number(targetRound);
    const safeCurrent = Number(currentEpochRound);
    // CRITICAL TRANSIT-GRACE GUARD: submitting prior round N inside round N+1 must NEVER lock or stop round N+1 workers
    if (!isSolo || !Number.isInteger(safeTarget) || safeTarget !== safeCurrent) {
        return false;
    }
    autoPausedRound = safeTarget;
    try {
        localStorage.setItem('xbux_epoch_submitted', 'true');
        localStorage.setItem('xbux_last_submitted_round', String(safeTarget));
    } catch (_) {}
    if (armAutoResume) {
        isMiningDesired = true;
        try {
            localStorage.setItem('xbux_mining_desired', 'true');
        } catch (_) {}
        setSoloAutoResumeRound(safeTarget);
    }
    stopMining(false);
    updateMiningUIState('round_locked');
    return true;
}

async function maybeAutoResumeSoloAfterStandby() {
    if (currentMode !== 'live') return false;
    const isSolo = (typeof currentMiningStrategy === 'undefined' || currentMiningStrategy === 'solo');
    if (!isSolo) return false;
    if (typeof signer === 'undefined' || !signer || typeof userAddress === 'undefined' || !userAddress || !userAddress.startsWith('0x') || userAddress.length !== 42) return false;
    if (isMiningActive || isStartingMining || isTransitioningRound || pausedMiningForClaimModal) return false;
    if (isSoloRoundAutoPaused()) return false;
    if (!hasPendingSoloAutoResumeForRound(currentEpochRound)) return false;

    const zeroHash = '0x0000000000000000000000000000000000000000000000000000000000000000';
    let seedHex = SANDBOX_STATE && SANDBOX_STATE.seed;
    if (!seedHex || seedHex === zeroHash) {
        const readOnly = getLiveReadOnlyContract();
        if (readOnly) {
            seedHex = await withRpcTimeout(readOnly.seed(currentEpochRound), RPC_VIEW_TIMEOUT_MS, 'auto-resume seed check').catch(() => zeroHash);
            if (seedHex && seedHex !== zeroHash && SANDBOX_STATE) {
                SANDBOX_STATE.seed = seedHex;
            }
        }
    }

    isMiningDesired = true;
    try { localStorage.setItem('xbux_mining_desired', 'true'); } catch (_) {}

    if (seedHex && seedHex !== zeroHash) {
        const prevArmed = getSoloAutoResumeRound();
        clearSoloAutoResumeRound();
        logTerminal(`🔒➡️☕ [AUTO-RESUME] Round #${currentEpochRound} is active and seeded (was in standby after Round #${prevArmed}). Resuming Solo mining automatically...`);
        await toggleMining('auto');
        return true;
    }

    // Wait silently if unseeded (avoid unsolicited MetaMask popup on reload/wake); backgroundWorkerCheck / Gas Tank handles resume
    updateMiningUIState('standby_unseeded');
    return false;
}

let liveContract = null;
let liveReadOnlyContract = null;
let sharedReadOnlyProvider = null;
let activeRpcIndex = 0;

const RPC_VIEW_TIMEOUT_MS = 10000;

function withRpcTimeout(promise, timeoutMs = RPC_VIEW_TIMEOUT_MS, label = 'RPC call') {
    let timerId;
    const timeoutPromise = new Promise((_, reject) => {
        timerId = setTimeout(() => reject(new Error(`${label} timed out after ${timeoutMs}ms`)), timeoutMs);
    });
    return Promise.race([promise, timeoutPromise]).finally(() => clearTimeout(timerId));
}

function createReadOnlyJsonRpcProvider(rpcUrl) {
    let target = rpcUrl;
    if (typeof ethers !== 'undefined' && typeof ethers.FetchRequest === 'function') {
        const req = new ethers.FetchRequest(rpcUrl);
        req.timeout = RPC_VIEW_TIMEOUT_MS;
        target = req;
    }
    return new ethers.JsonRpcProvider(target, BASE_SEPOLIA_CHAIN_ID, {
        staticNetwork: true,
        batchMaxCount: 1
    });
}

function getReadOnlyRpcProvider() {
    if (sharedReadOnlyProvider) return sharedReadOnlyProvider;
    const pool = (Array.isArray(BASE_SEPOLIA_RPC_POOL) && BASE_SEPOLIA_RPC_POOL.length > 0)
        ? BASE_SEPOLIA_RPC_POOL
        : [BASE_SEPOLIA_RPC];
    const rpc = activeRelayEndpoint || pool[activeRpcIndex % pool.length];
    sharedReadOnlyProvider = createReadOnlyJsonRpcProvider(rpc);
    return sharedReadOnlyProvider;
}

function rotateReadOnlyRpcProvider(reason = 'RPC error') {
    const pool = (Array.isArray(BASE_SEPOLIA_RPC_POOL) && BASE_SEPOLIA_RPC_POOL.length > 0)
        ? BASE_SEPOLIA_RPC_POOL
        : [BASE_SEPOLIA_RPC];
    if (pool.length <= 1) return;
    activeRpcIndex = (activeRpcIndex + 1) % pool.length;
    const nextRpc = pool[activeRpcIndex];
    console.warn(`[MULTI-RPC] Rotating read-only provider to: ${nextRpc} (Reason: ${reason})`);
    sharedReadOnlyProvider = createReadOnlyJsonRpcProvider(nextRpc);
    liveReadOnlyContract = null; // Flush contract cache to rebind to new provider
    sessionWalletInstance = null; // Invalidate session wallet cache so it reconnects to new provider
}

const lastKnownBalanceCache = new Map();

async function fetchSafeBalanceWithMultiRpc(address, fallbackBigInt = null) {
    if (!address || typeof address !== 'string' || !address.startsWith('0x') || address.length !== 42) {
        return 0n;
    }
    const lower = address.toLowerCase();

    // Determine candidate fallback from parameter, in-memory cache, or localStorage
    let candidateFallback = null;
    if (fallbackBigInt !== null && typeof fallbackBigInt === 'bigint') {
        candidateFallback = fallbackBigInt;
    } else if (lastKnownBalanceCache.has(lower)) {
        candidateFallback = lastKnownBalanceCache.get(lower);
    } else {
        try {
            const sw = (typeof getOrCreateSessionWallet === 'function') ? getOrCreateSessionWallet() : null;
            const isTank = sw && sw.address && sw.address.toLowerCase() === lower;
            const isWallet = typeof userAddress === 'string' && userAddress.toLowerCase() === lower;
            let stored = null;
            if (isTank) {
                stored = (typeof localStorage !== 'undefined') ? localStorage.getItem('xbux_last_known_tank_bal') : null;
            } else if (isWallet) {
                stored = (typeof localStorage !== 'undefined') ? localStorage.getItem('xbux_last_known_wallet_bal') : null;
            }
            if (stored && /^\d+$/.test(stored)) {
                candidateFallback = BigInt(stored);
            }
        } catch (_) {}
    }

    const pool = (Array.isArray(BASE_SEPOLIA_RPC_POOL) && BASE_SEPOLIA_RPC_POOL.length > 0)
        ? BASE_SEPOLIA_RPC_POOL
        : [BASE_SEPOLIA_RPC];
    const maxAttempts = Math.min(3, pool.length);
    let lastErr = null;

    for (let attempt = 0; attempt < maxAttempts; attempt++) {
        try {
            const p = (attempt === 0)
                ? getReadOnlyRpcProvider()
                : createReadOnlyJsonRpcProvider(pool[(activeRpcIndex + attempt) % pool.length]);

            if (p && typeof p.getBalance === 'function') {
                const bal = await withRpcTimeout(p.getBalance(address), 4000, `getBalance(${address.slice(0, 6)}...)`);
                if (typeof bal === 'bigint') {
                    lastKnownBalanceCache.set(lower, bal);
                    try {
                        const sw = (typeof getOrCreateSessionWallet === 'function') ? getOrCreateSessionWallet() : null;
                        const isTank = sw && sw.address && sw.address.toLowerCase() === lower;
                        const isWallet = typeof userAddress === 'string' && userAddress.toLowerCase() === lower;
                        if (typeof localStorage !== 'undefined') {
                            if (isTank) {
                                localStorage.setItem('xbux_last_known_tank_bal', bal.toString());
                            } else if (isWallet) {
                                localStorage.setItem('xbux_last_known_wallet_bal', bal.toString());
                            }
                        }
                    } catch (_) {}
                    if (attempt > 0) {
                        rotateReadOnlyRpcProvider(`Recovered balance via backup RPC pool index ${(activeRpcIndex + attempt) % pool.length}`);
                    }
                    fetchSafeBalanceWithMultiRpc.lastError = false;
                    return bal;
                }
            }
        } catch (err) {
            lastErr = err;
            console.warn(`[MULTI-RPC] getBalance failed for ${address.slice(0, 6)}... on attempt ${attempt + 1}/${maxAttempts}:`, err.message || err);
        }
    }

    fetchSafeBalanceWithMultiRpc.lastError = true;
    if (candidateFallback !== null && candidateFallback > 0n) {
        console.warn(`[MULTI-RPC] RPC queries timed out/failed for ${address.slice(0, 6)}...; preserving last-known non-zero balance: ${typeof ethers !== 'undefined' ? ethers.formatEther(candidateFallback) : candidateFallback.toString()} ETH`);
        return candidateFallback;
    }

    return candidateFallback !== null ? candidateFallback : 0n;
}
fetchSafeBalanceWithMultiRpc.lastError = false;

async function waitForReceiptSafe(txHash, timeoutMs = 45000) {
    if (!txHash || typeof txHash !== 'string' || !txHash.startsWith('0x')) return null;
    const start = Date.now();
    let poolIdx = 0;
    while (Date.now() - start < timeoutMs) {
        try {
            const rpcUrl = BASE_SEPOLIA_RPC_POOL[poolIdx % BASE_SEPOLIA_RPC_POOL.length];
            const p = (poolIdx === 0)
                ? getReadOnlyRpcProvider()
                : createReadOnlyJsonRpcProvider(rpcUrl);
            const receipt = await withRpcTimeout(p.getTransactionReceipt(txHash), RPC_VIEW_TIMEOUT_MS, 'getTransactionReceipt');
            if (receipt && receipt.blockNumber) {
                return receipt;
            }
        } catch (err) {
            poolIdx++;
        }
        await new Promise(r => setTimeout(r, 2200));
    }
    return null;
}

function getLiveReadOnlyContract() {
    if (liveReadOnlyContract) return liveReadOnlyContract;
    try {
        const addr = (window.BASE_SEPOLIA_CONFIG && window.BASE_SEPOLIA_CONFIG.tokenAddress) || TESTNET_CONTRACT_ADDRESS;
        const fallbackProvider = getReadOnlyRpcProvider();
        const abi = window.SPACE_BUCKS_ABI || [
            "function currentRound() view returns (uint256)",
            "function closedRounds() view returns (uint256)",
            "function genesis() view returns (uint256)",
            "function maxDigest() view returns (uint256)",
            "function seed(uint256) view returns (bytes32)",
            "function challenge(uint256 r, address recipient) view returns (bytes32)",
            "function weightOf(uint256 r, address recipient) view returns (uint256)",
            "function claimed(uint256 r, address recipient) view returns (bool)",
            "function totalRoundWeight(uint256 r) view returns (uint256)",
            "function roundEmission(uint256 r) view returns (uint256)",
            "function previewReward(uint256 r, address recipient) view returns (uint256 routineReward, uint256 motherlodeReward)",
            "function roundSettledRoutine(uint256 r) view returns (uint256)",
            "function roundThrottleBps(uint256 r) view returns (uint256)",
            "function roundRoutineRain(uint256 r) view returns (uint256)",
            "function roundSparkBounty(uint256) view returns (uint256)",
            "function hasMotherlode(uint256 r, address recipient) view returns (bool)",
            "function getMotherlodeWinners(uint256 r) view returns (address[])",
            "function motherlodeHits(uint256 r, address recipient) view returns (uint256)",
            "function totalRoundMotherlodeHits(uint256 r) view returns (uint256)",
            "function roundMotherlodeMask(uint256 r, address recipient) view returns (uint8)",
            "function motherlodeClaimed(uint256 r, address recipient) view returns (bool)",
            "function roundMotherlodePayoutPerWinner(uint256 r) view returns (uint256)",
            "function lastSettledMotherlodeRound() view returns (uint256)",
            "function activeEra() view returns (uint256)",
            "function eraRemainingBudget() view returns (uint256)",
            "function emaWeight() view returns (uint256)",
            "function settleMotherlodeBatch(uint256 maxRounds)",
            "function motherlodePool() view returns (uint256)",
            "function hydrologicalReservoir() view returns (uint256)",
            "function marqueeSponsorName() view returns (string)",
            "function marqueeMotherlodeShield() view returns (bool)",
            "function highestSponsorshipRecord() view returns (uint256)",
            "function nextMarqueeSponsorName() view returns (string)",
            "function nextSponsorshipRecord() view returns (uint256)",
            "function pokeSeed() returns (bytes32)",
            "function submitWork(uint256 r, address recipient, uint256[8] calldata nonces, bytes[8] calldata solutions)",
            "function claim(uint256 r, address recipient)",
            "function claimBatch(uint256[] calldata rounds, address recipient)",
            "function balanceOf(address) view returns (uint256)",
            "function transfer(address to, uint256 amount) returns (bool)",
            "function sponsorReservoir(uint256 amount, string calldata sponsorName, string calldata memo)",
            "function totalSupply() view returns (uint256)"
        ];
        liveReadOnlyContract = new ethers.Contract(addr, abi, fallbackProvider);
    } catch (e) {
        console.warn("Could not instantiate live read-only contract:", e);
    }
    return liveReadOnlyContract;
}

// Immortal Client: Custom Relay / L3 Endpoint Injection
let activeRelayEndpoint = localStorage.getItem('xbux_relay_endpoint') || localStorage.getItem('spacebucks_relay_endpoint') || '';

// Pre-cached Equi-X WebAssembly Binary (Bypasses Web Worker Basic-Auth network restrictions in Safari/WebKit)
let cachedWasmBytes = null;
async function getEquiXWasmBytes() {
    if (cachedWasmBytes) return cachedWasmBytes;
    try {
        const res = await fetch('equix_core.wasm?v=2.5', { credentials: 'same-origin' });
        if (!res.ok) throw new Error(`HTTP ${res.status}: ${res.statusText}`);
        cachedWasmBytes = await res.arrayBuffer();
        logTerminal(`[ENGINE] Loaded equix_core.wasm (${(cachedWasmBytes.byteLength / 1024).toFixed(1)} KB).`);
        return cachedWasmBytes;
    } catch (err) {
        logTerminal(`❌ [ENGINE ERROR] Could not fetch equix_core.wasm: ${err.message}`);
        return null;
    }
}

function resetLocalCache() {
    const keys = [
        'xbux_kmv_buffer', 'xbux_epoch_submitted', 'xbux_epoch_start', 'xbux_epoch_round',
        'xbux_patron_leaderboard', 'xbux_user_sponsorship_burns', 'xbux_last_mined',
        'xbux_balance', 'xbux_blocks', 'xbux_supply', 'xbux_motherlode', 'xbux_reservoir',
        'spacebucks_balance', 'spacebucks_blocks', 'spacebucks_supply', 'spacebucks_motherlode'
    ];
    keys.forEach(k => localStorage.removeItem(k));
    logTerminal(`[DIAGNOSTICS] Local cache cleared. Reloading and re-syncing from Base Sepolia...`);
    location.reload();
}
window.resetLocalCache = resetLocalCache;
window.resetSandboxState = resetLocalCache;

function bootSpaceBuxApp() {
    if (window.__xbuxBooted) return;
    window.__xbuxBooted = true;
    initApp();
    initWorkerHeartbeat();
    setInterval(updateEpochTimer, 1000);
    syncStickyHeaderOffset();
    const headerEl = typeof document !== 'undefined' ? document.getElementById('mainHeader') : null;
    if (headerEl && typeof ResizeObserver !== 'undefined') {
        new ResizeObserver(syncStickyHeaderOffset).observe(headerEl);
    }
    setTimeout(() => {
        updateStrategyUI();
        if (typeof updateCustomPoolBadge === 'function') updateCustomPoolBadge();
        if (currentMiningStrategy !== 'solo') {
            connectPoolWebSocket();
        }
    }, 500);
}

function initApp() {
    activeWalletType = localStorage.getItem('xbux_wallet_type') || 'eoa';
    activeWalletBrand = localStorage.getItem('xbux_wallet_brand') || 'unknown';
    if (activeWalletType === 'smart_wallet' && currentMiningStrategy === 'solo') {
        currentMiningStrategy = 'syndicate';
        localStorage.setItem('xbux_mining_strategy', 'syndicate');
    }

    const isExplicitlyDisconnected = localStorage.getItem('xbux_wallet_disconnected') === 'true';
    userAddress = ''; // ARGON FIX: Only hydrate userAddress once provider verifies session
    currentMode = 'live'; // Canonical Base Sepolia Mode

    // Check URL parameters for ?relay= override
    const urlParams = new URLSearchParams(window.location.search);
    const qRelay = urlParams.get('relay');
    if (qRelay) {
        activeRelayEndpoint = qRelay;
        localStorage.setItem('xbux_relay_endpoint', qRelay);
    }

    const selectRelay = document.getElementById('selectRelayMode');
    const containerRelay = document.getElementById('customRelayContainer');
    const elRelay = document.getElementById('inputRelayEndpoint');
    if (activeRelayEndpoint) {
        if (selectRelay) selectRelay.value = 'custom';
        if (containerRelay) containerRelay.classList.remove('hidden');
        if (elRelay) elRelay.value = activeRelayEndpoint;
    } else {
        if (selectRelay) selectRelay.value = 'default';
        if (containerRelay) containerRelay.classList.add('hidden');
        if (elRelay) elRelay.value = '';
    }

    // Automatic Migration to 21 Billion Supply Scale (x1,000)
    if (!localStorage.getItem('xbux_21bn_migrated')) {
        SANDBOX_STATE.balance = Math.max(0, SANDBOX_STATE.balance * 1000);
        SANDBOX_STATE.totalSupply = Math.max(50000, SANDBOX_STATE.totalSupply * 1000);
        SANDBOX_STATE.motherlodeVault = Math.max(159817.35, SANDBOX_STATE.motherlodeVault * 1000);
        localStorage.setItem('xbux_balance', SANDBOX_STATE.balance.toString());
        localStorage.setItem('xbux_supply', SANDBOX_STATE.totalSupply.toString());
        localStorage.setItem('xbux_motherlode', SANDBOX_STATE.motherlodeVault.toString());
        localStorage.setItem('xbux_21bn_migrated', 'true');
    }

    initPatrons();
    setupWalletListeners();
    initSessionWallet();
    updateUI();
    updateWalletModalUI();
    updateEngineModeUI();
    updateFeeBufferUI();
    updateAudioUI();
    const unlockAudio = () => {
        primeAndUnlockAudio();
        window.removeEventListener('click', unlockAudio);
        window.removeEventListener('touchend', unlockAudio);
    };
    window.addEventListener('click', unlockAudio);
    window.addEventListener('touchend', unlockAudio);
    renderKmvTable();
    renderPatronLeaderboard();
    // Autonomous NPC simulation disabled by default to guarantee 100% mathematical token conservation
    syncNpcEngineUI();
    setInterval(backgroundWorkerCheck, 12000);
    logTerminal(`[INIT] SpaceBux Protocol ready (21 Billion $XBUX Max Supply).`);
    logTerminal(`[ALGO] Active Engine: Equi-X (Asymmetric Memory-Hard PoW by Tevador).`);
    if (activeRelayEndpoint) {
        logTerminal(`[RELAY] Active upstream endpoint: ${activeRelayEndpoint}`);
    }

    // Non-blocking pre-flight check for device biometric passkey support (used synchronously on connect click)
    if (typeof window !== 'undefined' && window.PublicKeyCredential && typeof window.PublicKeyCredential.isUserVerifyingPlatformAuthenticatorAvailable === 'function') {
        window.PublicKeyCredential.isUserVerifyingPlatformAuthenticatorAvailable()
            .then(avail => { window._xbuxPlatformAuthAvailable = avail; })
            .catch(() => { window._xbuxPlatformAuthAvailable = null; });
    }

    // Auto-reconnect authorized wallet on Base Sepolia or sync read-only chain state
    const detectedRabby = getInjectedRabbyProvider();
    const detectedMetaMask = getInjectedMetaMaskProvider();
    const preferred = localStorage.getItem('xbux_preferred_provider');
    const smartProvider = window.coinbaseSmartProvider || coinbaseSmartProvider;
    const tryAutoHydrateSmartWallet = (prov) => {
        if (!prov || typeof prov.request !== 'function' || userAddress || localStorage.getItem('xbux_wallet_disconnected') === 'true') return;
        prov.request({ method: 'eth_accounts' }).then(async accounts => {
            if (accounts && accounts.length > 0) {
                await hydrateSmartWalletSession(prov, accounts[0], { silent: true });
            } else {
                userAddress = '';
                localStorage.removeItem('xbux_address');
                currentMode = 'live';
                syncOnChainState();
                updateUI();
                updateWalletModalUI();
            }
        }).catch(() => {
            syncOnChainState();
            updateUI();
            updateWalletModalUI();
        });
    };

    if (!isExplicitlyDisconnected && (preferred === 'smart_wallet' || activeWalletType === 'smart_wallet')) {
        if (smartProvider && smartProvider.request) {
            tryAutoHydrateSmartWallet(smartProvider);
        } else {
            syncOnChainState();
            window.addEventListener('coinbase:ready', () => {
                tryAutoHydrateSmartWallet(window.coinbaseSmartProvider || coinbaseSmartProvider);
            }, { once: true });
        }
    } else if (!isExplicitlyDisconnected && (detectedRabby || detectedMetaMask || window.ethereum || window.coinbaseWalletExtension)) {
        const detectedCoinbase = window.coinbaseWalletExtension ||
            (window.ethereum && window.ethereum.providers && window.ethereum.providers.find(p => p.isCoinbaseWallet || p.isCoinbaseBrowser)) ||
            (window.ethereum && (window.ethereum.isCoinbaseWallet || window.ethereum.isCoinbaseBrowser) ? window.ethereum : null) ||
            (/CoinbaseBrowser|CoinbaseWallet|CBW/i.test(navigator.userAgent) && window.ethereum ? window.ethereum : null);

        let targetAutoProvider = null;
        if (preferred === 'rabby' && detectedRabby) {
            targetAutoProvider = detectedRabby;
        } else if (preferred === 'coinbase' && detectedCoinbase) {
            targetAutoProvider = detectedCoinbase;
        } else if (preferred === 'metamask' && detectedMetaMask) {
            targetAutoProvider = detectedMetaMask;
        } else {
            targetAutoProvider = detectedRabby || detectedCoinbase || detectedMetaMask || window.ethereum || window.coinbaseWalletExtension;
        }

        if (targetAutoProvider && targetAutoProvider.request) {
            targetAutoProvider.request({ method: 'eth_accounts' }).then(accounts => {
                if (accounts && accounts.length > 0) {
                    userAddress = accounts[0];
                    localStorage.setItem('xbux_address', userAddress);
                    activeWalletBrand = detectProviderBrand(targetAutoProvider);
                    localStorage.setItem('xbux_wallet_brand', activeWalletBrand);
                    connectWallet(targetAutoProvider);
                } else {
                    userAddress = '';
                    localStorage.removeItem('xbux_address');
                    currentMode = 'live';
                    syncOnChainState();
                    updateUI();
                    updateWalletModalUI();
                }
            }).catch(() => {
                syncOnChainState();
                updateUI();
                updateWalletModalUI();
            });
        } else {
            syncOnChainState();
        }
    } else {
        syncOnChainState();
    }
}

function onRelayModeChange(mode) {
    const container = document.getElementById('customRelayContainer');
    const input = document.getElementById('inputRelayEndpoint');
    if (mode === 'custom') {
        if (container) container.classList.remove('hidden');
        if (input) {
            input.focus();
            if (activeRelayEndpoint) input.value = activeRelayEndpoint;
        }
    } else {
        if (container) container.classList.add('hidden');
        if (input) input.value = '';
        updateRelayEndpoint('');
    }
}

function updateRelayEndpoint(val) {
    val = (val || '').trim();
    const selectRelay = document.getElementById('selectRelayMode');
    const containerRelay = document.getElementById('customRelayContainer');
    const el = document.getElementById('inputRelayEndpoint');

    if (!val || val.toLowerCase().includes('default') || val.toLowerCase().includes('direct')) {
        activeRelayEndpoint = '';
        localStorage.removeItem('xbux_relay_endpoint');
        localStorage.removeItem('spacebucks_relay_endpoint');
        if (selectRelay) selectRelay.value = 'default';
        if (containerRelay) containerRelay.classList.add('hidden');
        if (el) el.value = '';
        logTerminal(`[RELAY] Upstream switched to: Direct Base L2 Native RPC.`);
    } else {
        activeRelayEndpoint = val;
        localStorage.setItem('xbux_relay_endpoint', val);
        if (selectRelay) selectRelay.value = 'custom';
        if (containerRelay) containerRelay.classList.remove('hidden');
        logTerminal(`[RELAY] Upstream switched to Custom Relay/L3: ${val}`);
    }
    sharedReadOnlyProvider = null;
    liveReadOnlyContract = null;
    sessionWalletInstance = null;
}

// Balance Privacy State (Persisted in localStorage)
let isBalanceHidden = (localStorage.getItem('xbux_hide_balance') === 'true');

function toggleBalancePrivacy() {
    isBalanceHidden = !isBalanceHidden;
    localStorage.setItem('xbux_hide_balance', isBalanceHidden.toString());
    updateUI();
}

/**
 * Format balance with dynamic micro-miner precision (4-6 decimals)
 */
function formatPrecisionBalance(val, forceMask = false) {
    if (forceMask || isBalanceHidden) {
        return '••••••••';
    }
    const n = Number(val) || 0;
    // Micro-earnings under 1 XBUX get 6 decimals; under 1000 get 4 decimals; larger balances get 2 decimals
    let minDec = 2;
    let maxDec = 4;
    if (n > 0 && n < 1) {
        minDec = 4;
        maxDec = 6;
    } else if (n >= 1 && n < 1000) {
        minDec = 2;
        maxDec = 4;
    } else {
        minDec = 2;
        maxDec = 2;
    }
    return n.toLocaleString(undefined, {
        minimumFractionDigits: minDec,
        maximumFractionDigits: maxDec
    });
}

/**
 * Auto-scaling metric format for hashrate (H/s, kH/s, MH/s, GH/s, TH/s)
 */
function formatHashrate(val) {
    const h = Number(val);
    if (!h || isNaN(h) || h <= 0) return '0 H/s';
    if (h >= 1e12) return (h / 1e12).toFixed(2) + ' TH/s';
    if (h >= 1e9) return (h / 1e9).toFixed(2) + ' GH/s';
    if (h >= 1e6) return (h / 1e6).toFixed(2) + ' MH/s';
    if (h >= 1e3) return (h / 1e3).toFixed(2) + ' kH/s';
    return Math.round(h) + ' H/s';
}

function getConsensusRadarTargetLabel() {
    const cfg = (typeof window !== 'undefined' && window.BASE_SEPOLIA_CONFIG) ? window.BASE_SEPOLIA_CONFIG : {};
    const bits = Number(cfg.difficultyBits) || 12;
    return `${bits} bits (Equi-X Canonical)`;
}

function updateUI() {
    // 1. Balance Display with Privacy Masking & Variable Micro-Precision
    const elBal = document.getElementById('statBalance');
    const elEye = document.getElementById('iconBalanceEye');
    const elEyeAction = document.getElementById('lblBalanceEyeAction');
    if (elBal) {
        elBal.textContent = formatPrecisionBalance(SANDBOX_STATE.balance);
    }
    if (elEye) {
        // When balance is hidden: show Closed/Monkey eye (🙈 or 🔒)
        // When balance is visible: show Open eye (👁️)
        elEye.textContent = isBalanceHidden ? '👁️' : '🙈';
    }
    if (elEyeAction) {
        elEyeAction.textContent = isBalanceHidden ? 'Show' : 'Hide';
    }

    const elSponsorBal = document.getElementById('lblSponsorWalletBalance');
    if (elSponsorBal) {
        elSponsorBal.textContent = isBalanceHidden ? '••••••••' : formatPrecisionBalance(SANDBOX_STATE.balance);
    }

    document.getElementById('statReward').textContent = '4,794,520';
    if (typeof updatePendingTransitUI === 'function') updatePendingTransitUI();
    document.getElementById('statSupply').textContent = SANDBOX_STATE.totalSupply.toLocaleString();

    // Global Hashrate calculation from on-chain KMV weights + active workers
    const elGlobalHps = document.getElementById('statGlobalHps');
    if (elGlobalHps) {
        let activeHps = 0;
        for (let tid in threadHashRates) activeHps += (threadHashRates[tid] || 0);
        const onChainHps = SANDBOX_STATE.globalHps || 0;
        const displayHps = Math.max(Math.round(activeHps), onChainHps);
        elGlobalHps.textContent = formatHashrate(displayHps);
        elGlobalHps.title = `${displayHps.toLocaleString()} H/s (Estimated Network Power)`;
    }

    // Update Hydrological Reservoir counters
    const elRes = document.getElementById('statReservoir');
    if (elRes) elRes.textContent = (SANDBOX_STATE.reservoir || 0).toLocaleString(undefined, {minimumFractionDigits: 2, maximumFractionDigits: 4});
    const elResWall = document.getElementById('statReservoirWall');
    if (elResWall) elResWall.textContent = (SANDBOX_STATE.reservoir || 0).toLocaleString(undefined, {maximumFractionDigits: 0}) + ' $XBUX';

    // Update Motherlode Vault counters & Dynamic Marquee Sponsor
    const baselineInflow = (typeof currentMode !== 'undefined' && currentMode === 'live')
        ? ((typeof isMiningActive !== 'undefined' && isMiningActive) ? 3196.35 : 0)
        : 159817.35;
    const currentVault = Math.max(baselineInflow, SANDBOX_STATE.motherlodeVault || 0);
    const rolloverVault = Math.max(0, currentVault - baselineInflow);

    const elVault = document.getElementById('statMotherlode');
    const elPayout = document.getElementById('statMotherlodePayout');
    const elTooltip = document.getElementById('statMotherlodeTooltip');

    if (elVault) {
        elVault.textContent = currentVault.toLocaleString(undefined, {minimumFractionDigits: 2, maximumFractionDigits: 2});
    }
    if (elPayout) {
        elPayout.textContent = (currentVault * 0.90).toLocaleString(undefined, {minimumFractionDigits: 2, maximumFractionDigits: 2});
    }
    if (elTooltip) {
        elTooltip.textContent = `Active Bounty: ${currentVault.toLocaleString(undefined, {minimumFractionDigits: 2, maximumFractionDigits: 2})} $XBUX (Round Inflow: ${baselineInflow.toLocaleString()} $XBUX + Rollover: ${rolloverVault.toLocaleString(undefined, {minimumFractionDigits: 2, maximumFractionDigits: 2})} $XBUX)`;
    }

    const elMarqueeText = document.getElementById('marqueeSponsorText');
    if (elMarqueeText && SANDBOX_STATE.marqueeSponsor) {
        elMarqueeText.textContent = SANDBOX_STATE.marqueeSponsor;
    }

    document.getElementById('displayWalletAddress').textContent = (signer && userAddress) ? userAddress : 'Not Connected';
    document.getElementById('lblChallenge').textContent = SANDBOX_STATE.challenge.slice(0, 10) + '...' + SANDBOX_STATE.challenge.slice(-6);

    const walletShort = (signer && userAddress) ? (userAddress.slice(0, 6) + '...' + userAddress.slice(-4)) : 'Connect';
    const elWalletText = document.getElementById('walletText');
    const elWalletDot = document.getElementById('walletDot');
    if (elWalletText && elWalletDot) {
        if (currentMode === 'sandbox') {
            elWalletText.textContent = 'Sandbox: ' + (userAddress ? (userAddress.slice(0, 6) + '...' + userAddress.slice(-4)) : 'Active');
            elWalletDot.className = 'w-2 h-2 rounded-full bg-amber-400';
        } else {
            if (signer && userAddress) {
                const info = getProviderDisplayInfo(getActiveEip1193Provider() || coinbaseSmartProvider || window.ethereum);
                elWalletText.textContent = `${info.icon} ${info.short}: ${walletShort}`;
                elWalletDot.className = 'w-2 h-2 rounded-full bg-neon-green';
            } else {
                elWalletText.textContent = 'Connect Wallet';
                elWalletDot.className = 'w-2 h-2 rounded-full bg-gray-500';
            }
        }
    }
    updateWalletModalUI();

    const diag = document.getElementById('diagTargetBits');
    if (diag) diag.innerHTML = getConsensusRadarTargetLabel();

    // Update Live Estimated Round Share
    const est = calculateEstimatedReward();
    const elEst = document.getElementById('statEstReward');
    if (elEst) {
        if (isBalanceHidden) {
            elEst.textContent = '•••••••• $XBUX';
        } else {
            elEst.textContent = est > 0 ? `~${formatPrecisionBalance(est)} $XBUX` : '0.00 $XBUX';
        }
    }

    updateThreadUI();
    updateEpochTimer();
    updatePoolClaimButtonState();
}

function calculateEstimatedReward() {
    // Live mode uses SQRT+EMA throttled routine pool (2% Era 1 floor = 28,767.12 $XBUX up to 1,438,356.16);
    // Sandbox mode simulates unthrottled Era 1 (1,438,356.16 $XBUX).
    const eraRoutinePool = (typeof currentMode !== 'undefined' && currentMode === 'live')
        ? (Number(SANDBOX_STATE.liveRoutinePool) > 0 ? Number(SANDBOX_STATE.liveRoutinePool) : 28767.12)
        : 1438356.16;

    if (typeof currentMiningStrategy !== 'undefined' && currentMiningStrategy !== 'solo') {
        if (poolRoundAcceptedShares <= 0) return 0;

        // Use exact PPLNS proportion when coordinator reports totalRoundShares;
        // otherwise fall back to equal share across active pool workers.
        let minerPoolFraction = 1 / Math.max(1, poolActiveWorkers || 1);
        if (poolRoundTotalShares > 0) {
            const denomShares = Math.max(poolRoundAcceptedShares, poolRoundTotalShares);
            minerPoolFraction = Math.min(1.0, poolRoundAcceptedShares / denomShares);
        }

        // Factor in global on-chain round weight if the pool vault already has weight on-chain
        let poolGlobalFraction = 1.0;
        if (currentMode === 'live') {
            const totalWeight = Number(SANDBOX_STATE.totalRoundWeight || 0);
            const poolWeight = Number(SANDBOX_STATE.poolVaultRoundWeight || 0);
            if (totalWeight > 0 && poolWeight > 0) {
                poolGlobalFraction = Math.min(1.0, poolWeight / totalWeight);
            }
        }
        return minerPoolFraction * poolGlobalFraction * eraRoutinePool;
    }

    if (kmvBuffer.length === 0) return 0;
    const bufferProgress = Math.min(1.0, kmvBuffer.length / 8);

    if (currentMode === 'live') {
        const totalWeight = Number(SANDBOX_STATE.totalRoundWeight || 0);
        const userWeight = Number(SANDBOX_STATE.userRoundWeight || 0);
        if (totalWeight > 0 && userWeight > 0) {
            const share = Math.min(1.0, userWeight / totalWeight);
            return share * eraRoutinePool;
        }
    }
    // Baseline for single miner / accumulating quota:
    // With 8/8 proofs locked and no competing miners, miner earns 100% of the routine pool
    return bufferProgress * eraRoutinePool;
}

function updateEpochTimer() {
    const isLive = currentMode === 'live';
    const configDuration = (window.BASE_SEPOLIA_CONFIG && window.BASE_SEPOLIA_CONFIG.roundDuration) || (8 * 3600);
    const duration = isLive ? configDuration : EPOCH_DURATION_SEC;
    const nowSec = Math.floor(Date.now() / 1000);
    const elapsed = nowSec - epochStartTime;
    const remaining = Math.max(0, duration - elapsed);

    const badge = document.getElementById('badgeSpeedLimit');
    const lblKmvTitle = document.getElementById('lblKmvEpochTitle');

    const hrs = Math.floor(remaining / 3600);
    const mins = Math.floor((remaining % 3600) / 60);
    const secs = remaining % 60;
    const timeStr = hrs > 0 
        ? `${hrs}h ${mins}m ${secs < 10 ? '0' : ''}${secs}s`
        : `${mins}m ${secs < 10 ? '0' : ''}${secs}s`;

    if (badge) {
        if (remaining > 0) {
            badge.textContent = `Round #${currentEpochRound}: ${timeStr} remaining`;
            badge.className = 'px-2.5 py-0.5 text-[10px] font-mono rounded bg-neon-cyan/20 text-neon-cyan border border-neon-cyan/40 font-bold';
        } else {
            badge.textContent = `Round #${currentEpochRound}: Settling Epoch...`;
            badge.className = 'px-2.5 py-0.5 text-[10px] font-mono rounded bg-amber-500/20 text-amber-300 border border-amber-500/40 font-bold animate-pulse';
        }
    }

    const elMotherlodeTimer = document.getElementById('motherlodeTimerText');
    if (elMotherlodeTimer) {
        if (remaining > 0) {
            elMotherlodeTimer.textContent = `Round #${currentEpochRound}: ${timeStr}`;
        } else {
            elMotherlodeTimer.textContent = `Round #${currentEpochRound}: Settling...`;
        }
    }

    if (lblKmvTitle) {
        lblKmvTitle.textContent = `Round #${currentEpochRound} (${timeStr} remaining)`;
    }

    // Mandatory Auto-Submit check at round close (00:00 — start of 30s transit grace period; always active for Solo Mode)
    const isSoloMode = (typeof currentMiningStrategy === 'undefined' || currentMiningStrategy === 'solo');
    if (isSoloMode && kmvBuffer.length === 8 && localStorage.getItem('xbux_epoch_submitted') !== 'true') {
        const targetRound = (kmvBuffer[0] && typeof kmvBuffer[0].round === 'number') ? kmvBuffer[0].round : currentEpochRound;
        const lastSubmitted = localStorage.getItem('xbux_last_submitted_round');
        if (lastSubmitted != targetRound && !autoSubmitAttemptedRounds.has(targetRound)) {
            if (elapsed >= duration) {
                scheduleAutoSubmitWithJitter(targetRound);
            }
        }
    }

    if (typeof updatePendingTransitUI === 'function') {
        updatePendingTransitUI();
    }

    // Watchdog for pending transit submissions during the grace window:
    // If a pending transit submission exists and grace is open, ensure it gets dispatched before time runs out!
    const pendingTransit = (typeof getPendingTransitSubmission === 'function') ? getPendingTransitSubmission() : null;
    if (isSoloMode && pendingTransit && Array.isArray(pendingTransit.buffer) && pendingTransit.buffer.length === 8) {
        const pRound = Number(pendingTransit.round);
        if (typeof isRoundTransitWindowOpen === 'function' && isRoundTransitWindowOpen(pRound)) {
            const remMs = typeof getRoundTransitRemainingMs === 'function' ? getRoundTransitRemainingMs(pRound) : 0;
            if (remMs > 2000 && remMs <= 60000 && !isAutoSubmitting && !isSoloSubmissionInFlight) {
                logTerminal(`🚨 [TRANSIT WATCHDOG] Round #${pRound} grace window closing (${(remMs / 1000).toFixed(0)}s left); flushing auto-dispatch immediately!`);
                if (pendingJitterTimeout) {
                    clearTimeout(pendingJitterTimeout);
                    pendingJitterTimeout = null;
                }
                autoSubmitKmvWork(pRound, pendingTransit.buffer);
            }
        }
    }

    const graceSec = typeof getTransitGraceSeconds === 'function' ? getTransitGraceSeconds() : 120;
    if (isLive && currentEpochRound > 0 && elapsed >= graceSec + 2 && elapsed < duration && lastGraceRefreshRound !== currentEpochRound) {
        lastGraceRefreshRound = currentEpochRound;
        syncOnChainState(false);
    }

    // Auto-settle epoch when window closes
    if (elapsed >= duration) {
        if (isLive) {
            const now = Date.now();
            if (now - lastExpiredSyncTime >= 4000) {
                lastExpiredSyncTime = now;
                syncOnChainState();
            }
        } else {
            settleEpoch();
        }
    }
}

function settleEpoch() {
    const finishedRound = currentEpochRound;
    currentEpochRound += 1;
    epochStartTime = Math.floor(Date.now() / 1000);

    localStorage.setItem('xbux_epoch_round', currentEpochRound.toString());
    localStorage.setItem('xbux_epoch_start', epochStartTime.toString());
    localStorage.removeItem('xbux_epoch_submitted');

    const proofs = kmvBuffer.length;
    let earnedReward = 0;

    if (proofs > 0) {
        earnedReward = calculateEstimatedReward();
        SANDBOX_STATE.balance += earnedReward;
        SANDBOX_STATE.blocksMined += proofs;
        SANDBOX_STATE.totalSupply += earnedReward;

        localStorage.setItem('xbux_balance', SANDBOX_STATE.balance.toString());
        localStorage.setItem('xbux_blocks', SANDBOX_STATE.blocksMined.toString());
        localStorage.setItem('xbux_supply', SANDBOX_STATE.totalSupply.toString());

        playChime(true);
        logTerminal(`🎉 [ROUND #${finishedRound} SETTLED] Verified ${proofs} proof(s) via KMV.`);
        logTerminal(`💰 [ROUND PAYOUT] Mined +${earnedReward.toLocaleString(undefined, {minimumFractionDigits: 2, maximumFractionDigits: 2})} $XBUX from 1,438,356 routine pool directly to your wallet!`);
    } else {
        // Economic Springboard: Dormant round (0 proofs) recycles 90% unminted routine emission into Reservoir!
        const dormantRecycled = 1438356.16;
        SANDBOX_STATE.reservoir = (SANDBOX_STATE.reservoir || 0) + dormantRecycled;
        localStorage.setItem('xbux_reservoir', SANDBOX_STATE.reservoir.toString());
        logTerminal(`⏰ [ROUND #${finishedRound} DORMANT] 0 proofs submitted. Springboard recycled +${dormantRecycled.toLocaleString(undefined, {minimumFractionDigits: 2, maximumFractionDigits: 2})} $XBUX unminted routine emission into Reservoir!`);
    }

    // 1. Accrue 10% Round Emission Siphon into Motherlode Vault (159,817.35 $XBUX per round in Era 1)
    const siphonAmount = 159817.35;
    SANDBOX_STATE.motherlodeVault += siphonAmount;

    // 2. Execute Hydrological Reservoir Drip & Dual-Pond Split (80% Routine / 20% Vault)
    const res = SANDBOX_STATE.reservoir || 0;
    if (res > 0) {
        let drip = (res * 2) / 10000; // 2 BPS = 0.02%
        if (drip <= 0) drip = 1;
        if (drip > res) drip = res; // Clamp to avoid underflow
        SANDBOX_STATE.reservoir = Math.max(0, res - drip);
        localStorage.setItem('xbux_reservoir', SANDBOX_STATE.reservoir.toString());

        const toVault = drip * 0.20;
        SANDBOX_STATE.motherlodeVault += toVault;
    }
    localStorage.setItem('xbux_motherlode', SANDBOX_STATE.motherlodeVault.toString());
    logTerminal(`🌌 [ROUND INFLOWS] +${siphonAmount.toLocaleString(undefined, {minimumFractionDigits: 2, maximumFractionDigits: 2})} $XBUX (10% emission siphon) added to vault for Round #${currentEpochRound}.`);

    // Reset buffer for new round
    kmvBuffer = [];
    localStorage.removeItem('xbux_kmv_buffer');

    updateUI();
    renderKmvTable();
}

function updateThreadUI() {
    const lbl = document.getElementById('lblThreads');
    const desc = document.getElementById('lblThreadDesc');
    if (!lbl || !desc) return;
    lbl.textContent = minerThreads;
    desc.textContent = minerThreads === 1 ? '(Single Core)' : `(${minerThreads} Cores)`;
}

function adjustThreads(delta) {
    let next = minerThreads + delta;
    if (next < 1) next = 1;
    if (next > 4) next = 4;
    if (next === minerThreads) return;
    minerThreads = next;
    try { localStorage.setItem('xbux_miner_threads', String(minerThreads)); } catch (_) {}
    updateThreadUI();
    if (isMiningActive) {
        stopMining();
        toggleMining();
        logTerminal(`[MINER] Dynamic Core scaling: Active workers adjusted to ${minerThreads}.`);
    }
}

function updateEngineModeUI() {
    currentEngineMode = 'equix';
    const lblEngine = document.getElementById('lblActiveEngine');
    const dot = document.getElementById('engineStatusDot');
    const desc = document.getElementById('lblEngineDesc');
    const diagBits = document.getElementById('diagTargetBits');

    if (lblEngine) {
        lblEngine.textContent = 'Equi-X Core (equix_core.wasm)';
        lblEngine.className = 'text-neon-green font-bold';
    }
    if (dot) dot.className = 'w-2 h-2 rounded-full bg-neon-green';
    if (desc) desc.textContent = 'Authentic memory-hard Wagner collision search by Tevador. Bounded < 32 MB RAM for mobile browsers.';
    if (diagBits) diagBits.innerHTML = getConsensusRadarTargetLabel();
}

// Canonical Engine Mode: Equi-X by Tevador
function setEngineMode(mode = 'equix') {
    currentEngineMode = 'equix';
    updateEngineModeUI();
    updateThreadUI();
    updateUI();
}

// Canonical Network Mode: Base Sepolia Testnet (Chain ID 84532)
function setMode(mode = 'live') {
    currentMode = 'live';
    if (window.ethereum) {
        connectWallet();
    } else {
        syncOnChainState();
    }
}

// ==========================================
// STAGE 3.1: WEB3 WALLET ONBOARDING SUITE
// ==========================================

let isConnectingWallet = false; // Mutex lock preventing concurrent -32002 RPC spam (ARGON-MUTEX-01)
let pendingAutoStartMiningOnConnect = false; // Flag to auto-start brewing once wallet successfully connects

function handleWalletButtonClick() {
    openWalletModal();
}

function openWalletModal(isFromBrewButton = false) {
    if (isFromBrewButton) {
        pendingAutoStartMiningOnConnect = true;
    }
    const modal = document.getElementById('walletModal');
    if (modal) {
        modal.classList.remove('hidden');
        try { window.dispatchEvent(new Event("eip6963:requestProvider")); } catch (_) {}
        renderEip6963WalletList();
        // Staggered second pass in case extension content scripts announce asynchronously
        setTimeout(() => {
            try { window.dispatchEvent(new Event("eip6963:requestProvider")); } catch (_) {}
            renderEip6963WalletList();
        }, 120);
        updateWalletModalUI();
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
            logTerminal(`☕ [AUTO-BREW] Wallet connected! Automatically starting brewing session...`);
            setTimeout(() => {
                if (!isMiningActive && !isStartingMining) {
                    toggleMining('user');
                }
            }, 120);
        }
    } else if (!connected) {
        // If modal is closed without connecting, disengage pending auto-start
        pendingAutoStartMiningOnConnect = false;
        if (isMiningDesired && (!signer || !userAddress)) {
            isMiningDesired = false;
            localStorage.removeItem('xbux_mining_desired');
            updateMiningUIState('stopped');
        }
    }
}

function triggerPendingAutoBrewIfNeeded() {
    if (!pendingAutoStartMiningOnConnect) return;
    closeWalletModal({ connected: true });
}

let pendingGasModalResolver = null;

function resolveGasModal(result) {
    if (typeof pendingGasModalResolver === 'function') {
        const cb = pendingGasModalResolver;
        pendingGasModalResolver = null;
        cb(result);
    }
}

function showGasExhaustionModal(reason, opts = {}) {
    const modal = document.getElementById('gasExhaustionModal');
    if (!modal) {
        if (typeof opts.onResolve === 'function') opts.onResolve(false);
        return;
    }
    pendingGasModalResolver = typeof opts.onResolve === 'function' ? opts.onResolve : null;
    const elIcon = document.getElementById('gasExhaustionIcon');
    if (elIcon) elIcon.textContent = opts.icon || '⚡';
    const elTitle = document.getElementById('gasExhaustionTitle');
    if (elTitle) elTitle.textContent = opts.title || 'Gas Sponsorship Limit Reached';
    const elSub = document.getElementById('gasExhaustionSubtitle');
    if (elSub) elSub.textContent = opts.subtitle || 'Promotional Paymaster Pool Exhausted';
    const elReason = document.getElementById('gasExhaustionReason');
    if (elReason && reason) {
        elReason.textContent = reason;
    }
    const elAddr = document.getElementById('gasExhaustionAddress');
    if (elAddr) {
        elAddr.textContent = userAddress || 'Not Connected';
    }
    const elKeysLink = document.getElementById('gasExhaustionKeysLink');
    if (elKeysLink) {
        elKeysLink.classList.toggle('hidden', activeWalletType !== 'smart_wallet');
    }
    const elOpt1 = document.getElementById('gasExhaustionOption1Card');
    if (elOpt1) {
        const tankBlockedForAccount = Boolean(opts.hideGasTankOption)
            || activeWalletType === 'smart_wallet'
            || Boolean(typeof latestSoloGasReadiness !== 'undefined' && latestSoloGasReadiness && (latestSoloGasReadiness.isDeployed || latestSoloGasReadiness.tankFunded));
        elOpt1.classList.toggle('hidden', tankBlockedForAccount);
    }
    const btnContinue = document.getElementById('btnGasModalContinueSolo');
    if (btnContinue) {
        if (opts.allowContinueSolo) {
            btnContinue.textContent = opts.continueSoloLabel || `⚡ Brew Solo Anyway (Manual ${getTransitGraceLabel()} Submit)`;
            btnContinue.classList.remove('hidden');
        } else {
            btnContinue.classList.add('hidden');
        }
    }
    modal.classList.remove('hidden');
}

function closeGasExhaustionModal() {
    const modal = document.getElementById('gasExhaustionModal');
    if (modal) {
        modal.classList.add('hidden');
    }
    resolveGasModal(false);
}

function resolveGasExhaustionContinue() {
    const modal = document.getElementById('gasExhaustionModal');
    if (modal) {
        modal.classList.add('hidden');
    }
    resolveGasModal(true);
}

function askSoloGasFeasibilityModal({ title, subtitle, icon = '⛽', reason, continueSoloLabel = '' }) {
    const modal = document.getElementById('gasExhaustionModal');
    if (!modal) return Promise.resolve(false);
    return new Promise((resolve) => {
        showGasExhaustionModal(reason, {
            title,
            subtitle,
            icon,
            allowContinueSolo: true,
            continueSoloLabel,
            onResolve: resolve
        });
    });
}

function showGasTankSweepModal() {
    if (typeof switchTab === 'function') {
        switchTab('wallet');
    }
    const tankEl = document.getElementById('lblGasTankBalance');
    if (tankEl && typeof tankEl.scrollIntoView === 'function') {
        tankEl.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }
}

function copyGasExhaustionAddress() {
    const addr = userAddress;
    if (addr) {
        safeCopyToClipboard(addr, `[COPIED] Gas recipient address copied: ${addr}`);
    }
}

// Global keyboard shortcut to close modal
window.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
        closeWalletModal();
        closeGasExhaustionModal();
    }
});

async function safeCopyToClipboard(text, successMsg) {
    if (!text) return false;
    if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
        try {
            await navigator.clipboard.writeText(text);
            if (successMsg) logTerminal(`📋 ${successMsg}`);
            return true;
        } catch (err) {
            // Android WebViews often expose navigator.clipboard.writeText but reject with NotAllowedError;
            // fall through to the hidden textarea + execCommand('copy') fallback below.
            console.warn('[CLIPBOARD] Async clipboard rejected, trying execCommand fallback:', err);
        }
    }
    try {
        const ta = document.createElement('textarea');
        ta.value = text;
        ta.setAttribute('readonly', '');
        ta.style.position = 'fixed';
        ta.style.top = '0';
        ta.style.left = '-9999px';
        ta.style.opacity = '0';
        document.body.appendChild(ta);
        ta.focus();
        ta.select();
        const copied = document.execCommand('copy');
        document.body.removeChild(ta);
        if (copied) {
            if (successMsg) logTerminal(`📋 ${successMsg}`);
            return true;
        }
        return false;
    } catch (err) {
        console.warn('[CLIPBOARD] Fallback copy failed:', err);
        return false;
    }
}

function copyWalletModalAddress() {
    if (userAddress) {
        safeCopyToClipboard(userAddress, `[COPIED] Active wallet address copied: ${userAddress}`);
    }
}

function copyTokenContractAddress() {
    const config = window.BASE_SEPOLIA_CONFIG || {};
    const tokenAddr = config.tokenAddress || TESTNET_CONTRACT_ADDRESS;
    safeCopyToClipboard(tokenAddr, `[COPIED] SpaceBux ($XBUX) Token Contract: ${tokenAddr}`);
}

function hideModalWalletNotice() {
    const notice = document.getElementById('modalWalletNotice');
    if (notice) {
        notice.classList.add('hidden');
    }
}

function showModalWalletNotice(customTitle, customBody) {
    openWalletModal();
    const notice = document.getElementById('modalWalletNotice');
    const titleEl = document.getElementById('modalWalletNoticeTitle');
    const bodyEl = document.getElementById('modalWalletNoticeBody');
    const deepLinksEl = document.getElementById('modalMobileDeepLinks');

    const isMobileOrTablet = /Android|webOS|iPhone|iPad|iPod|BlackBerry|IEMobile|Opera Mini/i.test(navigator.userAgent);

    if (titleEl) {
        titleEl.innerHTML = `<span>⚠️</span><span>${escapeHtml(customTitle || (isMobileOrTablet ? 'No Wallet Extension in Mobile Browser' : 'No Browser Wallet Extension Detected'))}</span>`;
    }
    if (bodyEl) {
        bodyEl.textContent = customBody || (isMobileOrTablet
            ? "Mobile & tablet Chrome don't run desktop extensions like MetaMask. Use Base Smart Wallet (Passkey) right in Chrome, or open this page inside the MetaMask / Coinbase Wallet app:"
            : "No injected Web3 wallet (window.ethereum) was found in this browser. Use Base Smart Wallet (Passkey) with zero extensions, or install MetaMask:");
    }
    if (notice) {
        notice.classList.remove('hidden');
        notice.classList.add('ring-2', 'ring-amber-400');
        setTimeout(() => notice.classList.remove('ring-2', 'ring-amber-400'), 1400);
        try {
            notice.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
        } catch (e) {}
    }
    if (deepLinksEl) {
        deepLinksEl.classList.add('ring-1', 'ring-amber-500/60', 'rounded-xl', 'p-2', 'bg-amber-500/5');
        setTimeout(() => deepLinksEl.classList.remove('ring-1', 'ring-amber-500/60', 'bg-amber-500/5'), 2000);
    }
}

// Web3 Provider Identification & Brand Helpers
let activeWalletType = localStorage.getItem('xbux_wallet_type') || 'eoa'; // 'eoa' | 'smart_wallet'
let activeWalletBrand = localStorage.getItem('xbux_wallet_brand') || 'unknown'; // 'metamask' | 'coinbase' | 'smart_wallet' | 'unknown'
let coinbaseSDKInstance = null;
let coinbaseSmartProvider = null;
let isStandaloneCoinbaseSdk = false;
let activeWalletProvider = null;

function getAccountStorageKey(baseKey, userAddr = userAddress) {
    if (!userAddr || !userAddr.startsWith('0x') || userAddr.length !== 42) return `xbux_${baseKey}`;
    const chainId = (window.BASE_SEPOLIA_CONFIG && window.BASE_SEPOLIA_CONFIG.chainId) || (typeof BASE_SEPOLIA_CHAIN_ID !== 'undefined' ? BASE_SEPOLIA_CHAIN_ID : 84532);
    return `xbux_${baseKey}_${chainId}_${userAddr.toLowerCase()}`;
}

// Purge legacy unpartitioned storage keys to eliminate cross-wallet accounting leakage
try {
    ['xbux_user_spark_bounties', 'xbux_user_sponsorship_burns', 'xbux_user_resolved_rounds', 'xbux_user_submitted_rounds', 'xbux_unsubmitted_rounds'].forEach(k => {
        localStorage.removeItem(k);
    });
} catch (_) {}

// =========================================================================
// EIP-6963: MULTI-INJECTED PROVIDER DISCOVERY & DIRECT INJECTION ADAPTERS
// Standardizes wallet detection and permanently eliminates window.ethereum collisions
// =========================================================================
const eip6963Providers = new Map(); // uuid => { info, provider }

function getInjectedRabbyProvider() {
    if (typeof window !== 'undefined') {
        if (typeof window.rabby !== 'undefined' && window.rabby && window.rabby.request) {
            return window.rabby;
        }
        if (typeof window.ethereum !== 'undefined' && window.ethereum && window.ethereum.isRabby) {
            return window.ethereum;
        }
        if (window.ethereum && Array.isArray(window.ethereum.providers)) {
            const found = window.ethereum.providers.find(p => p.isRabby);
            if (found) return found;
        }
    }
    return null;
}

function getInjectedMetaMaskProvider() {
    if (typeof window === 'undefined') return null;

    // 1. EIP-6963 isolated instance (unpolluted by Coinbase or Rabby proxies)
    for (const entry of eip6963Providers.values()) {
        if (entry.info.rdns === 'io.metamask' || entry.info.rdns.startsWith('io.metamask') || 
           (!/rabby/i.test(entry.info.name) && /metamask/i.test(entry.info.name))) {
            if (entry.provider) return entry.provider;
        }
    }

    // 2. Direct native MetaMask from window.ethereum.providers using _metamask invariant
    if (window.ethereum && Array.isArray(window.ethereum.providers)) {
        const mmNative = window.ethereum.providers.find(
            p => p.isMetaMask && p._metamask && !p.isCoinbaseWallet && !p.isRabby
        );
        if (mmNative) return mmNative;

        const mmFallback = window.ethereum.providers.find(
            p => p.isMetaMask && !p.isCoinbaseWallet && !p.isRabby && !p.isPhantom && !p.isBraveWallet
        );
        if (mmFallback) return mmFallback;
    }

    // 3. Pure unproxied window.ethereum ONLY if it possesses native _metamask and is NOT Coinbase or Rabby
    if (window.ethereum && window.ethereum.isMetaMask && window.ethereum._metamask && 
        !window.ethereum.isCoinbaseWallet && !window.ethereum.isRabby) {
        return window.ethereum;
    }

    // 4. Clean window.ethereum without Rabby or Coinbase
    if (window.ethereum && window.ethereum.isMetaMask && !window.ethereum.isCoinbaseWallet && !window.ethereum.isRabby) {
        return window.ethereum;
    }

    return null;
}

function initEip6963Discovery() {
    if (typeof window === 'undefined') return;

    window.addEventListener("eip6963:announceProvider", (event) => {
        const { info, provider } = event.detail || {};
        if (!info || !provider || !info.uuid || !info.rdns) return;

        // Security Validation (ARGON Mandate): Ensure icon is safe data image URI (prevent SVG XSS)
        const isSafeIcon = typeof info.icon === 'string' &&
            (/^data:image\/(svg\+xml|png|webp|jpeg|gif)(;[\w\-=]+)*;base64,/i.test(info.icon) ||
             /^data:image\/svg\+xml(;[\w\-=]+)*,/i.test(info.icon) ||
             /^https:\/\//i.test(info.icon));

        const safeInfo = {
            uuid: String(info.uuid),
            name: String(info.name).slice(0, 50),
            icon: isSafeIcon ? info.icon : null,
            rdns: String(info.rdns).slice(0, 100)
        };

        // Purge any synthetic fallback entry to prevent duplicate buttons in modal (ARGON-RAB-02)
        if (safeInfo.rdns === 'io.rabby') {
            eip6963Providers.delete('injected-rabby');
        }

        eip6963Providers.set(safeInfo.uuid, { info: safeInfo, provider });
        renderEip6963WalletList();

        // Auto-reconnect if matching persisted RDNS on startup
        const savedRdns = localStorage.getItem('xbux_wallet_rdns');
        const isDisconnected = localStorage.getItem('xbux_wallet_disconnected') === 'true';
        if (!signer && savedRdns && savedRdns === safeInfo.rdns && !isDisconnected) {
            connectEip6963Provider(safeInfo.uuid, true); // silent = true
        }
    });

    function requestProviders() {
        try {
            window.dispatchEvent(new Event("eip6963:requestProvider"));
        } catch (_) {}
    }

    // Multi-burst dispatch: Chrome extensions inject content scripts asynchronously
    requestProviders();
    setTimeout(requestProviders, 100);
    setTimeout(requestProviders, 350);
    setTimeout(requestProviders, 1000);

    if (document.readyState === 'loading') {
        window.addEventListener('DOMContentLoaded', requestProviders);
    }
    window.addEventListener('load', requestProviders);
}

// Start discovery immediately upon script execution
initEip6963Discovery();

function renderEip6963WalletList() {
    const section = document.getElementById('eip6963Section');
    const container = document.getElementById('eip6963ProviderContainer');
    const legacySection = document.getElementById('modalLegacyWallets');
    if (!container) return;

    // Auto-detect direct injected Rabby if not already registered via EIP-6963 event
    const rabbyInjected = getInjectedRabbyProvider();
    if (rabbyInjected) {
        let hasRabbyEip = false;
        for (const entry of eip6963Providers.values()) {
            if (entry.info.rdns === 'io.rabby') {
                hasRabbyEip = true;
                break;
            }
        }
        if (!hasRabbyEip) {
            eip6963Providers.set('injected-rabby', {
                info: {
                    uuid: 'injected-rabby',
                    name: 'Rabby Wallet',
                    icon: null,
                    rdns: 'io.rabby'
                },
                provider: rabbyInjected
            });
        } else {
            eip6963Providers.delete('injected-rabby');
        }
    }

    if (eip6963Providers.size === 0) {
        if (section) section.classList.add('hidden');
        if (legacySection) legacySection.classList.remove('hidden');
        return;
    }

    // Wallets detected via EIP-6963 or Injected Adapter!
    if (section) section.classList.remove('hidden');
    container.innerHTML = '';

    const detectedRdns = new Set();
    eip6963Providers.forEach(({ info }, uuid) => {
        if (info.rdns) detectedRdns.add(info.rdns.toLowerCase());

        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = "w-full py-2.5 px-3 bg-cosmic-900 hover:bg-cosmic-800 border border-cosmic-700 hover:border-amber-500/50 text-white font-mono font-bold text-xs rounded-xl transition flex items-center justify-between shadow-md active:scale-95 cursor-pointer";
        btn.onclick = () => connectEip6963Provider(uuid, false);

        const leftDiv = document.createElement('div');
        leftDiv.className = "flex items-center space-x-2.5";

        if (info.icon) {
            const img = document.createElement('img');
            img.src = info.icon;
            img.alt = info.name;
            img.className = "w-5 h-5 rounded object-contain flex-shrink-0";
            leftDiv.appendChild(img);
        } else {
            const iconSpan = document.createElement('span');
            iconSpan.textContent = info.rdns === 'io.rabby' ? '🐰' : (info.rdns === 'io.metamask' ? '🦊' : '💳');
            leftDiv.appendChild(iconSpan);
        }

        const nameSpan = document.createElement('span');
        nameSpan.textContent = info.name;
        leftDiv.appendChild(nameSpan);

        const badge = document.createElement('span');
        badge.className = "text-[10px] text-gray-400 font-mono font-normal";
        badge.textContent = info.rdns;

        btn.appendChild(leftDiv);
        btn.appendChild(badge);
        container.appendChild(btn);
    });

    // In legacy section, conditionally hide only buttons already represented in detected EIP-6963 list
    const btnMetaMask = document.getElementById('modalBtnConnect');
    const btnCoinbase = document.getElementById('modalBtnConnectCoinbase');
    const btnRabby = document.getElementById('modalBtnConnectRabby');

    const hasMetaMaskEip = detectedRdns.has('io.metamask');
    const hasCoinbaseEip = detectedRdns.has('com.coinbase.wallet');
    const hasRabbyEip = detectedRdns.has('io.rabby');

    if (btnMetaMask) btnMetaMask.classList.toggle('hidden', hasMetaMaskEip);
    if (btnCoinbase) btnCoinbase.classList.toggle('hidden', hasCoinbaseEip);
    if (btnRabby) btnRabby.classList.toggle('hidden', hasRabbyEip);

    // If all standard wallets are detected via EIP-6963, hide legacy container; otherwise keep accessible
    const allDetected = hasMetaMaskEip && hasCoinbaseEip && hasRabbyEip;
    if (legacySection) {
        legacySection.classList.toggle('hidden', allDetected);
    }
}

async function connectEip6963Provider(uuid, silent = false) {
    const entry = eip6963Providers.get(uuid);
    if (!entry) return false;

    const { info, provider: rawProvider } = entry;
    try {
        if (silent) {
            const accounts = await rawProvider.request({ method: 'eth_accounts' });
            if (!accounts || accounts.length === 0) return false;
        }

        activeWalletProvider = rawProvider;
        activeWalletBrand = info.rdns;
        localStorage.setItem('xbux_wallet_rdns', info.rdns);
        localStorage.setItem('xbux_wallet_brand', info.name);

        const success = await connectWallet(rawProvider, { forceSelect: !silent });
        if (success && !silent) {
            updateWalletModalUI();
            closeWalletModal({ connected: true });
            logTerminal(`[EIP-6963] Connected ${info.name} (${info.rdns})`);
        }
        return success;
    } catch (err) {
        if (!silent) {
            console.error(`[EIP-6963] Connection failed for ${info.name}:`, err);
            logTerminal(`[EIP-6963 ERROR] Connection failed for ${info.name}: ${err.message}`);
        }
        return false;
    }
}

function getActiveEip1193Provider() {
    if (activeWalletType === 'smart_wallet' && coinbaseSmartProvider) {
        return coinbaseSmartProvider;
    }
    if (activeWalletProvider && activeWalletProvider.request) {
        return activeWalletProvider;
    }
    // Check EIP-6963 registry for saved rdns
    const savedRdns = localStorage.getItem('xbux_wallet_rdns');
    if (savedRdns) {
        for (const entry of eip6963Providers.values()) {
            if (entry.info.rdns === savedRdns && entry.provider) {
                activeWalletProvider = entry.provider;
                return entry.provider;
            }
        }
    }
    // Check if Rabby is explicitly preferred
    if (activeWalletBrand === 'rabby' || activeWalletBrand === 'io.rabby') {
        for (const entry of eip6963Providers.values()) {
            if (entry.info.rdns === 'io.rabby' || /rabby/i.test(entry.info.name)) {
                if (entry.provider) return entry.provider;
            }
        }
        const rabbyP = getInjectedRabbyProvider();
        if (rabbyP) return rabbyP;
    }
    // Check if Coinbase Extension is explicitly preferred
    if (activeWalletBrand === 'coinbase' || activeWalletBrand === 'com.coinbase.wallet') {
        for (const entry of eip6963Providers.values()) {
            if (entry.info.rdns === 'com.coinbase.wallet' || /coinbase/i.test(entry.info.name)) {
                if (entry.provider) return entry.provider;
            }
        }
        if (window.coinbaseWalletExtension) return window.coinbaseWalletExtension;
        if (window.ethereum && window.ethereum.providers) {
            const cb = window.ethereum.providers.find(p => (p.isCoinbaseWallet || p.isCoinbaseBrowser) && !p.isRabby);
            if (cb) return cb;
        }
        if (window.ethereum && (window.ethereum.isCoinbaseWallet || window.ethereum.isCoinbaseBrowser) && !window.ethereum.isRabby) return window.ethereum;
    }
    // Check if MetaMask is explicitly preferred (strictly exclude Rabby and Coinbase proxies)
    if (activeWalletBrand === 'metamask' || activeWalletBrand === 'io.metamask') {
        const mm = getInjectedMetaMaskProvider();
        if (mm) return mm;
        if (window.ethereum && window.ethereum.isMetaMask && !window.ethereum.isCoinbaseWallet && !window.ethereum.isRabby) return window.ethereum;
    }
    // Default fallback (prioritize real MetaMask before Rabby so Rabby proxy does not hijack window.ethereum)
    const fallbackMm = getInjectedMetaMaskProvider();
    if (fallbackMm) return fallbackMm;
    if (window.ethereum && window.ethereum.isMetaMask && !window.ethereum.isRabby && !window.ethereum.isCoinbaseWallet) {
        return window.ethereum;
    }
    const fallbackRabby = getInjectedRabbyProvider();
    if (fallbackRabby) return fallbackRabby;
    return window.ethereum || window.coinbaseWalletExtension || null;
}

function detectProviderBrand(rawProvider) {
    if (!rawProvider) return 'unknown';
    if (activeWalletType === 'smart_wallet') return 'smart_wallet';
    if (rawProvider.isCoinbaseWallet || rawProvider.isCoinbaseBrowser || rawProvider.isWalletLink) {
        return 'coinbase';
    }
    if (window.coinbaseWalletExtension && rawProvider === window.coinbaseWalletExtension) {
        return 'coinbase';
    }
    const ua = navigator.userAgent || '';
    if (/CoinbaseWallet|CBW|CoinbaseBrowser/i.test(ua)) {
        return 'coinbase';
    }
    if (rawProvider.isRabby || (typeof window.rabby !== 'undefined' && rawProvider === window.rabby)) {
        return 'rabby';
    }
    if (rawProvider.isMetaMask && !rawProvider.isCoinbaseWallet) {
        return 'metamask';
    }
    if (/MetaMask/i.test(ua)) {
        return 'metamask';
    }
    if (rawProvider.isPhantom) return 'phantom';
    if (rawProvider.isBraveWallet) return 'brave';
    if (rawProvider.isRabby) return 'rabby';
    return 'injected';
}

function getProviderDisplayInfo(rawProvider) {
    if (rawProvider) {
        for (const { info, provider } of eip6963Providers.values()) {
            if (rawProvider === provider) {
                return {
                    brand: info.rdns,
                    name: info.name,
                    short: info.name.split(' ')[0],
                    icon: '💳'
                };
            }
        }
    }
    const brand = detectProviderBrand(rawProvider);
    switch (brand) {
        case 'smart_wallet':
            return { brand: 'smart_wallet', name: 'Passkey Wallet', short: 'Passkey', icon: '⚡' };
        case 'coinbase':
            return { brand: 'coinbase', name: 'Coinbase Wallet', short: 'Coinbase', icon: '🛡️' };
        case 'metamask':
            return { brand: 'metamask', name: 'MetaMask', short: 'MetaMask', icon: '🦊' };
        case 'phantom':
            return { brand: 'phantom', name: 'Phantom', short: 'Phantom', icon: '👻' };
        case 'brave':
            return { brand: 'brave', name: 'Brave Wallet', short: 'Brave', icon: '🦁' };
        case 'rabby':
            return { brand: 'rabby', name: 'Rabby Wallet', short: 'Rabby', icon: '🐰' };
        default:
            return { brand: 'injected', name: 'Web3 Wallet', short: 'Live EOA', icon: '🔗' };
    }
}

function getActiveWalletDisplayName() {
    if (activeWalletType === 'smart_wallet') {
        return isStandaloneCoinbaseSdk ? 'Passkey Wallet' : 'Smart Account';
    }
    const rawProv = getActiveEip1193Provider() || (typeof window !== 'undefined' ? (window.rabby || window.ethereum) : null);
    const info = getProviderDisplayInfo(rawProv);
    return info?.short || info?.name || 'Wallet';
}

async function connectWalletFromModal(preferredType = 'auto') {
    let targetProvider = null;

    if (preferredType === 'coinbase') {
        // Priority 1: EIP-6963 Coinbase Wallet Provider
        for (const entry of eip6963Providers.values()) {
            if (entry.info.rdns === 'com.coinbase.wallet' || /coinbase/i.test(entry.info.name)) {
                targetProvider = entry.provider;
                break;
            }
        }
        // Priority 2: Direct extension or injected providers
        if (!targetProvider && window.coinbaseWalletExtension) {
            targetProvider = window.coinbaseWalletExtension;
        } else if (!targetProvider && window.ethereum && window.ethereum.providers) {
            targetProvider = window.ethereum.providers.find(p => (p.isCoinbaseWallet || p.isCoinbaseBrowser) && !p.isRabby) || null;
        } else if (!targetProvider && window.ethereum && (window.ethereum.isCoinbaseWallet || window.ethereum.isCoinbaseBrowser) && !window.ethereum.isRabby) {
            targetProvider = window.ethereum;
        } else if (!targetProvider && window.ethereum && /CoinbaseBrowser|CoinbaseWallet|CBW/i.test(navigator.userAgent) && !window.ethereum.isRabby) {
            targetProvider = window.ethereum;
        }

        if (!targetProvider) {
            // Check if mobile user wants to open Coinbase Wallet app
            const isMobile = /iPhone|iPad|iPod|Android/i.test(navigator.userAgent);
            if (isMobile) {
                logTerminal(`[WALLET] No Coinbase extension detected. Redirecting to Coinbase Wallet app...`);
                openMobileWallet('coinbase');
                return false;
            } else {
                showModalWalletNotice(
                    '🛡️ Coinbase Wallet Extension Not Found',
                    'Coinbase Wallet extension is not installed in this browser. Install it from coinbase.com/wallet or click "⚡ Instant Face ID / Touch ID Wallet" above to connect instantly with zero extensions!'
                );
                return false;
            }
        }
    } else if (preferredType === 'metamask') {
        targetProvider = getInjectedMetaMaskProvider();
        if (!targetProvider && window.ethereum && !window.ethereum.isRabby && !window.ethereum.isCoinbaseWallet) {
            targetProvider = window.ethereum;
        }

        if (!targetProvider) {
            const isMobile = /iPhone|iPad|iPod|Android/i.test(navigator.userAgent);
            const isSafari = /^((?!chrome|android).)*safari/i.test(navigator.userAgent);
            const hasRabby = typeof window.rabby !== 'undefined' || 
                             Boolean(window.ethereum && window.ethereum.isRabby) ||
                             (typeof eip6963Providers !== 'undefined' && Array.from(eip6963Providers.values()).some(p => p.info && (p.info.rdns === 'io.rabby' || /rabby/i.test(p.info.name))));

            if (isMobile) {
                logTerminal(`[WALLET] No MetaMask detected. Redirecting to MetaMask Mobile...`);
                openMobileWallet('metamask');
                return false;
            } else if (isSafari) {
                logTerminal(`[WALLET] Safari on macOS detected: MetaMask extension is not supported on Safari.`);
                showModalWalletNotice(
                    '🦊 MetaMask Not Available on Safari macOS',
                    'MetaMask does not offer an official extension for Apple Safari. Connect instantly with Touch ID using Base Smart Wallet (Passkey) with zero extensions, or open SpaceBux in Chrome, Brave, or Firefox.'
                );
                return false;
            } else if (hasRabby) {
                showModalWalletNotice(
                    '🦊 MetaMask Overridden by Rabby',
                    "MetaMask was not detected or is overridden by Rabby. In Rabby's settings, disable 'Flip to Rabby' to use MetaMask, or connect with Rabby directly."
                );
                return false;
            } else {
                showModalWalletNotice(
                    '🦊 MetaMask Extension Not Found',
                    'MetaMask extension is not installed or enabled in this browser. Install it from metamask.io, or connect instantly with Touch ID / Face ID via Base Smart Wallet.'
                );
                return false;
            }
        }
    } else if (preferredType === 'rabby') {
        // Priority 1: EIP-6963 Rabby Provider
        for (const entry of eip6963Providers.values()) {
            if (entry.info.rdns === 'io.rabby' || /rabby/i.test(entry.info.name)) {
                targetProvider = entry.provider;
                break;
            }
        }
        // Priority 2: Direct window.rabby
        if (!targetProvider) {
            targetProvider = getInjectedRabbyProvider();
        }

        if (!targetProvider) {
            const isSafari = /^((?!chrome|android).)*safari/i.test(navigator.userAgent);
            if (isSafari) {
                showModalWalletNotice(
                    '🐰 Rabby Not Available on Safari macOS',
                    'Rabby Wallet is a Chromium extension and does not support Safari. Connect instantly with Touch ID via Base Smart Wallet (Passkey) above, or open SpaceBux in Chrome/Brave.'
                );
            } else {
                showModalWalletNotice(
                    '🐰 Rabby Wallet Extension Not Found',
                    'Ensure Rabby is installed and unlocked in your Chrome toolbar, then try connecting again.'
                );
            }
            return false;
        }
    } else {
        targetProvider = getActiveEip1193Provider();
    }

    if (!targetProvider) {
        logTerminal(`[WALLET] No injected Web3 extension detected. Showing onboarding guidance in modal.`);
        showModalWalletNotice();
        return false;
    }

    const success = await connectWallet(targetProvider, { forceSelect: true });
    updateWalletModalUI();
    if (success && signer) {
        hideModalWalletNotice();
        closeWalletModal({ connected: true });
    }
    return success;
}

function getSmartWalletLogoDataUri() {
    return "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 64 64'%3E%3Cdefs%3E%3CradialGradient id='bg' cx='0.5' cy='0.5' r='0.5'%3E%3Cstop offset='0' stop-color='%231e302b'/%3E%3Cstop offset='0.45' stop-color='%23111c19'/%3E%3Cstop offset='0.78' stop-color='%2309100e'/%3E%3Cstop offset='1' stop-color='%23040807'/%3E%3C/radialGradient%3E%3C/defs%3E%3Ccircle cx='32' cy='32' r='31' fill='url(%23bg) %230b1311' stroke='%231f302b' stroke-width='1.2'/%3E%3Cpolygon points='32,32 18,18 32,25' fill='%23d1fae5'/%3E%3Cpolygon points='32,32 18,18 25,32' fill='%235ea898'/%3E%3Cpolygon points='32,32 46,18 32,25' fill='%23ecfdf5'/%3E%3Cpolygon points='32,32 46,18 39,32' fill='%234d9082'/%3E%3Cpolygon points='32,32 46,46 39,32' fill='%23a7f3d0'/%3E%3Cpolygon points='32,32 46,46 32,39' fill='%233b7669'/%3E%3Cpolygon points='32,32 18,46 25,32' fill='%23a7f3d0'/%3E%3Cpolygon points='32,32 18,46 32,39' fill='%233b7669'/%3E%3Cpolygon points='32,32 32,2 27,27' fill='%23ffffff'/%3E%3Cpolygon points='32,32 32,2 37,27' fill='%2388cbbd'/%3E%3Cpolygon points='32,32 32,62 27,37' fill='%23e6fff9'/%3E%3Cpolygon points='32,32 32,62 37,37' fill='%23559e90'/%3E%3Cpolygon points='32,32 9,32 27,27' fill='%23ffffff'/%3E%3Cpolygon points='32,32 9,32 27,37' fill='%236cb8a9'/%3E%3Cpolygon points='32,32 55,32 37,27' fill='%23f0fdf9'/%3E%3Cpolygon points='32,32 55,32 37,37' fill='%234f9688'/%3E%3Ccircle cx='32' cy='32' r='1.8' fill='%23ffffff'/%3E%3C/svg%3E";
}

function syncCoinbaseSmartWalletChainState(smartProvider) {
    const activeId = Number(BASE_SEPOLIA_CHAIN_ID) || 84532;
    const targetRpc = activeId === 8453 ? 'https://mainnet.base.org' : 'https://sepolia.base.org';
    const targetChainObj = { id: activeId, rpcUrl: targetRpc };
    try {
        if (typeof localStorage !== 'undefined') {
            localStorage.setItem('-CBWSDK:SCWStateManager:activeChain', JSON.stringify(targetChainObj));
            let avail = [];
            try {
                const rawAvail = localStorage.getItem('-CBWSDK:SCWStateManager:availableChains');
                if (rawAvail) avail = JSON.parse(rawAvail);
            } catch (_) {}
            if (!Array.isArray(avail) || !avail.some(c => c && Number(c.id) === activeId)) {
                localStorage.setItem('-CBWSDK:SCWStateManager:availableChains', JSON.stringify([targetChainObj]));
            }
        }
    } catch (_) {}
    try {
        if (smartProvider && smartProvider.signer && smartProvider.signer.chain) {
            smartProvider.signer.chain = targetChainObj;
        }
    } catch (_) {}
}

function initCoinbaseSmartWalletSdk() {
    if (!window.createCoinbaseWalletSDK) return null;
    syncCoinbaseSmartWalletChainState(null);
    if (!coinbaseSDKInstance) {
        coinbaseSDKInstance = window.coinbaseSDKInstance || window.createCoinbaseWalletSDK({
            appName: 'SpaceBux ($XBUX)',
            appLogoUrl: getSmartWalletLogoDataUri(),
            appChainIds: [BASE_SEPOLIA_CHAIN_ID],
            preference: { options: 'smartWalletOnly' }
        });
        window.coinbaseSDKInstance = coinbaseSDKInstance;
    }
    if (!coinbaseSmartProvider) {
        coinbaseSmartProvider = window.coinbaseSmartProvider ||
            (coinbaseSDKInstance.getProvider && coinbaseSDKInstance.getProvider()) ||
            (coinbaseSDKInstance.evm && coinbaseSDKInstance.evm.getProvider && coinbaseSDKInstance.evm.getProvider()) ||
            null;
        if (coinbaseSmartProvider) {
            window.coinbaseSmartProvider = coinbaseSmartProvider;
        }
    }
    syncCoinbaseSmartWalletChainState(coinbaseSmartProvider);
    return coinbaseSmartProvider;
}

function classifySmartWalletCallError(err) {
    const msg = ((err && (err.shortMessage || err.message)) || '').toLowerCase();
    const code = err && err.code;
    if (
        code === 5710 ||
        msg.includes('chain not supported') ||
        msg.includes('chain is not supported') ||
        msg.includes('base sepolia not supported') ||
        msg.includes('base sepolia is not supported') ||
        msg.includes('sepolia not supported') ||
        msg.includes('sepolia is not supported') ||
        msg.includes('unsupported chain') ||
        msg.includes('try a different chain') ||
        (msg.includes('not supported') && msg.includes('chain'))
    ) {
        return 'chain_unsupported';
    }
    if (code === 4001 || msg.includes('user rejected') || msg.includes('user denied') || msg.includes('cancelled') || msg.includes('canceled')) {
        return 'rejected';
    }
    return 'other';
}

async function hydrateSmartWalletSession(activeSmartProvider, account, { silent = false } = {}) {
    syncCoinbaseSmartWalletChainState(activeSmartProvider);
    coinbaseSmartProvider = activeSmartProvider;
    isStandaloneCoinbaseSdk = true;
    userAddress = account;
    activeWalletType = 'smart_wallet';
    activeWalletBrand = 'smart_wallet';
    activeWalletProvider = activeSmartProvider;
    bindActiveProviderListeners(activeSmartProvider);
    localStorage.setItem('xbux_address', userAddress);
    localStorage.setItem('xbux_wallet_type', 'smart_wallet');
    localStorage.setItem('xbux_wallet_brand', 'smart_wallet');
    localStorage.setItem('xbux_preferred_provider', 'smart_wallet');
    localStorage.removeItem('xbux_wallet_disconnected');

    provider = new ethers.BrowserProvider(activeSmartProvider, "any");
    signer = await provider.getSigner();

    currentMode = 'live';
    syncNpcEngineUI();
    enforcePoolModeForSmartWallet({ notify: false });

    if (!silent) {
        try {
            const capabilities = await activeSmartProvider.request({
                method: 'wallet_getCapabilities',
                params: [userAddress]
            });
            const chainHex = '0x' + BASE_SEPOLIA_CHAIN_ID.toString(16);
            if (capabilities && capabilities[chainHex] && capabilities[chainHex].paymasterService) {
                logTerminal(`⚡ [PAYMASTER] Gas sponsorship capability verified for Base Sepolia.`);
            }
        } catch (capErr) {
            console.warn("wallet_getCapabilities notice:", capErr);
        }
        logTerminal(`🛡️ [SMART WALLET] Connected Base Smart Wallet: ${userAddress}`);
        logTerminal(`⚡ [PASSKEY] 100% Free Gas enabled via Base ERC-4337 Paymaster!`);
    } else {
        logTerminal(`🛡️ [SMART WALLET] Restored Base Smart Wallet session: ${userAddress}`);
    }

    const tokenAddr = (window.BASE_SEPOLIA_CONFIG && window.BASE_SEPOLIA_CONFIG.tokenAddress) || TESTNET_CONTRACT_ADDRESS;
    const abi = window.SPACE_BUCKS_ABI || [
        "function currentRound() view returns (uint256)",
        "function closedRounds() view returns (uint256)",
        "function genesis() view returns (uint256)",
        "function maxDigest() view returns (uint256)",
        "function seed(uint256) view returns (bytes32)",
        "function challenge(uint256 r, address recipient) view returns (bytes32)",
        "function weightOf(uint256 r, address recipient) view returns (uint256)",
        "function claimed(uint256 r, address recipient) view returns (bool)",
        "function totalRoundWeight(uint256 r) view returns (uint256)",
        "function roundEmission(uint256 r) view returns (uint256)",
        "function previewReward(uint256 r, address recipient) view returns (uint256 routineReward, uint256 motherlodeReward)",
        "function roundSettledRoutine(uint256 r) view returns (uint256)",
        "function roundThrottleBps(uint256 r) view returns (uint256)",
        "function activeEra() view returns (uint256)",
        "function eraRemainingBudget() view returns (uint256)",
        "function emaWeight() view returns (uint256)",
        "function settleMotherlodeBatch(uint256 maxRounds)",
        "function motherlodePool() view returns (uint256)",
        "function hydrologicalReservoir() view returns (uint256)",
        "function marqueeSponsorName() view returns (string)",
        "function marqueeMotherlodeShield() view returns (bool)",
        "function highestSponsorshipRecord() view returns (uint256)",
        "function nextMarqueeSponsorName() view returns (string)",
        "function nextSponsorshipRecord() view returns (uint256)",
        "function pokeSeed() returns (bytes32)",
        "function submitWork(uint256 r, address recipient, uint256[8] calldata nonces, bytes[8] calldata solutions)",
        "function claim(uint256 r, address recipient)",
        "function claimBatch(uint256[] calldata rounds, address recipient)",
        "function balanceOf(address) view returns (uint256)",
        "function transfer(address to, uint256 amount) returns (bool)",
        "function sponsorReservoir(uint256 amount, string calldata sponsorName, string calldata memo)",
        "function totalSupply() view returns (uint256)"
    ];
    liveContract = new ethers.Contract(tokenAddr, abi, signer);

    if (typeof authorizePoolSessionIfNeeded === 'function') {
        authorizePoolSessionIfNeeded();
    }
    await syncOnChainState();
    hideModalWalletNotice();
    updateUI();
    updateWalletModalUI();
    await updateFeeBufferUI();
    refreshAccountLedger();
    if (!silent) closeWalletModal({ connected: true });
    triggerPendingAutoBrewIfNeeded();
    maybeAutoResumeSoloAfterStandby().catch(() => {});
    return true;
}

// Connect Coinbase Smart Wallet (Passkey / WebAuthn / Face ID / Zero Gas)
async function connectCoinbaseSmartWallet() {
    if (isConnectingWallet) {
        console.warn('[SMART WALLET] Connection attempt already in flight. Dropping duplicate call.');
        return false;
    }
    isConnectingWallet = true;
    logTerminal(`[SMART WALLET] Initializing Base Smart Wallet (Passkey / WebAuthn)...`);
    try {
        // Prevent WebAuthn crash inside MetaMask Mobile WebView
        const isMetaMaskApp = /MetaMask/i.test(navigator.userAgent) || (window.ethereum && window.ethereum.isMetaMask && !window.PublicKeyCredential);
        if (isMetaMaskApp) {
            alert("⚠️ Base Smart Wallet (Passkey / Face ID) cannot be used inside the MetaMask Mobile in-app browser.\n\nMobile WebViews disable biometric Passkeys for security.\n\nSince you are already in MetaMask, click '🦊 Connect MetaMask' above to use your wallet!");
            return false;
        }

        if (window._xbuxPlatformAuthAvailable === false) {
            logTerminal(`⚠️ [AUTH NOTICE] Browser reports no active biometric platform authenticator (Android Autofill/Screen Lock may fall back to Coinbase email sign-in).`);
        }

        // Check if pre-initialized from page boot
        if (!coinbaseSmartProvider && window.coinbaseSmartProvider) {
            coinbaseSmartProvider = window.coinbaseSmartProvider;
        }
        if (!coinbaseSDKInstance && window.coinbaseSDKInstance) {
            coinbaseSDKInstance = window.coinbaseSDKInstance;
        }

        // Dynamic import fallback ONLY if module has not finished loading from CDN
        if (!coinbaseSmartProvider && !window.createCoinbaseWalletSDK) {
            try {
                const mod = await import('https://cdn.jsdelivr.net/npm/@coinbase/wallet-sdk@4.4.0/+esm');
                if (mod && mod.createCoinbaseWalletSDK) {
                    window.createCoinbaseWalletSDK = mod.createCoinbaseWalletSDK;
                }
            } catch (cdnErr) {
                console.warn("[SMART WALLET] Dynamic import fallback notice:", cdnErr);
            }
        }

        // Initialize SDK synchronously if module is loaded
        if (!coinbaseSmartProvider && window.createCoinbaseWalletSDK) {
            initCoinbaseSmartWalletSdk();
        }

        if (!coinbaseSmartProvider) {
            alert("Coinbase Smart Wallet SDK is still loading in the background. Please wait 1 second and click again.");
            return false;
        }

        logTerminal(`[SMART WALLET] Requesting biometric authentication (Passkey / Face ID / Touch ID)...`);
        const accounts = await coinbaseSmartProvider.request({
            method: 'eth_requestAccounts'
        });

        if (!accounts || accounts.length === 0) {
            logTerminal(`[SMART WALLET] No account returned or request cancelled.`);
            return false;
        }

        try {
            await coinbaseSmartProvider.request({
                method: 'wallet_switchEthereumChain',
                params: [{ chainId: '0x' + BASE_SEPOLIA_CHAIN_ID.toString(16) }]
            });
        } catch (_) {}
        return await hydrateSmartWalletSession(coinbaseSmartProvider, accounts[0], { silent: false });
    } catch (err) {
        logTerminal(`[SMART WALLET ERROR] ${err.message}`);
        console.error("Smart wallet error:", err);
        const isPopupBlocked = /popup/i.test(err.message) || /blocked/i.test(err.message);
        const isAndroid = /Android/i.test(navigator.userAgent);
        const androidTip = (isAndroid && window._xbuxPlatformAuthAvailable === false)
            ? '\n\n📱 Android Tip: Your device reported no active biometric passkey provider (e.g. non-Google Autofill or missing Class-3 biometric lock), which causes Coinbase to show an email login screen. Enable Google Autofill + Fingerprint/PIN in Android Settings, or use MetaMask / Coinbase Wallet app in Pool Mode ($0 gas).'
            : '';
        alert(`Base Smart Wallet Notice:\n\n${err.message || 'Passkey authentication cancelled or popup blocked.'}\n\n${isPopupBlocked ? `⚠️ Chrome blocked the passkey popup. Look at the top right of your Chrome address bar, click the "Pop-up blocked" icon, and select "Always allow pop-ups from ${typeof window !== 'undefined' && window.location ? window.location.host : 'this site'}".` : 'Tip: Make sure you approve the Touch ID / Face ID passkey prompt.'}${androidTip}`);
        return false;
    } finally {
        isConnectingWallet = false;
    }
}

// Connect Web3 Wallet (MetaMask / Coinbase / EOA)
async function connectWallet(customProvider = null, { forceSelect = false } = {}) {
    if (isConnectingWallet) {
        console.warn('[WALLET] Connection attempt already in flight. Dropping duplicate call.');
        return false;
    }
    isConnectingWallet = true;
    activeWalletType = 'eoa';
    isStandaloneCoinbaseSdk = false;
    const targetProvider = customProvider || getActiveEip1193Provider();
    if (targetProvider) {
        try {
            activeWalletProvider = targetProvider;
            bindActiveProviderListeners(targetProvider);
            if (forceSelect && typeof targetProvider.request === 'function') {
                try {
                    await targetProvider.request({
                        method: 'wallet_requestPermissions',
                        params: [{ eth_accounts: {} }]
                    });
                } catch (permErr) {
                    const permCode = permErr && permErr.code;
                    const permMsg = ((permErr && permErr.message) || '').toLowerCase();
                    if (permCode === 4001 || permMsg.includes('user rejected') || permMsg.includes('user denied') || permMsg.includes('cancel')) {
                        logTerminal(`[WALLET] Account selection cancelled by user.`);
                        return false;
                    }
                    // Method unsupported (-32601/-32602): fall through to eth_requestAccounts
                }
            }
            provider = new ethers.BrowserProvider(targetProvider, "any");
            const accounts = await provider.send("eth_requestAccounts", []);
            if (!accounts || accounts.length === 0) {
                logTerminal(`[WALLET] No accounts returned by provider.`);
                return false;
            }

            const network = await provider.getNetwork();
            if (Number(network.chainId) !== BASE_SEPOLIA_CHAIN_ID) {
                const switched = await switchOrAddNetwork(targetProvider);
                if (switched) {
                    provider = new ethers.BrowserProvider(targetProvider, "any");
                } else {
                    logTerminal(`[ERROR] Network switch to Base Sepolia cancelled or rejected.`);
                    showModalWalletNotice('Base Sepolia Network Required', 'Please approve switching to Base Sepolia (Chain ID 84532) in your wallet to interact with SpaceBux.');
                    return false;
                }
            }

            signer = await provider.getSigner();
            userAddress = await signer.getAddress();
            localStorage.setItem('xbux_address', userAddress);
            localStorage.removeItem('xbux_wallet_disconnected');

            activeWalletBrand = detectProviderBrand(targetProvider);
            localStorage.setItem('xbux_wallet_brand', activeWalletBrand);
            localStorage.setItem('xbux_wallet_type', 'eoa');
            localStorage.setItem('xbux_preferred_provider', activeWalletBrand);

            currentMode = 'live';
            syncNpcEngineUI();

            const info = getProviderDisplayInfo(targetProvider);
            logTerminal(`[WALLET] Connected ${info.icon} ${info.name}: ${userAddress}`);

            // Dynamically probe EIP-5792 capabilities ONLY for true non-delegated contract wallets.
            // Regular EOAs and EIP-7702 delegated EOAs (0xef0100) must remain 'eoa' so MetaMask / Coinbase
            // Wallet extensions are not locked out of Solo Mode, Gasless Permit, or signer claimBatch fallback.
            try {
                const codeKind = await getRecipientCodeKind(userAddress).catch(() => 'eoa');
                if (codeKind === 'contract') {
                    const chainHex = '0x' + BASE_SEPOLIA_CHAIN_ID.toString(16);
                    const caps = await targetProvider.request({
                        method: 'wallet_getCapabilities',
                        params: [userAddress]
                    });
                    if (caps && caps[chainHex] && caps[chainHex].paymasterService && caps[chainHex].paymasterService.supported) {
                        activeWalletType = 'smart_wallet';
                        coinbaseSmartProvider = targetProvider;
                        logTerminal(`⚡ [CAPABILITY] Contract wallet supports ERC-7677 Paymaster! Zero-gas routing enabled.`);
                        enforcePoolModeForSmartWallet({ notify: false });
                    }
                }
            } catch (capErr) {
                // Standard EOA without EIP-5792 paymaster capability
            }

            const tokenAddr = (window.BASE_SEPOLIA_CONFIG && window.BASE_SEPOLIA_CONFIG.tokenAddress) || TESTNET_CONTRACT_ADDRESS;
            const abi = window.SPACE_BUCKS_ABI || [
                "function currentRound() view returns (uint256)",
                "function closedRounds() view returns (uint256)",
                "function genesis() view returns (uint256)",
                "function maxDigest() view returns (uint256)",
                "function seed(uint256) view returns (bytes32)",
                "function challenge(uint256 r, address recipient) view returns (bytes32)",
                "function weightOf(uint256 r, address recipient) view returns (uint256)",
                "function claimed(uint256 r, address recipient) view returns (bool)",
                "function totalRoundWeight(uint256 r) view returns (uint256)",
                "function roundEmission(uint256 r) view returns (uint256)",
                "function previewReward(uint256 r, address recipient) view returns (uint256 routineReward, uint256 motherlodeReward)",
                "function roundSettledRoutine(uint256 r) view returns (uint256)",
                "function roundThrottleBps(uint256 r) view returns (uint256)",
                "function activeEra() view returns (uint256)",
                "function eraRemainingBudget() view returns (uint256)",
                "function emaWeight() view returns (uint256)",
                "function settleMotherlodeBatch(uint256 maxRounds)",
                "function motherlodePool() view returns (uint256)",
                "function hydrologicalReservoir() view returns (uint256)",
                "function marqueeSponsorName() view returns (string)",
                "function marqueeMotherlodeShield() view returns (bool)",
                "function highestSponsorshipRecord() view returns (uint256)",
                "function nextMarqueeSponsorName() view returns (string)",
                "function nextSponsorshipRecord() view returns (uint256)",
                "function pokeSeed() returns (bytes32)",
                "function submitWork(uint256 r, address recipient, uint256[8] calldata nonces, bytes[8] calldata solutions)",
                "function claim(uint256 r, address recipient)",
                "function claimBatch(uint256[] calldata rounds, address recipient)",
                "function balanceOf(address) view returns (uint256)",
                "function transfer(address to, uint256 amount) returns (bool)",
                "function sponsorReservoir(uint256 amount, string calldata sponsorName, string calldata memo)",
                "function totalSupply() view returns (uint256)"
            ];
            liveContract = new ethers.Contract(tokenAddr, abi, signer);

            isCrossWalletReminderDismissed = false;
            if (typeof authorizePoolSessionIfNeeded === 'function') {
                authorizePoolSessionIfNeeded();
            }
            await syncOnChainState();
            updateUI();
            await updateFeeBufferUI();
            refreshAccountLedger();
            triggerPendingAutoBrewIfNeeded();
            maybeAutoResumeSoloAfterStandby().catch(() => {});
            return true;
        } catch (err) {
            logTerminal(`[ERROR] Wallet connection failed: ${err.message}`);
            pendingAutoStartMiningOnConnect = false;
            return false;
        } finally {
            isConnectingWallet = false;
        }
    } else {
        isConnectingWallet = false;
        logTerminal(`[WALLET] No injected Web3 provider detected in browser.`);
        showModalWalletNotice();
        return false;
    }
}

// EIP-3085 & EIP-3326: Deterministic Network Addition & Switch
async function switchOrAddNetwork(customProvider = null) {
    const activeEip1193 = customProvider
        || getActiveEip1193Provider()
        || (activeWalletType === 'smart_wallet' && coinbaseSmartProvider ? coinbaseSmartProvider : null)
        || getInjectedRabbyProvider()
        || window.ethereum
        || window.coinbaseWalletExtension
        || null;

    if (!activeEip1193) {
        logTerminal(`[NETWORK] No Web3 provider available to switch networks.`);
        showModalWalletNotice(
            'Connect a Wallet First to Add Base Sepolia',
            'No browser wallet extension detected. Connect via Base Smart Wallet (Passkey) above, or open this page inside MetaMask / Rabby / Coinbase Wallet:'
        );
        return false;
    }
    const targetChainHex = '0x' + BASE_SEPOLIA_CHAIN_ID.toString(16);
    try {
        await activeEip1193.request({
            method: 'wallet_switchEthereumChain',
            params: [{ chainId: targetChainHex }],
        });
        logTerminal(`[NETWORK] Switched to ${getActiveNetworkName()} (Chain ID ${BASE_SEPOLIA_CHAIN_ID}).`);
        return true;
    } catch (switchError) {
        // Rabby Testnet Notice: In Rabby, testnets are disabled by default
        if (!isMainnetActive() && detectProviderBrand(activeEip1193) === 'rabby') {
            logTerminal(`💡 [RABBY TESTNET] If switch fails in Rabby, ensure testnets are enabled: Rabby > More > Settings > Enable Testnet.`);
        }

        // Error code 4902 or -32603 indicates chain is not yet added
        if (switchError.code === 4902 || switchError.code === -32603) {
            try {
                await activeEip1193.request({
                    method: 'wallet_addEthereumChain',
                    params: [{
                        chainId: targetChainHex,
                        chainName: isMainnetActive() ? 'Base' : 'Base Sepolia Testnet',
                        rpcUrls: [BASE_SEPOLIA_RPC],
                        nativeCurrency: { name: isMainnetActive() ? 'Ether' : 'Sepolia Ether', symbol: 'ETH', decimals: 18 },
                        blockExplorerUrls: [getActiveExplorerUrl()]
                    }]
                });
                logTerminal(`✅ [NETWORK] ${getActiveNetworkName()} network successfully added and activated!`);
                return true;
            } catch (addError) {
                logTerminal(`[ERROR] Failed to add ${getActiveNetworkName()} network: ${addError.message}`);
                return false;
            }
        } else {
            logTerminal(`[ERROR] Network switch error: ${switchError.message}`);
            return false;
        }
    }
}

// EIP-747: One-Click "Add $XBUX to Wallet"
async function addTokenToWallet() {
    const config = window.BASE_SEPOLIA_CONFIG || {};
    const tokenAddress = config.tokenAddress || TESTNET_CONTRACT_ADDRESS;

    if (activeWalletType === 'smart_wallet') {
        logTerminal(`[WALLET] Base Smart Wallet tracks $XBUX natively inside the dApp without manual token import.`);
        alert("⚡ Base Smart Wallet tracks your $XBUX balance natively right inside the dApp without needing manual token import!");
        return true;
    }

    const activeEip1193 = getActiveEip1193Provider()
        || (activeWalletType === 'smart_wallet' && coinbaseSmartProvider ? coinbaseSmartProvider : null)
        || getInjectedRabbyProvider()
        || window.ethereum
        || null;

    if (!activeEip1193) {
        logTerminal(`[WALLET] No Web3 wallet extension found. Copying token contract address to clipboard...`);
        const copied = await safeCopyToClipboard(tokenAddress);
        if (copied) {
            alert(`Token contract address copied to clipboard:\n\n${tokenAddress}\n\nImport this into your wallet as a Custom ERC-20 Token (Symbol: XBUX, Decimals: 18) on Base Sepolia.`);
        } else {
            showModalWalletNotice(
                'Connect a Wallet First to Add $XBUX',
                `Token Address: ${tokenAddress}\n\nConnect via Base Smart Wallet (Passkey) above, or open this page inside MetaMask / Rabby / Coinbase Wallet to track $XBUX.`
            );
        }
        return false;
    }

    try {
        // Verify active provider is on Base Sepolia (84532) before watchAsset (even if not yet connected)
        try {
            const chainHex = await activeEip1193.request({ method: 'eth_chainId' });
            if (parseInt(chainHex, 16) !== BASE_SEPOLIA_CHAIN_ID) {
                logTerminal(`[WALLET] Switching network to Base Sepolia before registering asset...`);
                await switchOrAddNetwork();
            }
        } catch (e) {}

        const isMobile = /Android|webOS|iPhone|iPad|iPod|BlackBerry|IEMobile|Opera Mini/i.test(navigator.userAgent || '');
        const tokenIconSvg = getSmartWalletLogoDataUri();

        let wasAdded = false;
        try {
            // First attempt: pass image only on desktop (MetaMask Mobile iOS React Native crashes/rejects raw SVG data URIs)
            const assetOptions = {
                address: tokenAddress,
                symbol: 'XBUX',
                decimals: 18
            };
            if (!isMobile && tokenIconSvg) {
                assetOptions.image = tokenIconSvg;
            }

            wasAdded = await activeEip1193.request({
                method: 'wallet_watchAsset',
                params: {
                    type: 'ERC20',
                    options: assetOptions
                }
            });
        } catch (firstErr) {
            if (firstErr && firstErr.code === 4001) throw firstErr; // User rejected; abort cleanly
            // Retry attempt: strip image entirely in case wallet rejected image format/data URI
            try {
                logTerminal(`[WALLET] Retrying asset registration with sanitized payload...`);
                wasAdded = await activeEip1193.request({
                    method: 'wallet_watchAsset',
                    params: {
                        type: 'ERC20',
                        options: {
                            address: tokenAddress,
                            symbol: 'XBUX',
                            decimals: 18
                        }
                    }
                });
            } catch (retryErr) {
                throw retryErr; // Escalate to clipboard fallback only if both attempts fail
            }
        }

        if (wasAdded) {
            logTerminal(`✅ [WALLET] SpaceBux ($XBUX) successfully tracked in your wallet!`);
            alert("✅ SpaceBux ($XBUX) successfully tracked in your wallet!");
            return true;
        } else {
            logTerminal(`⚠️ [WALLET] $XBUX tracking was declined.`);
            return false;
        }
    } catch (err) {
        if (err.code === 4001) {
            logTerminal(`[WALLET] Request to track $XBUX was cancelled by user.`);
        } else {
            logTerminal(`[NOTICE] wallet_watchAsset not fully supported by this provider (${err.message}). Copying contract address...`);
            const copied = await safeCopyToClipboard(tokenAddress);
            if (copied) {
                alert(`Your wallet rejected automatic token import (${err.message || 'unsupported'}).\n\nToken contract address copied to clipboard:\n\n${tokenAddress}\n\nImport this as a Custom Token (Symbol: XBUX, Decimals: 18) on Base Sepolia.`);
            } else {
                alert(`Could not automatically add token: ${err.message}\nContract: ${tokenAddress}`);
            }
        }
        return false;
    }
}

// Mobile In-App Browser Universal Deep-Linking
function openMobileWallet(walletType = 'metamask') {
    const currentHost = window.location.host;
    const currentPath = window.location.pathname + window.location.search;
    const cleanUrl = currentHost + currentPath;
    const encodedFull = encodeURIComponent(window.location.href);

    if (walletType === 'metamask') {
        window.location.href = `https://metamask.app.link/dapp/${cleanUrl}`;
    } else if (walletType === 'coinbase') {
        window.location.href = `https://go.cb-w.com/dapp?cb_url=${encodedFull}`;
    }
}

async function switchWalletAccount() {
    const prov = activeWalletProvider || getActiveEip1193Provider();
    if (!prov || isStandaloneCoinbaseSdk) {
        await disconnectWallet(true);
        return false;
    }
    const ok = await connectWallet(prov, { forceSelect: true });
    updateWalletModalUI();
    return ok;
}

// Disconnect Web3 Wallet
async function disconnectWallet(keepModalOpen = false) {
    // 0. Hard-stop any active/desired mining, WebWorkers, and Pool WebSocket immediately so background events cannot trigger wallet popups
    const prevAddr = userAddress;
    isStartingMining = false;
    pendingAutoStartMiningOnConnect = false;
    autoPausedRound = null;
    clearSoloAutoResumeRound(prevAddr);
    if (prevAddr && typeof lastNonSoloLedgerEntriesByAccount === 'object') {
        delete lastNonSoloLedgerEntriesByAccount[prevAddr.toLowerCase()];
    }
    lastLedgerSyncedRound = null;
    lastLedgerSyncedClosedRounds = null;
    if (typeof resetSoloVaultState === 'function') resetSoloVaultState();
    if (isMiningActive || isMiningDesired || (workers && workers.length > 0)) {
        stopMining(true);
    }
    if (typeof disconnectPoolWebSocket === 'function') {
        disconnectPoolWebSocket();
    }
    poolAcceptedShares = 0;
    poolRejectedShares = 0;
    poolRoundAcceptedShares = 0;
    poolRoundRejectedShares = 0;
    poolCurrentTrackedRound = 0;
    poolSharesHistory = [];

    // 1. Mark explicit user intent to stay disconnected (prevents reload auto-resurrection)
    localStorage.setItem('xbux_wallet_disconnected', 'true');
    localStorage.removeItem('xbux_address');
    localStorage.removeItem('xbux_wallet_type');
    localStorage.removeItem('xbux_wallet_brand');
    localStorage.removeItem('xbux_preferred_provider');
    localStorage.removeItem('xbux_wallet_rdns');

    // 2. Discard stale KMV proof buffer bound to previous address
    kmvBuffer = [];
    localStorage.removeItem('xbux_kmv_buffer');
    renderKmvTable();

    // 3. Clear active signer, provider, and dApp session
    const wasStandaloneSmartSdk = isStandaloneCoinbaseSdk ||
        (activeWalletType === 'smart_wallet' && (!activeWalletProvider || activeWalletProvider === window.coinbaseSmartProvider));
    const smartToDisconnect = wasStandaloneSmartSdk ? (coinbaseSmartProvider || window.coinbaseSmartProvider) : null;
    if (smartToDisconnect && typeof smartToDisconnect.disconnect === 'function') {
        try {
            await smartToDisconnect.disconnect();
        } catch (_) {}
    }
    const targetRevoke = wasStandaloneSmartSdk ? null : (activeWalletProvider || window.ethereum || window.coinbaseWalletExtension);
    signer = null;
    provider = null;
    activeWalletProvider = null;
    isStandaloneCoinbaseSdk = false;
    coinbaseSmartProvider = null;
    coinbaseSDKInstance = null;
    window.coinbaseSmartProvider = null;
    window.coinbaseSDKInstance = null;
    activeWalletType = 'eoa';
    activeWalletBrand = 'unknown';
    currentMode = 'live'; // Canonical Base Sepolia Mode (Never demote to sandbox)
    userAddress = '';

    // Reset scan cursors and session solution counter on disconnect to prevent cross-wallet ledger leakage
    lastScannedSparkBlock = 0;
    lastScannedBurnBlock = 0;
    minedBlocksSession = 0;
    modalUnclaimedReceiptsCache = null;
    currentUnclaimedPoolRoundsCount = 0;
    updatePoolClaimButtonState(0);
    const recentList = document.getElementById('recentBlocksList');
    if (recentList) {
        recentList.innerHTML = `<div id="emptyRecentBlocksPlaceholder" class="p-2.5 rounded bg-cosmic-900/60 border border-cosmic-700 text-gray-400 text-center text-xs">No solutions buffered yet this session. Click Start Brewing!</div>`;
    }

    // Pre-warm a fresh Smart Wallet SDK instance in the background so COOP HEAD check completes before next click
    if (window.createCoinbaseWalletSDK) {
        try { initCoinbaseSmartWalletSdk(); } catch (_) {}
    }

    // 4. Attempt EIP-2255 permission revocation ONLY for standard/injected providers (never on standalone Smart Wallet SDK)
    if (!wasStandaloneSmartSdk && targetRevoke && targetRevoke.request) {
        try {
            await targetRevoke.request({
                method: 'wallet_revokePermissions',
                params: [{ eth_accounts: {} }]
            });
        } catch (e) {
            // Non-blocking
        }
    }

    if (!keepModalOpen) {
        closeWalletModal();
    }
    logTerminal(`[WALLET] Unlinked and disconnected Web3 wallet.`);
    syncOnChainState();
    updateUI();
    updateWalletModalUI();
    updateFeeBufferUI();
}

// Provider Event Listeners with Active Isolation (ARGON Mandate)
function bindActiveProviderListeners(rawProvider) {
    if (!rawProvider || typeof rawProvider.on !== 'function') return;
    if (rawProvider._xbuxBound) return;
    rawProvider._xbuxBound = true;

    rawProvider.on('accountsChanged', (accounts) => {
        // SECURITY INVARIANT: Drop events if user is disconnected or from dormant/unlinked extensions (ARGON-ZOMBIE-01)
        if (localStorage.getItem('xbux_wallet_disconnected') === 'true') {
            return;
        }
        if (!activeWalletProvider || rawProvider !== activeWalletProvider) {
            console.warn('[WALLET] Ignoring accountsChanged from dormant/unlinked provider');
            return;
        }
        if (!accounts || accounts.length === 0) {
            disconnectWallet(true);
        } else {
            const incomingAddr = accounts[0];
            const isSameAccount = Boolean(userAddress && incomingAddr && incomingAddr.toLowerCase() === userAddress.toLowerCase());
            userAddress = incomingAddr;
            localStorage.setItem('xbux_address', userAddress);
            localStorage.removeItem('xbux_wallet_disconnected');
            activeWalletBrand = detectProviderBrand(rawProvider);
            localStorage.setItem('xbux_wallet_brand', activeWalletBrand);

            if (!isSameAccount) {
                modalUnclaimedReceiptsCache = null;
                currentUnclaimedPoolRoundsCount = 0;
                updatePoolClaimButtonState(0);
                isCrossWalletReminderDismissed = false;
                autoPausedRound = null;
                localStorage.removeItem('xbux_epoch_submitted');
                localStorage.removeItem('xbux_last_submitted_round');
                lastLedgerSyncedRound = null;
                lastLedgerSyncedClosedRounds = null;
                if (typeof resetSoloVaultState === 'function') resetSoloVaultState();
                kmvBuffer = [];
                localStorage.removeItem('xbux_kmv_buffer');
                renderKmvTable();
                lastScannedSparkBlock = 0;
                lastScannedBurnBlock = 0;
                minedBlocksSession = 0;
                const statMinedEl = document.getElementById('statMinedCount');
                if (statMinedEl) statMinedEl.textContent = '0';
                const recentList = document.getElementById('recentBlocksList');
                if (recentList) {
                    const emptyText = currentMiningStrategy === 'solo'
                        ? 'No solutions buffered yet this session. Click Start Brewing!'
                        : 'No shares found yet this session. Click Start Brewing!';
                    recentList.innerHTML = `<div id="emptyRecentBlocksPlaceholder" class="p-2.5 rounded bg-cosmic-900/60 border border-cosmic-700 text-gray-400 text-center text-xs">${emptyText}</div>`;
                }
                const info = getProviderDisplayInfo(rawProvider);
                logTerminal(`[WALLET] Active ${info.icon} ${info.name} account changed: ${userAddress}`);
            }

            if (typeof authorizePoolSessionIfNeeded === 'function') {
                authorizePoolSessionIfNeeded();
            }

            // ARGON FIX: Re-evaluate wallet kind on account change to prevent smart_wallet state leakage
            (async () => {
                try {
                    const codeKind = await getRecipientCodeKind(userAddress).catch(() => 'eoa');
                    if (codeKind === 'contract') {
                        activeWalletType = 'smart_wallet';
                        localStorage.setItem('xbux_wallet_type', 'smart_wallet');
                    } else {
                        activeWalletType = 'eoa';
                        localStorage.setItem('xbux_wallet_type', 'eoa');
                        coinbaseSmartProvider = null;
                    }
                    updateUI();
                } catch (_) {}
            })();

            // CRITICAL FIX (ARGON-SIGNER-01): Re-instantiate signer & liveContract for active account
            if (provider) {
                provider.getSigner().then(newSigner => {
                    signer = newSigner;
                    const tokenAddr = (window.BASE_SEPOLIA_CONFIG && window.BASE_SEPOLIA_CONFIG.tokenAddress) || TESTNET_CONTRACT_ADDRESS;
                    const abi = window.SPACE_BUCKS_ABI || [
                        "function currentRound() view returns (uint256)",
                        "function closedRounds() view returns (uint256)",
                        "function genesis() view returns (uint256)",
                        "function maxDigest() view returns (uint256)",
                        "function seed(uint256) view returns (bytes32)",
                        "function challenge(uint256 r, address recipient) view returns (bytes32)",
                        "function weightOf(uint256 r, address recipient) view returns (uint256)",
                        "function claimed(uint256 r, address recipient) view returns (bool)",
                        "function totalRoundWeight(uint256 r) view returns (uint256)",
                        "function roundEmission(uint256 r) view returns (uint256)",
                        "function previewReward(uint256 r, address recipient) view returns (uint256 routineReward, uint256 motherlodeReward)",
                        "function roundSettledRoutine(uint256 r) view returns (uint256)",
                        "function roundThrottleBps(uint256 r) view returns (uint256)",
                        "function activeEra() view returns (uint256)",
                        "function eraRemainingBudget() view returns (uint256)",
                        "function emaWeight() view returns (uint256)",
                        "function settleMotherlodeBatch(uint256 maxRounds)",
                        "function motherlodePool() view returns (uint256)",
                        "function hydrologicalReservoir() view returns (uint256)",
                        "function marqueeSponsorName() view returns (string)",
                        "function marqueeMotherlodeShield() view returns (bool)",
                        "function highestSponsorshipRecord() view returns (uint256)",
                        "function nextMarqueeSponsorName() view returns (string)",
                        "function nextSponsorshipRecord() view returns (uint256)",
                        "function pokeSeed() returns (bytes32)",
                        "function submitWork(uint256 r, address recipient, uint256[8] calldata nonces, bytes[8] calldata solutions)",
                        "function claim(uint256 r, address recipient)",
                        "function claimBatch(uint256[] calldata rounds, address recipient)",
                        "function balanceOf(address) view returns (uint256)",
                        "function transfer(address to, uint256 amount) returns (bool)",
                        "function sponsorReservoir(uint256 amount, string calldata sponsorName, string calldata memo)",
                        "function totalSupply() view returns (uint256)"
                    ];
                    liveContract = new ethers.Contract(tokenAddr, abi, signer);
                    syncOnChainState();
                    updateUI();
                    updateWalletModalUI();
                    updateFeeBufferUI();
                    if (!isSameAccount) {
                        updateCrossWalletReminderUI().catch(() => {});
                        refreshAccountLedger(true);
                    }
                }).catch(e => {
                    console.warn('[WALLET] Failed to re-bind signer on accountsChanged:', e);
                    syncOnChainState();
                    updateUI();
                    updateWalletModalUI();
                    updateFeeBufferUI();
                    if (!isSameAccount) {
                        updateCrossWalletReminderUI().catch(() => {});
                        refreshAccountLedger(true);
                    }
                });
            } else {
                syncOnChainState();
                updateUI();
                updateWalletModalUI();
                updateFeeBufferUI();
                if (!isSameAccount) {
                    refreshAccountLedger(true);
                }
            }
        }
    });

    rawProvider.on('chainChanged', (chainIdHex) => {
        if (localStorage.getItem('xbux_wallet_disconnected') === 'true') return;
        if (!activeWalletProvider || rawProvider !== activeWalletProvider) return;
        logTerminal(`[NETWORK] Chain changed to ${chainIdHex}. Re-syncing state...`);
        try {
            provider = new ethers.BrowserProvider(rawProvider, "any");
            provider.getSigner().then(s => {
                signer = s;
                const tokenAddr = (window.BASE_SEPOLIA_CONFIG && window.BASE_SEPOLIA_CONFIG.tokenAddress) || TESTNET_CONTRACT_ADDRESS;
                if (window.SPACE_BUCKS_ABI) {
                    liveContract = new ethers.Contract(tokenAddr, window.SPACE_BUCKS_ABI, signer);
                }
                syncOnChainState();
                updateUI();
                updateWalletModalUI();
                updateFeeBufferUI();
            }).catch(() => {
                updateUI();
                updateWalletModalUI();
            });
        } catch (_) {
            updateUI();
            updateWalletModalUI();
        }
    });
}

function setupWalletListeners() {
    if (window.ethereum) {
        bindActiveProviderListeners(window.ethereum);
    }
    if (window.coinbaseWalletExtension) {
        bindActiveProviderListeners(window.coinbaseWalletExtension);
    }
    const injectedRabby = getInjectedRabbyProvider();
    if (injectedRabby) {
        bindActiveProviderListeners(injectedRabby);
    }
}

// Sync Modal State with Live Chain Telemetry
async function updateWalletModalUI() {
    const elModalAddr = document.getElementById('modalWalletAddress');
    if (!elModalAddr) return;

    if (elModalAddr) {
        if (signer && userAddress) {
            elModalAddr.textContent = userAddress;
            elModalAddr.className = 'text-neon-cyan font-bold break-all';
        } else {
            elModalAddr.textContent = 'Not Connected';
            elModalAddr.className = 'text-gray-400 font-bold';
        }
    }
    const elBadge = document.getElementById('modalModeBadge');
    const elBaseScan = document.getElementById('modalLinkBaseScan');
    const elBtnConnect = document.getElementById('modalBtnConnect');
    const elBtnDisconnect = document.getElementById('modalBtnDisconnect');
    const elXbux = document.getElementById('modalXbuxBalance');
    const elEth = document.getElementById('modalEthBalance');
    const elLowGas = document.getElementById('modalLowGasWarning');

    // Dynamically synchronize Token Contract Snippet & BaseScan Link (declared before elBaseScan to prevent TDZ ReferenceError)
    const activeTokenAddr = (window.BASE_SEPOLIA_CONFIG && window.BASE_SEPOLIA_CONFIG.tokenAddress) || TESTNET_CONTRACT_ADDRESS;

    const explorerBase = getActiveExplorerUrl();
    if (elBaseScan) {
        if (signer && userAddress) {
            elBaseScan.href = `${explorerBase}/address/${userAddress}`;
            elBaseScan.classList.remove('hidden');
        } else {
            elBaseScan.href = `${explorerBase}/token/${activeTokenAddr}`;
        }
    }

    const elTokenSnippet = document.getElementById('lblTokenContractSnippet');
    if (elTokenSnippet && activeTokenAddr) {
        elTokenSnippet.textContent = `${activeTokenAddr.substring(0, 6)}...${activeTokenAddr.substring(activeTokenAddr.length - 4)}`;
        elTokenSnippet.title = activeTokenAddr;
    }
    const elTokenBaseScan = document.getElementById('linkBaseScanToken');
    if (elTokenBaseScan && activeTokenAddr) {
        elTokenBaseScan.href = `${explorerBase}/address/${activeTokenAddr}`;
    }
    const elCanonicalToken = document.getElementById('lblCanonicalTokenAddress');
    if (elCanonicalToken && activeTokenAddr) {
        elCanonicalToken.textContent = activeTokenAddr;
    }
    const elCanonicalBaseScan = document.getElementById('linkCanonicalBaseScanToken');
    if (elCanonicalBaseScan && activeTokenAddr) {
        elCanonicalBaseScan.href = `${explorerBase}/token/${activeTokenAddr}`;
    }
    const cfg = (typeof window !== 'undefined' && window.BASE_SEPOLIA_CONFIG) ? window.BASE_SEPOLIA_CONFIG : {};
    const contractCardMap = [
        ['lblContractTokenAddr', 'linkContractToken', activeTokenAddr],
        ['lblContractVerifierAddr', 'linkContractVerifier', cfg.verifierAddress],
        ['lblContractSyndicateAddr', 'linkContractSyndicate', cfg.syndicateVaultAddress],
        ['lblContractHunterAddr', 'linkContractHunter', cfg.hunterVaultAddress]
    ];
    for (const [lblId, linkId, addr] of contractCardMap) {
        if (!addr) continue;
        const lblEl = document.getElementById(lblId);
        const linkEl = document.getElementById(linkId);
        if (lblEl) lblEl.textContent = addr;
        if (linkEl) linkEl.href = `${explorerBase}/address/${addr}`;
    }
    const elModalBaseScan = document.getElementById('modalLinkBaseScan');
    if (elModalBaseScan) elModalBaseScan.href = explorerBase;
    const netName = getActiveNetworkName();
    const elHdrNet = document.getElementById('lblHeaderNetworkName');
    if (elHdrNet) elHdrNet.textContent = netName;
    const elHdrChain = document.getElementById('lblHeaderChainId');
    if (elHdrChain) elHdrChain.textContent = String(BASE_SEPOLIA_CHAIN_ID);
    const elCanNet = document.getElementById('lblCanonicalNetworkTitle');
    if (elCanNet) elCanNet.textContent = `🔗 Canonical ${netName} Token`;
    const elCanChain = document.getElementById('lblCanonicalChainBadge');
    if (elCanChain) elCanChain.textContent = `Base L2 (${BASE_SEPOLIA_CHAIN_ID})`;
    const elBootTgt = document.getElementById('lblTerminalBootTarget');
    if (elBootTgt) elBootTgt.textContent = `[SYSTEM] SpaceBux Protocol Engine Initialized. Target: ${netName} L2.`;
    const elModSub = document.getElementById('lblModalNetworkSubtitle');
    if (elModSub) elModSub.textContent = `${netName} L2 & Decentralized Identity`;

    // Dynamic Wrong Network Detection & Alert Banner (EOA only; Smart Wallet anchors handshake on 8453 and passes 84532 per-call)
    const elWrongNet = document.getElementById('modalWrongNetworkBanner');
    const elWrongNetText = document.getElementById('modalWrongNetworkText');
    if (signer && userAddress && provider && activeWalletType !== 'smart_wallet') {
        try {
            const net = await provider.getNetwork();
            const currentChainId = Number(net.chainId);
            if (currentChainId !== BASE_SEPOLIA_CHAIN_ID) {
                if (elWrongNet) elWrongNet.classList.remove('hidden');
                if (elWrongNetText) elWrongNetText.textContent = `Connected to Chain ID ${currentChainId}. Please switch to ${getActiveNetworkName()} (${BASE_SEPOLIA_CHAIN_ID}).`;
            } else {
                if (elWrongNet) elWrongNet.classList.add('hidden');
            }
        } catch (_) {
            if (elWrongNet) elWrongNet.classList.add('hidden');
        }
    } else {
        if (elWrongNet) elWrongNet.classList.add('hidden');
    }

    // Dynamic Add Token Button Ergonomics
    const elBtnAddToken = document.getElementById('btnModalAddToken');
    if (elBtnAddToken) {
        if (activeWalletType === 'smart_wallet') {
            elBtnAddToken.innerHTML = '<span>⚡ $XBUX Tracked Natively (Smart Wallet)</span>';
            elBtnAddToken.className = 'w-full py-2 px-3 bg-purple-950/40 border border-purple-500/30 text-purple-300 font-mono text-[11px] font-semibold rounded-lg flex items-center justify-center space-x-1.5 cursor-default';
        } else {
            elBtnAddToken.innerHTML = '<span>💎 Add $XBUX Ticker to Wallet</span>';
            elBtnAddToken.className = 'w-full py-2 px-3 bg-cosmic-700 hover:bg-cosmic-600 border border-cosmic-600 text-amber-300 font-mono text-[11px] font-semibold rounded-lg transition flex items-center justify-center space-x-1.5 active:scale-95 cursor-pointer';
        }
    }

    // Mobile In-App Deep Links Visibility (Suppressed on Desktop)
    const elMobileDeepLinks = document.getElementById('modalMobileDeepLinks');
    const isMobileClient = /Android|webOS|iPhone|iPad|iPod|BlackBerry|IEMobile|Opera Mini/i.test(navigator.userAgent);
    if (elMobileDeepLinks) {
        if (isMobileClient) {
            elMobileDeepLinks.classList.remove('hidden');
        } else {
            elMobileDeepLinks.classList.add('hidden');
        }
    }

    const elBtnSwitch = document.getElementById('modalBtnSwitchAccount');
    const elSwitchHint = document.getElementById('modalSwitchAccountHint');

    if (currentMode === 'live' && signer && userAddress) {
        const info = getProviderDisplayInfo(getActiveEip1193Provider() || coinbaseSmartProvider || window.ethereum);
        const isCoinbaseInjected = !isStandaloneCoinbaseSdk && (
            activeWalletBrand === 'coinbase' ||
            info.brand === 'coinbase' ||
            /CoinbaseBrowser|CoinbaseWallet|CBW/i.test(navigator.userAgent || '')
        );
        if (elBtnSwitch) {
            elBtnSwitch.classList.toggle('hidden', isStandaloneCoinbaseSdk);
        }
        if (elSwitchHint) {
            elSwitchHint.classList.toggle('hidden', !isCoinbaseInjected);
        }
        if (elBadge) {
            if (activeWalletType === 'smart_wallet') {
                elBadge.className = 'px-2 py-0.5 rounded text-[10px] font-bold bg-purple-500/20 text-purple-300 border border-purple-500/40';
                elBadge.textContent = isStandaloneCoinbaseSdk ? '⚡ Smart Wallet (Passkey / Zero Gas)' : '🛡️ Coinbase Smart Account (Zero Gas)';
            } else if (info.brand === 'coinbase') {
                elBadge.className = 'px-2 py-0.5 rounded text-[10px] font-bold bg-blue-500/20 text-blue-300 border border-blue-500/40';
                elBadge.textContent = '🛡️ Coinbase Wallet (Live EOA)';
            } else if (info.brand === 'metamask') {
                elBadge.className = 'px-2 py-0.5 rounded text-[10px] font-bold bg-emerald-500/20 text-neon-green border border-emerald-500/40';
                elBadge.textContent = '🦊 MetaMask (Live EOA)';
            } else {
                elBadge.className = 'px-2 py-0.5 rounded text-[10px] font-bold bg-emerald-500/20 text-neon-green border border-emerald-500/40';
                elBadge.textContent = `${info.icon} ${info.name} (Live EOA)`;
            }
        }
        if (elBtnConnect) {
            elBtnConnect.innerHTML = '<span>🦊 Switch to MetaMask</span>';
        }
        const elBtnCoinbase = document.getElementById('modalBtnConnectCoinbase');
        if (elBtnCoinbase) {
            elBtnCoinbase.innerHTML = '<span class="text-sm">🛡️</span><span>Switch to Coinbase Wallet</span>';
        }
        if (elBtnDisconnect) {
            elBtnDisconnect.textContent = '🔌 Disconnect / Clear Wallet';
            elBtnDisconnect.classList.remove('hidden');
        }
        const elKeysPortal = document.getElementById('modalLinkKeysPortal');
        if (elKeysPortal) {
            elKeysPortal.classList.toggle('hidden', activeWalletType !== 'smart_wallet');
        }
        // Fetch ETH balance for gas via multi-RPC failover (avoids MetaMask sepolia.base.org 429 rate-limits)
        try {
            const ethBal = await fetchSafeBalanceWithMultiRpc(userAddress);
            const ethFormatted = ethers.formatEther(ethBal);
            if (elEth) elEth.textContent = parseFloat(ethFormatted).toFixed(4) + ' ETH';

            // Check Tier 2 Session Gas Tank balance to avoid false-positive low gas warnings
            let gasTankBal = 0n;
            try {
                const sw = getOrCreateSessionWallet();
                if (sw && sw.address) {
                    gasTankBal = await fetchSafeBalanceWithMultiRpc(sw.address);
                }
            } catch (_) {}

            if (activeWalletType === 'smart_wallet') {
                if (elLowGas) elLowGas.classList.add('hidden');
            } else if (gasTankBal >= ethers.parseEther("0.000015")) {
                // Tier 2: Gas Tank is funded (unattended solo mining active) - suppress warning
                if (elLowGas) elLowGas.classList.add('hidden');
            } else if (parseFloat(ethFormatted) < 0.0005) {
                // Both wallet and gas tank are dry - surface actionable guidance
                if (elLowGas) elLowGas.classList.remove('hidden');
            } else {
                if (elLowGas) elLowGas.classList.add('hidden');
            }
        } catch (e) {}
        const readContract = getLiveReadOnlyContract() || liveContract;
        if (readContract) {
            try {
                const b = await readContract.balanceOf(userAddress);
                const balFormatted = parseFloat(ethers.formatUnits(b, 18));
                if (elXbux) elXbux.textContent = balFormatted.toLocaleString(undefined, {minimumFractionDigits: 2, maximumFractionDigits: 2}) + ' $XBUX';
            } catch (e) {}
        }
    } else {
        if (currentMode === 'sandbox') {
            if (elBadge) {
                elBadge.className = 'px-2 py-0.5 rounded text-[10px] font-bold bg-amber-500/20 text-amber-300 border border-amber-500/40';
                elBadge.textContent = '🚀 Sandbox Burner';
            }
            if (elBtnConnect) {
                elBtnConnect.innerHTML = '<span>🦊 Connect MetaMask (Browser / Mobile App)</span>';
            }
            const elBtnCoinbase = document.getElementById('modalBtnConnectCoinbase');
            if (elBtnCoinbase) {
                elBtnCoinbase.innerHTML = '<span class="text-sm">🛡️</span><span>Connect Coinbase Wallet (Browser / Mobile App)</span>';
            }
            if (elBtnDisconnect) {
                elBtnDisconnect.textContent = '🎲 New Sandbox Address';
                elBtnDisconnect.classList.remove('hidden');
            }
            if (elXbux) {
                elXbux.textContent = SANDBOX_STATE.balance.toLocaleString(undefined, {minimumFractionDigits: 2, maximumFractionDigits: 2}) + ' $XBUX';
            }
            if (elEth) {
                elEth.textContent = 'Offline (Simulated)';
            }
        } else {
            // Live Base Sepolia (Disconnected State)
            if (elBadge) {
                elBadge.className = 'px-2 py-0.5 rounded text-[10px] font-bold bg-cosmic-700 text-gray-300 border border-cosmic-600';
                elBadge.textContent = '🔌 Disconnected (Base Sepolia)';
            }
            if (elBtnConnect) {
                elBtnConnect.innerHTML = '<span>🦊 Connect MetaMask (Browser / Mobile App)</span>';
            }
            const elBtnCoinbase = document.getElementById('modalBtnConnectCoinbase');
            if (elBtnCoinbase) {
                elBtnCoinbase.innerHTML = '<span class="text-sm">🛡️</span><span>Connect Coinbase Wallet (Browser / Mobile App)</span>';
            }
            if (elBtnDisconnect) {
                elBtnDisconnect.classList.add('hidden');
            }
            if (elBtnSwitch) elBtnSwitch.classList.add('hidden');
            if (elSwitchHint) elSwitchHint.classList.add('hidden');
            const elKeysPortal = document.getElementById('modalLinkKeysPortal');
            if (elKeysPortal) elKeysPortal.classList.add('hidden');
            if (elXbux) {
                elXbux.textContent = '— $XBUX';
            }
            if (elEth) {
                elEth.textContent = '— ETH';
            }
        }
        if (elLowGas) elLowGas.classList.add('hidden');
    }
}

let hasInitialOnChainSync = false;
let isSyncingOnChain = false;
let lastKnownClosedRounds = null;
let lastLedgerSyncedRound = null;
let lastLedgerSyncedClosedRounds = null;
let lastGraceRefreshRound = -1;
const lastNonSoloLedgerEntriesByAccount = {};

// High-efficiency Multicall3 batch sync: collapses 15+ individual RPC calls into 1 atomic request
async function fetchViaMulticall3(activeAddr, targetRound, weightAddr = activeAddr) {
    const config = window.BASE_SEPOLIA_CONFIG || {};
    const mcAddress = config.multicall3Address;
    const tokenAddress = config.tokenAddress;
    const provider = getReadOnlyRpcProvider();
    if (!mcAddress || !tokenAddress || !provider || !window.MULTICALL3_ABI || !window.SPACE_BUCKS_ABI) return null;

    try {
        const mc = new ethers.Contract(mcAddress, window.MULTICALL3_ABI, provider);
        const iface = new ethers.Interface(window.SPACE_BUCKS_ABI);
        const rParam = (targetRound !== undefined && targetRound !== null) ? targetRound : 0;

        const callList = [
            { name: 'currentRound', target: tokenAddress, allowFailure: true, callData: iface.encodeFunctionData("currentRound") },
            { name: 'closedRounds', target: tokenAddress, allowFailure: true, callData: iface.encodeFunctionData("closedRounds") },
            { name: 'genesis', target: tokenAddress, allowFailure: true, callData: iface.encodeFunctionData("genesis") },
            { name: 'roundDuration', target: tokenAddress, allowFailure: true, callData: iface.encodeFunctionData("roundDuration") },
            { name: 'submissionGracePeriod', target: tokenAddress, allowFailure: true, callData: iface.encodeFunctionData("submissionGracePeriod") },
            { name: 'maxDigest', target: tokenAddress, allowFailure: true, callData: iface.encodeFunctionData("maxDigest") },
            { name: 'seed', target: tokenAddress, allowFailure: true, callData: iface.encodeFunctionData("seed", [rParam]) },
            { name: 'totalSupply', target: tokenAddress, allowFailure: true, callData: iface.encodeFunctionData("totalSupply") },
            { name: 'motherlodePool', target: tokenAddress, allowFailure: true, callData: iface.encodeFunctionData("motherlodePool") },
            { name: 'hydrologicalReservoir', target: tokenAddress, allowFailure: true, callData: iface.encodeFunctionData("hydrologicalReservoir") },
            { name: 'totalRoundWeight', target: tokenAddress, allowFailure: true, callData: iface.encodeFunctionData("totalRoundWeight", [rParam]) },
            { name: 'marqueeSponsorName', target: tokenAddress, allowFailure: true, callData: iface.encodeFunctionData("marqueeSponsorName") },
            { name: 'highestSponsorshipRecord', target: tokenAddress, allowFailure: true, callData: iface.encodeFunctionData("highestSponsorshipRecord") },
            { name: 'marqueeMotherlodeShield', target: tokenAddress, allowFailure: true, callData: iface.encodeFunctionData("marqueeMotherlodeShield") },
            { name: 'nextMarqueeSponsorName', target: tokenAddress, allowFailure: true, callData: iface.encodeFunctionData("nextMarqueeSponsorName") },
            { name: 'nextSponsorshipRecord', target: tokenAddress, allowFailure: true, callData: iface.encodeFunctionData("nextSponsorshipRecord") }
        ];

        if (activeAddr && activeAddr.startsWith('0x') && activeAddr.length === 42 && activeAddr !== '0x0000000000000000000000000000000000000001') {
            const safeWeightAddr = (weightAddr && weightAddr.startsWith('0x') && weightAddr.length === 42) ? weightAddr : activeAddr;
            callList.push(
                { name: 'balanceOf', target: tokenAddress, allowFailure: true, callData: iface.encodeFunctionData("balanceOf", [activeAddr]) },
                { name: 'weightOf', target: tokenAddress, allowFailure: true, callData: iface.encodeFunctionData("weightOf", [rParam, safeWeightAddr]) }
            );
        }

        const rawResults = await withRpcTimeout(
            mc.aggregate3(callList.map(c => ({ target: c.target, allowFailure: c.allowFailure, callData: c.callData }))),
            RPC_VIEW_TIMEOUT_MS,
            'Multicall3 aggregate3'
        );
        const decoded = {};
        for (let i = 0; i < callList.length; i++) {
            if (rawResults[i] && rawResults[i].success) {
                const item = callList[i];
                decoded[item.name] = iface.decodeFunctionResult(item.name, rawResults[i].returnData)[0];
            }
        }
        return decoded;
    } catch (e) {
        rotateReadOnlyRpcProvider(e.message || 'fetchViaMulticall3 error');
        return null;
    }
}

async function syncOnChainState(force = false) {
    if (currentMode !== 'live') return;
    if (isSyncingOnChain && !force) return;
    // Always resolve fresh read-only RPC after rotations so we never stick to a hung endpoint or bottleneck wallet IPC
    const getViewContract = () => getLiveReadOnlyContract() || liveContract;
    let contract = getViewContract();
    if (!contract) return;
    isSyncingOnChain = true;
    try {
        const activeAddr = (userAddress && userAddress.startsWith('0x') && userAddress.length === 42)
            ? userAddress
            : '0x0000000000000000000000000000000000000001';

        if (typeof syncSoloVaultState === 'function') {
            await syncSoloVaultState(false).catch(() => null);
        }
        const activeSoloWeightAddr = (typeof getActiveSoloRecipient === 'function') ? getActiveSoloRecipient() : activeAddr;

        // 1. Try atomic Multicall3 batch query first (1 single RPC round-trip)
        let mcData = await fetchViaMulticall3(activeAddr, currentEpochRound, activeSoloWeightAddr);
        contract = getViewContract() || contract;

        let r, genesis, closed;
        if (mcData && mcData.currentRound !== undefined && mcData.genesis !== undefined) {
            r = Number(mcData.currentRound);
            genesis = Number(mcData.genesis);
            // If the active round advanced, re-query seed and weight for the new active round
            if (currentEpochRound !== null && currentEpochRound !== undefined && r !== currentEpochRound) {
                const refreshed = await fetchViaMulticall3(activeAddr, r, activeSoloWeightAddr);
                contract = getViewContract() || contract;
                if (refreshed) {
                    mcData = refreshed;
                } else {
                    // Stale data guard (CHAOS-04): Discard stale mcData to avoid challenge desync!
                    mcData = null;
                }
            }
            if (mcData && mcData.closedRounds !== undefined) {
                closed = Number(mcData.closedRounds);
            } else {
                closed = Number(await withRpcTimeout(contract.closedRounds(), RPC_VIEW_TIMEOUT_MS, 'closedRounds').catch(() => (lastKnownClosedRounds !== null ? lastKnownClosedRounds : 0)));
            }
        } else {
            const [rBig, genesisBig, closedBig] = await withRpcTimeout(Promise.all([
                contract.currentRound(),
                contract.genesis(),
                typeof contract.closedRounds === 'function' ? contract.closedRounds().catch(() => BigInt(lastKnownClosedRounds !== null ? lastKnownClosedRounds : 0)) : Promise.resolve(BigInt(lastKnownClosedRounds !== null ? lastKnownClosedRounds : 0))
            ]), RPC_VIEW_TIMEOUT_MS, 'currentRound/genesis/closedRounds');
            r = Number(rBig);
            genesis = Number(genesisBig);
            closed = Number(closedBig);
        }
        const isFirstSync = !hasInitialOnChainSync;
        hasInitialOnChainSync = true;

        const priorRound = currentEpochRound;
        currentEpochRound = r;
        localStorage.setItem('xbux_epoch_round', r.toString());
        if (genesis > 0) {
            epochGenesis = genesis;
            localStorage.setItem('xbux_epoch_genesis', genesis.toString());
        }
        if (mcData && mcData.roundDuration !== undefined && Number(mcData.roundDuration) > 0) {
            if (!window.BASE_SEPOLIA_CONFIG) window.BASE_SEPOLIA_CONFIG = {};
            window.BASE_SEPOLIA_CONFIG.roundDuration = Number(mcData.roundDuration);
        }
        if (mcData && mcData.submissionGracePeriod !== undefined && Number(mcData.submissionGracePeriod) > 0) {
            if (!window.BASE_SEPOLIA_CONFIG) window.BASE_SEPOLIA_CONFIG = {};
            window.BASE_SEPOLIA_CONFIG.gracePeriod = Number(mcData.submissionGracePeriod);
            window.BASE_SEPOLIA_CONFIG.submissionGracePeriod = Number(mcData.submissionGracePeriod);
        }
        const configDuration = (window.BASE_SEPOLIA_CONFIG && window.BASE_SEPOLIA_CONFIG.roundDuration) || (8 * 3600);
        epochStartTime = genesis + (r * configDuration);

        if (!isFirstSync && priorRound !== null && priorRound !== undefined && r > priorRound) {
            isSyncingOnChain = false;
            await handleRoundTransition(r);
            isSyncingOnChain = true;
        } else if (isFirstSync) {
            lastProcessedTransitionRound = r;
            // On initial page load: check if stored kmvBuffer belongs to an older expired round
            if (kmvBuffer.length > 0) {
                const bufferRound = kmvBuffer[0].round;
                if (bufferRound !== undefined && bufferRound < r) {
                    logTerminal(`ℹ️ [KMV BUFFER] Stored proofs were from prior Round #${bufferRound}. Round #${r} is now active; clearing stale buffer.`);
                    kmvBuffer = [];
                    localStorage.removeItem('xbux_kmv_buffer');
                    localStorage.removeItem('xbux_epoch_submitted');
                    renderKmvTable();
                } else {
                    logTerminal(`📦 [KMV BUFFER RESTORED] Restored ${kmvBuffer.length}/8 qualifying proofs for active Round #${r}.`);
                    renderKmvTable();
                    rehydrateRecentSolutionsFromKmvBuffer(r);
                }
            }
        }

        // 2. Resolve on-chain seed, challenge, and equixTarget
        let onChainSeed, onChainChallenge, targetBigInt;
        const challengeRecipient = getActiveMiningRecipient();
        if (mcData && mcData.seed !== undefined && mcData.maxDigest !== undefined) {
            onChainSeed = mcData.seed;
            targetBigInt = mcData.maxDigest;
            // Calculate recipient-bound challenge locally (exact EVM abi.encode equivalent)
            const chainId = (window.BASE_SEPOLIA_CONFIG && window.BASE_SEPOLIA_CONFIG.chainId) || 84532;
            const tokenAddr = (window.BASE_SEPOLIA_CONFIG && window.BASE_SEPOLIA_CONFIG.tokenAddress) || contract.target || contract.address;
            onChainChallenge = ethers.keccak256(ethers.AbiCoder.defaultAbiCoder().encode(
                ['uint256', 'address', 'uint256', 'bytes32', 'address'],
                [chainId, tokenAddr, r, onChainSeed, challengeRecipient]
            ));
        } else {
            const [seedVal, chalVal, maxVal] = await withRpcTimeout(Promise.all([
                contract.seed(r),
                contract["challenge(uint256,address)"](r, challengeRecipient),
                contract.maxDigest()
            ]), RPC_VIEW_TIMEOUT_MS, 'seed/challenge/maxDigest');
            onChainSeed = seedVal;
            onChainChallenge = chalVal;
            targetBigInt = maxVal;
        }

        SANDBOX_STATE.seed = onChainSeed;
        SANDBOX_STATE.challenge = onChainChallenge;
        SANDBOX_STATE.round = r;
        let effectiveTargetBig = targetBigInt;
        if (currentMiningStrategy !== 'solo' && SANDBOX_STATE.poolShareDifficulty && Number(SANDBOX_STATE.poolShareDifficulty) > 1) {
            const poolTargetBig = ((1n << 256n) - 1n) / BigInt(Math.floor(Number(SANDBOX_STATE.poolShareDifficulty)));
            if (poolTargetBig < effectiveTargetBig) effectiveTargetBig = poolTargetBig;
        }
        SANDBOX_STATE.equixTarget = '0x' + effectiveTargetBig.toString(16).padStart(64, '0');

        // Strict guard: If workers are somehow active while active round `r` is unseeded, pause them immediately!
        if (isMiningActive && (!onChainSeed || onChainSeed === '0x0000000000000000000000000000000000000000000000000000000000000000')) {
            logTerminal(`⏸️ [SEED GUARD] Round #${r} is unseeded on-chain. Pausing worker threads to prevent invalid proofs...`);
            stopMining(false);
            updateMiningUIState('standby_unseeded');
        }

        // 3. User balance and active round weight
        if (userAddress && userAddress.startsWith('0x') && userAddress.length === 42) {
            let bal = 0n;
            let weight = 0n;
            if (mcData && mcData.balanceOf !== undefined && mcData.weightOf !== undefined) {
                bal = mcData.balanceOf;
                weight = mcData.weightOf;
            } else {
                const [b, w] = await withRpcTimeout(Promise.all([
                    contract.balanceOf(userAddress),
                    contract.weightOf(r, activeSoloWeightAddr)
                ]), RPC_VIEW_TIMEOUT_MS, 'balanceOf/weightOf');
                bal = b;
                weight = w;
            }
            SANDBOX_STATE.balance = parseFloat(ethers.formatEther(bal));
            SANDBOX_STATE.userRoundWeight = Number(weight);
            if (weight > 0n) {
                localStorage.setItem('xbux_epoch_submitted', 'true');
                localStorage.setItem('xbux_last_submitted_round', String(r));
                if ((typeof currentMiningStrategy === 'undefined' || currentMiningStrategy === 'solo') && !isTransitioningRound && !isStartingMining) {
                    if (isMiningActive) {
                        lockSoloRoundStandby(r, { armAutoResume: isMiningDesired });
                    } else if (isSoloRoundAutoPaused()) {
                        updateMiningUIState('round_locked');
                    }
                }
            } else {
                localStorage.removeItem('xbux_epoch_submitted');
                if (autoPausedRound !== null && Number(autoPausedRound) === Number(r)) {
                    autoPausedRound = null;
                }
            }
        }

        // 4. Global round weight, supply, vault, and reservoir
        let twCurr = 0n;
        let supply = 0n;
        let vault = 0n;
        let res = 0n;
        if (mcData && mcData.totalSupply !== undefined && mcData.motherlodePool !== undefined && mcData.hydrologicalReservoir !== undefined) {
            twCurr = mcData.totalRoundWeight || 0n;
            supply = mcData.totalSupply;
            vault = mcData.motherlodePool;
            res = mcData.hydrologicalReservoir;
        } else {
            const [twC, sVal, vVal, rVal] = await withRpcTimeout(Promise.all([
                contract.totalRoundWeight(r).catch(() => 0n),
                contract.totalSupply(),
                contract.motherlodePool(),
                contract.hydrologicalReservoir()
            ]), RPC_VIEW_TIMEOUT_MS, 'supply/vault/reservoir');
            twCurr = twC;
            supply = sVal;
            vault = vVal;
            res = rVal;
        }

        let tw = twCurr;
        SANDBOX_STATE.totalRoundWeight = Number(tw);
        if (tw === 0n && r > 0) {
            tw = await withRpcTimeout(contract.totalRoundWeight(r - 1), RPC_VIEW_TIMEOUT_MS, 'prev totalRoundWeight').catch(() => 0n);
        }
        if (tw > 0n) {
            SANDBOX_STATE.globalHps = Math.round(Number(tw) / configDuration);
        }

        let effectiveVault = vault;
        let prospectiveSiphon = 0;

        // Account for unsettled (r - 1) siphon or Motherlode drain before _catchUpMotherlodeSnapshots runs
        if (r > 0 && twCurr === 0n && tw > 0n && typeof contract.lastSettledMotherlodeRound === 'function') {
            const [lastSettled, prevWinners] = await withRpcTimeout(Promise.all([
                contract.lastSettledMotherlodeRound().catch(() => BigInt(r)),
                typeof contract.getMotherlodeWinners === 'function'
                    ? contract.getMotherlodeWinners(r - 1).catch(() => [])
                    : Promise.resolve([])
            ]), RPC_VIEW_TIMEOUT_MS, 'unsettled prev round').catch(() => [BigInt(r), []]);

            if (Number(lastSettled) <= (r - 1)) {
                if (Array.isArray(prevWinners) && prevWinners.length > 0) {
                    effectiveVault = 0n; // Previous round's winners will drain motherlodePool on settlement
                } else {
                    const prevEm = await withRpcTimeout(contract.roundEmission(r - 1), RPC_VIEW_TIMEOUT_MS, 'prev roundEmission').catch(() => 0n);
                    prospectiveSiphon += parseFloat(ethers.formatEther(prevEm)) * 0.10;
                }
            }
        }

        const isRoundSeeded = Boolean(onChainSeed && onChainSeed !== '0x0000000000000000000000000000000000000000000000000000000000000000');
        let liveRoutineEst = 28767.12; // Era 1 2%-floor routine pool (90% of 31,963.47)
        if (twCurr > 0n) {
            const liveEm = await withRpcTimeout(contract.roundEmission(r), RPC_VIEW_TIMEOUT_MS, 'live roundEmission').catch(() => 0n);
            const liveEmNum = parseFloat(ethers.formatEther(liveEm));
            if (liveEmNum > 0) {
                prospectiveSiphon += liveEmNum * 0.10;
                liveRoutineEst = liveEmNum * 0.90;
            }
        } else if ((typeof isMiningActive !== 'undefined' && isMiningActive) || isRoundSeeded) {
            prospectiveSiphon += 3196.35; // Minimum Era 1 2%-floor 10% siphon once active round settles
        }
        SANDBOX_STATE.liveRoutinePool = liveRoutineEst;

        SANDBOX_STATE.totalSupply = parseFloat(ethers.formatEther(supply));
        SANDBOX_STATE.motherlodeVault = parseFloat(ethers.formatEther(effectiveVault)) + prospectiveSiphon;
        SANDBOX_STATE.reservoir = parseFloat(ethers.formatEther(res));
        localStorage.setItem('xbux_supply', SANDBOX_STATE.totalSupply.toString());
        localStorage.setItem('xbux_motherlode', SANDBOX_STATE.motherlodeVault.toString());
        localStorage.setItem('xbux_reservoir', SANDBOX_STATE.reservoir.toString());

        // 5. Marquee & On-Deck Sponsorship state
        try {
            let sponsor = '';
            let highestRec = 0n;
            let shield = false;
            let nextName = '';
            let nextRec = 0n;

            if (mcData && mcData.highestSponsorshipRecord !== undefined) {
                sponsor = mcData.marqueeSponsorName || '';
                highestRec = mcData.highestSponsorshipRecord;
                shield = Boolean(mcData.marqueeMotherlodeShield);
                nextName = mcData.nextMarqueeSponsorName || '';
                nextRec = mcData.nextSponsorshipRecord || 0n;
            } else {
                const [s, hr, sh, nn, nr] = await withRpcTimeout(Promise.all([
                    contract.marqueeSponsorName().catch(() => ''),
                    contract.highestSponsorshipRecord().catch(() => 0n),
                    contract.marqueeMotherlodeShield().catch(() => false),
                    contract.nextMarqueeSponsorName().catch(() => ''),
                    contract.nextSponsorshipRecord().catch(() => 0n)
                ]), RPC_VIEW_TIMEOUT_MS, 'sponsorship state');
                sponsor = s;
                highestRec = hr;
                shield = sh;
                nextName = nn;
                nextRec = nr;
            }

            SANDBOX_STATE.marqueeSponsor = sponsor || 'Satoshi Nakamoto x The EVM';
            SANDBOX_STATE.marqueeRecord = parseFloat(ethers.formatEther(highestRec));
            SANDBOX_STATE.marqueeShield = Boolean(shield);
            SANDBOX_STATE.onDeckSponsor = nextName || '';
            SANDBOX_STATE.onDeckRecord = parseFloat(ethers.formatEther(nextRec));

            // Sync on-chain sponsors into Patron Leaderboard
            let leaderboardUpdated = false;
            const onDeckAmount = SANDBOX_STATE.onDeckRecord;
            if (nextName && onDeckAmount > 0) {
                let p = SANDBOX_STATE.patronLeaderboard.find(x => x.name.toLowerCase() === nextName.toLowerCase());
                if (p) {
                    if ((p.amount || 0) < onDeckAmount) {
                        p.amount = onDeckAmount;
                        p.highestSingle = Math.max(p.highestSingle || 0, onDeckAmount);
                        leaderboardUpdated = true;
                    }
                } else {
                    SANDBOX_STATE.patronLeaderboard.push({
                        name: nextName,
                        amount: onDeckAmount,
                        highestSingle: onDeckAmount,
                        memo: "Roasting blocks on open silicon! ☕🚀",
                        tier: 'Supernova',
                        era: 1,
                        lastActive: "Base Sepolia"
                    });
                    leaderboardUpdated = true;
                }
            }
            if (sponsor && sponsor !== 'Satoshi Nakamoto x The EVM') {
                const marqueeAmt = SANDBOX_STATE.marqueeRecord || 50000;
                let p = SANDBOX_STATE.patronLeaderboard.find(x => x.name.toLowerCase() === sponsor.toLowerCase());
                if (p) {
                    if ((p.amount || 0) < marqueeAmt) {
                        p.amount = marqueeAmt;
                        leaderboardUpdated = true;
                    }
                } else {
                    SANDBOX_STATE.patronLeaderboard.push({
                        name: sponsor,
                        amount: marqueeAmt,
                        highestSingle: marqueeAmt,
                        memo: "Sovereign Stadium Marquee Benefactor 👑",
                        tier: 'Marquee',
                        era: 1,
                        lastActive: "Base Sepolia"
                    });
                    leaderboardUpdated = true;
                }
            }
            if (leaderboardUpdated) {
                localStorage.setItem('xbux_patron_leaderboard', JSON.stringify(SANDBOX_STATE.patronLeaderboard));
            }
        } catch (sErr) {
            console.warn("Could not fetch extended sponsorship state:", sErr);
        }

        updateUI();
        renderKmvTable();
        renderPatronLeaderboard();
        // Run claimable UI update non-blockingly so syncOnChainState never stalls round transitions
        updateClaimableRoundsUI();
        updateVaultClaimsUI();

        if (userAddress && userAddress.startsWith('0x') && userAddress.length === 42) {
            const roundOrClosedAdvanced = (lastLedgerSyncedRound !== null && r > lastLedgerSyncedRound)
                || (lastLedgerSyncedClosedRounds !== null && closed > lastLedgerSyncedClosedRounds);
            if (roundOrClosedAdvanced && typeof refreshAccountLedger === 'function') {
                lastLedgerSyncedRound = r;
                lastLedgerSyncedClosedRounds = closed;
                refreshAccountLedger(false);
            } else if (lastLedgerSyncedRound === null) {
                lastLedgerSyncedRound = r;
                lastLedgerSyncedClosedRounds = closed;
            }
        }
        lastKnownClosedRounds = closed;
        if (isFirstSync && typeof maybeAutoResumeSoloAfterStandby === 'function') {
            maybeAutoResumeSoloAfterStandby().catch(() => {});
        }
    } catch (err) {
        console.warn("syncOnChainState warning:", err.message);
        rotateReadOnlyRpcProvider(err.message || 'syncOnChainState error');
    } finally {
        isSyncingOnChain = false;
    }
}

async function getUnclaimedClosedRoundsForUser(maxScan = 15) {
    const contract = getLiveReadOnlyContract();
    if (!contract || !userAddress || !userAddress.startsWith('0x') || userAddress.length !== 42) return [];
    const [closedBig, genesisBig] = await Promise.all([
        contract.closedRounds().catch(() => 0n),
        contract.genesis().catch(() => 0n)
    ]);
    const closed = Number(closedBig);
    if (closed <= 0) return [];
    const genesis = Number(genesisBig);
    const roundDuration = Number((window.BASE_SEPOLIA_CONFIG && window.BASE_SEPOLIA_CONFIG.roundDuration) || 28800);
    const grace = Number((window.BASE_SEPOLIA_CONFIG && (window.BASE_SEPOLIA_CONFIG.gracePeriod || window.BASE_SEPOLIA_CONFIG.submissionGracePeriod)) || 120);
    const nowSec = Math.floor(Date.now() / 1000);

    let tracked = [];
    let resolved = [];
    const submittedKey = getAccountStorageKey('submitted_rounds');
    const resolvedKey = getAccountStorageKey('resolved_rounds');
    try {
        tracked = JSON.parse(localStorage.getItem(submittedKey) || '[]');
    } catch (e) { tracked = []; }
    try {
        resolved = JSON.parse(localStorage.getItem(resolvedKey) || '[]');
    } catch (e) { resolved = []; }
    const resolvedSet = new Set(resolved);

    for (let i = Math.max(0, closed - 5); i < closed; i++) {
        if (!tracked.includes(i)) tracked.push(i);
    }

    // Filter to closed rounds strictly past the 30s transit buffer on Base L2, not yet known to be claimed/empty, newest first, capped at maxScan
    const candidates = tracked
        .filter(r => typeof r === 'number' && r < closed && !resolvedSet.has(r) && (genesis <= 0 || nowSec >= genesis + ((r + 1) * roundDuration) + grace))
        .sort((a, b) => b - a)
        .slice(0, maxScan);

    if (candidates.length === 0) return [];

    let newlyResolved = false;
    const claimable = [];
    const soloVaultAddr = (typeof soloVaultState !== 'undefined' && soloVaultState && soloVaultState.deployedAddress) ? soloVaultState.deployedAddress : null;
    await Promise.all(candidates.map(async (r) => {
        try {
            const queries = [
                contract.weightOf(r, userAddress),
                contract.claimed(r, userAddress)
            ];
            if (soloVaultAddr) {
                queries.push(contract.weightOf(r, soloVaultAddr), contract.claimed(r, soloVaultAddr));
            }
            const res = await Promise.all(queries);
            const eoaClaimable = (res[0] > 0n && !res[1]);
            const vaultClaimable = soloVaultAddr && (res[2] > 0n && !res[3]);
            if (eoaClaimable || vaultClaimable) {
                claimable.push(r);
            } else {
                resolvedSet.add(r);
                newlyResolved = true;
            }
        } catch (e) {}
    }));

    if (newlyResolved) {
        const arr = Array.from(resolvedSet).slice(-500);
        localStorage.setItem(resolvedKey, JSON.stringify(arr));
    }
    return claimable.sort((a, b) => a - b);
}

async function getRecipientCodeKind(address) {
    if (!address || !address.startsWith('0x') || address.length !== 42) return 'eoa';
    try {
        const readProvider = getReadOnlyRpcProvider();
        const code = (await readProvider.getCode(address)) || '0x';
        if (!code || code === '0x') return 'eoa';
        const lower = code.toLowerCase();
        // EIP-7702 delegation designator is exactly 23 bytes (48 hex chars with 0x) starting with 0xef0100
        if (lower.length === 48 && lower.startsWith('0xef0100')) {
            return 'eip7702';
        }
        return 'contract';
    } catch (_) {
        return 'eoa';
    }
}

async function isRecipientDeployedContract(address) {
    return (await getRecipientCodeKind(address)) !== 'eoa';
}

async function isNonDelegatedContract(address) {
    return (await getRecipientCodeKind(address)) === 'contract';
}

async function updateClaimableRoundsUI() {
    const claimCard = document.getElementById('claimCard');
    const roasteryCard = document.getElementById('roasterySoloClaimCard');
    const ledgerCard = document.getElementById('ledgerClaimCard');
    if (!claimCard && !roasteryCard && !ledgerCard) return;

    if (currentMode !== 'live' || !userAddress || !userAddress.startsWith('0x') || userAddress.length !== 42) {
        if (claimCard) claimCard.classList.add('hidden');
        if (roasteryCard) roasteryCard.classList.add('hidden');
        if (ledgerCard) ledgerCard.classList.add('hidden');
        return;
    }

    try {
        const claimableRounds = await getUnclaimedClosedRoundsForUser(15);

        if (claimableRounds.length > 0) {
            const formatted = claimableRounds.map(r => `#${r}`).join(', ');
            const isLocked = typeof isClaimMutexLocked === 'function' ? isClaimMutexLocked() : Boolean(isClaimingRoundsMutex);
            if (!isLocked && typeof restoreAllClaimButtons === 'function') {
                restoreAllClaimButtons();
            }
            if (claimCard) {
                claimCard.classList.remove('hidden');
                const lblRounds = document.getElementById('lblClaimableRounds');
                const btnClaim = document.getElementById('btnClaimRounds');
                if (lblRounds) lblRounds.textContent = formatted;
                if (btnClaim) {
                    btnClaim.disabled = isLocked;
                    btnClaim.onclick = (ev) => claimRounds(claimableRounds, ev ? ev.currentTarget : btnClaim);
                }
            }
            if (roasteryCard) {
                roasteryCard.classList.remove('hidden');
                const lblRoasteryRounds = document.getElementById('lblRoasteryClaimableRounds');
                const btnRoasteryClaim = document.getElementById('btnRoasteryClaimRounds');
                if (lblRoasteryRounds) lblRoasteryRounds.textContent = formatted;
                if (btnRoasteryClaim) {
                    btnRoasteryClaim.disabled = isLocked;
                    btnRoasteryClaim.onclick = (ev) => claimRounds(claimableRounds, ev ? ev.currentTarget : btnRoasteryClaim);
                }
            }
            if (ledgerCard) {
                ledgerCard.classList.remove('hidden');
                const lblLedgerRounds = document.getElementById('lblLedgerClaimableRounds');
                const btnLedgerClaim = document.getElementById('btnLedgerClaimRounds');
                if (lblLedgerRounds) lblLedgerRounds.textContent = formatted;
                if (btnLedgerClaim) {
                    btnLedgerClaim.disabled = isLocked;
                    btnLedgerClaim.onclick = (ev) => claimRounds(claimableRounds, ev ? ev.currentTarget : btnLedgerClaim);
                }
            }
        } else {
            if (claimCard) claimCard.classList.add('hidden');
            if (roasteryCard) roasteryCard.classList.add('hidden');
            if (ledgerCard) ledgerCard.classList.add('hidden');
        }
    } catch (e) {
        console.warn("Could not check claimable rounds:", e);
    }
}

let isCrossWalletReminderDismissed = false;

function dismissCrossWalletReminder() {
    isCrossWalletReminderDismissed = true;
    const roasteryCard = document.getElementById('roasteryCrossWalletReminderCard');
    const ledgerCard = document.getElementById('ledgerCrossWalletReminderCard');
    if (roasteryCard) roasteryCard.classList.add('hidden');
    if (ledgerCard) ledgerCard.classList.add('hidden');
}

async function updateCrossWalletReminderUI() {
    const roasteryCard = document.getElementById('roasteryCrossWalletReminderCard');
    const ledgerCard = document.getElementById('ledgerCrossWalletReminderCard');
    if (!roasteryCard && !ledgerCard) return;

    if (isCrossWalletReminderDismissed || currentMode !== 'live' || !userAddress || !userAddress.startsWith('0x') || userAddress.length !== 42 || !window.VaultCache || typeof window.VaultCache.getUnclaimedReceiptsForOtherMiners !== 'function') {
        if (roasteryCard) roasteryCard.classList.add('hidden');
        if (ledgerCard) ledgerCard.classList.add('hidden');
        return;
    }

    try {
        const activeVaults = Object.values(POOL_REGISTRY).map(p => (p.vaultAddress || '').toLowerCase()).filter(Boolean);
        const others = await window.VaultCache.getUnclaimedReceiptsForOtherMiners(userAddress, activeVaults);
        let verifiedTop = null;
        if (others && others.length > 0) {
            const readProvider = typeof getReadOnlyRpcProvider === 'function' ? getReadOnlyRpcProvider() : null;
            for (const candidate of others) {
                if (readProvider && candidate.vaultAddress && ethers.isAddress(candidate.vaultAddress) && Array.isArray(candidate.rounds) && candidate.rounds.length > 0) {
                    try {
                        const vContract = new ethers.Contract(candidate.vaultAddress, VAULT_PERMIT_ABI, readProvider);
                        const checks = await withRpcTimeout(
                            Promise.all(candidate.rounds.map(rnd =>
                                vContract.hasClaimedRoutine(Number(rnd), candidate.miner)
                                    .then(claimed => ({ rnd, claimed: Boolean(claimed) }))
                                    .catch(() => ({ rnd, claimed: false }))
                            )),
                            RPC_VIEW_TIMEOUT_MS,
                            'crossWallet hasClaimedRoutine'
                        );
                        let unclaimedCount = 0;
                        for (const chk of checks) {
                            if (chk.claimed) {
                                window.VaultCache.markClaimed(chk.rnd, candidate.miner, candidate.vaultAddress, null).catch(() => {});
                            } else {
                                unclaimedCount++;
                            }
                        }
                        if (unclaimedCount === 0) continue; // All rounds already claimed on-chain!
                        verifiedTop = { ...candidate, count: unclaimedCount };
                        break;
                    } catch (_) {
                        verifiedTop = candidate;
                        break;
                    }
                } else {
                    verifiedTop = candidate;
                    break;
                }
            }
        }
        if (verifiedTop) {
            const top = verifiedTop;
            const minerShort = `${top.miner.slice(0, 6)}...${top.miner.slice(-4)}`;
            let amtFormatted = '0';
            try {
                amtFormatted = parseFloat(ethers.formatUnits(top.totalAmountWei || '0', 18)).toLocaleString(undefined, { maximumFractionDigits: 2 });
            } catch (_) { amtFormatted = '0'; }

            const msg = `Account <span class="text-neon-cyan font-bold">${minerShort}</span> has <span class="text-neon-green font-bold">${amtFormatted} $XBUX</span> in ${top.count} unclaimed pool round(s). Switch in MetaMask/Coinbase to claim.`;

            if (roasteryCard) {
                const lbl = document.getElementById('lblRoasteryCrossWalletReminder');
                if (lbl) lbl.innerHTML = msg;
                roasteryCard.classList.remove('hidden');
            }
            if (ledgerCard) {
                const lbl = document.getElementById('lblLedgerCrossWalletReminder');
                if (lbl) lbl.innerHTML = msg;
                ledgerCard.classList.remove('hidden');
            }
        } else {
            if (roasteryCard) roasteryCard.classList.add('hidden');
            if (ledgerCard) ledgerCard.classList.add('hidden');
        }
    } catch (e) {
        console.warn("updateCrossWalletReminderUI error:", e);
    }
}

let currentUnclaimedPoolRoundsCount = 0;

function updatePoolClaimButtonState(count) {
    if (typeof count === 'number' || (!isNaN(Number(count)) && count !== null && count !== undefined)) {
        currentUnclaimedPoolRoundsCount = Math.max(0, Number(count) || 0);
    }
    const btn = document.getElementById('btnOpenPoolClaimModal');
    if (!btn) return;
    const badge = document.getElementById('badgePoolClaimCount');
    const icon = document.getElementById('iconPoolClaimBtn');
    const lbl = document.getElementById('lblPoolClaimBtnText');
    const unclaimedCount = currentUnclaimedPoolRoundsCount;

    // INVARIANT: Button must remain strictly clickable at all times (never disabled)
    btn.disabled = false;

    if (unclaimedCount > 0) {
        // Orange active state when pool earnings exist to claim
        btn.className = "w-full mt-2.5 min-h-[44px] py-2.5 px-3 sm:px-4 bg-gradient-to-r from-orange-600 via-amber-600 to-orange-600 hover:from-orange-500 hover:via-amber-500 hover:to-orange-500 text-white font-bold font-mono border border-amber-400/80 rounded-xl text-xs transition flex items-center justify-center flex-wrap gap-x-2 gap-y-1 shadow-lg shadow-orange-950/60 active:scale-[0.99] cursor-pointer touch-manipulation";
        if (icon) icon.className = "text-sm text-amber-200 animate-pulse";
        if (lbl) lbl.textContent = "Claim Pool Earnings";
        const gasLbl = document.getElementById('lblPoolClaimBtnGas');
        if (gasLbl) gasLbl.className = "text-[11px] text-amber-200/90 font-normal";
        if (badge) {
            badge.textContent = `${unclaimedCount} Ready`;
            badge.className = "px-2 py-0.5 rounded-full bg-orange-950/80 text-amber-200 text-[10px] font-bold border border-amber-400/60";
            badge.classList.remove('hidden');
        }
    } else {
        // Greyed out, but completely clickable when there is nothing to claim
        btn.className = "w-full mt-2.5 min-h-[44px] py-2.5 px-3 sm:px-4 bg-cosmic-900/90 hover:bg-cosmic-800 text-gray-300 hover:text-amber-200 border border-amber-500/30 rounded-xl text-xs font-semibold font-mono transition flex items-center justify-center flex-wrap gap-x-2 gap-y-1 shadow-md active:scale-[0.99] cursor-pointer touch-manipulation";
        if (icon) icon.className = "text-sm text-amber-400/70";
        if (lbl) lbl.textContent = "Claim Pool Earnings";
        const gasLbl = document.getElementById('lblPoolClaimBtnGas');
        if (gasLbl) gasLbl.className = "text-[11px] text-gray-400 font-normal";
        if (badge) {
            badge.textContent = "0 Ready";
            badge.className = "px-2 py-0.5 rounded-full bg-cosmic-800 text-amber-300/70 text-[10px] font-mono border border-amber-500/30";
            badge.classList.remove('hidden');
        }
    }
}

function updateLedgerUnclaimedBadge(count) {
    const badge = document.getElementById('badgeLedgerUnclaimedCount');
    if (badge) {
        if (count > 0) {
            badge.textContent = String(count);
            badge.classList.remove('hidden');
        } else {
            badge.textContent = '0';
            badge.classList.add('hidden');
        }
    }
    updatePoolClaimButtonState(count);
    updateCrossWalletReminderUI().catch(() => {});
}

function getFinderBountyStorageKey(userAddr) {
    const chainId = (window.BASE_SEPOLIA_CONFIG && window.BASE_SEPOLIA_CONFIG.chainId) || BASE_SEPOLIA_CHAIN_ID;
    return `xbux_finder_bounties_${chainId}_${(userAddr || '').toLowerCase()}`;
}

function saveFinderBountyCandidate(userAddr, roundNum, vaultAddr, extra = {}) {
    if (!userAddr || !ethers.isAddress(userAddr) || !vaultAddr || !ethers.isAddress(vaultAddr)) return;
    const key = getFinderBountyStorageKey(userAddr);
    let list = [];
    try {
        list = JSON.parse(localStorage.getItem(key) || '[]');
        if (!Array.isArray(list)) list = [];
    } catch (_) { list = []; }
    const normVault = vaultAddr.toLowerCase();
    const r = Number(roundNum);
    const idx = list.findIndex(item => Number(item.round) === r && (item.vaultAddress || '').toLowerCase() === normVault);
    const merged = {
        ...(idx >= 0 ? list[idx] : {}),
        ...extra,
        round: r,
        vaultAddress: normVault,
        updatedAt: Date.now()
    };
    if (idx >= 0) list[idx] = merged;
    else list.unshift(merged);
    if (list.length > 100) list = list.slice(0, 100);
    try { localStorage.setItem(key, JSON.stringify(list)); } catch (_) {}
}

async function getVerifiedUnclaimedFinderBounties(userAddr = userAddress) {
    if (!userAddr || !ethers.isAddress(userAddr)) return [];
    const key = getFinderBountyStorageKey(userAddr);
    let list = [];
    try {
        list = JSON.parse(localStorage.getItem(key) || '[]');
        if (!Array.isArray(list)) list = [];
    } catch (_) { list = []; }
    if (list.length === 0) return [];

    const readProvider = getReadOnlyRpcProvider();
    const userLower = userAddr.toLowerCase();
    const unclaimed = [];
    let modified = false;

    for (const item of list) {
        if (item.claimed) continue;
        const vaultLower = (item.vaultAddress || getActiveVaultAddress()).toLowerCase();
        if (!ethers.isAddress(vaultLower)) continue;
        try {
            const vault = new ethers.Contract(vaultLower, VAULT_PERMIT_ABI, readProvider);
            const res = await resolveUserFinderBountyOnChain(vault, Number(item.round), userAddress);
            if (!res.settled || !res.isFinder || res.amountWei === 0n) continue;
            if (res.claimed) {
                item.claimed = true;
                item.amountWei = res.amountWei.toString();
                modified = true;
            } else {
                item.amountWei = res.amountWei.toString();
                unclaimed.push({
                    round: Number(item.round),
                    vaultAddress: vaultLower,
                    amountWei: res.amountWei.toString(),
                    kind: 'pool_finder'
                });
            }
        } catch (_) {}
    }

    if (modified) {
        try { localStorage.setItem(key, JSON.stringify(list)); } catch (_) {}
    }
    unclaimed.sort((a, b) => b.round - a.round);
    return unclaimed;
}

async function updateFinderBountyUI(routineUnclaimedCount = null) {
    const finderCard = document.getElementById('finderClaimCard');
    if (currentMode !== 'live' || !userAddress || !ethers.isAddress(userAddress)) {
        if (finderCard) finderCard.classList.add('hidden');
        return 0;
    }
    try {
        const unclaimedFinders = await getVerifiedUnclaimedFinderBounties(userAddress);
        if (finderCard) {
            if (unclaimedFinders.length > 0) {
                finderCard.classList.remove('hidden');
                const lblRounds = document.getElementById('lblFinderClaimableRounds');
                const lblAmt = document.getElementById('lblFinderClaimableAmount');
                const btnBanner = document.getElementById('btnClaimFinderBountyBanner');
                if (lblRounds) lblRounds.textContent = unclaimedFinders.map(f => `#${f.round}`).join(', ');
                let totalWei = 0n;
                for (const f of unclaimedFinders) {
                    try { totalWei += BigInt(f.amountWei); } catch (_) {}
                }
                if (lblAmt) lblAmt.textContent = (Number(totalWei) / 1e18).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 });
                if (btnBanner) {
                    btnBanner.disabled = false;
                    btnBanner.onclick = () => openFinderBountyClaimModal(unclaimedFinders[0].round, unclaimedFinders[0].vaultAddress);
                }
            } else {
                finderCard.classList.add('hidden');
            }
        }
        if (routineUnclaimedCount !== null) {
            updateLedgerUnclaimedBadge(routineUnclaimedCount + unclaimedFinders.length);
        }
        return unclaimedFinders.length;
    } catch (err) {
        console.warn("[FinderBounty] Error updating finder UI:", err);
        return 0;
    }
}

/**
 * Batch-verify pool vault receipts on-chain in 1 Multicall3.aggregate3 request (or 4-wide chunks on fallback).
 * Reconciles already-claimed receipts into VaultCache and attaches `_settlement` onto unclaimed entries.
 */
async function batchVerifyVaultReceiptsOnChain(receipts, userAddr, readProvider, options = {}) {
    if (!Array.isArray(receipts) || receipts.length === 0 || !userAddr || !ethers.isAddress(userAddr)) {
        return [];
    }
    const checkMerkleRoot = options.checkMerkleRoot !== false;
    const candidates = [];
    for (const r of receipts) {
        const roundNum = Number(r.round);
        const targetVault = (r.vaultAddress || getActiveVaultAddress()).toLowerCase();
        if (!Number.isInteger(roundNum) || roundNum < 0 || !ethers.isAddress(targetVault)) continue;
        try {
            if (BigInt(r.amountWei || r.amount || '0') <= 0n) continue;
        } catch (_) {
            continue;
        }
        candidates.push({ receipt: r, roundNum, targetVault });
    }
    if (candidates.length === 0) return [];

    const resolvedMap = new Map();
    const mcAddress = (typeof window !== 'undefined' && window.BASE_SEPOLIA_CONFIG && window.BASE_SEPOLIA_CONFIG.multicall3Address) || null;
    if (mcAddress && typeof window !== 'undefined' && window.MULTICALL3_ABI && readProvider) {
        try {
            const mc = new ethers.Contract(mcAddress, window.MULTICALL3_ABI, readProvider);
            if (mc && typeof mc.aggregate3 === 'function') {
                const vaultIface = new ethers.Interface(VAULT_PERMIT_ABI);
                const calls = [];
                for (const c of candidates) {
                    calls.push({
                        target: c.targetVault,
                        allowFailure: true,
                        callData: vaultIface.encodeFunctionData("hasClaimedRoutine", [c.roundNum, userAddr])
                    });
                    calls.push({
                        target: c.targetVault,
                        allowFailure: true,
                        callData: vaultIface.encodeFunctionData("settlements", [c.roundNum])
                    });
                }
                const rawResults = await withRpcTimeout(mc.aggregate3(calls), RPC_VIEW_TIMEOUT_MS, 'vault Multicall3');
                if (Array.isArray(rawResults) && rawResults.length === calls.length) {
                    for (let i = 0; i < candidates.length; i++) {
                        const claimRes = rawResults[i * 2];
                        const settleRes = rawResults[i * 2 + 1];
                        if (
                            claimRes && claimRes.success && claimRes.returnData && claimRes.returnData !== '0x' &&
                            settleRes && settleRes.success && settleRes.returnData && settleRes.returnData !== '0x'
                        ) {
                            const isClaimedOnChain = Boolean(vaultIface.decodeFunctionResult("hasClaimedRoutine", claimRes.returnData)[0]);
                            const settlement = vaultIface.decodeFunctionResult("settlements", settleRes.returnData);
                            resolvedMap.set(i, { isClaimedOnChain, settlement });
                        }
                    }
                }
            }
        } catch (mcErr) {
            console.warn('[VaultVerify] Multicall3 fallback to chunked RPC calls:', mcErr.message || mcErr);
            resolvedMap.clear();
        }
    }

    const missingIndices = [];
    for (let i = 0; i < candidates.length; i++) {
        if (!resolvedMap.has(i)) missingIndices.push(i);
    }

    if (missingIndices.length > 0 && readProvider) {
        const vaultContracts = new Map();
        const CHUNK_SIZE = 4;
        for (let offset = 0; offset < missingIndices.length; offset += CHUNK_SIZE) {
            const chunk = missingIndices.slice(offset, offset + CHUNK_SIZE);
            await Promise.all(chunk.map(async (idx) => {
                const { roundNum, targetVault } = candidates[idx];
                try {
                    let vault = vaultContracts.get(targetVault);
                    if (!vault) {
                        vault = new ethers.Contract(targetVault, VAULT_PERMIT_ABI, readProvider);
                        vaultContracts.set(targetVault, vault);
                    }
                    const [isClaimedOnChain, settlement] = await Promise.all([
                        withRpcTimeout(vault.hasClaimedRoutine(roundNum, userAddr), RPC_VIEW_TIMEOUT_MS, 'hasClaimedRoutine'),
                        withRpcTimeout(vault.settlements(roundNum), RPC_VIEW_TIMEOUT_MS, 'settlements')
                    ]);
                    resolvedMap.set(idx, { isClaimedOnChain: Boolean(isClaimedOnChain), settlement });
                } catch (errCheck) {
                    console.warn(`[VaultVerify] Skipping round #${roundNum} until on-chain state resolves:`, errCheck.message);
                }
            }));
        }
    }

    const verified = [];
    const claimedToMark = [];
    for (let i = 0; i < candidates.length; i++) {
        const res = resolvedMap.get(i);
        if (!res) continue;
        const { receipt, roundNum, targetVault } = candidates[i];
        const { isClaimedOnChain, settlement } = res;
        if (isClaimedOnChain) {
            claimedToMark.push({ roundNum, targetVault });
            continue;
        }
        if (!settlement || !settlement.settled || settlement.merkleRoot === ethers.ZeroHash) continue;
        if (checkMerkleRoot && receipt.merkleRoot && receipt.merkleRoot.toLowerCase() !== settlement.merkleRoot.toLowerCase()) {
            continue;
        }
        verified.push({
            ...receipt,
            round: roundNum,
            vaultAddress: ethers.getAddress(targetVault),
            _settlement: settlement
        });
    }

    if (claimedToMark.length > 0 && window.VaultCache) {
        await Promise.all(claimedToMark.map(c =>
            window.VaultCache.markClaimed(c.roundNum, userAddr, c.targetVault).catch(() => {})
        ));
    }

    verified.sort((a, b) => b.round - a.round);
    return verified;
}

let vaultClaimsUpdateSeq = 0;

async function updateVaultClaimsUI(options = {}) {
    const seq = ++vaultClaimsUpdateSeq;
    const vaultCard = document.getElementById('vaultClaimCard');
    if (!vaultCard) {
        const fc = await updateFinderBountyUI(0);
        if (seq === vaultClaimsUpdateSeq) updateLedgerUnclaimedBadge(fc);
        return;
    }

    if (!window.VaultCache || currentMode !== 'live' || !userAddress || !userAddress.startsWith('0x') || userAddress.length !== 42) {
        vaultCard.classList.add('hidden');
        const finderCard = document.getElementById('finderClaimCard');
        if (finderCard) finderCard.classList.add('hidden');
        updateLedgerUnclaimedBadge(0);
        return;
    }

    try {
        const normUser = userAddress.toLowerCase();
        let verifiedItems = null;
        if (
            !options.forceRefresh &&
            modalUnclaimedReceiptsCache &&
            modalUnclaimedReceiptsCache.address === normUser &&
            modalUnclaimedReceiptsCache.verifiedAt &&
            (Date.now() - modalUnclaimedReceiptsCache.verifiedAt < 8000)
        ) {
            verifiedItems = modalUnclaimedReceiptsCache.items;
        } else {
            const cachedReceipts = await window.VaultCache.getUnclaimedReceipts(userAddress);
            if (seq !== vaultClaimsUpdateSeq || normUser !== (userAddress || '').toLowerCase()) return;
            if (!cachedReceipts || cachedReceipts.length === 0) {
                vaultCard.classList.add('hidden');
                await updateFinderBountyUI(0);
                if (seq === vaultClaimsUpdateSeq && normUser === (userAddress || '').toLowerCase()) {
                    updateLedgerUnclaimedBadge(0);
                }
                return;
            }
            const readProvider = getReadOnlyRpcProvider();
            verifiedItems = await batchVerifyVaultReceiptsOnChain(cachedReceipts, userAddress, readProvider, { checkMerkleRoot: false });
        }

        if (seq !== vaultClaimsUpdateSeq || normUser !== (userAddress || '').toLowerCase()) {
            return;
        }

        const byVault = new Map();
        for (const item of verifiedItems) {
            const key = item.vaultAddress.toLowerCase();
            if (!byVault.has(key)) byVault.set(key, []);
            byVault.get(key).push({ ...item, vaultAddress: key });
        }

        let totalUnclaimedCount = 0;
        for (const list of byVault.values()) totalUnclaimedCount += list.length;
        await updateFinderBountyUI(totalUnclaimedCount);

        const activeVault = getActiveVaultAddress().toLowerCase();
        const stillUnclaimed = byVault.get(activeVault) || Array.from(byVault.values())[0] || [];

        if (stillUnclaimed.length > 0) {
            vaultCard.classList.remove('hidden');
            const lblRounds = document.getElementById('lblVaultClaimableRounds');
            const lblAmount = document.getElementById('lblVaultClaimableAmount');
            const btnClaim = document.getElementById('btnClaimVaultRounds');

            const roundNumbers = stillUnclaimed.map(r => `#${r.round}`).join(', ');
            let totalWei = 0n;
            for (const r of stillUnclaimed) {
                try { totalWei += BigInt(r.amountWei); } catch (_) {}
            }
            const totalXbux = (Number(totalWei) / 1e18).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 });

            if (lblRounds) lblRounds.textContent = roundNumbers;
            if (lblAmount) lblAmount.textContent = totalXbux;
            if (btnClaim) {
                btnClaim.disabled = false;
                const count = stillUnclaimed.length;
                btnClaim.innerHTML = count === 1
                    ? `<span>⚡ DIRECT CLAIM ROUND (${roundNumbers} · 1 Tx · On-Chain)</span>`
                    : `<span>⚡ DIRECT CLAIM ALL (${count} Rounds · 1 Tx · On-Chain)</span>`;
                btnClaim.onclick = (ev) => {
                    const btn = ev ? ev.currentTarget : btnClaim;
                    claimVaultReceipts(stillUnclaimed, btn);
                };
            }
        } else {
            vaultCard.classList.add('hidden');
        }
    } catch (err) {
        console.warn("[VaultCache] Error updating vault claims UI:", err);
    }
}

async function resolveSmartWalletCallsReceipt(smartProvider, bundleId, vaultRead, rounds, miner) {
    let realTxHash = null;
    let confirmed = false;
    const maxPolls = 8;
    for (let i = 0; i < maxPolls; i++) {
        try {
            const statusRes = await smartProvider.request({
                method: 'wallet_getCallsStatus',
                params: [bundleId]
            });
            const statusStr = String((statusRes && statusRes.status) || '').toUpperCase();
            const isConfirmed = statusStr === 'CONFIRMED' || statusRes.status === 200;
            const isFailed = statusStr === 'FAILED' || statusStr === 'REVERTED' || statusRes.status === 400 || statusRes.status === 500;
            if (isFailed) {
                throw new Error("Smart Wallet UserOperation reverted on-chain.");
            }
            const receipts = (statusRes && Array.isArray(statusRes.receipts)) ? statusRes.receipts : [];
            const firstTx = receipts.find(rc => rc && /^0x[0-9a-fA-F]{64}$/.test(rc.transactionHash || ''));
            if (firstTx) realTxHash = firstTx.transactionHash;
            if (isConfirmed) {
                confirmed = true;
                break;
            }
        } catch (pollErr) {
            if (pollErr && pollErr.message && pollErr.message.includes('reverted on-chain')) {
                throw pollErr;
            }
            // wallet_getCallsStatus unsupported or transient: check on-chain state directly
            try {
                if (rounds && rounds.length > 0 && await vaultRead.hasClaimedRoutine(rounds[0], miner)) {
                    confirmed = true;
                    break;
                }
            } catch (_) {}
        }
        await new Promise(res => setTimeout(res, 1500));
    }
    if (!confirmed && rounds && rounds.length > 0) {
        try {
            confirmed = await vaultRead.hasClaimedRoutine(rounds[0], miner);
        } catch (_) {}
    }
    return { confirmed, txHash: realTxHash };
}

function needsSmartWalletChainSwitch(smartProvider, chainHex) {
    if (!smartProvider || typeof smartProvider.request !== 'function') return false;
    if (smartProvider.chainId !== undefined && smartProvider.chainId !== null) {
        return Number(smartProvider.chainId) !== Number(chainHex);
    }
    return !isStandaloneCoinbaseSdk;
}

/** Dispatch an EIP-5792 Smart Wallet bundle with automatic Paymaster -> self-funded fallback. */
async function dispatchSmartWalletBundleWithFallback(vaultAddr, callData, readProvider) {
    const chainHex = '0x' + BASE_SEPOLIA_CHAIN_ID.toString(16);
    const paymasterUrl = window.BASE_SEPOLIA_CONFIG && window.BASE_SEPOLIA_CONFIG.paymasterRpcUrl;

    const dispatchSendCalls = (usePaymaster) => {
        const payload = {
            version: '1.0',
            chainId: chainHex,
            from: userAddress,
            calls: [{ to: vaultAddr, value: '0x0', data: callData }]
        };
        if (usePaymaster && paymasterUrl) {
            payload.capabilities = { paymasterService: { url: paymasterUrl } };
        }
        return coinbaseSmartProvider.request({
            method: 'wallet_sendCalls',
            params: [payload]
        });
    };

    let sendResult = null;
    try {
        if (needsSmartWalletChainSwitch(coinbaseSmartProvider, chainHex)) {
            try {
                await coinbaseSmartProvider.request({
                    method: 'wallet_switchEthereumChain',
                    params: [{ chainId: chainHex }]
                });
            } catch (_) {}
        }
        sendResult = await dispatchSendCalls(Boolean(paymasterUrl));
    } catch (sponsorErr) {
        let errKind = classifySmartWalletCallError(sponsorErr);
        if (errKind === 'chain_unsupported' && isStandaloneCoinbaseSdk) {
            try {
                await coinbaseSmartProvider.request({
                    method: 'wallet_switchEthereumChain',
                    params: [{ chainId: chainHex }]
                });
                sendResult = await dispatchSendCalls(Boolean(paymasterUrl));
                errKind = null;
            } catch (retryErr) {
                sponsorErr = retryErr;
                errKind = classifySmartWalletCallError(retryErr);
            }
        }
        if (errKind === 'rejected') {
            throw new Error("Smart Wallet authorization cancelled by user.");
        }
        if (errKind === 'chain_unsupported') {
            throw new Error("Base Smart Wallet (keys.coinbase.com) rejected Base Sepolia (84532) execution (#363). To claim on Base Sepolia, connect via Coinbase Wallet Extension/App with Show Testnets ON or MetaMask.");
        }
        if (errKind !== null) {
            const smartBal = await readProvider.getBalance(userAddress);
            if (smartBal < ethers.parseEther("0.00005")) {
                logTerminal(`⚠️ [PAYMASTER FALLBACK] Paymaster unavailable/empty and Smart Wallet holds ${ethers.formatEther(smartBal)} ETH.`);
                showGasExhaustionModal(
                    "Free Paymaster gas sponsorship is currently unavailable or exhausted, and your Smart Wallet holds 0 ETH on Base Sepolia. Fund your Smart Wallet address with a small amount of Base ETH (<$0.001) to self-fund the transaction.",
                    { title: 'Paymaster Unavailable & 0 ETH in Wallet', subtitle: 'Self-Funded Fallback Requires Base L2 ETH', icon: '⛽' }
                );
                throw sponsorErr;
            }
            logTerminal(`💳 [PAYMASTER FALLBACK] Paymaster unavailable — retrying self-funded Smart Wallet transaction...`);
            sendResult = await dispatchSendCalls(false);
        }
    }

    return typeof sendResult === 'string' ? sendResult : ((sendResult && (sendResult.id || sendResult[0])) || null);
}

async function sendSmartWalletVaultCall(vaultAddr, callData, verifyConfirmedFn) {
    const readProvider = getReadOnlyRpcProvider();
    const bundleId = await dispatchSmartWalletBundleWithFallback(vaultAddr, callData, readProvider);
    let txHash = null;
    let confirmed = false;
    if (bundleId) {
        for (let i = 0; i < 8; i++) {
            try {
                const statusRes = await coinbaseSmartProvider.request({
                    method: 'wallet_getCallsStatus',
                    params: [bundleId]
                });
                const statusStr = String((statusRes && statusRes.status) || '').toUpperCase();
                if (statusStr === 'FAILED' || statusStr === 'REVERTED' || statusRes.status === 400 || statusRes.status === 500) {
                    throw new Error("Smart Wallet UserOperation reverted on-chain.");
                }
                const receipts = (statusRes && Array.isArray(statusRes.receipts)) ? statusRes.receipts : [];
                const firstTx = receipts.find(rc => rc && /^0x[0-9a-fA-F]{64}$/.test(rc.transactionHash || ''));
                if (firstTx) txHash = firstTx.transactionHash;
                if (statusStr === 'CONFIRMED' || statusRes.status === 200) {
                    confirmed = true;
                    break;
                }
            } catch (pollErr) {
                if (pollErr && pollErr.message && pollErr.message.includes('reverted on-chain')) {
                    throw pollErr;
                }
                if (typeof verifyConfirmedFn === 'function' && await verifyConfirmedFn().catch(() => false)) {
                    confirmed = true;
                    break;
                }
            }
            await new Promise(r => setTimeout(r, 1500));
        }
    }
    return { confirmed, txHash, hash: txHash || bundleId || 'confirmed' };
}

async function dispatchFinderDirectClaim(vaultAddr, round) {
    const readProvider = getReadOnlyRpcProvider();
    const vaultRead = new ethers.Contract(vaultAddr, VAULT_PERMIT_ABI, readProvider);
    const settlement = await vaultRead.settlements(round);
    const finderState = await resolveUserFinderBountyOnChain(vaultRead, round, userAddress);
    if (!finderState.settled) {
        throw new Error(`Round #${round} is not yet settled on-chain`);
    }
    if (!finderState.isFinder) {
        throw new Error(`Wallet ${userAddress} is not a Motherlode finder for Round #${round}`);
    }
    if (finderState.amountWei === 0n) {
        throw new Error(`Round #${round} has 0 Finder Bounty on-chain`);
    }
    if (finderState.claimed) {
        saveFinderBountyCandidate(userAddress, round, vaultAddr, {
            claimed: true,
            amountWei: finderState.amountWei.toString()
        });
        throw new Error(`Round #${round} Finder Bounty is already claimed on-chain`);
    }

    if (activeWalletType === 'smart_wallet' && coinbaseSmartProvider) {
        const iface = new ethers.Interface(VAULT_PERMIT_ABI);
        const callData = iface.encodeFunctionData("claimFinderBounty", [round]);
        const resolved = await sendSmartWalletVaultCall(vaultAddr, callData, async () => {
            const check = await resolveUserFinderBountyOnChain(vaultRead, round, userAddress);
            return Boolean(check && check.claimed);
        });
        if (resolved.confirmed) {
            saveFinderBountyCandidate(userAddress, round, vaultAddr, {
                claimed: true,
                txHash: resolved.txHash || null,
                amountWei: finderState.amountWei.toString()
            });
        }
        return { hash: resolved.hash, round, confirmed: resolved.confirmed, amountWei: finderState.amountWei.toString() };
    }

    const rec = await window.VaultCache.executeDirectFinderClaim(signer, vaultAddr, round, readProvider);
    saveFinderBountyCandidate(userAddress, round, vaultAddr, {
        claimed: true,
        txHash: rec.hash || null,
        amountWei: rec.amountWei || finderState.amountWei.toString()
    });
    return { hash: rec.hash, round, confirmed: true, amountWei: rec.amountWei || finderState.amountWei.toString() };
}

async function dispatchVaultDirectClaim(vaultAddr, settledReceipts, options = {}) {
    if (!settledReceipts || settledReceipts.length === 0) {
        throw new Error("No settled, unclaimed vault rounds ready yet.");
    }
    const readProvider = getReadOnlyRpcProvider();
    const vaultRead = new ethers.Contract(vaultAddr, VAULT_PERMIT_ABI, readProvider);

    // Final on-chain filter (parallelized; skipped when modal just verified for Smart Wallet so iOS user-gesture stays active)
    let verifiedReceipts;
    if (options.skipPreVerify) {
        verifiedReceipts = settledReceipts.filter(r =>
            (!r.vaultAddress || r.vaultAddress.toLowerCase() === vaultAddr.toLowerCase()) &&
            Array.isArray(r.merkleProof) &&
            r.amountWei
        );
    } else {
        const checks = await Promise.all(settledReceipts.map(async (r) => {
            if (r.vaultAddress && r.vaultAddress.toLowerCase() !== vaultAddr.toLowerCase()) return null;
            if (r._settlement && r._settlement.settled && Array.isArray(r.merkleProof) && r.amountWei) {
                return r;
            }
            const [isClaimedOnChain, settlement] = await Promise.all([
                withRpcTimeout(vaultRead.hasClaimedRoutine(r.round, userAddress), RPC_VIEW_TIMEOUT_MS, 'hasClaimedRoutine'),
                withRpcTimeout(vaultRead.settlements(r.round), RPC_VIEW_TIMEOUT_MS, 'settlements')
            ]);
            if (isClaimedOnChain) {
                if (window.VaultCache) {
                    await window.VaultCache.markClaimed(r.round, userAddress, vaultAddr, null, {
                        amountWei: r.amountWei,
                        merkleProof: r.merkleProof,
                        claimType: 'direct'
                    });
                }
                return null;
            }
            if (!settlement || !settlement.settled) return null;
            return r;
        }));
        verifiedReceipts = checks.filter(Boolean);
    }

    if (verifiedReceipts.length === 0) {
        await updateVaultClaimsUI();
        throw new Error("No settled, unclaimed rounds found on-chain for this vault yet.");
    }

    if (activeWalletType === 'smart_wallet' && coinbaseSmartProvider) {
        const claimAbi = (window.VaultCache && window.VaultCache.VAULT_CLAIM_ABI) || [
            "function claimShare(uint256 r, uint256 amount, bytes32[] calldata proof) external",
            "function claimShareBatch(uint256[] calldata rounds, uint256[] calldata amounts, bytes32[][] calldata proofs) external"
        ];
        const iface = new ethers.Interface(claimAbi);
        const callData = verifiedReceipts.length === 1
            ? iface.encodeFunctionData("claimShare", [verifiedReceipts[0].round, verifiedReceipts[0].amountWei, verifiedReceipts[0].merkleProof])
            : iface.encodeFunctionData("claimShareBatch", [
                verifiedReceipts.map(r => r.round),
                verifiedReceipts.map(r => r.amountWei),
                verifiedReceipts.map(r => r.merkleProof)
            ]);
        const bundleId = await dispatchSmartWalletBundleWithFallback(vaultAddr, callData, readProvider);
        const roundIds = verifiedReceipts.map(r => r.round);
        const resolved = bundleId
            ? await resolveSmartWalletCallsReceipt(coinbaseSmartProvider, bundleId, vaultRead, roundIds, userAddress)
            : { confirmed: false, txHash: null };
        const finalHash = resolved.txHash || bundleId || 'confirmed';
        if (resolved.confirmed && window.VaultCache) {
            await Promise.all(verifiedReceipts.map(r =>
                window.VaultCache.markClaimed(r.round, userAddress, vaultAddr, resolved.txHash || null, {
                    amountWei: r.amountWei,
                    merkleProof: r.merkleProof,
                    claimType: 'direct'
                })
            ));
        }
        return { hash: finalHash, rounds: roundIds, confirmed: resolved.confirmed };
    }

    const rec = await window.VaultCache.executeDirectClaimBatch(signer, vaultAddr, verifiedReceipts, readProvider);
    return { hash: rec.hash, rounds: verifiedReceipts.map(r => r.round), confirmed: true };
}

async function claimVaultReceipts(receipts, triggerBtn = null) {
    if (!receipts || receipts.length === 0) return;
    const targetBtn = triggerBtn || document.getElementById('btnClaimVaultRounds');
    let origHtml = null;
    let origDisabled = false;
    if (targetBtn) {
        origHtml = targetBtn.innerHTML;
        origDisabled = targetBtn.disabled;
        targetBtn.disabled = true;
        targetBtn.classList.add('opacity-75', 'cursor-wait');
        targetBtn.innerHTML = `<span class="animate-spin inline-block mr-1">⌛</span>Processing Direct Claim...`;
    }

    if (!signer || !userAddress) {
        if (activeWalletType === 'smart_wallet') {
            await connectCoinbaseSmartWallet();
        } else if (window.ethereum) {
            await connectWallet();
        } else {
            openWalletModal();
        }
        if (!signer) {
            if (targetBtn) {
                targetBtn.disabled = origDisabled;
                targetBtn.classList.remove('opacity-75', 'cursor-wait');
                if (origHtml) targetBtn.innerHTML = origHtml;
            }
            return;
        }
    }

    try {
        const vaultAddr = receipts[0].vaultAddress || getActiveVaultAddress();
        const roundsLabel = receipts.map(r => r.round).join(', ');
        logTerminal(`⏳ [VAULT CLAIM] Initiating direct on-chain claim for settled round(s): ${roundsLabel}...`);
        const res = await dispatchVaultDirectClaim(vaultAddr, receipts);
        const claimedLabel = (res.rounds || []).join(', ') || roundsLabel;
        logTerminal(`🎉 [VAULT CLAIM CONFIRMED] Direct claim successful! Tx/Batch: ${res.hash}`);
        playChime(true);
        alert(`🎉 Successfully claimed rewards for Round(s) ${claimedLabel} directly from vault!\nTx/Batch: ${res.hash}`);
        await updateVaultClaimsUI();
        refreshAccountLedger(true);
        await syncOnChainState();
    } catch (err) {
        console.error("Vault claim error:", err);
        logTerminal(`❌ [VAULT CLAIM FAILED] ${err.reason || err.message}`);
        alert(`Vault Claim Failed: ${err.reason || err.message}`);
    } finally {
        if (targetBtn) {
            targetBtn.disabled = origDisabled;
            targetBtn.classList.remove('opacity-75', 'cursor-wait');
            if (origHtml) targetBtn.innerHTML = origHtml;
        }
    }
}

// ==========================================
// OPTIMISTIC SOLO CLAIM REGISTRY & MUTEX LOCK
// ==========================================
const pendingSoloClaims = new Map(); // round (number) -> { startTime: number, triggerBtn: HTMLElement | null }
let isClaimingRoundsMutex = false;
let claimingRoundsMutexTimestamp = 0;

function isSoloRoundClaimPending(round) {
    const entry = pendingSoloClaims.get(Number(round));
    if (!entry) return false;
    // 60-second TTL failsafe: auto-release if transaction was abandoned or dropped
    if (Date.now() - entry.startTime > 60000) {
        pendingSoloClaims.delete(Number(round));
        return false;
    }
    return true;
}

function isClaimMutexLocked() {
    if (!isClaimingRoundsMutex && !claimingRoundsMutexTimestamp) return false;
    if (claimingRoundsMutexTimestamp > 0 && Date.now() - claimingRoundsMutexTimestamp > 60000) {
        console.warn('[CLAIM MUTEX] 60s claim mutex TTL expired; force-releasing mutex lock.');
        unlockClaimMutex();
        return false;
    }
    return Boolean(isClaimingRoundsMutex);
}

function lockClaimMutex() {
    isClaimingRoundsMutex = true;
    claimingRoundsMutexTimestamp = Date.now();
}

function unlockClaimMutex() {
    isClaimingRoundsMutex = false;
    claimingRoundsMutexTimestamp = 0;
    pendingSoloClaims.clear();
    restoreAllClaimButtons();
}

function restoreAllClaimButtons() {
    const allMintBtns = [
        document.getElementById('btnRoasteryClaimRounds'),
        document.getElementById('btnClaimRounds'),
        document.getElementById('btnLedgerClaimRounds')
    ].filter(Boolean);
    allMintBtns.forEach(b => {
        b.disabled = false;
        b.classList.remove('opacity-75', 'cursor-wait');
        if (b.dataset && b.dataset.origHtml) {
            b.innerHTML = b.dataset.origHtml;
            delete b.dataset.origHtml;
        } else if (b.innerHTML && b.innerHTML.includes('Processing...')) {
            b.innerHTML = '<span>⚡ MINT REWARDS TO WALLET</span>';
        }
    });
}

// Expose unlockClaimMutex globally for one-click manual UI recovery ("Stuck? Reset")
if (typeof window !== 'undefined') {
    window.unlockClaimMutex = unlockClaimMutex;
}

async function claimRounds(rounds, triggerBtn = null) {
    if (!rounds || rounds.length === 0) return;
    if (isClaimMutexLocked()) {
        logTerminal(`⚠️ [CLAIM IN-FLIGHT] A reward claim transaction is already processing. Please wait...`);
        return;
    }

    // Preserve caller's button state for guaranteed restoration on success, failure, or cancellation
    let origBtnHtml = null;
    let origBtnDisabled = false;
    if (triggerBtn) {
        origBtnHtml = triggerBtn.innerHTML;
        origBtnDisabled = triggerBtn.disabled;
        triggerBtn.disabled = true;
        triggerBtn.classList.add('opacity-75', 'cursor-wait');
        triggerBtn.innerHTML = `<span class="animate-spin inline-block mr-1">⌛</span>Processing...`;
    }
    const restoreTriggerBtn = () => {
        if (triggerBtn) {
            triggerBtn.disabled = origBtnDisabled;
            triggerBtn.classList.remove('opacity-75', 'cursor-wait');
            if (origBtnHtml !== null) triggerBtn.innerHTML = origBtnHtml;
        }
    };

    let cleanRounds = [];
    let succeeded = false;
    const allMintBtns = [
        document.getElementById('btnRoasteryClaimRounds'),
        document.getElementById('btnClaimRounds'),
        document.getElementById('btnLedgerClaimRounds')
    ].filter(Boolean);

    try {
        if (!signer || !userAddress) {
            if (activeWalletType === 'smart_wallet') {
                await connectCoinbaseSmartWallet();
            } else if (window.ethereum) {
                await connectWallet();
            } else {
                openWalletModal();
            }
            if (!signer) return;
        }

        // 1. Sanitize, deduplicate, and sort strictly ascending (satisfies SpaceBucksToken.sol:325 require(rounds[i] > rounds[i - 1]))
        cleanRounds = Array.from(new Set(rounds.map(Number).filter(r => Number.isInteger(r) && r >= 0))).sort((a, b) => a - b);
        if (cleanRounds.length === 0) return;

        // Filter out rounds that are already pending in-flight
        cleanRounds = cleanRounds.filter(r => !isSoloRoundClaimPending(r));
        if (cleanRounds.length === 0) {
            logTerminal(`ℹ️ [CLAIM] Selected round(s) are already processing.`);
            return;
        }

        // Filter out rounds that are still in transit buffer (first 30s after round close)
        const readOnly = getLiveReadOnlyContract();
        if (readOnly) {
            try {
                const genesis = Number(await readOnly.genesis().catch(() => 0n));
                const roundDuration = Number((window.BASE_SEPOLIA_CONFIG && window.BASE_SEPOLIA_CONFIG.roundDuration) || 28800);
                const grace = Number((window.BASE_SEPOLIA_CONFIG && (window.BASE_SEPOLIA_CONFIG.gracePeriod || window.BASE_SEPOLIA_CONFIG.submissionGracePeriod)) || 120);
                const nowSec = Math.floor(Date.now() / 1000);
                if (genesis > 0) {
                    const inGrace = cleanRounds.filter(r => nowSec < genesis + ((r + 1) * roundDuration) + grace);
                    if (inGrace.length > 0) {
                        cleanRounds = cleanRounds.filter(r => nowSec >= genesis + ((r + 1) * roundDuration) + grace);
                        logTerminal(`⏳ [TRANSIT GRACE] Round(s) ${inGrace.join(', ')} are in the 30s transit buffer on Base L2. Waiting for final settlement...`);
                        if (cleanRounds.length === 0) {
                            alert(`⏳ Notice: Round(s) ${inGrace.join(', ')} are in the 30-second transit grace period on Base L2.\nPlease wait ~30 seconds for final settlement before claiming.`);
                            return;
                        }
                    }
                }
            } catch (_) {}
        }

        // 2. Pre-flight verification for multi-round batches & single round clicks to eliminate reverts (SpaceBucksToken.sol:506)
        const soloVaultAddrForClaim = (typeof soloVaultState !== 'undefined' && soloVaultState && soloVaultState.deployedAddress) ? soloVaultState.deployedAddress : null;
        let vaultClaimRounds = [];
        let eoaClaimRounds = [];
        if (cleanRounds.length >= 1 && readOnly && userAddress) {
            try {
                const verifiedRounds = [];
                const resolvedKey = getAccountStorageKey('resolved_rounds');
                let resolvedList = [];
                try { resolvedList = JSON.parse(localStorage.getItem(resolvedKey) || '[]'); } catch (_) {}
                const resolvedSet = new Set(resolvedList);

                await withRpcTimeout(
                    Promise.all(cleanRounds.map(async (r) => {
                        try {
                            const queries = [
                                readOnly.claimed(r, userAddress),
                                readOnly.weightOf(r, userAddress)
                            ];
                            if (soloVaultAddrForClaim) {
                                queries.push(readOnly.claimed(r, soloVaultAddrForClaim), readOnly.weightOf(r, soloVaultAddrForClaim));
                            }
                            const res = await Promise.all(queries);
                            const eoaUnclaimed = (!res[0] && res[1] > 0n);
                            const vaultUnclaimed = soloVaultAddrForClaim && (!res[2] && res[3] > 0n);
                            if (vaultUnclaimed) vaultClaimRounds.push(r);
                            if (eoaUnclaimed) eoaClaimRounds.push(r);
                            if (eoaUnclaimed || vaultUnclaimed) {
                                verifiedRounds.push(r);
                            } else {
                                resolvedSet.add(r);
                            }
                        } catch (_) {
                            verifiedRounds.push(r); // Retain on query error to allow execution
                            eoaClaimRounds.push(r);
                        }
                    })),
                    8000,
                    'claim preflight verification'
                ).catch(() => {});

                try {
                    localStorage.setItem(resolvedKey, JSON.stringify(Array.from(resolvedSet).slice(-500)));
                } catch (_) {}

                cleanRounds = Array.from(new Set(verifiedRounds)).sort((a, b) => a - b);
                vaultClaimRounds = Array.from(new Set(vaultClaimRounds)).sort((a, b) => a - b);
                eoaClaimRounds = Array.from(new Set(eoaClaimRounds)).sort((a, b) => a - b);
                if (cleanRounds.length === 0) {
                    logTerminal(`ℹ️ [CLAIM] Selected round(s) have already been claimed on-chain or have no submitted work.`);
                    alert(`ℹ️ Notice: Selected round(s) have already been claimed on Base Sepolia.`);
                    await updateClaimableRoundsUI();
                    refreshAccountLedger(false);
                    return;
                }
            } catch (filterErr) {
                console.warn("[CLAIM BATCH] Pre-flight verification notice:", filterErr);
            }
        } else {
            eoaClaimRounds = [...cleanRounds];
        }

        // 3. 0ms Tactile Feedback & Atomic Mutex Engagement
        lockClaimMutex();
        const now = Date.now();
        cleanRounds.forEach(r => pendingSoloClaims.set(r, { startTime: now, triggerBtn: triggerBtn || null }));

        // Also disable and update global "MINT REWARDS TO WALLET" buttons while claim is processing
        allMintBtns.forEach(b => {
            b.disabled = true;
            b.classList.add('opacity-75', 'cursor-wait');
            if (!b.dataset.origHtml) b.dataset.origHtml = b.innerHTML;
            b.innerHTML = `<span class="animate-spin inline-block mr-1">⌛</span>Processing...`;
        });

        // Update trigger button visually without locking ledger with a blocking pre-claim getLogs scan
        if (triggerBtn) {
            triggerBtn.disabled = true;
            triggerBtn.classList.add('opacity-75', 'cursor-wait');
            triggerBtn.innerHTML = `<span class="animate-spin inline-block mr-1">⌛</span>Processing...`;
        }

        const tokenAddr = (window.BASE_SEPOLIA_CONFIG && window.BASE_SEPOLIA_CONFIG.tokenAddress) || TESTNET_CONTRACT_ADDRESS;
        const tokenWithSigner = new ethers.Contract(tokenAddr, window.SPACE_BUCKS_ABI || SPACE_BUCKS_ABI, signer);
        const paymasterUrl = window.BASE_SEPOLIA_CONFIG && window.BASE_SEPOLIA_CONFIG.paymasterRpcUrl;
        logTerminal(`⏳ [CLAIM] Initiating reward claim for round(s): ${cleanRounds.join(', ')}...`);

        const batch = (eoaClaimRounds.length > 0 ? eoaClaimRounds : cleanRounds).slice(0, 100);
        const vaultBatch = vaultClaimRounds.slice(0, 100);
        let txHash = null;
        let receipt = null;

        // 3a. Claim SoloMinerVault rounds via vault.claimAndForward(rounds)
        if (vaultBatch.length > 0 && soloVaultAddrForClaim) {
            const vaultAbi = (typeof window !== 'undefined' && window.SOLO_VAULT_ABI) || SOLO_VAULT_ABI;
            logTerminal(`🛡️ [SOLO VAULT CLAIM] Forwarding rewards for round(s) ${vaultBatch.join(', ')} from vault ${soloVaultAddrForClaim.slice(0, 6)}...${soloVaultAddrForClaim.slice(-4)}...`);
            let vaultTxHash = null;
            let vaultReceipt = null;
            if (activeWalletType === 'smart_wallet' && coinbaseSmartProvider) {
                const vIface = new ethers.Interface(vaultAbi);
                const vData = vIface.encodeFunctionData("claimAndForward", [vaultBatch]);
                const chainHex = '0x' + BASE_SEPOLIA_CHAIN_ID.toString(16);
                const paramsObj = {
                    version: '1.0',
                    chainId: chainHex,
                    from: userAddress,
                    calls: [{ to: soloVaultAddrForClaim, value: '0x0', data: vData }]
                };
                if (paymasterUrl) {
                    paramsObj.capabilities = { paymasterService: { url: paymasterUrl } };
                }
                const sendRes = await coinbaseSmartProvider.request({
                    method: 'wallet_sendCalls',
                    params: [paramsObj]
                }).catch(async (pmErr) => {
                    if (classifySmartWalletCallError(pmErr) === 'rejected') throw pmErr;
                    if (!paymasterUrl) throw pmErr;
                    delete paramsObj.capabilities;
                    return coinbaseSmartProvider.request({ method: 'wallet_sendCalls', params: [paramsObj] });
                });
                vaultTxHash = typeof sendRes === 'string' ? sendRes : (sendRes.id || sendRes[0] || 'sponsored');
            } else {
                const sw = getOrCreateSessionWallet();
                const sessionBal = await fetchSafeBalanceWithMultiRpc(sw.address);
                const isTankAuthorized = Boolean(
                    soloVaultState &&
                    soloVaultState.submitter &&
                    sw && sw.address &&
                    soloVaultState.submitter.toLowerCase() === sw.address.toLowerCase()
                );
                if (isTankAuthorized && sessionBal >= ethers.parseEther("0.000015")) {
                    const vaultClaimRes = await withGasTankLock('vaultClaimAndForward', async () => {
                        const curSw = getOrCreateSessionWallet();
                        const vaultWithSession = new ethers.Contract(soloVaultAddrForClaim, vaultAbi, curSw);
                        const dynGasLimit = BigInt(Math.min(3000000, 400000 + Math.max(0, vaultBatch.length - 1) * 120000));
                        const nextNonce = await curSw.provider.getTransactionCount(curSw.address, "pending");
                        const vTx = await vaultWithSession.claimAndForward(vaultBatch, { nonce: nextNonce, gasLimit: dynGasLimit });
                        logTerminal(`⏳ [TX BROADCAST] Vault Claim Hash: ${vTx.hash}`);
                        logTerminal(`🔗 View on Basescan: ${getActiveExplorerUrl()}/tx/${vTx.hash}`);
                        const vRec = await waitForReceiptSafe(vTx.hash, 45000);
                        return { hash: vTx.hash, receipt: vRec };
                    });
                    vaultTxHash = vaultClaimRes.hash;
                    vaultReceipt = vaultClaimRes.receipt;
                } else {
                    const vaultWithSigner = new ethers.Contract(soloVaultAddrForClaim, vaultAbi, signer);
                    const vTx = await vaultWithSigner.claimAndForward(vaultBatch);
                    vaultTxHash = vTx.hash;
                    if (vaultTxHash) {
                        logTerminal(`⏳ [TX BROADCAST] Vault Claim Hash: ${vaultTxHash}`);
                        logTerminal(`🔗 View on Basescan: ${getActiveExplorerUrl()}/tx/${vaultTxHash}`);
                        vaultReceipt = await waitForReceiptSafe(vaultTxHash, 45000);
                    }
                }
            }
            if (!vaultReceipt && vaultTxHash && readOnly) {
                const confirmedVault = await withRpcTimeout(readOnly.claimed(vaultBatch[0], soloVaultAddrForClaim), 5000, 'verifyVaultClaimed').catch(() => false);
                if (!confirmedVault && eoaClaimRounds.length === 0 && activeWalletType !== 'smart_wallet') {
                    throw new Error("SoloMinerVault claim confirmation timed out after 45s. Please retry.");
                }
            }
            if (vaultReceipt && vaultReceipt.status === 0) {
                throw new Error("SoloMinerVault claimAndForward reverted on-chain");
            }
            txHash = vaultTxHash;
            receipt = vaultReceipt;
        }

        // 3b. Legacy EOA rounds (direct SpaceBuxToken claim / claimBatch)
        if (eoaClaimRounds.length === 0 && txHash) {
            // Skip legacy EOA block — all rounds were claimed from SoloMinerVault above
        } else {
        // Try sponsored route via EIP-5792 if Smart Wallet + Paymaster active
        if (activeWalletType === 'smart_wallet' && coinbaseSmartProvider && paymasterUrl) {
            logTerminal(`⚡ [SPONSOR] Routing claim via Coinbase Paymaster (Zero Gas)...`);
            try {
                const iface = new ethers.Interface(window.SPACE_BUCKS_ABI || SPACE_BUCKS_ABI);
                let callData;
                if (batch.length === 1) {
                    callData = iface.encodeFunctionData("claim(uint256,address)", [batch[0], userAddress]);
                } else {
                    callData = iface.encodeFunctionData("claimBatch(uint256[],address)", [batch, userAddress]);
                }

                const chainHex = '0x' + BASE_SEPOLIA_CHAIN_ID.toString(16);
                const sendCallsResult = await coinbaseSmartProvider.request({
                    method: 'wallet_sendCalls',
                    params: [{
                        version: '1.0',
                        chainId: chainHex,
                        from: userAddress,
                        calls: [{
                            to: tokenAddr,
                            value: '0x0',
                            data: callData
                        }],
                        capabilities: {
                            paymasterService: {
                                url: paymasterUrl
                            }
                        }
                    }]
                });
                txHash = typeof sendCallsResult === 'string' ? sendCallsResult : (sendCallsResult.id || sendCallsResult[0] || 'sponsored');
                logTerminal(`⚡ [SPONSOR SUCCESS] Claim batch broadcast: ${txHash}`);
            } catch (sponsorErr) {
                const errKind = classifySmartWalletCallError(sponsorErr);
                if (errKind === 'rejected') {
                    logTerminal(`ℹ️ [CLAIM CANCELLED] Smart Wallet authorization cancelled by user.`);
                    return;
                }
                if (errKind === 'chain_unsupported') {
                    logTerminal(`⚠️ [SMART WALLET TESTNET GATE] keys.coinbase.com rejected Base Sepolia (84532) execution. Checking Tier 2 Gas Tank...`);
                } else {
                    logTerminal(`⚠️ [PAYMASTER FALLBACK] Sponsored claim failed (${sponsorErr.message}). Falling back to direct...`);
                }
            }
        }

        // Direct Execution fallback (EOA Gas Tank only when recipient.code.length == 0 per SpaceBucksToken.sol)
        if (!txHash) {
            let tx;
            const sw = getOrCreateSessionWallet();
            const sessionBal = await fetchSafeBalanceWithMultiRpc(sw.address);
            const isDeployedContract = await isNonDelegatedContract(userAddress);
            const MIN_GAS_TANK_THRESHOLD = ethers.parseEther("0.000015"); // Aligned with Tier 2 standard (prevents L1 DA mempool exhaustion)

            if (sessionBal >= MIN_GAS_TANK_THRESHOLD && !isDeployedContract) {
                logTerminal(`⛽ [GAS TANK] Executing claim via Gas Tank (Zero ${getActiveWalletDisplayName()} popups)...`);
                const tokenWithSession = new ethers.Contract(tokenAddr, window.SPACE_BUCKS_ABI || SPACE_BUCKS_ABI, sw);
                
                // Dynamic gas limit scaling: 350,000 floor for 1 round, +120,000 per additional round up to 3.0M
                let dynGasLimit;
                try {
                    const estGas = await withRpcTimeout(
                        batch.length === 1
                            ? tokenWithSession["claim(uint256,address)"].estimateGas(batch[0], userAddress)
                            : tokenWithSession.claimBatch.estimateGas(batch, userAddress),
                        6000,
                        'estimateGas'
                    ).catch(() => 0n);
                    if (estGas && estGas > 0n) {
                        const buffered = (estGas * 135n) / 100n;
                        const minFloor = batch.length === 1 ? 350000n : BigInt(350000 + (batch.length - 1) * 120000);
                        dynGasLimit = buffered > minFloor ? (buffered > 3000000n ? 3000000n : buffered) : minFloor;
                    } else {
                        dynGasLimit = BigInt(Math.min(3000000, 350000 + (batch.length - 1) * 120000));
                    }
                } catch (_) {
                    dynGasLimit = BigInt(Math.min(3000000, 350000 + (batch.length - 1) * 120000));
                }
                
                const maxTankAttempts = Math.min(3, (Array.isArray(BASE_SEPOLIA_RPC_POOL) ? BASE_SEPOLIA_RPC_POOL.length : 1));
                for (let attempt = 0; attempt < maxTankAttempts && !txHash; attempt++) {
                    try {
                        const claimTxRes = await withGasTankLock('eoaClaim', async () => {
                            const curSw = getOrCreateSessionWallet();
                            const curTokenWithSession = new ethers.Contract(tokenAddr, window.SPACE_BUCKS_ABI || SPACE_BUCKS_ABI, curSw);
                            const nextNonce = await curSw.provider.getTransactionCount(curSw.address, "pending");
                            logTerminal(`⛽ [GAS TANK] Broadcasting claim via Gas Tank (${curSw.address.slice(0, 6)}...${curSw.address.slice(-4)})${attempt > 0 ? ` (retry #${attempt + 1})` : ''}...`);
                            const sentTx = batch.length === 1
                                ? await withRpcTimeout(
                                    curTokenWithSession["claim(uint256,address)"](batch[0], userAddress, { nonce: nextNonce, gasLimit: dynGasLimit }),
                                    15000,
                                    'claim tx'
                                )
                                : await withRpcTimeout(
                                    curTokenWithSession.claimBatch(batch, userAddress, { nonce: nextNonce, gasLimit: dynGasLimit }),
                                    15000,
                                    'claimBatch tx'
                                );
                            const rec = await waitForReceiptSafe(sentTx.hash, 45000);
                            return { tx: sentTx, receipt: rec };
                        });
                        tx = claimTxRes.tx;
                        txHash = tx.hash;
                        receipt = claimTxRes.receipt;
                    } catch (broadcastErr) {
                        console.warn(`[CLAIM BROADCAST] Attempt ${attempt + 1} failed:`, broadcastErr);
                        if (attempt < maxTankAttempts - 1) {
                            rotateReadOnlyRpcProvider('Claim broadcast retry');
                        } else {
                            throw broadcastErr;
                        }
                    }
                }
            } else if (activeWalletType === 'smart_wallet') {
                if (isDeployedContract && sessionBal >= MIN_GAS_TANK_THRESHOLD) {
                    logTerminal(`ℹ️ [GAS TANK SKIPPED] Deployed Smart Wallet (${userAddress.slice(0, 6)}...) enforces msg.sender == recipient; Gas Tank EOA cannot claim on its behalf.`);
                }
                logTerminal(`ℹ️ [CLAIM PAUSED] Smart Wallet could not execute Base Sepolia claim. Use Coinbase Wallet Extension/App (Show Testnets) or MetaMask.`);
                showGasExhaustionModal(isDeployedContract
                    ? "Your Smart Wallet is already deployed on-chain, so the Gas Tank EOA cannot claim for it (SpaceBux enforces msg.sender == recipient), and Paymaster/Smart Wallet Base Sepolia execution failed."
                    : "Smart Wallet Base Sepolia claim was unavailable and your Session Gas Tank is empty.");
                return;
            } else {
                let userBal = 0n;
                try {
                    const readProvider = getReadOnlyRpcProvider();
                    userBal = await readProvider.getBalance(userAddress);
                } catch (_) {}

                if (userBal < ethers.parseEther("0.00005")) {
                    logTerminal(`🛑 [GAS EXHAUSTED] Free gas sponsorship unavailable and wallet balance is 0 ETH.`);
                    showGasExhaustionModal("Reward claim gas sponsorship is temporarily exhausted.");
                    return;
                }

                logTerminal(`💳 [SELF-FUND CLAIM] Prompting wallet to cover standard Base gas (<$0.001 ETH)...`);
                if (batch.length === 1) {
                    tx = await tokenWithSigner["claim(uint256,address)"](batch[0], userAddress);
                } else {
                    tx = await tokenWithSigner.claimBatch(batch, userAddress);
                }
                txHash = tx.hash;
            }
            if (txHash) {
                logTerminal(`⏳ [TX BROADCAST] Claim Hash: ${txHash}`);
                logTerminal(`🔗 View on Basescan: ${getActiveExplorerUrl()}/tx/${txHash}`);
                receipt = await waitForReceiptSafe(txHash, 45000);
            }
        }

        if (!receipt && txHash) {
            // Check if on-chain state already reflects the claim even if receipt polling timed out
            const verifyContract = getLiveReadOnlyContract();
            let confirmedOnChain = false;
            if (verifyContract) {
                try {
                    confirmedOnChain = await withRpcTimeout(verifyContract.claimed(batch[0], userAddress), 5000, 'verifyClaimed');
                } catch (_) {}
            }
            if (!confirmedOnChain) {
                throw new Error("Transaction broadcast confirmation timed out after 45s across multi-RPC pool. Please check network and tap to retry.");
            }
        }
        }

        if (receipt && receipt.status === 0) {
            throw new Error("Transaction reverted on-chain");
        }

        logTerminal(`🎉 [CLAIM CONFIRMED] ${receipt ? `Block #${receipt.blockNumber} Gas Used: ${receipt.gasUsed}` : 'Sponsored claim confirmed!'}`);
        playChime(true);
        alert(`🎉 Successfully claimed rewards for Round ${cleanRounds.join(', ')} on Base Sepolia!\nTx/Batch: ${txHash}`);

        // 4. Direct Optimistic Local Cache Promotion (Bypasses Base L2 Edge RPC Read Lag)
        const claimedCacheKey = `xbux_claimed_ledger_cache_${(tokenAddr || '').toLowerCase()}_${userAddress.toLowerCase()}`;
        const resolvedKey = getAccountStorageKey('resolved_rounds');
        let immutableClaimedCache = {};
        let resolvedList = [];
        try { immutableClaimedCache = JSON.parse(localStorage.getItem(claimedCacheKey) || '{}'); } catch (_) {}
        try { resolvedList = JSON.parse(localStorage.getItem(resolvedKey) || '[]'); } catch (_) {}
        const resolvedSet = new Set(resolvedList);
        const ledgerContract = getLiveReadOnlyContract();

        for (const r of cleanRounds) {
            resolvedSet.add(r);
            let rewardAmt = 0;
            if (immutableClaimedCache[r] && typeof immutableClaimedCache[r].amount === 'number' && immutableClaimedCache[r].amount > 0) {
                rewardAmt = immutableClaimedCache[r].amount;
            } else if (ledgerContract && typeof ledgerContract.previewReward === 'function') {
                try {
                    const previewTarget = vaultClaimRounds.includes(r) && soloVaultAddrForClaim ? soloVaultAddrForClaim : userAddress;
                    const prev = await withRpcTimeout(ledgerContract.previewReward(r, previewTarget), 3000, 'claim previewReward');
                    rewardAmt = parseFloat(ethers.formatUnits((prev.routineReward ?? prev[0]) + (prev.motherlodeReward ?? prev[1]), 18));
                } catch (_) {}
            }
            immutableClaimedCache[r] = {
                kind: 'solo_kmv',
                round: r,
                type: '🎯 Solo KMV Mining',
                weight: 'Verified Proofs (Claimed)',
                amount: rewardAmt,
                status: 'CLAIMED',
                timestamp: r * 28800000,
                txHash: (typeof txHash === 'string' && /^0x[0-9a-fA-F]{64}$/.test(txHash)) ? txHash : (receipt && receipt.hash) || null
            };
        }
        try {
            localStorage.setItem(claimedCacheKey, JSON.stringify(immutableClaimedCache));
            localStorage.setItem(resolvedKey, JSON.stringify(Array.from(resolvedSet).slice(-500)));
        } catch (_) {}

        await syncOnChainState();
        await updateFeeBufferUI();
        await updateClaimableRoundsUI();
        succeeded = true;
    } catch (err) {
        console.error("Claim error:", err);
        logTerminal(`❌ [CLAIM FAILED] ${err.reason || err.message}`);
        alert(`Claim Failed: ${err.reason || err.message}`);
    } finally {
        // 5. Cleanup: release in-flight state & mutex
        unlockClaimMutex();
        if (succeeded) {
            // Retain in pendingSoloClaims for 10s cooldown so rapid background polling never flashes UNCLAIMED before RPC read replicas catch up
            setTimeout(() => {
                cleanRounds.forEach(r => pendingSoloClaims.delete(r));
                refreshAccountLedger(false);
            }, 10000);
        } else {
            cleanRounds.forEach(r => pendingSoloClaims.delete(r));
        }

        restoreTriggerBtn();
        restoreAllClaimButtons();

        // Re-render UI: confirmed claims will render as CLAIMED from immutableClaimedCache;
        // failed claims will revert to UNCLAIMED because pendingSoloClaims is cleared!
        refreshAccountLedger(false);
    }
}

// ==========================================
// PRE-FUNDED GAS TANK & SESSION KEY (FEE BUFFER)
// ==========================================
let sessionWalletInstance = null;

function getOrCreateSessionWallet() {
    if (typeof ethers === 'undefined' || !ethers.Wallet) return null;
    let pk = localStorage.getItem('xbux_session_key');
    if (!pk || !pk.startsWith('0x') || pk.length !== 66) {
        const rand = ethers.Wallet.createRandom();
        pk = rand.privateKey;
        localStorage.setItem('xbux_session_key', pk);
    }
    const readProvider = getReadOnlyRpcProvider();
    if (!sessionWalletInstance || sessionWalletInstance.provider !== readProvider || sessionWalletInstance.privateKey !== pk) {
        sessionWalletInstance = new ethers.Wallet(pk, readProvider);
    }
    return sessionWalletInstance;
}

// FIFO mutex serializing all Gas Tank transactions so autoPokeSeed, autoSubmit, manual submit,
// and claims never race on the same pending nonce ("replacement fee too low" collision).
let _gasTankTxQueue = Promise.resolve();
function withGasTankLock(label, fn) {
    const run = _gasTankTxQueue.then(() => fn());
    _gasTankTxQueue = run.catch(() => {});
    return run;
}

function syncAutoPilotGroupUI(autoSubmitEnabled, autoClaimEnabled) {
    // Auto-Submit is strictly mandatory for Solo mining (prevents missed 30s transit grace submissions)
    const submitOn = true;
    localStorage.setItem('xbux_auto_submit', 'true');
    const claimOn = (typeof autoClaimEnabled === 'boolean')
        ? autoClaimEnabled
        : (localStorage.getItem('xbux_auto_claim') === 'true');

    ['chkAutoSubmit', 'chkAutoSubmitMain'].forEach(id => {
        const el = document.getElementById(id);
        if (el) {
            el.checked = true;
            el.disabled = true;
        }
    });
    ['chkAutoClaim', 'chkAutoClaimMain'].forEach(id => {
        const el = document.getElementById(id);
        if (el) el.checked = claimOn;
    });
    ['badgeAutoSubmitActive', 'badgeAutoSubmitActiveMain'].forEach(id => {
        const el = document.getElementById(id);
        if (el) el.classList.toggle('hidden', !submitOn);
    });
    ['badgeAutoClaimActive', 'badgeAutoClaimActiveMain'].forEach(id => {
        const el = document.getElementById(id);
        if (el) el.classList.toggle('hidden', !claimOn);
    });
}

function initSessionWallet() {
    getOrCreateSessionWallet();
    // Enforce Auto-Submit ON permanently across fresh and returning Solo sessions
    localStorage.setItem('xbux_auto_submit', 'true');
    if (localStorage.getItem('xbux_auto_claim') === null) {
        localStorage.setItem('xbux_auto_claim', 'false');
    }
    syncAutoPilotGroupUI();
}

function toggleAutoSubmit() {
    localStorage.setItem('xbux_auto_submit', 'true');
    syncAutoPilotGroupUI();
    logTerminal(`🔒 [AUTO-SUBMIT MANDATORY] Auto-Submit stays locked ON for Solo mining to protect the ${getTransitGraceLabel()} grace deadline.`);
}

function toggleAutoClaim(enabled) {
    const val = enabled ? 'true' : 'false';
    localStorage.setItem('xbux_auto_claim', val);
    syncAutoPilotGroupUI();

    if (enabled) {
        logTerminal(`🎉 [AUTO-COLLECT] Enabled automatic collection for closed Solo rounds.`);
        autoCheckAndClaimClosedRounds();
    } else {
        logTerminal(`⏸️ [AUTO-COLLECT OFF] Closed round rewards accumulate safely on-chain for 1-click batch claiming (saves L2 gas).`);
    }
}

async function updateFeeBufferUI() {
    const sw = getOrCreateSessionWallet();
    const lblAddr = document.getElementById('lblGasTankAddress');
    const lblBal = document.getElementById('lblGasTankBalance');
    const lblMini = document.getElementById('lblGasTankStatusMini');
    const badgeStatus = document.getElementById('badgeGasTankStatus');
    const lblRecipient = document.getElementById('lblUserRecipientSnippet');
    const lblEst = document.getElementById('lblEstSubmissions');

    if (lblAddr && sw) lblAddr.textContent = `${sw.address.slice(0, 8)}...${sw.address.slice(-6)}`;
    if (lblRecipient) {
        lblRecipient.textContent = (userAddress && userAddress.startsWith('0x'))
            ? `${userAddress.slice(0, 6)}...${userAddress.slice(-4)}`
            : 'Connected Wallet';
    }

    syncAutoPilotGroupUI();

    try {
        const bal = await fetchSafeBalanceWithMultiRpc(sw.address);
        const rawEthVal = parseFloat(ethers.formatEther(bal));
        // Treat sub-0.000003 ETH post-sweep dust as empty (0.0000 ETH)
        const ethVal = rawEthVal < 0.000003 ? 0 : rawEthVal;
        const formatted = ethVal.toFixed(4) + ' ETH';

        if (lblBal) lblBal.textContent = formatted;
        if (lblMini) lblMini.textContent = formatted;

        const estRounds = Math.floor(ethVal / 0.000005);
        if (lblEst) lblEst.textContent = `~${estRounds} rounds`;

        if (badgeStatus) {
            if (ethVal >= 0.0001) {
                badgeStatus.textContent = 'Funded & Ready';
                badgeStatus.className = 'px-2 py-0.5 text-[10px] font-mono rounded bg-neon-green/20 text-neon-green border border-neon-green/40 font-bold';
            } else if (ethVal >= 0.000015) {
                badgeStatus.textContent = 'Low Balance';
                badgeStatus.className = 'px-2 py-0.5 text-[10px] font-mono rounded bg-amber-500/20 text-amber-300 border border-amber-500/40 font-bold';
            } else {
                badgeStatus.textContent = 'Unfunded';
                badgeStatus.className = 'px-2 py-0.5 text-[10px] font-mono rounded bg-cosmic-700 text-gray-400 border border-cosmic-600 font-bold';
            }
        }

        // Query Gas Tank $XBUX Balance (accumulated Spark Bounties from pokeSeed)
        const readOnly = getLiveReadOnlyContract();
        if (readOnly && sw.address) {
            try {
                const tokenBal = await readOnly.balanceOf(sw.address);
                const xbuxVal = parseFloat(ethers.formatUnits(tokenBal, 18));
                const lblXbux = document.getElementById('lblGasTankXbuxBalance');
                if (lblXbux) {
                    lblXbux.textContent = xbuxVal.toLocaleString(undefined, {minimumFractionDigits: 2, maximumFractionDigits: 2}) + ' $XBUX';
                }
                const notice = document.getElementById('gasTankBalanceNotice');
                const lblUnclaimed = document.getElementById('lblGasTankUnclaimedXbux');
                if (notice && lblUnclaimed) {
                    if (xbuxVal > 0.01) {
                        lblUnclaimed.textContent = xbuxVal.toLocaleString(undefined, {minimumFractionDigits: 2, maximumFractionDigits: 2}) + ' $XBUX';
                        notice.classList.remove('hidden');
                    } else {
                        notice.classList.add('hidden');
                    }
                }
            } catch (errXbux) {
                console.warn("Could not query Gas Tank XBUX balance:", errXbux);
            }
        }
        if (typeof updateSoloGasWarningUI === 'function') {
            updateSoloGasWarningUI({ swBal: bal }).catch(() => {});
        }
    } catch (e) {
        console.warn("updateFeeBufferUI warning:", e);
    }
}

async function depositFeeBuffer(amountEth = "0.0002") {
    if (currentMode !== 'live') {
        alert("Fee Buffer is used in Base Sepolia Live Mode for automated on-chain submissions.");
        return;
    }

    if (!signer || !userAddress) {
        if (activeWalletType === 'smart_wallet') {
            await connectCoinbaseSmartWallet();
        } else {
            await connectWallet();
        }
        if (!signer || !userAddress) {
            alert("Please connect your wallet first to deposit into the Gas Tank.");
            return;
        }
    }

    const codeKind = await getRecipientCodeKind(userAddress);
    if (codeKind === 'contract') {
        const msg = "⚠️ Deployed Smart Contract Account Detected\n\nBase Sepolia SpaceBux requires deployed contract wallets to execute directly (Gas Tank cannot relay for this address).\n\nDeposit into Gas Tank anyway?";
        if (!confirm(msg)) return;
    }

    const sw = getOrCreateSessionWallet();
    let txHash = null;
    let isEip5792Bundle = false;

    try {
        const parsedVal = ethers.parseEther(amountEth.toString());
        const hexValue = '0x' + parsedVal.toString(16);
        logTerminal(`⛽ [GAS TANK] Initiating deposit of ${amountEth} ETH to session address ${sw.address.slice(0, 6)}...${sw.address.slice(-4)}`);

        // =========================================================================
        // ROUTE 1: COINBASE SMART WALLET (Passkey / WebAuthn / EIP-5792 Zero Gas)
        // Dispatched IMMEDIATELY to preserve browser transient user activation
        // =========================================================================
        if (activeWalletType === 'smart_wallet' && coinbaseSmartProvider) {
            const chainHex = '0x' + BASE_SEPOLIA_CHAIN_ID.toString(16);

            // Dispatch native ETH transfer via EIP-5792 wallet_sendCalls (self-funded by user's smart wallet; paymasters reject ETH value transfers)
            try {
                const callsParams = {
                    version: '1.0',
                    chainId: chainHex,
                    from: userAddress,
                    calls: [{
                        to: sw.address,
                        value: hexValue,
                        data: '0x'
                    }]
                };

                const sendCallsResult = await coinbaseSmartProvider.request({
                    method: 'wallet_sendCalls',
                    params: [callsParams]
                });
                txHash = typeof sendCallsResult === 'string' ? sendCallsResult : (sendCallsResult.id || sendCallsResult[0] || 'smart_deposit');
                isEip5792Bundle = true;
                logTerminal(`⚡ [SMART DEPOSIT] Dispatched via Base Smart Wallet: ${txHash}`);
            } catch (smartErr) {
                // If wallet_sendCalls is rejected, fall back to direct send
                console.warn("[SMART WALLET] wallet_sendCalls fallback to direct send:", smartErr);
                try {
                    txHash = await coinbaseSmartProvider.request({
                        method: 'eth_sendTransaction',
                        params: [{
                            from: userAddress,
                            to: sw.address,
                            value: hexValue
                        }]
                    });
                } catch (_) {
                    const tx = await signer.sendTransaction({
                        to: sw.address,
                        value: parsedVal
                    });
                    txHash = tx.hash;
                }
            }
        } 
        // =========================================================================
        // ROUTE 2: EOA WALLETS (MetaMask / Coinbase Wallet Extension / Rabby)
        // Uses getActiveEip1193Provider() to eliminate window.ethereum hijacking
        // =========================================================================
        else {
            const activeEip1193 = getActiveEip1193Provider();
            if (!activeEip1193) {
                throw new Error("No active Web3 wallet extension found. Please connect your wallet.");
            }

            // Verify Network
            try {
                const chainIdHex = await activeEip1193.request({ method: 'eth_chainId' });
                if (parseInt(chainIdHex, 16) !== BASE_SEPOLIA_CHAIN_ID) {
                    const switched = await switchOrAddNetwork(activeEip1193);
                    if (!switched) return;
                }
            } catch (netErr) {
                console.warn("Chain ID check non-blocking warning:", netErr);
            }

            // Fetch active account directly from the connected extension to prevent "Unknown Ethereum address"
            let fromAddr = userAddress;
            try {
                const accounts = await activeEip1193.request({ method: 'eth_accounts' });
                if (accounts && accounts.length > 0) {
                    fromAddr = accounts[0].toLowerCase();
                }
            } catch (_) {}

            const txParams = {
                from: fromAddr,
                to: sw.address,
                value: hexValue,
                gas: '0x7530' // 30,000 gas limit (avoids slow eth_estimateGas roundtrips)
            };

            try {
                txHash = await activeEip1193.request({
                    method: 'eth_sendTransaction',
                    params: [txParams]
                });
            } catch (sendErr) {
                const errMsg = JSON.stringify(sendErr || {}) + ' ' + (sendErr.message || '');
                if (errMsg.includes('-32005') || errMsg.includes('429') || errMsg.toLowerCase().includes('rate limit')) {
                    logTerminal(`⚠️ [RPC RATE LIMIT] Provider RPC rate limit detected; retrying in 1.5s...`);
                    await new Promise(r => setTimeout(r, 1500));
                    txHash = await activeEip1193.request({
                        method: 'eth_sendTransaction',
                        params: [txParams]
                    });
                } else if (signer && signer.sendTransaction) {
                    logTerminal(`⚠️ [PROVIDER FALLBACK] Retrying deposit via signer.sendTransaction...`);
                    const tx = await signer.sendTransaction({
                        to: sw.address,
                        value: parsedVal,
                        gasLimit: 30000n
                    });
                    txHash = tx.hash;
                } else {
                    throw sendErr;
                }
            }
        }

        logTerminal(`⏳ [GAS TANK] Deposit broadcast: ${txHash}`);
        let receipt = null;
        if (isEip5792Bundle && coinbaseSmartProvider) {
            const bundleStatus = await resolveSmartWalletCallsReceipt(coinbaseSmartProvider, txHash, null, [], userAddress);
            if (bundleStatus && bundleStatus.txHash) {
                txHash = bundleStatus.txHash;
                receipt = await waitForReceiptSafe(txHash, 20000);
            } else if (bundleStatus && bundleStatus.confirmed) {
                logTerminal(`✅ [GAS TANK FUNDED] Smart Wallet bundle confirmed! Deposit of ${amountEth} ETH credited to Gas Tank.`);
            }
        } else {
            receipt = await waitForReceiptSafe(txHash, 45000);
        }
        if (receipt) {
            logTerminal(`✅ [GAS TANK FUNDED] Successfully deposited ${amountEth} ETH into the Gas Tank (Block #${receipt.blockNumber})! Automated 24/7 mining is ready.`);
        } else if (!isEip5792Bundle) {
            logTerminal(`✅ [GAS TANK BROADCAST] Deposit of ${amountEth} ETH broadcast (${txHash.slice(0, 10)}...). Balance will update momentarily.`);
            setTimeout(updateFeeBufferUI, 4000);
            setTimeout(updateFeeBufferUI, 10000);
        }
        playChime(true);
        await updateFeeBufferUI();
    } catch (err) {
        if (txHash) {
            logTerminal(`✅ [GAS TANK BROADCAST] Deposit tx ${txHash} was sent; awaiting on-chain confirmation...`);
            setTimeout(updateFeeBufferUI, 4000);
            return;
        }
        console.error("Deposit fee buffer error:", err);
        const msg = err.reason || err.shortMessage || err.message || String(err);
        logTerminal(`❌ [GAS TANK ERROR] Deposit failed: ${msg}`);
        alert(`Deposit Failed: ${msg}`);
    }
}

async function quickDepositFeeBuffer() {
    await depositFeeBuffer("0.0002");
}

async function promptCustomFeeBufferDeposit() {
    const amount = prompt("Enter ETH amount to deposit into your browser's Gas Tank (e.g. 0.005):", "0.002");
    if (amount && !isNaN(parseFloat(amount)) && parseFloat(amount) > 0) {
        await depositFeeBuffer(amount.trim());
    }
}

async function withdrawFeeBuffer() {
    const sw = getOrCreateSessionWallet();
    try {
        const bal = await sw.provider.getBalance(sw.address);
        if (bal <= 0n) {
            alert("Your Gas Tank is currently empty (0.0000 ETH).");
            return;
        }

        const savedLiveAddr = localStorage.getItem('xbux_address') || '';
        const target = (userAddress && userAddress.startsWith('0x') && userAddress.length === 42)
            ? userAddress
            : (signer ? await signer.getAddress() : (savedLiveAddr.startsWith('0x') && savedLiveAddr.length === 42 ? savedLiveAddr : null));
        if (!target) {
            alert("Please connect your Web3 wallet first so we know where to return your ETH.");
            return;
        }

        const feeData = await sw.provider.getFeeData();
        // Dynamic EIP-1559 fee calculation with strict invariant maxFee >= maxPriorityFee * 2
        const maxPriorityFee = (feeData.maxPriorityFeePerGas && feeData.maxPriorityFeePerGas > 0n)
            ? feeData.maxPriorityFeePerGas
            : 1000000n;
        const rawMaxFee = feeData.maxFeePerGas || (feeData.gasPrice ? (feeData.gasPrice * 2n) : 15000000n);
        const minSafeMaxFee = maxPriorityFee * 2n > 15000000n ? maxPriorityFee * 2n : 15000000n;
        const maxFee = rawMaxFee > minSafeMaxFee ? rawMaxFee : minSafeMaxFee;

        // Dynamically estimate gas to support EIP-7702 Smart Accounts (e.g. MetaMask DeleGator = 21,220 gas) & Smart Wallets
        let estGas = 21000n;
        try {
            estGas = await sw.provider.estimateGas({
                from: sw.address,
                to: target,
                value: 1n
            });
        } catch (estErr) {
            estGas = 35000n;
        }
        // Use 150% of estimated gas with a 50,000 gas safety floor (unused gas is refunded on Base L2)
        const scaledGas = (estGas * 150n) / 100n;
        const gasLimit = scaledGas > 50000n ? scaledGas : 50000n;
        const l2Cost = gasLimit * maxFee;

        // Query OP-Stack GasPriceOracle (0x4200...000F) for exact L1 rollup fee + 0.00001 ETH safety floor
        let l1DaReserve = 10000000000000n; // 0.00001 ETH floor
        try {
            const oracle = new ethers.Contract(
                "0x420000000000000000000000000000000000000F",
                ["function getL1Fee(bytes) view returns (uint256)"],
                sw.provider
            );
            const liveL1Fee = await oracle.getL1Fee("0x" + "ff".repeat(120));
            if (liveL1Fee * 3n > l1DaReserve) {
                l1DaReserve = liveL1Fee * 3n;
            }
        } catch (oracleErr) {}

        const totalFeeReserve = l2Cost + l1DaReserve;

        if (bal <= totalFeeReserve) {
            alert(`Remaining Gas Tank balance (${ethers.formatEther(bal)} ETH) is too small to cover the Base L2 gas fee and L1 rollup calldata fee (~${Number(ethers.formatEther(totalFeeReserve)).toFixed(6)} ETH).`);
            return;
        }

        const sendAmount = bal - totalFeeReserve;
        const nextNonce = await sw.provider.getTransactionCount(sw.address, "pending");
        logTerminal(`💸 [GAS TANK] Sweeping ${Number(ethers.formatEther(sendAmount)).toFixed(6)} ETH back to ${target.slice(0, 6)}...${target.slice(-4)} (GasLimit: ${gasLimit}, Nonce #${nextNonce})`);

        const tx = await sw.sendTransaction({
            to: target,
            value: sendAmount,
            nonce: nextNonce,
            gasLimit: gasLimit,
            maxFeePerGas: maxFee,
            maxPriorityFeePerGas: maxPriorityFee
        });
        logTerminal(`⏳ [GAS TANK] Sweep broadcast: ${tx.hash}`);
        const receipt = await tx.wait();
        logTerminal(`✅ [GAS TANK SWEPT] All funds successfully returned to your primary wallet! Block #${receipt.blockNumber} (Gas Used: ${receipt.gasUsed})`);
        playChime(true);
        await updateFeeBufferUI();
        alert(`✅ Swept ${Number(ethers.formatEther(sendAmount)).toFixed(6)} ETH back to your wallet!\n\nTx: ${tx.hash}`);
    } catch (err) {
        console.error("Withdraw fee buffer error:", err);
        logTerminal(`❌ [SWEEP ERROR] ${err.reason || err.shortMessage || err.message}`);
        alert(`Withdrawal Failed: ${err.reason || err.shortMessage || err.message}`);
    }
}
window.sweepGasTankEth = withdrawFeeBuffer;

async function sweepGasTankTokens() {
    const sw = getOrCreateSessionWallet();
    const target = (userAddress && userAddress.startsWith('0x') && userAddress.length === 42) ? userAddress : null;
    if (!target) {
        alert("Please connect your Web3 wallet first so we know where to send your tokens.");
        return;
    }
    const tokenAddr = (window.BASE_SEPOLIA_CONFIG && window.BASE_SEPOLIA_CONFIG.tokenAddress) || TESTNET_CONTRACT_ADDRESS;
    try {
        const tokenWithSession = new ethers.Contract(tokenAddr, [
            "function balanceOf(address) view returns (uint256)",
            "function transfer(address to, uint256 amount) returns (bool)"
        ], sw);

        const bal = await tokenWithSession.balanceOf(sw.address);
        if (bal <= 0n) {
            alert("Your Gas Tank currently has 0 $XBUX to sweep.");
            return;
        }

        const formatted = parseFloat(ethers.formatUnits(bal, 18)).toFixed(2);
        logTerminal(`💸 [GAS TANK SWEEP] Sweeping ${formatted} $XBUX from session wallet to ${target.slice(0, 6)}...${target.slice(-4)}`);

        const tx = await tokenWithSession.transfer(target, bal);
        logTerminal(`⏳ [TX BROADCAST] Token sweep tx: ${tx.hash}`);
        const receipt = await tx.wait();
        logTerminal(`✅ [SWEEP CONFIRMED] ${formatted} $XBUX transferred to your primary wallet! Block #${receipt.blockNumber}`);
        playChime(true);
        await syncOnChainState();
        await updateFeeBufferUI();
        alert(`🎉 Successfully swept ${formatted} $XBUX to your wallet!\n\nTx: ${tx.hash}\nBlock: #${receipt.blockNumber}`);
    } catch (err) {
        console.error("Sweep Gas Tank tokens error:", err);
        logTerminal(`❌ [SWEEP ERROR] ${err.reason || err.message}`);
        alert(`Token Sweep Failed: ${err.reason || err.message}`);
    }
}

function copyGasTankAddress() {
    const sw = getOrCreateSessionWallet();
    safeCopyToClipboard(sw.address).then((copied) => {
        if (copied) {
            alert(`Gas Tank Address copied to clipboard:\n${sw.address}`);
        } else {
            prompt("Gas Tank Address:", sw.address);
        }
    });
}

function exportSessionPrivateKey() {
    const pk = localStorage.getItem('xbux_session_key');
    if (!pk) {
        alert("No session key found.");
        return;
    }
    prompt("🔒 EPHEMERAL SESSION PRIVATE KEY\n(Keep confidential. This key only holds your gas tank buffer):", pk);
}

function trackSubmittedRound(roundNum) {
    try {
        const k = getAccountStorageKey('submitted_rounds');
        let rounds = JSON.parse(localStorage.getItem(k) || '[]');
        if (!rounds.includes(roundNum)) {
            rounds.push(roundNum);
            // Cap at most recent 300 rounds to prevent localStorage bloat and memory overflow
            if (rounds.length > 300) rounds = rounds.slice(-300);
            localStorage.setItem(k, JSON.stringify(rounds));
        }
        if (typeof clearTransitAlertForRound === 'function') {
            clearTransitAlertForRound(roundNum);
        }
    } catch (e) {
        console.warn("trackSubmittedRound error:", e);
    }
}

function recordSparkBounty(roundNum, amount, txHash = '') {
    try {
        const k = getAccountStorageKey('spark_bounties');
        let list = JSON.parse(localStorage.getItem(k) || '[]');
        const exists = list.some(b => b.round === roundNum);
        if (!exists) {
            list.unshift({
                round: roundNum,
                amount: Number(amount) || 3.20,
                txHash: txHash,
                timestamp: Date.now()
            });
            // Cap at most recent 300 entries to prevent memory overflow
            if (list.length > 300) list = list.slice(0, 300);
            localStorage.setItem(k, JSON.stringify(list));
        }
    } catch (e) {
        console.warn("recordSparkBounty error:", e);
    }
}

function inspectAndRecordSparkBountyFromReceipt(receipt, fallbackTxHash = '') {
    if (!receipt || !receipt.logs || receipt.logs.length === 0) return false;
    try {
        const iface = new ethers.Interface(window.SPACE_BUCKS_ABI || SPACE_BUCKS_ABI);
        const sw = getOrCreateSessionWallet();
        const swAddr = sw && sw.address ? sw.address.toLowerCase() : '';
        const myAddr = userAddress ? userAddress.toLowerCase() : '';

        for (const log of receipt.logs) {
            try {
                const parsed = iface.parseLog(log);
                if (parsed && parsed.name === 'SparkBountyPaid') {
                    const bRound = Number(parsed.args.round);
                    const bAmount = parseFloat(ethers.formatUnits(parsed.args.amount, 18));
                    const bRecipient = (parsed.args.recipient || '').toLowerCase();
                    if (bRecipient === myAddr || bRecipient === swAddr) {
                        recordSparkBounty(bRound, bAmount, receipt.hash || fallbackTxHash);
                        logTerminal(`🌱 [SPARK BOUNTY] ~${bAmount.toFixed(2)} $XBUX bounty credited for seeding Round #${bRound}!`);
                        return true;
                    }
                }
            } catch (e) {}
        }
    } catch (e) {}
    return false;
}

function getPendingTransitSubmission() {
    try {
        const raw = localStorage.getItem('xbux_pending_transit');
        if (!raw) return null;
        const parsed = JSON.parse(raw);
        if (parsed && typeof parsed.round === 'number' && Array.isArray(parsed.buffer) && parsed.buffer.length === 8) {
            return parsed;
        }
    } catch (_) {}
    return null;
}

function setPendingTransitSubmission(payload) {
    try {
        localStorage.setItem('xbux_pending_transit', JSON.stringify(payload));
    } catch (_) {}
}

function clearPendingTransitSubmission() {
    try {
        localStorage.removeItem('xbux_pending_transit');
    } catch (_) {}
    updatePendingTransitUI();
}

function recordUnsubmittedRound(round) {
    if (typeof round !== 'number' || round < 0) return;
    try {
        const k = getAccountStorageKey('unsubmitted_rounds');
        const list = JSON.parse(localStorage.getItem(k) || '[]');
        if (!list.includes(round)) {
            list.push(round);
            localStorage.setItem(k, JSON.stringify(list.slice(-30)));
        }
    } catch (_) {}
}

function getTransitGraceSeconds() {
    const cfgGrace = (typeof window !== 'undefined' && window.BASE_SEPOLIA_CONFIG) && (window.BASE_SEPOLIA_CONFIG.gracePeriod || window.BASE_SEPOLIA_CONFIG.submissionGracePeriod);
    if (typeof cfgGrace === 'number' && cfgGrace > 0) return Number(cfgGrace);
    const chainId = (typeof window !== 'undefined' && window.BASE_SEPOLIA_CONFIG && window.BASE_SEPOLIA_CONFIG.chainId) || 84532;
    return chainId === 8453 ? 900 : 120;
}

function getTransitGraceLabel() {
    const grace = getTransitGraceSeconds();
    if (grace >= 60 && grace % 60 === 0) return `${grace / 60}m`;
    return `${grace}s`;
}

function getRoundTransitRemainingMs(targetRound) {
    const grace = getTransitGraceSeconds();
    if (typeof targetRound !== 'number' || !epochGenesis || epochGenesis <= 0) return grace * 1000;
    const duration = (window.BASE_SEPOLIA_CONFIG && window.BASE_SEPOLIA_CONFIG.roundDuration) || 28800;
    const deadlineMs = (epochGenesis + ((targetRound + 1) * duration) + grace) * 1000;
    return deadlineMs - Date.now();
}

function isRoundTransitWindowOpen(targetRound) {
    if (typeof targetRound !== 'number' || !epochGenesis || epochGenesis <= 0) return true;
    return getRoundTransitRemainingMs(targetRound) > 0;
}

const MAX_TRANSIT_ALERTS = 15;
let transitAlertStack = []; // Persistent non-expiring array of { kind: 'failed' | 'expired', round: number, message: string, createdAt: number }
let transitBannerFeedback = null; // Latest alert pointer for backward-compatible callers

function escapeHtmlTransit(str) {
    return String(str || '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

function loadTransitAlertStack() {
    try {
        const raw = localStorage.getItem('xbux_transit_alerts');
        if (raw) {
            const parsed = JSON.parse(raw);
            if (Array.isArray(parsed)) {
                transitAlertStack = parsed
                    .filter(item => item && typeof item.round === 'number' && (item.kind === 'failed' || item.kind === 'expired'))
                    .slice(0, MAX_TRANSIT_ALERTS);
            }
        }
    } catch (_) {}
    transitBannerFeedback = transitAlertStack[0] || null;
    return transitAlertStack;
}

function saveTransitAlertStack() {
    transitAlertStack = transitAlertStack.slice(0, MAX_TRANSIT_ALERTS);
    transitBannerFeedback = transitAlertStack[0] || null;
    try {
        if (transitAlertStack.length > 0) {
            localStorage.setItem('xbux_transit_alerts', JSON.stringify(transitAlertStack));
        } else {
            localStorage.removeItem('xbux_transit_alerts');
        }
    } catch (_) {}
}

function upsertTransitAlert(kind, round, message) {
    if (transitAlertStack.length === 0) loadTransitAlertStack();
    const defaultMsg = kind === 'expired'
        ? `Round #${round} 8/8 proofs were lost because the ${getTransitGraceLabel()} grace window closed without confirmed Base ETH gas.`
        : 'Submission did not complete. Tap retry before the countdown runs out.';
    const idx = transitAlertStack.findIndex(item => item.round === round);
    const nextKind = (idx !== -1 && transitAlertStack[idx].kind === 'expired') ? 'expired' : kind;
    const entry = {
        kind: nextKind,
        round,
        message: message || defaultMsg,
        createdAt: Date.now()
    };
    if (idx !== -1) {
        transitAlertStack.splice(idx, 1);
    }
    transitAlertStack.unshift(entry);
    saveTransitAlertStack();
    return entry;
}

function clearTransitAlertForRound(round) {
    if (transitAlertStack.length === 0) loadTransitAlertStack();
    const before = transitAlertStack.length;
    transitAlertStack = transitAlertStack.filter(item => item.round !== round);
    if (transitAlertStack.length !== before) {
        saveTransitAlertStack();
    }
}

function setTransitBannerFeedback(kind, round, message) {
    upsertTransitAlert(kind, round, message);
    updatePendingTransitUI();
}

function dismissTransitBannerFeedback(targetRound = null) {
    if (transitAlertStack.length === 0) loadTransitAlertStack();
    if (targetRound !== null && targetRound !== undefined) {
        clearTransitAlertForRound(Number(targetRound));
    } else if (transitAlertStack.length > 0) {
        transitAlertStack.shift();
        saveTransitAlertStack();
    }
    updatePendingTransitUI();
}

function dismissAllTransitAlerts() {
    transitAlertStack = [];
    saveTransitAlertStack();
    updatePendingTransitUI();
}

function renderTransitAlertStack(alertsToStack) {
    const stackEl = document.getElementById('roasteryTransitAlertStack');
    if (!stackEl) return;
    if (!Array.isArray(alertsToStack) || alertsToStack.length === 0) {
        stackEl.classList.add('hidden');
        stackEl.innerHTML = '';
        return;
    }

    const headerHtml = alertsToStack.length >= 2
        ? `<div class="flex items-center justify-between px-1 text-[10px] font-mono text-red-300/90">
                <span class="font-bold">🚨 ${alertsToStack.length} Additional Failed / Expired Solo Rounds</span>
                <button type="button" onclick="dismissAllTransitAlerts()" class="px-2 py-0.5 rounded bg-red-950 hover:bg-red-900 border border-red-500/50 text-red-200 font-bold cursor-pointer">Dismiss All</button>
           </div>`
        : '';

    const cardsHtml = alertsToStack.map(item => {
        const isExpired = item.kind === 'expired';
        const badgeLabel = isExpired ? 'EXPIRED · POW LOST' : 'FAILED';
        const title = isExpired
            ? `Round #${item.round} Submit Timed Out (${getTransitGraceLabel()} Grace Closed)`
            : `Round #${item.round} Submit Failed`;
        return `
            <div class="p-3 rounded-xl bg-gradient-to-r from-red-950/90 via-cosmic-900 to-red-950/80 border border-red-500/75 flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 min-w-0">
                <div class="min-w-0">
                    <div class="text-xs font-bold text-red-300 font-mono flex items-center flex-wrap gap-1.5">
                        <span>❌</span>
                        <span>${escapeHtmlTransit(title)}</span>
                        <span class="px-1.5 py-0.5 rounded bg-red-500/20 text-red-200 border border-red-500/40 text-[10px] font-bold">${badgeLabel}</span>
                    </div>
                    <p class="text-[11px] text-gray-300 font-mono mt-0.5 break-words">${escapeHtmlTransit(item.message)}</p>
                </div>
                <div class="flex items-center gap-2 flex-shrink-0">
                    <button type="button" onclick="setMiningStrategy('syndicate')" class="px-2.5 py-1.5 rounded-lg bg-gradient-to-r from-cyan-600 to-blue-600 hover:from-cyan-500 hover:to-blue-500 text-white font-mono font-bold text-[11px] transition cursor-pointer">
                        🤝 Pool ($0)
                    </button>
                    <button type="button" onclick="dismissTransitBannerFeedback(${item.round})" class="px-2.5 py-1.5 rounded-lg bg-cosmic-800 hover:bg-cosmic-700 border border-cosmic-600 text-gray-300 font-mono font-bold text-xs transition cursor-pointer" title="Dismiss Alert">
                        ✕
                    </button>
                </div>
            </div>
        `;
    }).join('');

    stackEl.innerHTML = headerHtml + cardsHtml;
    stackEl.classList.remove('hidden');
}

function updatePendingTransitUI() {
    const card = document.getElementById('roasteryPendingTransitCard');
    if (!card) return;
    if (currentMode !== 'live' || (typeof currentMiningStrategy !== 'undefined' && currentMiningStrategy !== 'solo')) {
        card.classList.add('hidden');
        renderTransitAlertStack([]);
        return;
    }

    if (transitAlertStack.length === 0) {
        loadTransitAlertStack();
    }

    const iconEl = document.getElementById('roasteryTransitIcon');
    const wrapEl = document.getElementById('lblRoasteryTransitTitleWrap');
    const titleEl = document.getElementById('lblRoasteryTransitTitle');
    const descEl = document.getElementById('lblRoasteryTransitDesc');
    const countdownEl = document.getElementById('lblRoasteryTransitCountdown');
    const btnSubmit = document.getElementById('btnRoasterySubmitTransit');
    const btnPool = document.getElementById('btnRoasteryTransitPool');
    const btnDismiss = document.getElementById('btnRoasteryTransitDismiss');

    const pending = getPendingTransitSubmission();
    if (pending) {
        const remainingMs = getRoundTransitRemainingMs(pending.round);
        if (remainingMs <= 0) {
            recordUnsubmittedRound(pending.round);
            localStorage.removeItem('xbux_pending_transit');
            const priorAlert = transitAlertStack.find(a => a.round === pending.round);
            const priorFailMsg = priorAlert ? ` (${priorAlert.message})` : '';
            upsertTransitAlert(
                'expired',
                pending.round,
                `Round #${pending.round} 8/8 proofs were wasted when the ${getTransitGraceLabel()} grace window closed${priorFailMsg}. Fund Gas Tank or switch to Pool ($0) before next round.`
            );
        } else {
            const activeAlert = transitAlertStack.find(a => a.round === pending.round && a.kind === 'failed');
            const isFailedState = Boolean(activeAlert);
            const remSec = Math.max(1, Math.ceil(remainingMs / 1000));
            if (isFailedState) {
                card.className = 'mt-3 p-3.5 rounded-xl bg-gradient-to-r from-red-950/90 via-cosmic-900 to-red-950/80 border-2 border-red-500/80 flex flex-col sm:flex-row sm:items-center justify-between gap-3 min-w-0';
                if (wrapEl) wrapEl.className = 'text-xs font-bold text-red-300 font-mono flex items-center flex-wrap gap-1.5';
                if (iconEl) iconEl.textContent = '🚨';
                if (titleEl) titleEl.textContent = `Round #${pending.round} Submit Failed — Tap Retry!`;
                if (descEl) descEl.textContent = activeAlert.message;
                if (btnSubmit) {
                    btnSubmit.textContent = '⚡ RETRY SUBMIT (8/8)';
                    btnSubmit.className = 'flex-1 sm:flex-initial px-4 py-2 rounded-xl bg-red-500 hover:bg-red-400 active:scale-95 text-white font-mono font-bold text-xs tracking-wider transition shadow-lg shadow-red-500/25 text-center cursor-pointer';
                    btnSubmit.classList.remove('hidden');
                }
                if (btnPool) btnPool.classList.remove('hidden');
                if (btnDismiss) btnDismiss.classList.add('hidden');
            } else {
                card.className = 'mt-3 p-3.5 rounded-xl bg-gradient-to-r from-amber-950/80 via-cosmic-900 to-amber-950/80 border border-amber-500/60 flex flex-col sm:flex-row sm:items-center justify-between gap-3 min-w-0';
                if (wrapEl) wrapEl.className = 'text-xs font-bold text-amber-300 font-mono flex items-center flex-wrap gap-1.5';
                if (iconEl) iconEl.textContent = '⏳';
                if (titleEl) titleEl.textContent = `Round #${pending.round} Closed — 8/8 Proofs Ready to Submit!`;
                if (descEl) descEl.textContent = `Tap submit before the ${getTransitGraceLabel()} settlement grace window closes to record your hashrate weight on-chain.`;
                if (btnSubmit) {
                    btnSubmit.textContent = '⚡ SUBMIT ROUND PROOFS (8/8)';
                    btnSubmit.className = 'flex-1 sm:flex-initial px-4 py-2 rounded-xl bg-amber-400 hover:brightness-110 active:scale-95 text-black font-mono font-bold text-xs tracking-wider transition shadow-lg shadow-amber-400/20 text-center cursor-pointer';
                    btnSubmit.classList.remove('hidden');
                }
                if (btnPool) btnPool.classList.add('hidden');
                if (btnDismiss) btnDismiss.classList.add('hidden');
            }
            if (countdownEl) {
                countdownEl.textContent = `⏳ ${remSec}s left`;
                countdownEl.classList.remove('hidden');
            }
            card.classList.remove('hidden');
            renderTransitAlertStack(transitAlertStack.filter(a => a.round !== pending.round));
            return;
        }
    }

    if (transitAlertStack.length > 0) {
        const topAlert = transitAlertStack[0];
        card.className = 'mt-3 p-3.5 rounded-xl bg-gradient-to-r from-red-950/90 via-cosmic-900 to-red-950/80 border-2 border-red-500/80 flex flex-col sm:flex-row sm:items-center justify-between gap-3 min-w-0';
        if (wrapEl) wrapEl.className = 'text-xs font-bold text-red-300 font-mono flex items-center flex-wrap gap-1.5';
        if (iconEl) iconEl.textContent = '❌';
        if (titleEl) {
            titleEl.textContent = topAlert.kind === 'expired'
                ? `Round #${topAlert.round} Submit Timed Out (${getTransitGraceLabel()} Grace Closed)`
                : `Round #${topAlert.round} Submit Failed`;
        }
        if (descEl) descEl.textContent = topAlert.message;
        if (countdownEl) {
            countdownEl.textContent = topAlert.kind === 'expired' ? 'EXPIRED · POW LOST' : 'FAILED';
            countdownEl.classList.remove('hidden');
        }
        if (btnSubmit) btnSubmit.classList.add('hidden');
        if (btnPool) btnPool.classList.remove('hidden');
        if (btnDismiss) btnDismiss.classList.remove('hidden');
        card.classList.remove('hidden');
        renderTransitAlertStack(transitAlertStack.slice(1));
        return;
    }

    card.classList.add('hidden');
    renderTransitAlertStack([]);
}

let lastProcessedTransitionRound = null;
let isTransitioningRound = false;
async function handleRoundTransition(newRound) {
    if (lastProcessedTransitionRound === newRound || isTransitioningRound) return;
    lastProcessedTransitionRound = newRound;
    isTransitioningRound = true;

    try {
        logTerminal(`🔄 [ROUND ADVANCED] Round #${newRound} is now active on Base Sepolia.`);
        const wasAutoPaused = isSoloRoundAutoPaused() || hasPendingSoloAutoResumeForRound(newRound);
        if (wasAutoPaused && !pausedMiningForClaimModal) {
            isMiningDesired = true;
            try { localStorage.setItem('xbux_mining_desired', 'true'); } catch (_) {}
        }
        const wasMining = isMiningActive || isMiningDesired || wasAutoPaused;

        // Immediately mark seed as unseeded for the new round until verified on-chain
        if (currentMode === 'live') {
            SANDBOX_STATE.seed = '0x0000000000000000000000000000000000000000000000000000000000000000';
            // Soft-pause workers immediately so zero hashes are computed against an unseeded round!
            if (wasMining) {
                logTerminal(`⏸️ [ROUND TRANSITION] Pausing worker threads until Round #${newRound} seed is confirmed...`);
                stopMining(false); // false = soft stop, preserves isMiningDesired and Screen Wake Lock
                updateMiningUIState('seeding');
            }
        }

        // Before clearing buffer, preserve completed 8-proof payload across the transition so Smart Wallet / manual users never lose PoW
        if (kmvBuffer.length === 8 && localStorage.getItem('xbux_epoch_submitted') !== 'true' && (typeof currentMiningStrategy === 'undefined' || currentMiningStrategy === 'solo')) {
            const closingRound = (kmvBuffer[0] && typeof kmvBuffer[0].round === 'number') ? kmvBuffer[0].round : (newRound - 1);
            logTerminal(`🛡️ [TRANSIT GRACE] Preserving completed 8-proof payload for closing Round #${closingRound}...`);
            const bufferSnapshot = [...kmvBuffer];
            setPendingTransitSubmission({ round: closingRound, buffer: bufferSnapshot, savedAt: Date.now() });
            updatePendingTransitUI();
            scheduleAutoSubmitWithJitter(closingRound, bufferSnapshot);
        }

        kmvBuffer = [];
        autoPausedRound = null;
        clearSoloAutoResumeRound();
        localStorage.removeItem('xbux_kmv_buffer');
        localStorage.removeItem('xbux_epoch_submitted');
        if (typeof ensurePoolRoundTracking === 'function') ensurePoolRoundTracking(newRound);
        renderKmvTable();

        if (currentMode === 'live') {
            if (wasMining) {
                // Check if closing round's submitWork or another miner already seeded newRound
                const readOnly = getLiveReadOnlyContract();
                let alreadySeeded = false;
                if (readOnly) {
                    try {
                        const s = await withRpcTimeout(readOnly.seed(newRound), RPC_VIEW_TIMEOUT_MS, 'transition pre-check seed');
                        if (s && s !== '0x0000000000000000000000000000000000000000000000000000000000000000') {
                            alreadySeeded = true;
                            SANDBOX_STATE.seed = s;
                        }
                    } catch (e) {}
                }
                if (!alreadySeeded) {
                    await autoPokeSeedIfNeeded(newRound, 'auto');
                }
            }
            await syncOnChainState(true);
            if (userAddress && userAddress.startsWith('0x') && userAddress.length === 42) {
                refreshAccountLedger(false);
            }
            if (wasMining) {
                autoCheckAndClaimClosedRounds();
            }

            // Always check the CURRENT active round (`currentEpochRound`), in case another round boundary passed while awaiting wallet signature
            const activeRoundNow = currentEpochRound;
            const readOnly = getLiveReadOnlyContract();
            if (readOnly) {
                let s = '0x0000000000000000000000000000000000000000000000000000000000000000';
                let seedFetchFailed = false;
                try {
                    s = await withRpcTimeout(readOnly.seed(activeRoundNow), RPC_VIEW_TIMEOUT_MS, 'transition active seed');
                } catch (rpcErr) {
                    seedFetchFailed = true;
                    rotateReadOnlyRpcProvider((rpcErr && rpcErr.message) || 'handleRoundTransition seed error');
                }
                SANDBOX_STATE.seed = s;
                if (!seedFetchFailed && s && s !== '0x0000000000000000000000000000000000000000000000000000000000000000') {
                    if (isMiningDesired && !pausedMiningForClaimModal) {
                        logTerminal(`🔒 [ROUND HOT-SWAP] Round #${activeRoundNow} seed confirmed! Resuming worker threads...`);
                        stopMining(false);
                        await toggleMining('auto');
                    } else if (!isMiningActive && !pausedMiningForClaimModal) {
                        updateMiningUIState('stopped');
                    }
                } else {
                    stopMining(false);
                    updateMiningUIState(isMiningDesired || !pausedMiningForClaimModal ? 'standby_unseeded' : 'stopped');
                    if (isMiningDesired && !pausedMiningForClaimModal) {
                        const isPoolMode = (typeof currentMiningStrategy !== 'undefined' && currentMiningStrategy !== 'solo');
                        if (isPoolMode) {
                            logTerminal(`⏳ [POOL SYNC] Round #${activeRoundNow} rolling over — awaiting coordinator job broadcast...`);
                            setTimeout(() => {
                                if (isMiningDesired && !isMiningActive && !isStartingMining && !pausedMiningForClaimModal) {
                                    toggleMining('auto');
                                }
                            }, 2500);
                        } else if (seedFetchFailed) {
                            logTerminal(`⚠️ [ROUND TRANSITION] RPC timeout checking Round #${activeRoundNow} seed; autonomous watcher will retry shortly.`);
                        } else {
                            logTerminal(`⏳ [STANDBY] Round #${activeRoundNow} seed pending on Base Sepolia. Click 'Seed Round & Brew' or wait for autonomous watcher to hot-resume workers once seeded.`);
                        }
                    }
                }
            } else if (isMiningDesired && !pausedMiningForClaimModal) {
                stopMining(false);
                updateMiningUIState('standby_unseeded');
            }
        }
    } finally {
        isTransitioningRound = false;
    }
}

let isPokingSeed = false;
let lastPokeTimestamp = 0;
let lastPokeFailureTime = 0;
let pokeFailureCount = 0;
let lastExpiredSyncTime = 0;
let lastMetaMaskPokeRound = -1;

async function autoPokeSeedIfNeeded(round, triggerType = 'auto') {
    // In Syndicate or Hunter pool modes, the pool coordinator handles on-chain seeding
    if (typeof currentMiningStrategy !== 'undefined' && currentMiningStrategy !== 'solo') {
        return;
    }
    const now = Date.now();
    // Never let a background poke lock out an explicit user button click!
    if (triggerType === 'user' || (isPokingSeed && (now - lastPokeTimestamp > 25000))) {
        isPokingSeed = false;
    }
    if (isPokingSeed || currentMode !== 'live') return;

    // Exponential backoff cooldown if previous poke failed (bypassed on explicit user click)
    if (triggerType !== 'user' && pokeFailureCount > 0) {
        const backoffMs = Math.min(30000, 8000 * Math.pow(2, pokeFailureCount - 1));
        if (now - lastPokeFailureTime < backoffMs) {
            return;
        }
    }

    // Atomic synchronous mutex: lock IMMEDIATELY before any async await
    isPokingSeed = true;
    lastPokeTimestamp = now;

    const readOnly = getLiveReadOnlyContract();
    if (!readOnly) {
        isPokingSeed = false;
        return;
    }

    try {
        const s = await readOnly.seed(round);
        if (s !== '0x0000000000000000000000000000000000000000000000000000000000000000') {
            isPokingSeed = false;
            pokeFailureCount = 0;
            return;
        }

        const sw = getOrCreateSessionWallet();
        const bal = await fetchSafeBalanceWithMultiRpc(sw.address);
        const tokenAddr = (window.BASE_SEPOLIA_CONFIG && window.BASE_SEPOLIA_CONFIG.tokenAddress) || TESTNET_CONTRACT_ADDRESS;
        const isAutoSubmit = localStorage.getItem('xbux_auto_submit') !== 'false';

        let seededSuccess = false;

        // 1. Try Gas Tank first if Auto-Submit is enabled and Gas Tank has sufficient ETH.
        // ARGON INVARIANT: pokeSeed() has 0 parameters; session wallet sw.address calls pokeSeed() directly
        // regardless of whether userAddress is an EOA, EIP-7702, or Smart Contract Account.
        if (isAutoSubmit && bal >= ethers.parseEther("0.000015")) {
            const maxPokeAttempts = Math.min(3, (Array.isArray(BASE_SEPOLIA_RPC_POOL) ? BASE_SEPOLIA_RPC_POOL.length : 1));
            for (let attempt = 0; attempt < maxPokeAttempts && !seededSuccess; attempt++) {
                try {
                    const pokeResult = await withGasTankLock('pokeSeed', async () => {
                        const curSw = getOrCreateSessionWallet();
                        logTerminal(`🌱 [AUTO-POKE] Round #${round} seed uninitialized. Poking on-chain entropy via Gas Tank${attempt > 0 ? ` (RPC retry #${attempt + 1})` : ''}...`);
                        const tokenWithSession = new ethers.Contract(tokenAddr, window.SPACE_BUCKS_ABI || SPACE_BUCKS_ABI, curSw);
                        // Explicitly sync next pending nonce inside FIFO lock to prevent duplicate nonce collisions
                        const nextNonce = await curSw.provider.getTransactionCount(curSw.address, "pending");

                        // Compute safety gas buffer to prevent Out-Of-Gas errors during multi-round catchup
                        let safeGasLimit = 600000n;
                        try {
                            const est = await tokenWithSession.pokeSeed.estimateGas();
                            safeGasLimit = (est * 140n) / 100n;
                            if (safeGasLimit < 500000n && est > 80000n) safeGasLimit = 550000n;
                        } catch (estErr) {
                            console.warn("Gas estimate warning for pokeSeed, using safe floor 600k:", estErr);
                            safeGasLimit = 600000n;
                        }

                        const sentTx = await tokenWithSession.pokeSeed({ nonce: nextNonce, gasLimit: safeGasLimit });
                        logTerminal(`⏳ [TX BROADCAST] Gas Tank seed broadcast: ${sentTx.hash.slice(0, 10)}... (Nonce #${nextNonce}, GasLimit: ${safeGasLimit})`);
                        const sentReceipt = await sentTx.wait();
                        return { curSw, tokenWithSession, tx: sentTx, receipt: sentReceipt };
                    });
                    const { curSw, tokenWithSession, tx, receipt } = pokeResult;
                    logTerminal(`✅ [AUTO-POKE CONFIRMED] Round #${round} seed transaction confirmed! Block #${receipt.blockNumber} (Gas Used: ${receipt.gasUsed})`);
                    seededSuccess = true;
                    pokeFailureCount = 0;
                    lastPokeFailureTime = 0;
                    await syncOnChainState();
                    await updateFeeBufferUI();

                    // Cryptographic event verification: ONLY credit spark bounty if on-chain SparkBountyPaid event was emitted!
                    const iface = new ethers.Interface(window.SPACE_BUCKS_ABI || SPACE_BUCKS_ABI);
                    let earnedBountyRound = null;
                    let earnedBountyAmount = 0;
                    if (receipt && receipt.logs) {
                        for (const log of receipt.logs) {
                            try {
                                const parsed = iface.parseLog(log);
                                if (parsed && parsed.name === 'SparkBountyPaid') {
                                    earnedBountyRound = Number(parsed.args.round);
                                    earnedBountyAmount = parseFloat(ethers.formatUnits(parsed.args.amount, 18));
                                    break;
                                }
                            } catch (e) {}
                        }
                    }

                    if (earnedBountyAmount > 0 && earnedBountyRound !== null) {
                        logTerminal(`🎁 [SPARK BOUNTY] ~${earnedBountyAmount.toFixed(2)} $XBUX bounty earned for seeding Round #${earnedBountyRound}!`);
                        recordSparkBounty(earnedBountyRound, earnedBountyAmount, tx.hash);
                        if (userAddress && userAddress.startsWith('0x') && userAddress.length === 42) {
                            try {
                                const tokenBal = await tokenWithSession.balanceOf(curSw.address);
                                if (tokenBal > 0n) {
                                    await withGasTankLock('sweepSparkBounty', async () => {
                                        const sweepSw = getOrCreateSessionWallet();
                                        const sweepToken = new ethers.Contract(tokenAddr, window.SPACE_BUCKS_ABI || SPACE_BUCKS_ABI, sweepSw);
                                        const sweepNonce = await sweepSw.provider.getTransactionCount(sweepSw.address, "pending");
                                        const sweepTx = await sweepToken.transfer(userAddress, tokenBal, { nonce: sweepNonce });
                                        await sweepTx.wait();
                                    });
                                    logTerminal(`🎁 [SPARK BOUNTY] ~${parseFloat(ethers.formatUnits(tokenBal, 18)).toFixed(2)} $XBUX auto-transferred directly to your ${getActiveWalletDisplayName()}!`);
                                    await syncOnChainState();
                                    await updateFeeBufferUI();
                                    refreshAccountLedger();
                                }
                            } catch (sweepErr) {
                                console.warn("Auto-sweep error:", sweepErr);
                            }
                        }
                    } else {
                        logTerminal(`ℹ️ [SEED RACE] Round #${round} was already seeded on-chain by another transaction (0 bounty awarded).`);
                    }
                    break;
                } catch (tankErr) {
                    const errMsg = tankErr.reason || tankErr.shortMessage || tankErr.message || '';
                    console.warn(`Gas Tank pokeSeed failed (attempt ${attempt + 1}):`, tankErr);
                    const isRpcIssue = errMsg.includes('408') || errMsg.includes('timeout') || errMsg.includes('fetch failed') || errMsg.includes('429') || errMsg.includes('503') || errMsg.includes('502') || errMsg.includes('missing response') || errMsg.includes('network');
                    if (isRpcIssue && attempt + 1 < maxPokeAttempts) {
                        logTerminal(`⚠️ [RPC FAILOVER] Gas Tank poke hit RPC timeout (${errMsg.slice(0, 32)}...). Rotating to fallback RPC...`);
                        rotateReadOnlyRpcProvider(errMsg);
                        await new Promise(r => setTimeout(r, 250));
                        continue;
                    }
                    logTerminal(`⚠️ [GAS TANK POKE SKIPPED] Gas Tank error (${errMsg}). Falling back...`);
                    break;
                }
            }
        }

        // 2. Fallback to Smart Wallet or MetaMask if Gas Tank didn't seed the round
        if (!seededSuccess && activeWalletType === 'smart_wallet' && coinbaseSmartProvider) {
            if (triggerType !== 'user') {
                // Never spawn unsolicited Smart Wallet popups from background setInterval; wait for user gesture or Gas Tank
                updateMiningUIState('standby_unseeded');
                isPokingSeed = false;
                return;
            }
            logTerminal(`🌱 [AUTO-POKE] Round #${round} seed uninitialized. Poking via Smart Wallet...`);
            const iface = new ethers.Interface(window.SPACE_BUCKS_ABI || SPACE_BUCKS_ABI);
            const callData = iface.encodeFunctionData("pokeSeed()", []);
            const chainHex = '0x' + BASE_SEPOLIA_CHAIN_ID.toString(16);
            const paymasterUrl = window.BASE_SEPOLIA_CONFIG && window.BASE_SEPOLIA_CONFIG.paymasterRpcUrl;
            let pokeSponsored = false;
            let pokeAborted = false;

            if (paymasterUrl) {
                try {
                    await coinbaseSmartProvider.request({
                        method: 'wallet_sendCalls',
                        params: [{
                            version: '1.0',
                            chainId: chainHex,
                            from: userAddress,
                            calls: [{ to: tokenAddr, value: '0x0', data: callData }],
                            capabilities: { paymasterService: { url: paymasterUrl } }
                        }]
                    });
                    logTerminal(`✅ [AUTO-POKE CONFIRMED] Round #${round} entropy seeded via Sponsored Call!`);
                    seededSuccess = true;
                    pokeSponsored = true;
                    pokeFailureCount = 0;
                    lastPokeFailureTime = 0;
                    await syncOnChainState();
                } catch (sponsorErr) {
                    const errKind = classifySmartWalletCallError(sponsorErr);
                    if (errKind === 'rejected' || errKind === 'chain_unsupported') {
                        pokeAborted = true;
                        logTerminal(errKind === 'rejected'
                            ? `ℹ️ [POKE CANCELLED] Smart Wallet seed prompt cancelled by user.`
                            : `⚠️ [SMART WALLET TESTNET GATE] keys.coinbase.com rejected Base Sepolia (84532). Use Gas Tank or Syndicate Pool Mode ($0 gas).`);
                        updateMiningUIState('standby_unseeded');
                    } else {
                        logTerminal(`⚠️ [AUTO-POKE FALLBACK] Sponsored seed failed (${sponsorErr.message || 'quota reached'}). Checking self-fund...`);
                    }
                }
            }

            // Self-fund fallback for Smart Wallet if sponsorship was unavailable (skip if rejected or chain unsupported)
            if (!pokeSponsored && !pokeAborted) {
                try {
                    const readProvider = getReadOnlyRpcProvider();
                    const ethBal = await readProvider.getBalance(userAddress);
                    if (ethBal >= ethers.parseEther("0.0001")) {
                        logTerminal(`🌱 [SELF-FUND POKE] Smart Wallet funded (${parseFloat(ethers.formatEther(ethBal)).toFixed(4)} ETH). Dispatching seed...`);
                        await coinbaseSmartProvider.request({
                            method: 'wallet_sendCalls',
                            params: [{
                                version: '1.0',
                                chainId: chainHex,
                                from: userAddress,
                                calls: [{ to: tokenAddr, value: '0x0', data: callData }]
                            }]
                        });
                        logTerminal(`✅ [AUTO-POKE CONFIRMED] Round #${round} entropy seeded via Self-Funded Call!`);
                        seededSuccess = true;
                        pokeFailureCount = 0;
                        lastPokeFailureTime = 0;
                        await syncOnChainState();
                    } else {
                        logTerminal(`ℹ️ [POKE PAUSED] Smart Wallet balance is 0 ETH and Paymaster allocation exhausted. Waiting for manual seed or Gas Tank deposit.`);
                        updateMiningUIState('standby_unseeded');
                        if (triggerType === 'user') {
                            showGasExhaustionModal(
                                `Round #${round} is not yet seeded on-chain, and your Session Gas Tank + Smart Wallet have 0 ETH while Paymaster sponsorship is unavailable on Base Sepolia. Fund your Session Gas Tank or switch to Syndicate Pool Mode ($0 gas).`,
                                { title: '0 ETH in Gas Tank (Solo Seed)', subtitle: 'Round Unseeded · Gas Required to Start', icon: '⛽' }
                            );
                        }
                    }
                } catch (selfErr) {
                    console.warn("Smart wallet self-fund poke failed:", selfErr);
                    updateMiningUIState('standby_unseeded');
                    if (triggerType === 'user') {
                        showGasExhaustionModal(
                            `Unable to sponsor or self-fund pokeSeed() for Round #${round}. Fund your Session Gas Tank (~0.0002 ETH) or switch to Syndicate Pool Mode ($0 gas).`,
                            { title: '0 ETH in Gas Tank (Solo Seed)', subtitle: 'Smart Wallet Seed Failed', icon: '⛽' }
                        );
                    }
                }
            } else if (pokeAborted && triggerType === 'user') {
                showGasExhaustionModal(
                    `Smart Wallet could not seed Round #${round} on Base Sepolia (cancelled or rejected by keys.coinbase.com). Fund your Session Gas Tank (~0.0002 ETH) or switch to Syndicate Pool Mode ($0 gas).`,
                    { title: '0 ETH in Gas Tank (Solo Seed)', subtitle: 'Smart Wallet Seed Blocked', icon: '⛽' }
                );
            }
        } else if (!seededSuccess && signer && (getActiveEip1193Provider() || window.ethereum) && userAddress) {
            // Immediately ensure the Brew button is ENABLED ('standby_unseeded') so it is never stuck on 'INITIALIZING ENTROPY...'
            updateMiningUIState('standby_unseeded');

            // Check EOA ETH balance before prompting a doomed 0-ETH pokeSeed transaction
            let eoaBal = 0n;
            try {
                eoaBal = await getReadOnlyRpcProvider().getBalance(userAddress);
            } catch (_) {}
            if (eoaBal < ethers.parseEther("0.00005")) {
                logTerminal(`🛑 [POKE PAUSED] Both Gas Tank and connected wallet have 0 ETH on Base Sepolia to seed Round #${round}.`);
                if (triggerType === 'user') {
                    showGasExhaustionModal(
                        "Both your connected wallet and Session Gas Tank have 0 ETH to pay Base gas for pokeSeed(). Fund Gas Tank or switch to Syndicate Pool Mode ($0 gas).",
                        { title: '0 ETH in Gas Tank & Wallet (Solo Seed)', subtitle: 'Round Unseeded · Gas Required to Start', icon: '⛽' }
                    );
                }
                return;
            }

            // Avoid unsolicited EOA wallet popups on mobile WebViews, background reloads, or when Gas Tank is funded
            const isMobileClient = typeof navigator !== 'undefined' && /Android|webOS|iPhone|iPad|iPod|BlackBerry|IEMobile|Opera Mini/i.test(navigator.userAgent || '');
            if (triggerType !== 'user' && (isMobileClient || !hasUserGestureThisSession || bal >= ethers.parseEther("0.000015"))) {
                logTerminal(`⏳ [STANDBY] Round #${round} awaiting seed (tap '🌱 SEED ROUND & BREW' or wait for another miner/pool to seed).`);
                updateMiningUIState('standby_unseeded');
                return;
            }

            // Only auto-prompt connected wallet once per round unless the user explicitly clicked the Brew button
            if (triggerType === 'user' || lastMetaMaskPokeRound !== round) {
                lastMetaMaskPokeRound = round;
                const pInfo = getProviderDisplayInfo(getActiveEip1193Provider() || window.ethereum);
                logTerminal(`🌱 [SPARK BOUNTY] Round #${round} unseeded. Requesting ${pInfo.name} signature to poke entropy & claim ~16 $XBUX bounty...`);
                if (triggerType === 'auto') {
                    logTerminal(`💡 [${pInfo.short.toUpperCase()}] Check your ${pInfo.name} popup or notification (or click '🌱 SEED ROUND & BREW $XBUX' if popup was blocked).`);
                    playChime(true);
                }
                const badge = document.getElementById('badgeMiningStatus');
                if (badge) {
                    badge.textContent = `CHECK ${pInfo.short.toUpperCase()} (POKE SEED)...`;
                    badge.className = 'px-2.5 py-1 text-[11px] font-mono rounded-full bg-cyan-500/20 text-cyan-400 border border-cyan-500/40 animate-pulse';
                }

                // Dispatch eth_sendTransaction directly to window.ethereum with explicit gasLimit (bypassing Ethers populateTransaction hangs)
                const iface = new ethers.Interface(window.SPACE_BUCKS_ABI || SPACE_BUCKS_ABI);
                const callData = iface.encodeFunctionData("pokeSeed()", []);
                let gasHex = '0x86470'; // 550,000 safe default for multi-round catchup
                try {
                    const est = await readOnly.pokeSeed.estimateGas({ from: userAddress });
                    const padded = (est * 140n) / 100n;
                    const finalGas = padded > 550000n ? padded : 550000n;
                    gasHex = '0x' + finalGas.toString(16);
                } catch (e) {}

                const activeEip = getActiveEip1193Provider() || window.ethereum;
                const txHash = await Promise.race([
                    activeEip.request({
                        method: 'eth_sendTransaction',
                        params: [{
                            from: userAddress,
                            to: tokenAddr,
                            data: callData,
                            gas: gasHex
                        }]
                    }),
                    new Promise((_, reject) => setTimeout(() => reject(new Error(`${getActiveWalletDisplayName()} prompt timed out or popup was suppressed by browser. Click '🌱 SEED ROUND & BREW $XBUX' to open ${getActiveWalletDisplayName()}.`)), 25000))
                ]);

                logTerminal(`⏳ [TX BROADCAST] Poking round #${round} seed (Tx: ${txHash.slice(0, 10)}...)...`);
                updateMiningUIState('seeding');
                const rpcProvider = (readOnly.runner && readOnly.runner.provider) ? readOnly.runner.provider : readOnly.runner;
                const receipt = await rpcProvider.waitForTransaction(txHash, 1, 45000);
                // Ensure load-balanced RPC nodes reflect the newly mined seed before returning
                let seededRound = round;
                for (let retry = 0; retry < 8; retry++) {
                    try {
                        seededRound = Number(await readOnly.currentRound());
                        const checkSeed = await readOnly.seed(seededRound);
                        if (checkSeed && checkSeed !== '0x0000000000000000000000000000000000000000000000000000000000000000') {
                            break;
                        }
                    } catch (err) {}
                    await new Promise(r => setTimeout(r, 800));
                }

                // Verify if SparkBountyPaid event was emitted on-chain
                let earnedMetaMaskBounty = 0;
                let earnedMetaMaskRound = seededRound;
                if (receipt && receipt.logs) {
                    for (const log of receipt.logs) {
                        try {
                            const parsed = iface.parseLog(log);
                            if (parsed && parsed.name === 'SparkBountyPaid') {
                                earnedMetaMaskRound = Number(parsed.args.round);
                                earnedMetaMaskBounty = parseFloat(ethers.formatUnits(parsed.args.amount, 18));
                                break;
                            }
                        } catch (e) {}
                    }
                }

                if (earnedMetaMaskBounty > 0) {
                    logTerminal(`✅ [SPARK BOUNTY CLAIMED] Round #${earnedMetaMaskRound} seeded in block #${receipt ? receipt.blockNumber : 'confirmed'}! ~${earnedMetaMaskBounty.toFixed(2)} $XBUX minted to your wallet!`);
                    recordSparkBounty(earnedMetaMaskRound, earnedMetaMaskBounty, txHash);
                } else {
                    logTerminal(`ℹ️ [SEED NOTICE] Round #${round} seed confirmed on-chain (already seeded by another tx, 0 bounty).`);
                }
                seededSuccess = true;
                pokeFailureCount = 0;
                lastPokeFailureTime = 0;
                await syncOnChainState(true);
                refreshAccountLedger();

                // If mining is desired and we are not already inside toggleMining() or handleRoundTransition(), immediately resume brewing!
                if (isMiningDesired && !isMiningActive && !isStartingMining && !isTransitioningRound) {
                    setTimeout(() => {
                        if (isMiningDesired && !isMiningActive && !isStartingMining && !isTransitioningRound) {
                            toggleMining('auto');
                        }
                    }, 50);
                }
            }
        }
    } catch (e) {
        // Allow user to re-trigger on this round if timed out or rejected
        lastMetaMaskPokeRound = -1;
        pokeFailureCount++;
        lastPokeFailureTime = Date.now();
        console.warn("autoPokeSeedIfNeeded error:", e);
        logTerminal(`⚠️ [POKE NOTICE] ${e.reason || e.shortMessage || e.message || e}`);
        if (isMiningDesired && !isMiningActive) {
            updateMiningUIState('standby_unseeded');
        }
    } finally {
        isPokingSeed = false;
    }
}

let isAutoSubmitting = false;
let isSoloSubmissionInFlight = false;
let activeAutoSubmitPromise = null;
let lastMetaMaskSubmitRound = -1;
let pendingJitterTimeout = null;
let lastScheduledJitterRound = -1;
const autoSubmitAttemptedRounds = new Set();

function scheduleAutoSubmitWithJitter(targetRound, explicitBuffer = null) {
    if (localStorage.getItem('xbux_epoch_submitted') === 'true') return;
    if (typeof currentMiningStrategy !== 'undefined' && currentMiningStrategy !== 'solo') return;
    const activeBuffer = (explicitBuffer && explicitBuffer.length === 8) ? explicitBuffer : kmvBuffer;
    if (activeBuffer.length < 8) return;
    if (lastScheduledJitterRound === targetRound && pendingJitterTimeout) return;
    if (autoSubmitAttemptedRounds.has(targetRound)) return;

    lastScheduledJitterRound = targetRound;
    const gracePeriod = getTransitGraceSeconds();

    // Randomized Submission Jitter bounded safely inside the transit grace window
    const remainingMs = getRoundTransitRemainingMs(targetRound);
    if (remainingMs <= 3000) {
        logTerminal(`⚠️ [SUBMISSION JITTER] Less than 3s remaining in Round #${targetRound} settlement window; skipping auto-dispatch to avoid revert.`);
        return;
    }

    // Proportional safety buffer reserved exclusively for sequencer block inclusion & multi-RPC retries:
    // • 30s grace:  10s buffer (submits spread across 0–20s)
    // • 120s grace: 25s buffer (submits spread across 0–95s)
    // • 900s grace: 108s buffer (submits spread across 0–792s / 13.2 minutes)
    const safetyBufferSec = gracePeriod <= 30 
        ? 10 
        : (gracePeriod <= 120 
            ? 25 
            : Math.min(120, Math.max(60, Math.floor(gracePeriod * 0.12))));
    const safetyBufferMs = safetyBufferSec * 1000;
    const urgentThresholdMs = safetyBufferMs + 5000;

    // If tab was backgrounded or remaining window is tight, dispatch immediately without jitter!
    const isBackgrounded = typeof document !== 'undefined' && document.visibilityState === 'hidden';
    if (isBackgrounded || remainingMs <= urgentThresholdMs) {
        logTerminal(`⚡ [URGENT DISPATCH] Window tight (${(remainingMs / 1000).toFixed(1)}s remaining${isBackgrounded ? ' in background' : ''}); bypassing jitter to secure Round #${targetRound}...`);
        if (pendingJitterTimeout) clearTimeout(pendingJitterTimeout);
        pendingJitterTimeout = null;
        autoSubmitKmvWork(targetRound, activeBuffer);
        return;
    }

    const minDelayMs = gracePeriod <= 30 ? 800 : 2000;
    // BROWSER & LAPTOP SLEEP GUARD: Cap max browser jitter to 25s so browser timer throttling during overnight unattended runs cannot cause transit timeouts
    const maxBrowserJitterCapMs = Math.min(25000, Math.max(minDelayMs, (gracePeriod * 1000) - safetyBufferMs));
    const effectiveWindowMs = maxBrowserJitterCapMs;
    const maxAllowedWindowMs = Math.max(minDelayMs, Math.min(effectiveWindowMs, remainingMs - safetyBufferMs));

    // Deterministic per-(address, round) base fraction + bounded micro-jitter so refreshes don't re-roll slots
    let hash = 0;
    const seedStr = `${(userAddress || 'anon').toLowerCase()}_${targetRound}`;
    for (let i = 0; i < seedStr.length; i++) {
        hash = (Math.imul(31, hash) + seedStr.charCodeAt(i)) | 0;
    }
    const deterministicFraction = Math.abs(hash % 10000) / 10000;
    const entropy = 0.85 + (Math.random() * 0.30);
    const rawJitterMs = Math.floor(minDelayMs + (deterministicFraction * Math.max(0, maxAllowedWindowMs - minDelayMs) * entropy));
    const jitterMs = Math.max(minDelayMs, Math.min(maxAllowedWindowMs, rawJitterMs));

    const totalWindowSec = (effectiveWindowMs / 1000).toFixed(0);
    logTerminal(`🎲 [SUBMISSION JITTER] Staggering dispatch by ${(jitterMs / 1000).toFixed(1)}s (distributed across ${totalWindowSec}s of ${getTransitGraceLabel()} grace, preserving ${safetyBufferSec}s cushion)...`);
    if (pendingJitterTimeout) clearTimeout(pendingJitterTimeout);
    pendingJitterTimeout = setTimeout(() => {
        pendingJitterTimeout = null;
        if (getRoundTransitRemainingMs(targetRound) <= 3000) {
            logTerminal(`⚠️ [SUBMISSION JITTER] Window expired while pending; aborting late dispatch for Round #${targetRound}.`);
            return;
        }
        autoSubmitKmvWork(targetRound, activeBuffer);
    }, jitterMs);
}

async function autoSubmitKmvWork(targetRound, explicitBuffer = null) {
    if (isAutoSubmitting && activeAutoSubmitPromise) {
        return activeAutoSubmitPromise;
    }
    if (isSoloSubmissionInFlight) {
        logTerminal(`⏳ [AUTO-SUBMIT] Manual submission already in flight for Round #${targetRound}; skipping duplicate broadcast.`);
        return;
    }
    if (localStorage.getItem('xbux_epoch_submitted') === 'true') return;
    // In Syndicate or Hunter pool modes, work is submitted via Pool Stratum WebSocket, NOT on-chain
    if (typeof currentMiningStrategy !== 'undefined' && currentMiningStrategy !== 'solo') return;
    const payload = (explicitBuffer && explicitBuffer.length === 8) ? explicitBuffer : kmvBuffer;
    if (payload.length < 8) return;

    isAutoSubmitting = true;
    autoSubmitAttemptedRounds.add(targetRound);
    activeAutoSubmitPromise = (async () => {
    try {
        logTerminal(`⚡ [AUTO-PILOT] Round #${targetRound} transit grace window open! Auto-dispatching 8 qualifying KMV proofs...`);

        payload.sort((a, b) => {
            const valA = BigInt(a.hash);
            const valB = BigInt(b.hash);
            return valA < valB ? -1 : (valA > valB ? 1 : 0);
        });

        const nonces = payload.map(item => BigInt(item.nonce));
        const solutions = payload.map(item => item.solution);

        if (currentMode === 'live') {
            if (!userAddress || !userAddress.startsWith('0x')) {
                logTerminal(`⚠️ [AUTO-SUBMIT SKIPPED] No miner wallet connected.`);
                return;
            }

            const tokenAddr = (window.BASE_SEPOLIA_CONFIG && window.BASE_SEPOLIA_CONFIG.tokenAddress) || TESTNET_CONTRACT_ADDRESS;
            const readOnly = getLiveReadOnlyContract();
            if (typeof syncSoloVaultState === 'function') {
                await syncSoloVaultState(false).catch(() => null);
            }
            const soloRecipient = (typeof getActiveSoloRecipient === 'function') ? getActiveSoloRecipient() : userAddress;
            const useSoloVault = Boolean(
                typeof getSoloVaultFactoryAddress === 'function' &&
                getSoloVaultFactoryAddress() &&
                soloVaultState &&
                soloVaultState.predictedAddress &&
                soloRecipient &&
                soloRecipient.toLowerCase() === soloVaultState.predictedAddress.toLowerCase()
            );
            const soloVaultAbi = (typeof window !== 'undefined' && window.SOLO_VAULT_ABI) || (typeof SOLO_VAULT_ABI !== 'undefined' ? SOLO_VAULT_ABI : null);

            if (readOnly) {
                const currentSeed = await readOnly.seed(targetRound);
                if (currentSeed === '0x0000000000000000000000000000000000000000000000000000000000000000') {
                    await autoPokeSeedIfNeeded(targetRound);
                }

                // Pre-flight staticCall simulation to verify Wagner collision integrity before on-chain dispatch
                try {
                    if (useSoloVault && soloVaultState.deployedAddress && soloVaultAbi) {
                        const vaultReadOnly = new ethers.Contract(soloVaultState.deployedAddress, soloVaultAbi, getReadOnlyRpcProvider());
                        await vaultReadOnly.submitWork.staticCall(targetRound, nonces, solutions, { from: userAddress });
                    } else if (useSoloVault) {
                        await readOnly["submitWork(uint256,address,uint256[8],bytes[8])"].staticCall(
                            targetRound,
                            soloRecipient,
                            nonces,
                            solutions,
                            { from: soloRecipient }
                        );
                    } else {
                        await readOnly["submitWork(uint256,address,uint256[8],bytes[8])"].staticCall(
                            targetRound,
                            userAddress,
                            nonces,
                            solutions,
                            { from: userAddress }
                        );
                    }
                } catch (simErr) {
                    console.warn("[AUTO-PILOT] Pre-flight verification failed:", simErr);
                    const reason = simErr.reason || simErr.message || "";
                    if (reason.includes("Stage 1 collision") || reason.includes("EquiX") || reason.includes("Ordering violation") || reason.includes("Round transit buffer closed")) {
                        logTerminal(`⚠️ [STALE BUFFER RESET] Proofs were mined against prior round challenge or transit window closed. Flushing buffer to mine fresh proofs for active Round #${currentEpochRound}...`);
                        if (reason.includes("Round transit buffer closed")) {
                            recordUnsubmittedRound(targetRound);
                            setTransitBannerFeedback('expired', targetRound, `Round #${targetRound} ${getTransitGraceLabel()} settlement grace closed before on-chain submission.`);
                        } else {
                            setTransitBannerFeedback('failed', targetRound, reason || 'Equi-X pre-flight challenge mismatch.');
                        }
                        kmvBuffer = [];
                        localStorage.removeItem('xbux_kmv_buffer');
                        clearPendingTransitSubmission();
                        renderKmvTable();
                        return;
                    } else if (reason.includes("Already submitted this round")) {
                        logTerminal(`ℹ️ [ALREADY SUBMITTED] Round #${targetRound} work already recorded on-chain.`);
                        if (Number(targetRound) === Number(currentEpochRound)) {
                            localStorage.setItem('xbux_epoch_submitted', 'true');
                            localStorage.setItem('xbux_last_submitted_round', String(targetRound));
                        }
                        clearPendingTransitSubmission();
                        renderKmvTable();
                        lockSoloRoundStandby(targetRound, { armAutoResume: true });
                        return;
                    }
                    throw simErr;
                }
            }

            let submitted = false;

            if (!submitted) {
                const sw = getOrCreateSessionWallet();
                const bal = await fetchSafeBalanceWithMultiRpc(sw.address);
                const codeKind = await getRecipientCodeKind(userAddress);
                const isDeployedContract = codeKind === 'contract';
                const canGasTankVault = Boolean(
                    useSoloVault &&
                    soloVaultState.deployedAddress &&
                    soloVaultAbi &&
                    soloVaultState.submitter &&
                    sw && sw.address &&
                    soloVaultState.submitter.toLowerCase() === sw.address.toLowerCase()
                );

                // 1. Try Gas Tank first if funded (>= 0.000003 ETH)
                //    - With SoloMinerVault: requires vault deployed AND Gas Tank authorized as `submitter`.
                //    - Legacy EOA mode: requires recipient has no deployed code (per SpaceBucksToken.sol).
                if (bal >= ethers.parseEther("0.000003") && (useSoloVault ? canGasTankVault : !isDeployedContract)) {
                    const maxTankAttempts = Math.min(3, (Array.isArray(BASE_SEPOLIA_RPC_POOL) ? BASE_SEPOLIA_RPC_POOL.length : 1));
                    for (let attempt = 0; attempt < maxTankAttempts && !submitted; attempt++) {
                        try {
                            const autoRes = await withGasTankLock('autoSubmitWork', async () => {
                                const curSw = getOrCreateSessionWallet();
                                const nextNonce = await curSw.provider.getTransactionCount(curSw.address, "pending");
                                let sentTx;
                                if (useSoloVault && soloVaultState.deployedAddress) {
                                    logTerminal(`🛡️ [AUTO-PILOT VAULT] Broadcasting via Gas Tank to SoloMinerVault (${soloVaultState.deployedAddress.slice(0, 6)}...${soloVaultState.deployedAddress.slice(-4)})${attempt > 0 ? ` (retry #${attempt + 1})` : ''} (Nonce #${nextNonce})...`);
                                    const vaultWithSession = new ethers.Contract(soloVaultState.deployedAddress, soloVaultAbi, curSw);
                                    sentTx = await vaultWithSession.submitWork(targetRound, nonces, solutions, { nonce: nextNonce, gasLimit: 560000 });
                                } else {
                                    logTerminal(`⛽ [AUTO-PILOT] Broadcasting via Gas Tank (${curSw.address.slice(0, 6)}...${curSw.address.slice(-4)})${attempt > 0 ? ` (retry #${attempt + 1})` : ''} (Nonce #${nextNonce})...`);
                                    const tokenWithSession = new ethers.Contract(tokenAddr, window.SPACE_BUCKS_ABI || SPACE_BUCKS_ABI, curSw);
                                    sentTx = await tokenWithSession["submitWork(uint256,address,uint256[8],bytes[8])"](
                                        targetRound,
                                        userAddress,
                                        nonces,
                                        solutions,
                                        { nonce: nextNonce, gasLimit: 480000 }
                                    );
                                }
                                logTerminal(`⏳ [BROADCAST] Tx: ${sentTx.hash}`);
                                const sentReceipt = await waitForReceiptSafe(sentTx.hash, 25000);
                                return { tx: sentTx, receipt: sentReceipt };
                            });
                            const { tx, receipt } = autoRes;
                            logTerminal(`✅ [AUTO-SUBMIT CONFIRMED] Block #${receipt ? receipt.blockNumber : 'confirmed'} (Gas: ${receipt ? receipt.gasUsed : '160k'}). 8 KMV proofs locked! Recipient: ${soloRecipient.slice(0, 6)}...${soloRecipient.slice(-4)}.`);
                            if (receipt) inspectAndRecordSparkBountyFromReceipt(receipt, tx.hash);
                            submitted = true;
                            clearPendingTransitSubmission();
                            break;
                        } catch (tankErr) {
                            const errMsg = tankErr.reason || tankErr.shortMessage || tankErr.message || '';
                            console.warn(`Gas Tank submitWork failed (attempt ${attempt + 1}):`, tankErr);
                            if (errMsg.includes('transit buffer closed') || errMsg.includes('Already submitted') || errMsg.includes('Seed not set') || errMsg.includes('Weight limit') || errMsg.includes('Contract submissions must originate')) {
                                logTerminal(`⚠️ [GAS TANK NOTICE] On-chain check: ${errMsg}. Skipping retry.`);
                                if (errMsg.includes('Already submitted')) {
                                    clearTransitAlertForRound(targetRound);
                                    clearPendingTransitSubmission();
                                } else if (errMsg.includes('transit buffer closed') || errMsg.includes('Weight limit')) {
                                    recordUnsubmittedRound(targetRound);
                                    setTransitBannerFeedback('expired', targetRound, errMsg);
                                    clearPendingTransitSubmission();
                                } else {
                                    setTransitBannerFeedback('failed', targetRound, errMsg);
                                }
                                return;
                            }
                            const lowerErr = errMsg.toLowerCase();
                            const isNonceIssue = lowerErr.includes('replacement fee too low') || lowerErr.includes('nonce too low') || lowerErr.includes('nonce has already been used') || lowerErr.includes('already known');
                            if (isNonceIssue && attempt + 1 < maxTankAttempts) {
                                logTerminal(`⚠️ [NONCE SYNC] Gas Tank nonce collision (${errMsg.slice(0, 36)}...). Waiting for pending tx & retrying with fresh nonce...`);
                                await new Promise(r => setTimeout(r, 1500));
                                continue;
                            }
                            const isRpcIssue = errMsg.includes('408') || errMsg.includes('timeout') || errMsg.includes('fetch failed') || errMsg.includes('429') || errMsg.includes('503') || errMsg.includes('502') || errMsg.includes('missing response') || errMsg.includes('network');
                            if (isRpcIssue && attempt + 1 < maxTankAttempts) {
                                logTerminal(`⚠️ [RPC FAILOVER] Gas Tank hit RPC timeout (${errMsg.slice(0, 32)}...). Rotating to backup RPC...`);
                                rotateReadOnlyRpcProvider(errMsg);
                                await new Promise(r => setTimeout(r, 250));
                                continue;
                            }
                            logTerminal(`⚠️ [GAS TANK SUBMIT SKIPPED] Gas Tank error (${errMsg}). Falling back...`);
                            break;
                        }
                    }
                } else if (bal >= ethers.parseEther("0.000003") && isDeployedContract) {
                    const kindLabel = codeKind === 'eip7702' ? 'EIP-7702 Delegated EOA' : 'Deployed Contract';
                    logTerminal(`ℹ️ [GAS TANK SKIPPED] ${kindLabel} (${userAddress.slice(0, 6)}...) enforces msg.sender == recipient on Base Sepolia; falling back to direct wallet dispatch.`);
                }

                // 2. For Smart Wallet without usable Gas Tank: preserve pendingTransitSubmission & surface 1-tap banner (plus 0-ETH alert if dry)
                if (!submitted && activeWalletType === 'smart_wallet') {
                    setPendingTransitSubmission({ round: targetRound, buffer: payload, savedAt: Date.now() });
                    updatePendingTransitUI();
                    let smartReadiness = null;
                    try { smartReadiness = await getSoloGasReadiness({ swBal: bal }); } catch (_) {}
                    if (smartReadiness && !smartReadiness.canSelfFund && !smartReadiness.canAutoTank) {
                        logTerminal(`🛑 [0 ETH WARNING] Smart Wallet & Gas Tank have ${smartReadiness.walletEthStr} / ${smartReadiness.tankEthStr} ETH! Submission for Round #${targetRound} may fail without Paymaster sponsorship.`);
                        showGasExhaustionModal(
                            `Round #${targetRound} closed with 8/8 proofs buffered, but BOTH your Gas Tank (${smartReadiness.tankEthStr} ETH) and Smart Wallet (${smartReadiness.walletEthStr} ETH) have 0 ETH. If Base Sepolia Paymaster rejects keys.coinbase.com, tap Switch to Pool ($0) or fund gas immediately.`,
                            { title: `0 ETH in Gas Tank & Wallet (${getTransitGraceLabel()} Grace)`, subtitle: 'Solo Submission At Risk', icon: '🚨' }
                        );
                    } else {
                        logTerminal(`⏳ [ACTION NEEDED] Round #${targetRound} 8/8 proofs ready! Tap '⚡ SUBMIT ROUND PROOFS (8/8)' in The Roastery within the ${getTransitGraceLabel()} grace window.`);
                    }
                    return;
                }

                // 3. Fallback to connected EOA wallet whenever Gas Tank did not complete (empty, EIP-7702/contract-blocked, or failed)
                const fallbackProvider = getActiveEip1193Provider() || window.ethereum;
                const isMobileClient = /Android|webOS|iPhone|iPad|iPod|BlackBerry|IEMobile|Opera Mini/i.test(navigator.userAgent);
                if (!submitted && activeWalletType !== 'smart_wallet' && signer && fallbackProvider && userAddress) {
                    let userBal = 0n;
                    try {
                        userBal = await fetchSafeBalanceWithMultiRpc(userAddress);
                    } catch (_) {}

                    if (userBal < ethers.parseEther("0.00005")) {
                        setPendingTransitSubmission({ round: targetRound, buffer: payload, savedAt: Date.now() });
                        updatePendingTransitUI();
                        logTerminal(`🛑 [GAS EXHAUSTED] Wallet has 0 usable ETH (${isDeployedContract ? 'Gas Tank skipped for EIP-7702/contract address' : 'Gas Tank empty'}). Preserved Round #${targetRound} proofs in Roastery banner.`);
                        showGasExhaustionModal(
                            isDeployedContract
                                ? `Round #${targetRound} closed with 8/8 proofs buffered. Your wallet (${parseFloat(ethers.formatEther(userBal)).toFixed(5)} ETH) has 0 ETH, and Gas Tank cannot relay for ${codeKind === 'eip7702' ? 'an EIP-7702 delegated EOA' : 'a deployed contract'} on Base Sepolia (msg.sender == recipient). Fund your wallet or switch to Pool ($0).`
                                : `Round #${targetRound} closed with 8/8 proofs buffered, but BOTH your Gas Tank (${parseFloat(ethers.formatEther(bal)).toFixed(5)} ETH) and connected wallet (${parseFloat(ethers.formatEther(userBal)).toFixed(5)} ETH) have 0 ETH. Submissions cannot be broadcast without gas.`,
                            { title: '0 ETH in Wallet (Submission Blocked)', subtitle: `${getTransitGraceLabel()} Grace Window Running`, icon: '🚨' }
                        );
                    } else if (!(isMiningDesired || isMiningActive) || isMobileClient) {
                        // On Mobile WebViews (or when paused), surface 1-tap Roastery banner immediately instead of losing ~25s to a suppressed background popup
                        setPendingTransitSubmission({ round: targetRound, buffer: payload, savedAt: Date.now() });
                        updatePendingTransitUI();
                        playChime(true);
                        logTerminal(`⏳ [TAP TO SUBMIT] Round #${targetRound} 8/8 proofs ready! Tap '⚡ SUBMIT ROUND PROOFS (8/8)' in The Roastery before the ${getTransitGraceLabel()} grace countdown ends.`);
                    } else if (lastMetaMaskSubmitRound !== targetRound) {
                        lastMetaMaskSubmitRound = targetRound;
                        const pInfo = getProviderDisplayInfo(fallbackProvider);
                        const tankReason = isDeployedContract && !useSoloVault
                            ? (codeKind === 'eip7702' ? 'Gas Tank skipped (EIP-7702 EOA requires direct tx)' : 'Gas Tank skipped (contract address)')
                            : (bal >= ethers.parseEther("0.000003") ? 'Gas Tank failed' : 'Gas Tank empty');
                        logTerminal(`${pInfo.icon} [AUTO-SUBMIT] ${tankReason} — requesting ${pInfo.name} signature to submit 8 KMV proofs for Round #${targetRound}...`);
                        logTerminal(`💡 [${pInfo.short.toUpperCase()}] Confirm transaction in ${pInfo.name} (or tap '⚡ SUBMIT ROUND PROOFS (8/8)' in The Roastery if popup was blocked).`);
                        playChime(true);

                        let targetTo = tokenAddr;
                        let callData;
                        let gasHex = useSoloVault ? '0x88b80' : '0x6ddd0'; // 560k for Vault forward, 450k for direct
                        if (useSoloVault) {
                            const vReady = await ensureSoloVaultReadyForSubmit();
                            if (vReady && vReady.useVault && vReady.vaultAddress && soloVaultAbi) {
                                targetTo = vReady.vaultAddress;
                                const vIface = new ethers.Interface(soloVaultAbi);
                                callData = vIface.encodeFunctionData("submitWork", [targetRound, nonces, solutions]);
                            }
                        }
                        if (!callData) {
                            const iface = new ethers.Interface(window.SPACE_BUCKS_ABI || SPACE_BUCKS_ABI);
                            callData = iface.encodeFunctionData("submitWork(uint256,address,uint256[8],bytes[8])", [
                                targetRound,
                                userAddress,
                                nonces,
                                solutions
                            ]);
                        }
                        try {
                            if (readOnly && targetTo === tokenAddr) {
                                const est = await readOnly["submitWork(uint256,address,uint256[8],bytes[8])"].estimateGas(
                                    targetRound,
                                    userAddress,
                                    nonces,
                                    solutions,
                                    { from: userAddress }
                                );
                                const padded = (est * 135n) / 100n;
                                const finalGas = padded > 450000n ? padded : 450000n;
                                gasHex = '0x' + finalGas.toString(16);
                            } else if (targetTo !== tokenAddr && soloVaultAbi) {
                                const vRead = new ethers.Contract(targetTo, soloVaultAbi, getReadOnlyRpcProvider());
                                const est = await vRead.submitWork.estimateGas(targetRound, nonces, solutions, { from: userAddress });
                                const padded = (est * 135n) / 100n;
                                const finalGas = padded > 560000n ? padded : 560000n;
                                gasHex = '0x' + finalGas.toString(16);
                            }
                        } catch (e) {}

                        const remMs = getRoundTransitRemainingMs(targetRound);
                        const promptTimeoutMs = Math.max(7000, Math.min(22000, remMs - 4000));
                        const activeEip = fallbackProvider;
                        const txHash = await Promise.race([
                            activeEip.request({
                                method: 'eth_sendTransaction',
                                params: [{
                                    from: userAddress,
                                    to: targetTo,
                                    data: callData,
                                    gas: gasHex
                                }]
                            }),
                            new Promise((_, reject) => setTimeout(() => reject(new Error(`${pInfo.name} submitWork prompt timed out or popup was suppressed. Tap '⚡ SUBMIT ROUND PROOFS (8/8)' in The Roastery.`)), promptTimeoutMs))
                        ]);

                        logTerminal(`⏳ [BROADCAST] ${pInfo.name} Tx: ${txHash}`);
                        if (readOnly) {
                            const rpcProvider = (readOnly.runner && readOnly.runner.provider) ? readOnly.runner.provider : readOnly.runner;
                            const receipt = await rpcProvider.waitForTransaction(txHash, 1, 45000);
                            logTerminal(`✅ [AUTO-SUBMIT CONFIRMED] Block #${receipt ? receipt.blockNumber : 'confirmed'} (Gas: ${receipt ? receipt.gasUsed : 'verified'}). 8 KMV proofs locked for Round #${targetRound}!`);
                            inspectAndRecordSparkBountyFromReceipt(receipt, txHash);
                        }
                        submitted = true;
                    }
                } else if (!submitted) {
                    setPendingTransitSubmission({ round: targetRound, buffer: payload, savedAt: Date.now() });
                    updatePendingTransitUI();
                }
            }

            if (submitted) {
                clearTransitAlertForRound(targetRound);
                clearPendingTransitSubmission();
                if (Number(targetRound) === Number(currentEpochRound)) {
                    localStorage.setItem('xbux_epoch_submitted', 'true');
                }
                const prevLast = parseInt(localStorage.getItem('xbux_last_submitted_round') || '-1', 10);
                if (!Number.isInteger(prevLast) || Number(targetRound) >= prevLast) {
                    localStorage.setItem('xbux_last_submitted_round', targetRound.toString());
                }
                trackSubmittedRound(targetRound);

                playChime(true);
                await syncOnChainState();
                await updateFeeBufferUI();
                renderKmvTable();
                refreshAccountLedger(false);

                lockSoloRoundStandby(targetRound, { armAutoResume: true });
            }
        } else {
            if (Number(targetRound) === Number(currentEpochRound)) {
                localStorage.setItem('xbux_epoch_submitted', 'true');
                localStorage.setItem('xbux_last_submitted_round', targetRound.toString());
            }
            playChime(true);
            logTerminal(`⚡ [AUTO-PILOT] 8 KMV proofs auto-locked in Sandbox for Round #${targetRound}!`);
            renderKmvTable();

            lockSoloRoundStandby(targetRound, { armAutoResume: true });
        }
    } catch (err) {
        lastMetaMaskSubmitRound = -1;
        console.error("autoSubmitKmvWork error:", err);
        const errMsg = err.reason || err.shortMessage || err.message || 'Auto-submit did not complete';
        logTerminal(`⚠️ [AUTO-SUBMIT NOTICE] ${errMsg}`);
        if (currentMode === 'live' && (typeof currentMiningStrategy === 'undefined' || currentMiningStrategy === 'solo')) {
            if (isRoundTransitWindowOpen(targetRound)) {
                setPendingTransitSubmission({ round: targetRound, buffer: payload, savedAt: Date.now() });
                setTransitBannerFeedback('failed', targetRound, errMsg);
                logTerminal(`⏳ [ACTION NEEDED] Round #${targetRound} 8/8 proofs preserved! Tap '⚡ RETRY SUBMIT (8/8)' in The Roastery before grace closes.`);
            } else {
                recordUnsubmittedRound(targetRound);
                setTransitBannerFeedback('expired', targetRound, errMsg);
                clearPendingTransitSubmission();
            }
        }
    } finally {
        isAutoSubmitting = false;
        activeAutoSubmitPromise = null;
    }
    })();
    return activeAutoSubmitPromise;
}

let isClaimingRounds = false;

let isLedgerLoading = false;
let pendingLedgerRefresh = false;
let pendingLedgerManual = false;
let lastScannedSparkBlock = 0;
let lastScannedBurnBlock = 0;
let lastScannedVaultAccount = '';
let lastScannedVaultBlock = 0;

const VAULT_EVENT_IFACE = (typeof ethers !== 'undefined') ? new ethers.Interface([
    'event RoutineShareClaimed(uint256 indexed round, address indexed miner, uint256 amount)',
    'event FinderBountyClaimed(uint256 indexed round, address indexed finder, uint256 amount)',
    'event GaslessClaimSettled(uint256 indexed round, address indexed miner, uint256 netPayout, address indexed relayer, uint256 relayerFee)',
    'event GaslessFinderClaimSettled(uint256 indexed round, address indexed finder, uint256 netPayout, address indexed relayer, uint256 relayerFee)',
    'event RoundSettled(uint256 indexed round, bytes32 indexed merkleRoot, uint256 routineAmount, uint256 motherlodeAmount, address indexed finder, uint256 finderBounty)',
    'event MotherlodeCaptured(uint256 indexed round, uint32 indexed workerId, address indexed finder)'
]) : null;

async function buildPoolVaultLedgerEntries(userAddr, isManual = false) {
    const userLower = userAddr.toLowerCase();
    const poolVaultEntryMap = new Map();
    const logProvider = getReadOnlyRpcProvider();

    // A. Surface all local IndexedDB VaultCache receipts (BOTH claimed AND unclaimed)
    if (window.VaultCache) {
        try {
            const vaultReceipts = (typeof window.VaultCache.getAllReceipts === 'function')
                ? await window.VaultCache.getAllReceipts(userAddr)
                : await window.VaultCache.getUnclaimedReceipts(userAddr);

            const activeVaultSet = new Set(Object.values(POOL_REGISTRY).map(p => (p.vaultAddress || '').toLowerCase()).filter(Boolean));
            for (const rec of vaultReceipts) {
                const rawVault = (rec.vaultAddress || '').toLowerCase();
                if (!rawVault || !activeVaultSet.has(rawVault)) continue;
                const targetVault = rawVault;
                const poolLabel = getVaultDisplayLabel(targetVault);
                const poolAmt = parseFloat(ethers.formatUnits(rec.amountWei || '0', 18));
                let recStatus = rec.claimed ? 'CLAIMED' : 'UNCLAIMED';
                let recTxHash = rec.txHash || null;

                if (!rec.claimed && logProvider) {
                    try {
                        const v = new ethers.Contract(targetVault, VAULT_PERMIT_ABI, logProvider);
                        const [onChainClaimed, settlement] = await Promise.all([
                            withRpcTimeout(v.hasClaimedRoutine(rec.round, userAddr), RPC_VIEW_TIMEOUT_MS, 'hasClaimedRoutine'),
                            withRpcTimeout(v.settlements(rec.round), RPC_VIEW_TIMEOUT_MS, 'settlements')
                        ]);
                        if (onChainClaimed) {
                            recStatus = 'CLAIMED';
                            await window.VaultCache.markClaimed(rec.round, userAddr, targetVault);
                        } else if (!settlement || !settlement.settled) {
                            recStatus = 'PENDING SETTLEMENT';
                        }
                    } catch (_) {}
                }

                let feeNote = '';
                try {
                    if (rec.relayerFeeWei && BigInt(rec.relayerFeeWei) > 0n) {
                        const feeAmt = parseFloat(ethers.formatUnits(rec.relayerFeeWei, 18)).toFixed(2);
                        feeNote = ` · Gasless Relay (-${feeAmt} $XBUX fee)`;
                    }
                } catch (_) {}

                const mapKey = `${targetVault}_${rec.round}_pool_routine`;
                poolVaultEntryMap.set(mapKey, {
                    kind: 'pool_routine',
                    vaultAddress: targetVault,
                    round: rec.round,
                    type: `🤝 Pool PPLNS Work (Vault)`,
                    weight: `Verified Pool Share (${poolLabel})${feeNote}`,
                    amount: poolAmt,
                    status: recStatus,
                    timestamp: rec.round * 28800000,
                    txHash: recTxHash
                });
            }
        } catch (vErr) {
            console.warn("VaultCache ledger discovery error:", vErr);
        }
    }

    // A.1 Proactively check recent closed rounds from pool coordinator if local cache lacks them
    if (typeof queryPoolRpcOnDemand === 'function' && userAddr && typeof currentEpochRound === 'number' && currentEpochRound > 0) {
        const activeVault = getActiveVaultAddress().toLowerCase();
        const startR = Math.max(0, currentEpochRound - 10);
        const endR = currentEpochRound - 1;
        const candidateRounds = [];
        for (let r = endR; r >= startR; r--) {
            const mapKey = `${activeVault}_${r}_pool_routine`;
            if (!poolVaultEntryMap.has(mapKey)) {
                candidateRounds.push(r);
            }
        }
        if (candidateRounds.length > 0) {
            try {
                await Promise.all(candidateRounds.map(async (r) => {
                    try {
                        const proofInfo = await queryPoolRpcOnDemand("pool.get_merkle_proof", [r, userAddr], activeVault, 3500);
                        if (proofInfo && proofInfo.amount && BigInt(proofInfo.amount.toString()) > 0n) {
                            const amtWei = proofInfo.amount.toString();
                            const amtXbux = parseFloat(ethers.formatUnits(amtWei, 18));
                            const proofArr = Array.isArray(proofInfo.proof) ? proofInfo.proof : [];
                            let isClaimedOnChain = false;
                            if (logProvider) {
                                try {
                                    const v = new ethers.Contract(activeVault, VAULT_PERMIT_ABI, logProvider);
                                    isClaimedOnChain = await withRpcTimeout(v.hasClaimedRoutine(r, userAddr), 3000, 'hasClaimedRoutine');
                                } catch (_) {}
                            }
                            const recStatus = (proofInfo.claimed || isClaimedOnChain) ? 'CLAIMED' : 'UNCLAIMED';
                            if (window.VaultCache) {
                                await window.VaultCache.saveReceipt({
                                    round: r,
                                    miner: userAddr,
                                    vaultAddress: activeVault,
                                    amountWei: amtWei,
                                    merkleProof: proofArr,
                                    claimed: recStatus === 'CLAIMED'
                                }).catch(() => {});
                            }
                            const poolLabel = getVaultDisplayLabel(activeVault);
                            const mapKey = `${activeVault}_${r}_pool_routine`;
                            poolVaultEntryMap.set(mapKey, {
                                kind: 'pool_routine',
                                vaultAddress: activeVault,
                                round: r,
                                type: `🤝 Pool PPLNS Work (Vault)`,
                                weight: `Verified Pool Share (${poolLabel})`,
                                amount: amtXbux,
                                status: recStatus,
                                timestamp: r * 28800000,
                                txHash: proofInfo.claimTxHash || null
                            });
                        }
                    } catch (_) {}
                }));
            } catch (_) {}
        }
    }

    // B. Scan & persist on-chain Vault claim events across Syndicate & Hunter Vaults
    // Guarantees claimed pool rounds remain visible after IndexedDB eviction, browser switches, or direct fallback claims
    const chainId = (window.BASE_SEPOLIA_CONFIG && window.BASE_SEPOLIA_CONFIG.chainId) || BASE_SEPOLIA_CHAIN_ID;
    const contractScope = (TESTNET_CONTRACT_ADDRESS || '').toLowerCase();
    const claimsCacheKey = `xbux_vault_claims_${chainId}_${contractScope}_${userLower}`;
    const lastBlockCacheKey = `xbux_vault_last_block_${chainId}_${contractScope}_${userLower}`;

    let cachedVaultClaims = [];
    try {
        cachedVaultClaims = JSON.parse(localStorage.getItem(claimsCacheKey) || '[]');
        if (!Array.isArray(cachedVaultClaims)) cachedVaultClaims = [];
    } catch (_) { cachedVaultClaims = []; }

    if (lastScannedVaultAccount !== userLower) {
        lastScannedVaultAccount = userLower;
        lastScannedVaultBlock = parseInt(localStorage.getItem(lastBlockCacheKey) || '0', 10) || 0;
    }

    if (logProvider && VAULT_EVENT_IFACE) {
        try {
            const curBlock = await withRpcTimeout(logProvider.getBlockNumber(), RPC_VIEW_TIMEOUT_MS, 'vault getBlockNumber');
            const storedLast = parseInt(localStorage.getItem(lastBlockCacheKey) || '0', 10) || lastScannedVaultBlock || 0;
            const maxScanBlocks = isManual ? 4000 : 2500;
            const minVaultBlock = storedLast > 0
                ? Math.max(0, storedLast - 50)
                : Math.max(0, curBlock - maxScanBlocks);

            if (curBlock > minVaultBlock) {
                const paddedUser = ethers.zeroPadValue(userLower, 32);
                const topicRoutine = ethers.id('RoutineShareClaimed(uint256,address,uint256)');
                const topicFinder = ethers.id('FinderBountyClaimed(uint256,address,uint256)');
                const topicGasless = ethers.id('GaslessClaimSettled(uint256,address,uint256,address,uint256)');
                const topicGaslessFinder = ethers.id('GaslessFinderClaimSettled(uint256,address,uint256,address,uint256)');
                const topicRoundSettled = ethers.id('RoundSettled(uint256,bytes32,uint256,uint256,address,uint256)');
                const topicMotherlodeCaptured = ethers.id('MotherlodeCaptured(uint256,uint32,address)');
                const topic0List = [topicRoutine, topicFinder, topicGasless, topicGaslessFinder];
                const topic0FinderEvents = [topicRoundSettled, topicMotherlodeCaptured];

                for (const vaultMeta of KNOWN_POOL_VAULTS) {
                    try {
                        const [logsRoutine, logsFinder] = await Promise.all([
                            withRpcTimeout(
                                logProvider.getLogs({
                                    address: vaultMeta.address,
                                    topics: [topic0List, null, paddedUser],
                                    fromBlock: minVaultBlock,
                                    toBlock: curBlock
                                }),
                                RPC_VIEW_TIMEOUT_MS,
                                'vault getLogs'
                            ).catch(() => []),
                            withRpcTimeout(
                                logProvider.getLogs({
                                    address: vaultMeta.address,
                                    topics: [topic0FinderEvents, null, null, paddedUser],
                                    fromBlock: minVaultBlock,
                                    toBlock: curBlock
                                }),
                                RPC_VIEW_TIMEOUT_MS,
                                'vault finder getLogs'
                            ).catch(() => [])
                        ]);

                        for (const log of [...logsRoutine, ...logsFinder]) {
                            try {
                                const parsed = VAULT_EVENT_IFACE.parseLog(log);
                                if (!parsed) continue;
                                const roundNum = Number(parsed.args.round);
                                if (parsed.name === 'RoundSettled' || parsed.name === 'MotherlodeCaptured') {
                                    saveFinderBountyCandidate(userAddr, roundNum, vaultMeta.address, {
                                        blockNumber: log.blockNumber
                                    });
                                    continue;
                                }
                                const isFinder = parsed.name === 'FinderBountyClaimed' || parsed.name === 'GaslessFinderClaimSettled';
                                const isGasless = parsed.name === 'GaslessClaimSettled' || parsed.name === 'GaslessFinderClaimSettled';
                                const amountWei = isGasless ? parsed.args.netPayout.toString() : parsed.args.amount.toString();
                                const feeWei = isGasless ? parsed.args.relayerFee.toString() : '0';
                                const kind = isFinder ? 'pool_finder' : 'pool_routine';
                                const vaultLower = vaultMeta.address.toLowerCase();
                                if (isFinder) {
                                    saveFinderBountyCandidate(userAddr, roundNum, vaultMeta.address, {
                                        claimed: true,
                                        amountWei,
                                        txHash: log.transactionHash
                                    });
                                }

                                const existingIdx = cachedVaultClaims.findIndex(
                                    c => c.vaultAddress === vaultLower && c.round === roundNum && c.kind === kind
                                );
                                const claimRecord = {
                                    vaultAddress: vaultLower,
                                    round: roundNum,
                                    kind,
                                    isFinder,
                                    isGasless,
                                    amountWei,
                                    feeWei,
                                    txHash: log.transactionHash,
                                    blockNumber: log.blockNumber
                                };
                                if (existingIdx >= 0) {
                                    cachedVaultClaims[existingIdx] = claimRecord;
                                } else {
                                    cachedVaultClaims.push(claimRecord);
                                }

                                // Backfill real on-chain txHash and claimed state into IndexedDB VaultCache
                                if (!isFinder && window.VaultCache) {
                                    await window.VaultCache.markClaimed(roundNum, userAddr, vaultMeta.address, log.transactionHash, {
                                        amountWei,
                                        relayerFeeWei: feeWei,
                                        claimType: isGasless ? 'gasless' : 'direct'
                                    });
                                }
                            } catch (_) {}
                        }
                    } catch (_) {}
                }

                if (cachedVaultClaims.length > 300) {
                    cachedVaultClaims.sort((a, b) => (b.round - a.round));
                    cachedVaultClaims = cachedVaultClaims.slice(0, 300);
                }
                localStorage.setItem(claimsCacheKey, JSON.stringify(cachedVaultClaims));
                lastScannedVaultBlock = curBlock;
                localStorage.setItem(lastBlockCacheKey, curBlock.toString());
            }
        } catch (vaultScanErr) {
            console.warn("Vault claim event scan warning:", vaultScanErr);
        }
    }

    // Merge on-chain verified claims with VaultCache entries using canonical (vault, round, kind) key
    for (const vc of cachedVaultClaims) {
        const vaultLower = (vc.vaultAddress || getActiveVaultAddress()).toLowerCase();
        const poolLabel = getVaultDisplayLabel(vaultLower);
        const kind = vc.kind || (vc.isFinder ? 'pool_finder' : 'pool_routine');
        const mapKey = `${vaultLower}_${vc.round}_${kind}`;
        const poolAmt = parseFloat(ethers.formatUnits(vc.amountWei || '0', 18));

        let feeNote = '';
        if (vc.isGasless) {
            try {
                const feeAmt = parseFloat(ethers.formatUnits(vc.feeWei || '0', 18)).toFixed(2);
                feeNote = ` · Gasless Relay (-${feeAmt} $XBUX fee)`;
            } catch (_) {
                feeNote = ' · Gasless Relay';
            }
        }

        const existing = poolVaultEntryMap.get(mapKey);
        if (existing) {
            existing.status = 'CLAIMED';
            if (vc.txHash && /^0x[0-9a-fA-F]{64}$/.test(vc.txHash)) {
                existing.txHash = vc.txHash;
            }
            if (poolAmt > 0) existing.amount = poolAmt;
            if (feeNote && !existing.weight.includes('Gasless Relay')) {
                existing.weight += feeNote;
            }
        } else {
            poolVaultEntryMap.set(mapKey, {
                kind,
                vaultAddress: vaultLower,
                round: vc.round,
                type: vc.isFinder ? `🏆 Pool Motherlode Bounty (Vault)` : `🤝 Pool PPLNS Work (Vault)`,
                weight: `${vc.isFinder ? 'Motherlode Finder Share' : 'Verified Pool Share'} (${poolLabel})${feeNote}`,
                amount: poolAmt,
                status: 'CLAIMED',
                timestamp: vc.round * 28800000 + (vc.isFinder ? 2 : 0),
                txHash: vc.txHash || null
            });
        }
    }

    // Merge unclaimed Motherlode Finder Bounties (verified against vault.settlements(r))
    try {
        const unclaimedFinders = await getVerifiedUnclaimedFinderBounties(userAddr);
        for (const f of unclaimedFinders) {
            const vaultLower = f.vaultAddress.toLowerCase();
            const mapKey = `${vaultLower}_${f.round}_pool_finder`;
            if (!poolVaultEntryMap.has(mapKey)) {
                const poolLabel = getVaultDisplayLabel(vaultLower);
                const finderAmt = parseFloat(ethers.formatUnits(f.amountWei || '0', 18));
                poolVaultEntryMap.set(mapKey, {
                    kind: 'pool_finder',
                    vaultAddress: vaultLower,
                    round: f.round,
                    type: `🏆 Pool Motherlode Bounty (Vault)`,
                    weight: `Golden Nonce Finder (${poolLabel})`,
                    amount: finderAmt,
                    status: 'UNCLAIMED',
                    timestamp: f.round * 28800000 + 2,
                    txHash: null
                });
            }
        }
    } catch (_) {}

    return Array.from(poolVaultEntryMap.values());
}

function renderAccountLedgerRows(tbody, rawEntries) {
    if (!tbody || !Array.isArray(rawEntries) || rawEntries.length === 0) return;
    const esc = typeof escapeHtml === 'function'
        ? escapeHtml
        : (s) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
    tbody.dataset.hasLedgerRows = 'true';

    // Canonical per-round deduplication: prevents stale Pool placeholders from conflicting with Solo entries
    const dedupMap = new Map();
    for (const e of rawEntries) {
        if (!e) continue;
        const rKey = (typeof e.round === 'number') ? `r_${e.round}` : (e.txHash || `${e.type}_${e.timestamp}`);
        const existing = dedupMap.get(rKey);
        if (!existing) {
            dedupMap.set(rKey, e);
            continue;
        }
        // Priority order: on-chain claimed > on-chain verified weight > pool receipt > unsubmitted/expired > estimated placeholder
        const getPriority = (item) => {
            if (item.kind === 'solo_kmv' && item.status === 'CLAIMED') return 6;
            if (item.kind === 'solo_kmv' && item.status !== 'EXPIRED') return 5;
            if (item.kind === 'pool_routine' && item.status === 'CLAIMED') return 4;
            if (item.kind === 'pool_routine' && item.amount > 0) return 3;
            if (item.kind === 'solo_expired') return 2;
            if (item.kind === 'pool_routine') return 1;
            return 0;
        };
        if (getPriority(e) > getPriority(existing)) {
            dedupMap.set(rKey, e);
        }
    }

    let list = Array.from(dedupMap.values());
    list.sort((a, b) => {
        const timeA = a.timestamp || (typeof a.round === 'number' ? a.round * 28800000 : 0);
        const timeB = b.timestamp || (typeof b.round === 'number' ? b.round * 28800000 : 0);
        return timeB - timeA;
    });

    const MAX_LEDGER_DISPLAY = 300;
    const totalDiscoveredEntries = list.length;
    if (list.length > MAX_LEDGER_DISPLAY) {
        list = list.slice(0, MAX_LEDGER_DISPLAY);
    }

    let html = '';
    for (const e of list) {
        const safeRound = Number(e.round);
        const isSoloPending = Number.isInteger(safeRound) && (e.kind === 'solo_kmv' || (!e.kind && e.type && e.type.includes('KMV'))) && isSoloRoundClaimPending(safeRound);
        let displayStatus = isSoloPending ? 'CLAIMING...' : e.status;
        let statusClass = 'bg-neon-green/20 text-neon-green border-neon-green/40';

        if (isSoloPending) {
            statusClass = 'bg-amber-500/20 text-amber-300 border-amber-500/40 animate-pulse';
        } else if (e.status === 'UNCLAIMED') {
            statusClass = 'bg-amber-500/20 text-amber-300 border-amber-500/40';
        } else if (e.status === 'PENDING SETTLEMENT') {
            statusClass = 'bg-gray-700/40 text-gray-300 border-gray-600';
        } else if (e.status === 'TRANSIT GRACE') {
            statusClass = 'bg-indigo-500/20 text-indigo-300 border-indigo-500/40 animate-pulse';
        } else if (e.status === 'ACTIVE ROUND') {
            statusClass = 'bg-cyan-500/20 text-cyan-300 border-cyan-500/40';
        } else if (e.status === 'BURNED' || e.status === 'EXPIRED') {
            statusClass = 'bg-red-500/20 text-red-400 border-red-500/40';
        }

        const safeType = String(e.type || 'Ledger Entry');
        const safeWeight = String(e.weight || '');
        const safeAmount = Number.isFinite(Number(e.amount)) ? Number(e.amount) : 0;
        const isSpark = safeType.includes('Spark Bounty');
        const isDebit = safeAmount < 0;
        const typeClass = isDebit ? 'text-red-400 font-bold' : (isSpark ? 'text-amber-300 font-bold' : 'text-white font-bold');

        const roundLabel = (typeof e.round === 'number') ? `Round #${e.round}` : (e.round ?? '—');
        const isEstimated = e.isEstimated || e.status === 'ACTIVE ROUND' || e.status === 'TRANSIT GRACE' || e.status === 'PENDING SETTLEMENT';
        const formattedTokens = safeAmount.toLocaleString(undefined, {minimumFractionDigits: 2, maximumFractionDigits: 2});
        let amountFormatted;
        let amountColor;

        if (isDebit) {
            amountFormatted = `-${Math.abs(safeAmount).toLocaleString(undefined, {minimumFractionDigits: 2, maximumFractionDigits: 2})} $XBUX`;
            amountColor = 'text-red-400';
        } else if (e.status === 'EXPIRED') {
            amountFormatted = `0.00 $XBUX`;
            amountColor = 'text-gray-500';
        } else if (isEstimated) {
            amountFormatted = `~${formattedTokens} $XBUX (Est.)`;
            amountColor = e.status === 'TRANSIT GRACE' ? 'text-indigo-300 font-mono' : (e.status === 'PENDING SETTLEMENT' ? 'text-gray-400 font-mono' : 'text-cyan-300 font-mono');
        } else {
            amountFormatted = `+${formattedTokens} $XBUX`;
            amountColor = 'text-neon-green';
        }

        const isValidTxHash = typeof e.txHash === 'string' && /^0x[0-9a-fA-F]{64}$/.test(e.txHash);
        const txLink = isValidTxHash
            ? `<a href="${getActiveExplorerUrl()}/tx/${e.txHash}" target="_blank" class="ml-1 text-[10px] text-gray-500 hover:text-neon-cyan" title="View Tx on Basescan">🔗</a>` 
            : '';
        let collectBtn = '';
        if (isSoloPending) {
            collectBtn = `<button type="button" disabled class="ml-1.5 px-2 py-0.5 rounded bg-amber-500/30 text-amber-200 text-[10px] font-bold cursor-not-allowed opacity-80"><span class="animate-spin inline-block mr-1">⌛</span>Processing...</button>`;
        } else if (e.status === 'UNCLAIMED' && Number.isInteger(safeRound)) {
            if (e.kind === 'pool_routine') {
                const safeVaultArg = (e.vaultAddress && ethers.isAddress(e.vaultAddress))
                    ? `, '${ethers.getAddress(e.vaultAddress)}'`
                    : '';
                collectBtn = `<button type="button" onclick="this.disabled=true; this.classList.add('opacity-75','cursor-wait'); this.innerHTML='<span class=\\'animate-spin inline-block mr-1\\'>⌛</span>Opening...'; openGaslessClaimModal(${safeRound}${safeVaultArg})" class="ml-1.5 px-2 py-0.5 rounded bg-amber-400 hover:brightness-110 text-black text-[10px] font-bold cursor-pointer">⚡ Claim</button>`;
            } else if (e.kind === 'pool_finder') {
                const safeVaultArg = (e.vaultAddress && ethers.isAddress(e.vaultAddress))
                    ? `, '${ethers.getAddress(e.vaultAddress)}'`
                    : '';
                collectBtn = `<button type="button" onclick="this.disabled=true; this.classList.add('opacity-75','cursor-wait'); this.innerHTML='<span class=\\'animate-spin inline-block mr-1\\'>⌛</span>Opening...'; openFinderBountyClaimModal(${safeRound}${safeVaultArg})" class="ml-1.5 px-2 py-0.5 rounded bg-amber-300 hover:brightness-110 text-black text-[10px] font-bold cursor-pointer">🏆 Claim Bounty</button>`;
            } else if (e.kind === 'solo_kmv' || (!e.kind && e.type.includes('KMV'))) {
                collectBtn = `<button type="button" onclick="claimRounds([${safeRound}], this)" class="ml-1.5 px-2 py-0.5 rounded bg-neon-green hover:brightness-110 text-black text-[10px] font-bold cursor-pointer">⚡ Collect</button>`;
            }
        }

        html += `
            <tr class="hover:bg-cosmic-900/40 transition">
                <td class="py-2.5 ${typeClass}">${esc(safeType)}${txLink}</td>
                <td class="py-2.5 text-amber-300">${esc(roundLabel)}</td>
                <td class="py-2.5 text-gray-400 text-[11px]">${esc(safeWeight)}</td>
                <td class="py-2.5 text-right font-bold ${amountColor}">${esc(amountFormatted)}</td>
                <td class="py-2.5 text-right whitespace-nowrap">
                    <span class="px-2 py-0.5 rounded text-[10px] font-bold border ${statusClass}">${esc(displayStatus)}</span>${collectBtn}
                </td>
            </tr>
        `;
    }

    if (totalDiscoveredEntries > MAX_LEDGER_DISPLAY) {
        html += `
            <tr class="bg-cosmic-950/60 text-gray-500 text-center">
                <td colspan="5" class="py-3 text-[11px]">
                    Showing most recent 300 entries (capped for browser memory performance). Older transactions remain immutable on Base L2 blockchain.
                </td>
            </tr>
        `;
    }

    tbody.innerHTML = html;
}

async function refreshAccountLedger(isManual = false) {
    if (isLedgerLoading) {
        pendingLedgerRefresh = true;
        if (isManual) pendingLedgerManual = true;
        return;
    }
    const tbody = document.getElementById('ledgerTableBody');
    const btn = document.getElementById('btnRefreshLedger');
    const icon = document.getElementById('iconRefreshLedger');
    const text = document.getElementById('textRefreshLedger');
    if (!tbody) return;

    if (currentMode !== 'live' || !userAddress || !userAddress.startsWith('0x') || userAddress.length !== 42) {
        tbody.innerHTML = `<tr><td colspan="5" class="py-4 text-center text-gray-500">Connect your Web3 wallet on Base Sepolia to view on-chain account ledger.</td></tr>`;
        return;
    }

    const readOnly = getLiveReadOnlyContract();
    if (!readOnly) {
        tbody.innerHTML = `<tr><td colspan="5" class="py-4 text-center text-amber-400 text-xs">RPC provider unavailable. <button type="button" onclick="refreshAccountLedger(true)" class="underline font-bold cursor-pointer">Tap to Retry</button></td></tr>`;
        return;
    }

    isLedgerLoading = true;
    let ledgerSyncSucceeded = false;
    if (btn) btn.disabled = true;
    if (icon) icon.classList.add('animate-spin');
    if (text) text.textContent = 'Syncing Chain...';
    if (isManual) tbody.classList.add('opacity-60');
    if (tbody.innerHTML.includes('Click Refresh')) {
        tbody.innerHTML = `<tr><td colspan="5" class="py-4 text-center text-gray-400 text-xs animate-pulse">Syncing on-chain ledger for ${userAddress.slice(0, 6)}...${userAddress.slice(-4)}...</td></tr>`;
    }
    try {
        let curRound, closed;
        try {
            [curRound, closed] = await withRpcTimeout(
                Promise.all([readOnly.currentRound(), readOnly.closedRounds()]),
                RPC_VIEW_TIMEOUT_MS,
                'ledger currentRound/closedRounds'
            ).then(([cr, cl]) => [Number(cr), Number(cl)]);
        } catch (rpcErr) {
            if (typeof rotateReadOnlyRpcProvider === 'function') rotateReadOnlyRpcProvider();
            const retryContract = getLiveReadOnlyContract();
            if (!retryContract) throw rpcErr;
            [curRound, closed] = await withRpcTimeout(
                Promise.all([retryContract.currentRound(), retryContract.closedRounds()]),
                RPC_VIEW_TIMEOUT_MS,
                'ledger retry currentRound/closedRounds'
            ).then(([cr, cl]) => [Number(cr), Number(cl)]);
        }
        lastLedgerSyncedRound = curRound;
        lastLedgerSyncedClosedRounds = closed;

        let tracked = [];
        const submittedKey = getAccountStorageKey('submitted_rounds');
        try {
            tracked = JSON.parse(localStorage.getItem(submittedKey) || '[]');
            if (!Array.isArray(tracked)) tracked = [];
        } catch (e) { tracked = []; }

        // Scan recent 10 rounds (plus any tracked submitted rounds) to discover user weight without RPC flooding
        for (let r = Math.max(0, curRound - 10); r <= curRound; r++) {
            if (!tracked.includes(r)) tracked.push(r);
        }

            // Include SoloMinerVault address (if deployed) alongside userAddress in Multicall3 historical discovery
            const soloVaultAddrForHist = (typeof soloVaultState !== 'undefined' && soloVaultState && soloVaultState.deployedAddress) ? soloVaultState.deployedAddress : null;
            // On-chain historical discovery: recover past submitted rounds older than 10 rounds if local cache was wiped or on manual refresh
            if (curRound > 10 && (tracked.length <= 11 || isManual)) {
                try {
                    const mcAddress = (window.BASE_SEPOLIA_CONFIG && window.BASE_SEPOLIA_CONFIG.multicall3Address) || MULTICALL3_ADDRESS;
                    const tokenAddress = (window.BASE_SEPOLIA_CONFIG && window.BASE_SEPOLIA_CONFIG.tokenAddress) || TESTNET_CONTRACT_ADDRESS;
                    const mcProvider = getReadOnlyRpcProvider();
                    if (mcAddress && tokenAddress && mcProvider && window.MULTICALL3_ABI) {
                        const mc = new ethers.Contract(mcAddress, window.MULTICALL3_ABI, mcProvider);
                        const mcIface = new ethers.Interface(["function weightOf(uint256, address) view returns (uint256)"]);
                        const targetAddrs = [ethers.getAddress(userAddress.toLowerCase())];
                        if (soloVaultAddrForHist && soloVaultAddrForHist.toLowerCase() !== userAddress.toLowerCase()) {
                            targetAddrs.push(ethers.getAddress(soloVaultAddrForHist.toLowerCase()));
                        }
                        const scanLimit = Math.max(0, curRound - 300);
                        const candidateRounds = [];
                        for (let r = curRound; r >= scanLimit; r--) {
                            if (!tracked.includes(r)) candidateRounds.push(r);
                        }
                        for (const targetAddr of targetAddrs) {
                            for (let i = 0; i < candidateRounds.length; i += 50) {
                                const batch = candidateRounds.slice(i, i + 50);
                                const calls = batch.map(r => ({
                                    target: tokenAddress,
                                    allowFailure: true,
                                    callData: mcIface.encodeFunctionData("weightOf", [r, targetAddr])
                                }));
                                const results = await withRpcTimeout(mc.aggregate3(calls), 5000, 'multicall3 weightOf batch').catch(() => []);
                                for (let j = 0; j < results.length; j++) {
                                    if (results[j] && results[j].success) {
                                        try {
                                            const w = mcIface.decodeFunctionResult("weightOf", results[j].returnData)[0];
                                            if (w > 0n && !tracked.includes(batch[j])) {
                                                tracked.push(batch[j]);
                                            }
                                        } catch (_) {}
                                    }
                                }
                            }
                        }
                    }
                } catch (discErr) {
                    console.warn("Historical round discovery warning:", discErr);
                }
            }

        // Memory & Phone Safety Guard: Sort newest first and bound to most recent 300 entries
        tracked.sort((a, b) => b - a); // newest first
        if (tracked.length > 300) tracked = tracked.slice(0, 300);
        try {
            localStorage.setItem(submittedKey, JSON.stringify(tracked));
        } catch (_) {}

        let entries = [];
        let totalCredited = 0;

        // Immutable Claimed Rounds Cache (account + contract scoped): Past claimed solo rounds never change
        const tokenAddr = (window.BASE_SEPOLIA_CONFIG && window.BASE_SEPOLIA_CONFIG.tokenAddress) || TESTNET_CONTRACT_ADDRESS;
        const claimedCacheKey = `xbux_claimed_ledger_cache_${(tokenAddr || '').toLowerCase()}_${userAddress.toLowerCase()}`;
        let immutableClaimedCache = {};
        try {
            immutableClaimedCache = JSON.parse(localStorage.getItem(claimedCacheKey) || '{}');
        } catch (e) { immutableClaimedCache = {}; }
        let cacheUpdated = false;

        // 1. Process KMV Routine Mining Rounds
        const ledgerReadOnly = getLiveReadOnlyContract() || readOnly;
        for (const r of tracked) {
            // Check immutable cache first: if marked CLAIMED, it is permanently claimed on-chain
            const cEntry = immutableClaimedCache[r];
            if (cEntry && cEntry.status === 'CLAIMED') {
                let cachedAmt = (typeof cEntry.amount === 'number' && cEntry.amount > 0) ? cEntry.amount : 0;
                let cachedWeight = cEntry.weight || 'Verified Proofs (Claimed)';
                if (cachedAmt <= 0) {
                    try {
                        let prev = null;
                        if (soloVaultAddrForHist) {
                            prev = await withRpcTimeout(ledgerReadOnly.previewReward(r, soloVaultAddrForHist), RPC_VIEW_TIMEOUT_MS, 'ledger vault previewReward').catch(() => null);
                            if (prev) {
                                cachedAmt = parseFloat(ethers.formatUnits((prev.routineReward ?? prev[0]) + (prev.motherlodeReward ?? prev[1]), 18));
                            }
                        }
                        if (cachedAmt <= 0) {
                            prev = await withRpcTimeout(ledgerReadOnly.previewReward(r, userAddress), RPC_VIEW_TIMEOUT_MS, 'ledger previewReward');
                            cachedAmt = parseFloat(ethers.formatUnits((prev.routineReward ?? prev[0]) + (prev.motherlodeReward ?? prev[1]), 18));
                        }
                        cEntry.amount = cachedAmt;
                        cEntry.weight = cachedWeight;
                        immutableClaimedCache[r] = cEntry;
                        cacheUpdated = true;
                    } catch (_) {}
                }
                const cached = { ...cEntry, kind: 'solo_kmv', amount: cachedAmt, weight: cachedWeight, status: 'CLAIMED' };
                totalCredited += cached.amount;
                entries.push(cached);
                continue;
            }
            try {
                let soloLookupAddr = userAddress;
                let w = 0n;
                if (soloVaultAddrForHist) {
                    const vw = await withRpcTimeout(ledgerReadOnly.weightOf(r, soloVaultAddrForHist), RPC_VIEW_TIMEOUT_MS, 'ledger vault weightOf').catch(() => 0n);
                    if (vw > 0n) {
                        w = vw;
                        soloLookupAddr = soloVaultAddrForHist;
                    }
                }
                if (w === 0n) {
                    w = await withRpcTimeout(ledgerReadOnly.weightOf(r, userAddress), RPC_VIEW_TIMEOUT_MS, 'ledger weightOf');
                }
                if (w > 0n) {
                    const [isClaimed, totalW] = await withRpcTimeout(
                        Promise.all([ledgerReadOnly.claimed(r, soloLookupAddr), ledgerReadOnly.totalRoundWeight(r)]),
                        RPC_VIEW_TIMEOUT_MS,
                        'ledger claimed/totalRoundWeight'
                    );

                    // Fetch accurate on-chain reward calculation (V3 previewReward primary, V2 roundEmission fallback)
                    let rainBonus = 0;
                    let hasMotherlodeWinner = false;
                    let motherlodePayout = 0;
                    let totalRoundPayout = 0;
                    let resolvedViaPreview = false;

                    try {
                        const [previewRes, rain, hasM] = await withRpcTimeout(
                            Promise.all([
                                ledgerReadOnly.previewReward(r, soloLookupAddr),
                                ledgerReadOnly.roundRoutineRain(r).catch(() => 0n),
                                ledgerReadOnly.hasMotherlode(r, soloLookupAddr).catch(() => false)
                            ]),
                            RPC_VIEW_TIMEOUT_MS,
                            'ledger previewReward'
                        );
                        const routinePayout = parseFloat(ethers.formatUnits(previewRes.routineReward ?? previewRes[0], 18));
                        motherlodePayout = parseFloat(ethers.formatUnits(previewRes.motherlodeReward ?? previewRes[1], 18));
                        rainBonus = parseFloat(ethers.formatUnits(rain, 18));
                        hasMotherlodeWinner = hasM || motherlodePayout > 0;
                        totalRoundPayout = routinePayout + motherlodePayout;
                        resolvedViaPreview = true;
                    } catch (v3Err) {}

                    if (!resolvedViaPreview) {
                        let roundEm = 31963.47;
                        let siphon = 3196.35;
                        let sparkBounty = 3.20;
                        let isV3 = false;
                        try {
                            const [em, rain, spark, hasM, mPayout, mHits, throttleCheck] = await withRpcTimeout(
                                Promise.all([
                                    ledgerReadOnly.roundEmission(r),
                                    ledgerReadOnly.roundRoutineRain(r),
                                    ledgerReadOnly.roundSparkBounty(r),
                                    ledgerReadOnly.hasMotherlode(r, soloLookupAddr),
                                    ledgerReadOnly.roundMotherlodePayoutPerWinner(r),
                                    typeof ledgerReadOnly.motherlodeHits === 'function' ? ledgerReadOnly.motherlodeHits(r, soloLookupAddr).catch(() => 1n) : Promise.resolve(1n),
                                    typeof ledgerReadOnly.roundThrottleBps === 'function' ? ledgerReadOnly.roundThrottleBps(r).then(() => true).catch(() => false) : Promise.resolve(false)
                                ]),
                                RPC_VIEW_TIMEOUT_MS,
                                'ledger V2 fallback'
                            );
                            roundEm = parseFloat(ethers.formatUnits(em, 18));
                            siphon = roundEm * 0.10;
                            const parsedSpark = parseFloat(ethers.formatUnits(spark, 18));
                            sparkBounty = !isNaN(parsedSpark) ? parsedSpark : 3.20;
                            rainBonus = parseFloat(ethers.formatUnits(rain, 18));
                            hasMotherlodeWinner = hasM;
                            const hitCount = Math.max(1, Number(mHits || 1n));
                            if (hasM) motherlodePayout = parseFloat(ethers.formatUnits(mPayout, 18)) * hitCount;
                            isV3 = throttleCheck;
                        } catch (detailErr) {}

                        const baseRoutine = isV3 ? (roundEm - siphon) : (roundEm - siphon - sparkBounty);
                        const poolReward = baseRoutine + rainBonus;
                        let userShare = poolReward;
                        if (totalW > 0n) {
                            userShare = (Number(w) / Number(totalW)) * poolReward;
                        }
                        totalRoundPayout = userShare + (hasMotherlodeWinner ? motherlodePayout : 0);
                    }

                    const rainBadge = rainBonus > 0 ? ` (+${Math.round(rainBonus).toLocaleString()} Rain)` : '';
                    const motherlodeBadge = hasMotherlodeWinner ? ` 🏆 MOTHERLODE (+${motherlodePayout.toLocaleString()} $XBUX)` : '';

                    const isClosed = r < closed;
                    const isTransit = (r < curRound && r >= closed);
                    const isPermanentlyClaimed = isClaimed || (cEntry && cEntry.status === 'CLAIMED');
                    const roundStatus = isPermanentlyClaimed
                        ? 'CLAIMED'
                        : (isClosed ? 'UNCLAIMED' : (isTransit ? 'TRANSIT GRACE' : 'ACTIVE ROUND'));
                    const sharePercent = totalW > 0n ? Math.min(100, (Number(w)/Number(totalW)*100)).toFixed(1) : '100';
                    const shareQualifier = !isClosed ? (isTransit ? 'est. share · grace period' : 'live share · round in progress') : 'share';
                    const weightText = `${Number(w).toLocaleString()} weight (${sharePercent}% ${shareQualifier})${rainBadge}`;

                    const entryObj = {
                        kind: 'solo_kmv',
                        round: r,
                        type: `🎯 Solo KMV Mining${motherlodeBadge}`,
                        weight: weightText,
                        amount: totalRoundPayout,
                        status: roundStatus,
                        isEstimated: !isClosed,
                        timestamp: r * 28800000 // sorting proxy
                    };

                    entries.push(entryObj);

                    if (isPermanentlyClaimed) {
                        totalCredited += totalRoundPayout;
                        immutableClaimedCache[r] = entryObj;
                        cacheUpdated = true;
                    }
                }
            } catch (errR) {}
            // Small polite throttle to respect Base Sepolia RPC rate limits
            await new Promise(res => setTimeout(res, 20));
        }

        if (cacheUpdated) {
            try {
                localStorage.setItem(claimedCacheKey, JSON.stringify(immutableClaimedCache));
            } catch (_) {}
        }

        // 1.25. Surface active round for pool mining
        if (currentMiningStrategy !== 'solo' && userAddress && userAddress.startsWith('0x')) {
            const activeVault = getActiveVaultAddress();
            const poolLabel = getVaultDisplayLabel(activeVault);
            const poolShares = Array.isArray(poolSharesHistory) ? poolSharesHistory.length : (SANDBOX_STATE.sessionProofs || 0);
            if (isMiningActive || poolShares > 0) {
                const isClosed = curRound < closed;
                const poolStatus = isClosed ? 'TRANSIT GRACE' : 'ACTIVE ROUND';
                if (!entries.some(e => e.round === curRound && e.kind === 'pool_routine')) {
                    entries.push({
                        kind: 'pool_routine',
                        vaultAddress: activeVault,
                        round: curRound,
                        type: `🤝 Pool PPLNS Work (${poolLabel})`,
                        weight: `${poolShares} / 8 recent shares (${isMiningActive ? 'live PPLNS · round in progress' : 'recent shares'})`,
                        amount: 0,
                        status: poolStatus,
                        isEstimated: true,
                        timestamp: curRound * 28800000
                    });
                }
            }
        }

        const normAccount = userAddress.toLowerCase();
        const cachedNonSolo = (typeof lastNonSoloLedgerEntriesByAccount === 'object' && Array.isArray(lastNonSoloLedgerEntriesByAccount[normAccount]))
            ? lastNonSoloLedgerEntriesByAccount[normAccount]
            : [];

        // Progressive Render: Immediately paint updated Solo KMV rounds (preserving cached Pool/Spark/Burn entries to prevent flicker)
        if ((entries.length > 0 || cachedNonSolo.length > 0) && tbody) {
            const filteredCached = (currentMiningStrategy === 'solo')
                ? cachedNonSolo.filter(e => e.kind !== 'pool_routine' && e.kind !== 'solo_expired')
                : cachedNonSolo;
            renderAccountLedgerRows(tbody, [...entries, ...filteredCached]);
        }

        // 1.5. Discover and Add Pool Mining Settlements & Vault Receipts (Claimed + Unclaimed + On-Chain Events)
        if (userAddress && userAddress.startsWith('0x')) {
            try {
                const poolEntries = await buildPoolVaultLedgerEntries(userAddress, isManual);
                let unclaimedPoolCount = 0;
                for (const pe of poolEntries) {
                    entries.push(pe);
                    if (pe.status === 'CLAIMED') totalCredited += pe.amount;
                    if (pe.kind === 'pool_routine' && pe.status === 'UNCLAIMED') unclaimedPoolCount++;
                }
                updateLedgerUnclaimedBadge(unclaimedPoolCount);
            } catch (poolErr) {
                console.warn("Pool vault ledger discovery error:", poolErr);
                for (const ce of cachedNonSolo) {
                    if (ce && (ce.kind === 'pool_routine' || ce.kind === 'pool_finder')) {
                        entries.push(ce);
                    }
                }
            }
        }

        // 1.6. Surface locally mined Solo rounds whose 30s transit submission window expired before submission
        try {
            const unsubmittedKey = getAccountStorageKey('unsubmitted_rounds');
            const unsubmittedList = JSON.parse(localStorage.getItem(unsubmittedKey) || '[]');
            for (const ur of unsubmittedList) {
                if (typeof ur === 'number' && !entries.some(e => e.round === ur && e.kind === 'solo_kmv')) {
                    entries.push({
                        kind: 'solo_expired',
                        round: ur,
                        type: `🎯 Solo PoW Buffer (Not Submitted)`,
                        weight: `8/8 Proofs Expired Before Transit Submit`,
                        amount: 0,
                        status: 'EXPIRED',
                        timestamp: ur * 28800000
                    });
                }
            }
        } catch (_) {}

        // 2. Discover and Add Spark Bounties (Incremental Block Scan)
        const sparkKey = getAccountStorageKey('spark_bounties');
        let sparkList = [];
        try {
            sparkList = JSON.parse(localStorage.getItem(sparkKey) || '[]');
        } catch (e) { sparkList = []; }

        try {
            const logProvider = getReadOnlyRpcProvider();
            if (logProvider) {
                const curBlock = await withRpcTimeout(logProvider.getBlockNumber(), RPC_VIEW_TIMEOUT_MS, 'spark getBlockNumber');
                const topic0 = ethers.id('SparkBountyPaid(uint256,address,uint256)');
                const toMM = ethers.zeroPadValue(userAddress.toLowerCase(), 32);
                const tokenAddr = (window.BASE_SEPOLIA_CONFIG && window.BASE_SEPOLIA_CONFIG.tokenAddress) || TESTNET_CONTRACT_ADDRESS;

                const maxSparkWindow = isManual ? 4000 : 2500;
                const minSparkBlock = lastScannedSparkBlock > 0
                    ? Math.max(0, lastScannedSparkBlock - 50)
                    : Math.max(0, curBlock - maxSparkWindow);

                if (curBlock > minSparkBlock) {
                    const logs = await withRpcTimeout(
                        logProvider.getLogs({
                            address: tokenAddr,
                            topics: [topic0, null, toMM],
                            fromBlock: minSparkBlock,
                            toBlock: curBlock
                        }),
                        RPC_VIEW_TIMEOUT_MS,
                        'spark getLogs'
                    ).catch(() => []);

                    for (const log of logs) {
                        const rNum = Number(log.topics[1]);
                        const amt = parseFloat(ethers.formatUnits(log.data, 18)) || 3.20;
                        if (!sparkList.some(s => s.round === rNum)) {
                            sparkList.push({
                                round: rNum,
                                amount: amt,
                                txHash: log.transactionHash,
                                timestamp: Date.now()
                            });
                        }
                    }
                    lastScannedSparkBlock = curBlock;
                    if (sparkList.length > 300) sparkList = sparkList.slice(0, 300);
                    localStorage.setItem(sparkKey, JSON.stringify(sparkList));
                }
            }
        } catch (scanErr) {
            console.warn("Spark bounty scan warning:", scanErr);
        }

        // Add Spark Bounties into Ledger entries
        for (const spark of sparkList) {
            totalCredited += spark.amount;
            entries.push({
                round: spark.round,
                type: '⚡ JIT Spark Bounty (Entropy Seed)',
                weight: '1st Valid Seed (0.1 BPS)',
                amount: spark.amount,
                status: 'CLAIMED',
                timestamp: spark.round * 28800000 + 1 // tiebreaker
            });
        }

        // 3. Discover and Add Reservoir Sponsorship Burns (Incremental Block Scan)
        const burnKey = getAccountStorageKey('sponsorship_burns');
        let burnList = [];
        try {
            burnList = JSON.parse(localStorage.getItem(burnKey) || '[]');
        } catch (e) { burnList = []; }

        try {
            const logProvider = getReadOnlyRpcProvider();
            if (logProvider) {
                const curBlock = await withRpcTimeout(logProvider.getBlockNumber(), RPC_VIEW_TIMEOUT_MS, 'burn getBlockNumber');
                const topic0 = ethers.id('PoolSponsored(address,uint256,string,string)');
                const topic1 = ethers.zeroPadValue(userAddress.toLowerCase(), 32);
                const tokenAddr = (window.BASE_SEPOLIA_CONFIG && window.BASE_SEPOLIA_CONFIG.tokenAddress) || TESTNET_CONTRACT_ADDRESS;

                const maxBurnWindow = isManual ? 4000 : 2500;
                const minBurnBlock = lastScannedBurnBlock > 0
                    ? Math.max(0, lastScannedBurnBlock - 50)
                    : Math.max(0, curBlock - maxBurnWindow);

                if (curBlock > minBurnBlock) {
                    const logs = await withRpcTimeout(
                        logProvider.getLogs({
                            address: tokenAddr,
                            topics: [topic0, topic1],
                            fromBlock: minBurnBlock,
                            toBlock: curBlock
                        }),
                        RPC_VIEW_TIMEOUT_MS,
                        'burn getLogs'
                    ).catch(() => []);

                    const iface = new ethers.Interface([
                        'event PoolSponsored(address indexed sponsor, uint256 amount, string sponsorName, string memo)'
                    ]);
                    for (const log of logs) {
                        if (!burnList.some(b => b.txHash === log.transactionHash)) {
                            try {
                                const parsed = iface.parseLog(log);
                                burnList.push({
                                    amount: parseFloat(ethers.formatUnits(parsed.args.amount, 18)),
                                    name: parsed.args.sponsorName,
                                    memo: parsed.args.memo,
                                    txHash: log.transactionHash,
                                    block: log.blockNumber,
                                    timestamp: log.blockNumber * 2000
                                });
                            } catch (pErr) {}
                        }
                    }
                    lastScannedBurnBlock = curBlock;
                    if (burnList.length > 300) burnList = burnList.slice(0, 300);
                    localStorage.setItem(burnKey, JSON.stringify(burnList));
                }
            }
        } catch (burnErr) {
            console.warn("Sponsorship burn scan warning:", burnErr);
        }

        // Add Sponsorship Burns into Ledger entries as DEBITS
        for (const burn of burnList) {
            entries.push({
                round: 'Era #1',
                type: `🔥 Reservoir Sponsorship Burn (${burn.name || 'Benefactor'})`,
                weight: `Burned into Reservoir ("${burn.memo || 'Hydrological Reservoir'}")`,
                amount: -Math.abs(burn.amount),
                status: 'BURNED',
                txHash: burn.txHash,
                timestamp: burn.timestamp || Date.now()
            });
        }

        if (typeof lastNonSoloLedgerEntriesByAccount === 'object') {
            lastNonSoloLedgerEntriesByAccount[normAccount] = entries.filter(e => e.kind !== 'solo_kmv' && e.kind !== 'solo_expired' && (currentMiningStrategy !== 'solo' || e.kind !== 'pool_routine'));
        }

        if (entries.length === 0) {
            ledgerSyncSucceeded = true;
            tbody.innerHTML = `<tr><td colspan="5" class="py-4 text-center text-gray-500">No round submissions, spark bounties, or burns recorded yet for ${userAddress.slice(0, 6)}...${userAddress.slice(-4)}. Start brewing!</td></tr>`;
            return;
        }

        renderAccountLedgerRows(tbody, entries);
        ledgerSyncSucceeded = true;
        updateCrossWalletReminderUI().catch(() => {});
    } catch (e) {
        console.warn("refreshAccountLedger error:", e);
        if (tbody && (!tbody.innerHTML.trim() || tbody.innerHTML.includes('Loading') || tbody.innerHTML.includes('Connect your Web3') || tbody.innerHTML.includes('Click Refresh') || tbody.innerHTML.includes('Syncing on-chain'))) {
            const errMsg = (e && e.message) ? String(e.message).slice(0, 120) : 'RPC timeout';
            const escErr = typeof escapeHtml === 'function'
                ? escapeHtml(errMsg)
                : errMsg.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
            tbody.innerHTML = `<tr><td colspan="5" class="py-4 text-center text-amber-400 text-xs">Sync error: ${escErr}. <button type="button" onclick="refreshAccountLedger(true)" class="underline font-bold cursor-pointer">Tap to Retry</button></td></tr>`;
        }
    } finally {
        isLedgerLoading = false;
        if (tbody) tbody.classList.remove('opacity-60');
        if (btn) btn.disabled = false;
        if (icon) icon.classList.remove('animate-spin');
        if (text) {
            text.textContent = ledgerSyncSucceeded ? 'Synced ✅' : 'Retry Sync';
            setTimeout(() => {
                if (text && !isLedgerLoading) text.textContent = 'Refresh Ledger';
            }, 1800);
        }
        if (pendingLedgerRefresh) {
            const rerunManual = pendingLedgerManual;
            pendingLedgerRefresh = false;
            pendingLedgerManual = false;
            setTimeout(() => refreshAccountLedger(rerunManual), 50);
        }
    }
}
let lastMetaMaskClaimBatchKey = '';
async function autoCheckAndClaimClosedRounds() {
    if (isClaimingRounds || currentMode !== 'live' || !userAddress || !userAddress.startsWith('0x')) return;
    if (localStorage.getItem('xbux_auto_claim') !== 'true') return;
    const readOnly = getLiveReadOnlyContract();
    if (!readOnly) return;

    try {
        const claimable = await getUnclaimedClosedRoundsForUser(10);
        if (claimable.length === 0) return;

        const sw = getOrCreateSessionWallet();
        const bal = sw && sw.address ? await fetchSafeBalanceWithMultiRpc(sw.address) : 0n;
        const tokenAddr = (window.BASE_SEPOLIA_CONFIG && window.BASE_SEPOLIA_CONFIG.tokenAddress) || TESTNET_CONTRACT_ADDRESS;
        const isDeployedContract = await isNonDelegatedContract(userAddress);
        let claimedSuccess = false;

        // Reserve at least 0.000015 ETH in Gas Tank for time-critical submitWork/pokeSeed before spending on auto-claim
        if (bal >= ethers.parseEther("0.000015") && !isDeployedContract) {
            try {
                isClaimingRounds = true;
                logTerminal(`🎉 [AUTO-CLAIM] Detected ${claimable.length} unclaimed closed round(s): ${claimable.map(r => `#${r}`).join(', ')}. Minting rewards directly to ${userAddress.slice(0, 6)}... via Gas Tank...`);
                const tokenWithSession = new ethers.Contract(tokenAddr, window.SPACE_BUCKS_ABI || SPACE_BUCKS_ABI, sw);
                const batch = claimable.slice(0, 10);
                const dynGasLimit = BigInt(Math.min(2500000, 220000 + (batch.length - 1) * 90000));
                let receipt = null;
                let claimedRounds = batch;
                if (batch.length === 1) {
                    tx = await tokenWithSession["claim(uint256,address)"](batch[0], userAddress, { gasLimit: 220000 });
                    receipt = await waitForReceiptSafe(tx.hash, 35000);
                } else {
                    try {
                        tx = await tokenWithSession.claimBatch(batch, userAddress, { gasLimit: dynGasLimit });
                        receipt = await waitForReceiptSafe(tx.hash, 35000);
                    } catch (batchErr) {
                        console.warn("Gas Tank claimBatch failed; bisecting to per-round claims:", batchErr);
                        claimedRounds = [];
                        for (const singleRound of batch) {
                            try {
                                const stx = await tokenWithSession["claim(uint256,address)"](singleRound, userAddress, { gasLimit: 220000 });
                                const sRec = await waitForReceiptSafe(stx.hash, 25000);
                                if (sRec && sRec.status !== 0) {
                                    claimedRounds.push(singleRound);
                                }
                            } catch (_) {}
                        }
                        if (claimedRounds.length === 0) throw batchErr;
                    }
                }
                const estRoundRoutine = Number(SANDBOX_STATE.liveRoutinePool) > 0 ? Number(SANDBOX_STATE.liveRoutinePool) : 28767.12;
                const payoutEst = (claimedRounds.length * estRoundRoutine).toLocaleString(undefined, {minimumFractionDigits: 2, maximumFractionDigits: 2});
                logTerminal(`✅ [AUTO-CLAIM CONFIRMED] Round ${claimedRounds.map(r => `#${r}`).join(', ')} rewards claimed! +${payoutEst} $XBUX credited directly to your ${getActiveWalletDisplayName()}! (Tx: ${receipt.hash.slice(0, 10)}...)`);
                claimedSuccess = true;
                playChime(true);

                // Direct Cache Promotion (Bypasses Base L2 Edge RPC Read Lag)
                const claimedCacheKey = `xbux_claimed_ledger_cache_${(tokenAddr || '').toLowerCase()}_${userAddress.toLowerCase()}`;
                const resolvedKey = getAccountStorageKey('resolved_rounds');
                let localCache = {};
                let localResolved = [];
                try { localCache = JSON.parse(localStorage.getItem(claimedCacheKey) || '{}'); } catch (_) {}
                try { localResolved = JSON.parse(localStorage.getItem(resolvedKey) || '[]'); } catch (_) {}
                const resolvedSet = new Set(localResolved);
                for (const r of batch) {
                    resolvedSet.add(r);
                    if (!localCache[r]) {
                        localCache[r] = {
                            kind: 'solo_kmv',
                            round: r,
                            type: '🎯 Solo KMV Mining',
                            status: 'CLAIMED',
                            timestamp: r * 28800000
                        };
                    } else {
                        localCache[r].status = 'CLAIMED';
                    }
                }
                try {
                    localStorage.setItem(claimedCacheKey, JSON.stringify(localCache));
                    localStorage.setItem(resolvedKey, JSON.stringify(Array.from(resolvedSet).slice(-500)));
                } catch (_) {}

                await syncOnChainState();
                await updateFeeBufferUI();
                await updateClaimableRoundsUI();
                refreshAccountLedger();
            } catch (tankErr) {
                console.warn("Gas Tank claim failed, falling back to connected wallet:", tankErr);
            }
        }

        const fallbackClaimProvider = getActiveEip1193Provider() || window.ethereum;
        if (!claimedSuccess && activeWalletType === 'smart_wallet') {
            // MUTE unsolicited biometric popups for Smart Wallets; surface claim banners on Roastery + Proof Buffer.
            const estRoundRoutine = Number(SANDBOX_STATE.liveRoutinePool) > 0 ? Number(SANDBOX_STATE.liveRoutinePool) : 28767.12;
            const totalClaimableEst = (claimable.length * estRoundRoutine).toLocaleString(undefined, {minimumFractionDigits: 2, maximumFractionDigits: 2});
            console.log(`[AUTO-CLAIM MUTED] ${claimable.length} round(s) (~${totalClaimableEst} $XBUX) ready for Smart Wallet ${userAddress}. Waiting for user-initiated 1-click batch claim.`);
            await updateClaimableRoundsUI();
            return;
        } else if (!claimedSuccess && (isMiningDesired || isMiningActive) && signer && fallbackClaimProvider && userAddress) {
            const batchKey = claimable.join(',');
            if (lastMetaMaskClaimBatchKey !== batchKey) {
                lastMetaMaskClaimBatchKey = batchKey;
                isClaimingRounds = true;
                const pInfo = getProviderDisplayInfo(fallbackClaimProvider);
                const claimTankReason = isDeployedContract ? 'Gas Tank skipped (EIP-7702/contract address)' : 'Gas Tank empty';
                logTerminal(`${pInfo.icon} [AUTO-CLAIM] ${claimTankReason} — requesting ${pInfo.name} signature to claim rewards for closed Round(s) ${claimable.map(r => `#${r}`).join(', ')}...`);
                logTerminal(`💡 [${pInfo.short.toUpperCase()}] Confirm in ${pInfo.name} (or click '⚡ MINT REWARDS TO WALLET' in Proof Buffer tab if popup was blocked).`);
                playChime(true);

                const iface = new ethers.Interface(window.SPACE_BUCKS_ABI || SPACE_BUCKS_ABI);
                const batch = claimable.slice(0, 10);
                const callData = batch.length === 1
                    ? iface.encodeFunctionData("claim(uint256,address)", [batch[0], userAddress])
                    : iface.encodeFunctionData("claimBatch(uint256[],address)", [batch, userAddress]);

                const activeEip = fallbackClaimProvider;
                let txHash = null;
                let claimedWalletRounds = batch;
                try {
                    txHash = await Promise.race([
                        activeEip.request({
                            method: 'eth_sendTransaction',
                            params: [{
                                from: userAddress,
                                to: tokenAddr,
                                data: callData
                            }]
                        }),
                        new Promise((_, reject) => setTimeout(() => reject(new Error(`${pInfo.name} claim prompt timed out or popup was suppressed. You can click '⚡ MINT REWARDS TO WALLET' in the Proof Buffer tab.`)), 25000))
                    ]);
                } catch (walletBatchErr) {
                    if (walletBatchErr && walletBatchErr.code === 4001) throw walletBatchErr;
                    if (batch.length > 1) {
                        claimedWalletRounds = [];
                        for (const singleRound of batch) {
                            try {
                                const singleData = iface.encodeFunctionData("claim(uint256,address)", [singleRound, userAddress]);
                                const sHash = await activeEip.request({
                                    method: 'eth_sendTransaction',
                                    params: [{ from: userAddress, to: tokenAddr, data: singleData }]
                                });
                                txHash = sHash;
                                claimedWalletRounds.push(singleRound);
                            } catch (singleErr) {
                                if (singleErr && singleErr.code === 4001) break;
                            }
                        }
                        if (claimedWalletRounds.length === 0) throw walletBatchErr;
                    } else {
                        throw walletBatchErr;
                    }
                }
                logTerminal(`⏳ [TX BROADCAST] ${pInfo.name} Claim Tx: ${txHash.slice(0, 10)}...`);
                const rpcProvider = (readOnly.runner && readOnly.runner.provider) ? readOnly.runner.provider : readOnly.runner;
                const receipt = await rpcProvider.waitForTransaction(txHash, 1, 45000);
                logTerminal(`✅ [AUTO-CLAIM CONFIRMED] Round ${claimedWalletRounds.map(r => `#${r}`).join(', ')} rewards minted to your wallet in block #${receipt ? receipt.blockNumber : 'confirmed'}!`);
                playChime(true);

                // Direct Cache Promotion (Bypasses Base L2 Edge RPC Read Lag)
                const claimedCacheKey = `xbux_claimed_ledger_cache_${(tokenAddr || '').toLowerCase()}_${userAddress.toLowerCase()}`;
                const resolvedKey = getAccountStorageKey('resolved_rounds');
                let localCache = {};
                let localResolved = [];
                try { localCache = JSON.parse(localStorage.getItem(claimedCacheKey) || '{}'); } catch (_) {}
                try { localResolved = JSON.parse(localStorage.getItem(resolvedKey) || '[]'); } catch (_) {}
                const resolvedSet = new Set(localResolved);
                for (const r of batch) {
                    resolvedSet.add(r);
                    if (!localCache[r]) {
                        localCache[r] = {
                            kind: 'solo_kmv',
                            round: r,
                            type: '🎯 Solo KMV Mining',
                            status: 'CLAIMED',
                            timestamp: r * 28800000
                        };
                    } else {
                        localCache[r].status = 'CLAIMED';
                    }
                }
                try {
                    localStorage.setItem(claimedCacheKey, JSON.stringify(localCache));
                    localStorage.setItem(resolvedKey, JSON.stringify(Array.from(resolvedSet).slice(-500)));
                } catch (_) {}

                await syncOnChainState();
                await updateFeeBufferUI();
                await updateClaimableRoundsUI();
                refreshAccountLedger();
            }
        }
    } catch (claimErr) {
        if (!claimErr || claimErr.code !== 4001) {
            lastMetaMaskClaimBatchKey = '';
        }
        console.warn("autoCheckAndClaimClosedRounds warning:", claimErr);
    } finally {
        isClaimingRounds = false;
    }
}

async function backgroundWorkerCheck() {
    await updateFeeBufferUI();
    if (currentMode === 'live') {
        if (userAddress && userAddress.startsWith('0x')) {
            // Only auto-poke round seeds in background when mining is active/desired and not mid-transition or auto-submitting!
            if ((isMiningDesired || isMiningActive) && !isPokingSeed && !isAutoSubmitting && !isTransitioningRound) {
                await autoPokeSeedIfNeeded(currentEpochRound, 'auto');
            }
            await autoCheckAndClaimClosedRounds();
        }

        // Autonomous Reconciliation Watcher:
        // If user has pending standby auto-resume across rounds or desired mining while workers are idle, check seed with backoff and auto-resume!
        const hasPendingStandbyResume = hasPendingSoloAutoResumeForRound(currentEpochRound);
        const nowWatcher = Date.now();
        const resumeBackoffMs = autoResumeFailureCount > 0 ? Math.min(60000, 15000 * Math.pow(2, autoResumeFailureCount - 1)) : 0;
        const canRetryAutoResume = !lastAutoResumeFailureTime || (nowWatcher - lastAutoResumeFailureTime >= resumeBackoffMs);

        if ((isMiningDesired || hasPendingStandbyResume) && !isMiningActive && !isStartingMining && !isTransitioningRound && !pausedMiningForClaimModal && !isSoloRoundAutoPaused() && localStorage.getItem('xbux_epoch_submitted') !== 'true') {
            if (hasPendingStandbyResume && canRetryAutoResume) {
                await maybeAutoResumeSoloAfterStandby();
            } else if (isMiningDesired && canRetryAutoResume) {
                const readOnly = getLiveReadOnlyContract();
                if (readOnly) {
                    try {
                        const s = await withRpcTimeout(readOnly.seed(currentEpochRound), RPC_VIEW_TIMEOUT_MS, 'watcher seed');
                        if (s && s !== '0x0000000000000000000000000000000000000000000000000000000000000000') {
                            logTerminal(`🔄 [AUTONOMOUS RESUME] Round #${currentEpochRound} seed confirmed. Synchronizing live challenge...`);
                            await syncOnChainState(true);
                            stopMining(false);
                            await toggleMining('auto');
                        } else if (!isPokingSeed) {
                            updateMiningUIState('standby_unseeded');
                        }
                    } catch (e) {
                        console.warn("Reconciliation watcher error:", e);
                        rotateReadOnlyRpcProvider((e && e.message) || 'backgroundWorkerCheck error');
                    }
                }
            }
        }

        // ARGON WATCHDOG: Reclaim UI if button is stuck disabled in 'seeding' ("INITIALIZING") when no poke is in flight
        const btnMineEl = document.getElementById('btnMine');
        if (btnMineEl && btnMineEl.disabled && btnMineEl.textContent.includes('INITIALIZING') && !isPokingSeed && !isTransitioningRound) {
            const readOnly = getLiveReadOnlyContract();
            const s = readOnly ? await withRpcTimeout(readOnly.seed(currentEpochRound), RPC_VIEW_TIMEOUT_MS, 'watchdog seed').catch(() => null) : null;
            if (!s || s === '0x0000000000000000000000000000000000000000000000000000000000000000') {
                updateMiningUIState('standby_unseeded');
            } else {
                updateMiningUIState(isMiningActive ? 'brewing' : (isMiningDesired ? 'starting' : 'stopped'));
            }
        }
    }
}

// KMV Solution Buffer State (k = 8 Order Estimator)
let kmvBuffer = [];
try {
    kmvBuffer = JSON.parse(localStorage.getItem('xbux_kmv_buffer') || '[]');
} catch (e) {
    kmvBuffer = [];
}

// Canonical Mainnet 44-bit Golden Nonce ceiling: type(uint256).max >> 44
const MOTHERLODE_TARGET_BIGINT = ((1n << 256n) - 1n) >> 44n;

function isCanonicalMotherlodeDigest(digestHex) {
    if (typeof digestHex !== 'string' || !/^0x[0-9a-fA-F]+$/i.test(digestHex)) return false;
    try {
        return BigInt(digestHex) <= MOTHERLODE_TARGET_BIGINT;
    } catch (_) {
        return false;
    }
}

function countLeadingZeroBits(hash) {
    if (!hash || typeof hash !== 'string') return 0;
    const raw = hash.replace(/^0x/i, '');
    if (!/^[0-9a-fA-F]+$/.test(raw)) return 0;
    const hex = raw.length >= 64 ? raw : raw.padStart(64, '0');
    let bits = 0;
    for (let i = 0; i < hex.length; i++) {
        const nibble = parseInt(hex[i], 16);
        if (nibble === 0) {
            bits += 4;
        } else {
            bits += Math.clz32(nibble) - 28;
            break;
        }
    }
    return bits;
}

function recordKmvProof(nonce, hash, solution, challenge) {
    if (localStorage.getItem('xbux_epoch_submitted') === 'true') {
        return; // Round submission is locked on-chain; await next round
    }
    // Never accept proofs if active live round is unseeded!
    if (currentMode === 'live' && (!SANDBOX_STATE.seed || SANDBOX_STATE.seed === '0x0000000000000000000000000000000000000000000000000000000000000000')) {
        stopMining(false);
        updateMiningUIState('standby_unseeded');
        return;
    }
    // Strict Cryptographic Parity: Reject proofs mined against stale or unseeded challenges
    if (challenge && challenge.toLowerCase() !== SANDBOX_STATE.challenge.toLowerCase()) {
        console.warn("[KMV] Stale proof discarded (mined against prior challenge):", challenge);
        return;
    }
    const bits = countLeadingZeroBits(hash);
    const existingIdx = kmvBuffer.findIndex(item => item.nonce === nonce);
    if (existingIdx !== -1) return;
    const existingHashIdx = kmvBuffer.findIndex(item => item.hash.toLowerCase() === hash.toLowerCase());
    if (existingHashIdx !== -1) return;

    kmvBuffer.push({
        nonce,
        hash,
        solution,
        leadingZeroBits: bits,
        challenge: challenge || SANDBOX_STATE.challenge,
        round: currentEpochRound,
        timestamp: Date.now()
    });

    // Sort ascending by hash value (lowest digest = best quality)
    kmvBuffer.sort((a, b) => {
        const valA = BigInt(a.hash);
        const valB = BigInt(b.hash);
        return valA < valB ? -1 : (valA > valB ? 1 : 0);
    });

    // Retain only top 8
    const evicted = kmvBuffer.length > 8 ? kmvBuffer.pop() : null;

    localStorage.setItem('xbux_kmv_buffer', JSON.stringify(kmvBuffer));
    renderKmvTable();

    const rank = kmvBuffer.findIndex(item => item.nonce === nonce) + 1;
    if (rank > 0 && rank <= 8) {
        logTerminal(`🎯 [KMV BUFFER] Proof entered Slot #${rank} (${bits} zero bits). ${evicted ? `Evicted previous Slot #8.` : ''}`);
    }

    // Mandatory Auto-Submit at 00:00 (transit grace): keep upgrading top-8 digests throughout the round, and auto-dispatch at round end in Solo Mode
    const isSoloMode = (typeof currentMiningStrategy === 'undefined' || currentMiningStrategy === 'solo');
    if (isSoloMode && kmvBuffer.length === 8 && localStorage.getItem('xbux_epoch_submitted') !== 'true') {
        const configDuration = (window.BASE_SEPOLIA_CONFIG && window.BASE_SEPOLIA_CONFIG.roundDuration) || (8 * 3600);
        const duration = currentMode === 'live' ? configDuration : EPOCH_DURATION_SEC;
        const remaining = Math.max(0, duration - (Math.floor(Date.now() / 1000) - epochStartTime));
        const targetRound = (kmvBuffer[0] && typeof kmvBuffer[0].round === 'number') ? kmvBuffer[0].round : currentEpochRound;

        if (remaining <= 0 && !autoSubmitAttemptedRounds.has(targetRound)) {
            logTerminal(`⚡ [AUTO-PILOT] Round #${targetRound} at 00:00 with 8/8 proofs! Scheduling dispatch in transit grace window...`);
            scheduleAutoSubmitWithJitter(targetRound);
        } else if (!evicted) {
            logTerminal(`✅ [KMV QUOTA READY] 8/8 proofs buffered for Round #${targetRound}. Continuing to upgrade strongest digests until 00:00 transit grace auto-dispatch...`);
        }
    }
}

function clearKmvBuffer() {
    if (confirm("Reset current round KMV Solution Buffer to 0 / 8 slots?")) {
        kmvBuffer = [];
        autoPausedRound = null;
        clearSoloAutoResumeRound();
        localStorage.removeItem('xbux_kmv_buffer');
        localStorage.removeItem('xbux_epoch_submitted');
        renderKmvTable();
        logTerminal(`[KMV] Epoch Solution Buffer cleared.`);
    }
}

function renderKmvTable() {
    const tbody = document.getElementById('kmvTableBody');
    const lblCount = document.getElementById('lblKmvCount');
    const lblCutoff = document.getElementById('lblKmvCutoff');
    const lblBtnSubmit = document.getElementById('lblBtnSubmitCount');
    const lblQuickSubmit = document.getElementById('lblQuickSubmitCount');
    const isSubmitted = localStorage.getItem('xbux_epoch_submitted') === 'true';
    const isPool = typeof currentMiningStrategy !== 'undefined' && currentMiningStrategy !== 'solo';

    const tabKmvEl = document.getElementById('tabKmv');
    if (tabKmvEl) {
        if (isPool) {
            tabKmvEl.innerHTML = `<span>🤝 Pool Stream (<span id="lblQuickSubmitCount">${poolRoundAcceptedShares}</span> shares)</span>`;
        } else {
            tabKmvEl.innerHTML = `<span>🎯 Proof Buffer (<span id="lblQuickSubmitCount">${kmvBuffer.length}</span>/8)</span>`;
        }
    }

    const bannerKmvInfo = document.getElementById('bannerKmvInfo');
    const iconKmvInfo = document.getElementById('iconKmvInfo');
    if (bannerKmvInfo) {
        if (isPool) {
            if (iconKmvInfo) iconKmvInfo.textContent = '🤝';
            bannerKmvInfo.innerHTML = `<span class="text-amber-300 font-bold">${currentMiningStrategy.toUpperCase()} Pool Active:</span> Proofs are automatically streamed in real time to the pool coordinator over WebSocket. The pool relayer aggregates top proofs from all miners and submits them to Base Sepolia on your behalf (<span class="text-neon-green font-bold">0 ETH gas spent</span>). Claim your settled rewards anytime via the EIP-712 Permit Claim button!`;
        } else {
            if (iconKmvInfo) iconKmvInfo.textContent = '⚖️';
            bannerKmvInfo.innerHTML = `<span class="text-amber-300 font-bold">How the KMV Buffer Works:</span> During the 8-hour round, your device retains its <span class="text-neon-cyan font-bold">8 lowest (strongest) hash digests</span>. When the round closes, only these 8 proofs are submitted on-chain (<span class="text-neon-green">1 single batch transaction instead of thousands</span>), allowing the contract to mathematically verify your exact relative hashrate with zero chain bloat.`;
        }
    }

    if (lblBtnSubmit) lblBtnSubmit.textContent = isPool ? poolRoundAcceptedShares : kmvBuffer.length;
    if (lblQuickSubmit) lblQuickSubmit.textContent = isPool ? poolRoundAcceptedShares : kmvBuffer.length;

    const btnSubmit = document.getElementById('btnSubmitKmvWork');
    if (btnSubmit) {
        if (isPool) {
            btnSubmit.innerHTML = `<span>⚡ POOL RELAYER ACTIVE (${poolRoundAcceptedShares} ROUND / ${poolAcceptedShares} SESSION)</span>`;
            btnSubmit.className = 'px-5 py-2.5 rounded-xl bg-cosmic-700 text-neon-green font-mono font-bold text-xs cursor-default border border-neon-green/40 flex items-center space-x-2';
            btnSubmit.disabled = true;
        } else if (isSubmitted) {
            btnSubmit.innerHTML = `<span>✅ SUBMITTED (ROUND LOCKED)</span>`;
            btnSubmit.className = 'px-5 py-2.5 rounded-xl bg-cosmic-700 text-gray-400 font-mono font-bold text-xs cursor-not-allowed border border-cosmic-600 flex items-center space-x-2';
            btnSubmit.disabled = true;
        } else if (kmvBuffer.length < 8) {
            btnSubmit.innerHTML = `<span>BUFFER ACCUMULATING (${kmvBuffer.length}/8)</span>`;
            btnSubmit.className = 'px-5 py-2.5 rounded-xl bg-cosmic-700/60 text-gray-400 font-mono font-bold text-xs cursor-not-allowed border border-cosmic-600/50 flex items-center space-x-2';
            btnSubmit.disabled = true;
        } else {
            btnSubmit.innerHTML = `<span>MANUAL SUBMIT (8/8)</span>`;
            btnSubmit.className = 'px-5 py-2.5 rounded-xl bg-gradient-to-r from-neon-green to-emerald-600 hover:brightness-110 active:scale-95 text-black font-mono font-bold text-xs tracking-wider transition shadow-lg shadow-neon-green/20 flex items-center space-x-2 cursor-pointer';
            btnSubmit.disabled = false;
        }
    }

    if (!tbody) return;

    if (lblCount) {
        lblCount.textContent = isPool ? `${poolRoundAcceptedShares} Round (${poolAcceptedShares} Session) / ${poolRejectedShares} Rejected` : `${kmvBuffer.length} / 8`;
    }
    if (lblCutoff) {
        if (isPool) {
            lblCutoff.textContent = `Worker ID #${poolWorkerId || '1'} (Auto-Relayed)`;
        } else if (kmvBuffer.length === 8) {
            lblCutoff.textContent = `${kmvBuffer[7].hash.slice(0, 10)}... (${kmvBuffer[7].leadingZeroBits}b)`;
        } else {
            lblCutoff.textContent = `Awaiting 8 proofs`;
        }
    }

    let html = '';
    for (let i = 0; i < 8; i++) {
        const item = isPool ? poolSharesHistory[i] : kmvBuffer[i];
        if (item) {
            const isRank1 = i === 0;
            const isRank8 = i === 7;
            const rankLabel = isPool
                ? `Share #${i + 1}`
                : (isRank1 ? '🥇 Slot #1 (Best)' : (isRank8 ? '🎯 Slot #8 (Cutoff)' : `Slot #${i + 1}`));
            const badgeColor = isPool
                ? 'bg-amber-500/20 text-amber-300 border-amber-500/40'
                : (isRank1 ? 'bg-amber-500/20 text-amber-300 border-amber-500/40' : (isRank8 ? 'bg-cyan-500/20 text-cyan-300 border-cyan-500/40' : 'bg-cosmic-700 text-gray-300 border-cosmic-600'));

            const statusBadge = isPool
                ? (item.status === 'ACCEPTED'
                    ? '<span class="px-2 py-0.5 rounded bg-neon-green/10 text-neon-green border border-neon-green/30 text-[10px] font-bold">ACCEPTED</span>'
                    : (item.status === 'REJECTED'
                        ? '<span class="px-2 py-0.5 rounded bg-rose-500/10 text-rose-400 border border-rose-500/30 text-[10px] font-bold">REJECTED</span>'
                        : '<span class="px-2 py-0.5 rounded bg-amber-500/10 text-amber-300 border border-amber-500/30 text-[10px] font-bold">STREAMING</span>'))
                : '<span class="px-2 py-0.5 rounded bg-neon-green/10 text-neon-green border border-neon-green/30 text-[10px] font-bold">BUFFERED</span>';

            html += `
                <tr class="hover:bg-cosmic-700/30 transition">
                    <td class="py-2.5 px-3">
                        <span class="px-2 py-0.5 rounded text-[10px] font-bold border ${badgeColor}">${rankLabel}</span>
                    </td>
                    <td class="py-2.5 px-3">
                        <span class="text-neon-cyan font-bold">${item.leadingZeroBits} zero bits</span>
                    </td>
                    <td class="py-2.5 px-3 font-mono">
                        <code class="text-amber-300 text-[11px]">${item.hash.slice(0, 18)}...${item.hash.slice(-8)}</code>
                    </td>
                    <td class="py-2.5 px-3 text-white font-mono">
                        #${item.nonce}
                    </td>
                    <td class="py-2.5 px-3 text-right">
                        ${statusBadge}
                    </td>
                </tr>
            `;
        } else {
            const emptyLabel = isPool ? 'Empty — Streaming to pool...' : 'Empty — Brewing for proof...';
            const awaitingBadge = isPool ? 'STREAMING' : 'AWAITING';
            html += `
                <tr class="opacity-50">
                    <td class="py-2.5 px-3">
                        <span class="px-2 py-0.5 rounded text-[10px] bg-cosmic-800 text-gray-500 border border-cosmic-700">Slot #${i + 1}</span>
                    </td>
                    <td class="py-2.5 px-3 text-gray-600">—</td>
                    <td class="py-2.5 px-3 text-gray-600 italic">${emptyLabel}</td>
                    <td class="py-2.5 px-3 text-gray-600">—</td>
                    <td class="py-2.5 px-3 text-right">
                        <span class="px-2 py-0.5 rounded bg-cosmic-800 text-gray-500 text-[10px]">${awaitingBadge}</span>
                    </td>
                </tr>
            `;
        }
    }
    tbody.innerHTML = html;
}

async function submitPendingTransitWork() {
    const pending = getPendingTransitSubmission();
    if (!pending) {
        updatePendingTransitUI();
        alert(`No pending transit submission found (the ${getTransitGraceLabel()} settlement grace window may have expired).`);
        return;
    }
    if (!isRoundTransitWindowOpen(pending.round)) {
        recordUnsubmittedRound(pending.round);
        clearPendingTransitSubmission();
        alert(`Round #${pending.round} ${getTransitGraceLabel()} settlement grace window has closed. Start mining or switch to Pool Mode ($0 gas) for automatic submissions.`);
        return;
    }
    await submitProofPayloadNow(pending.round, pending.buffer, { skipEarlyConfirm: true, fromTransitBanner: true });
}

async function submitKmvWorkNow() {
    if (localStorage.getItem('xbux_epoch_submitted') === 'true') {
        alert("⚠️ SUBMISSION LOCKED\n\nYou have already submitted your work for this round.\n\nThe smart contract enforces exactly 1 submission per round. Next round opens shortly.");
        return;
    }

    if (kmvBuffer.length < 8) {
        alert(`⚠️ KMV BUFFER INCOMPLETE (${kmvBuffer.length}/8)\n\nThe smart contract requires a complete set of exactly 8 qualifying solutions (uint256[8]) to compute your unbiased hashrate order weight.\n\nPlease keep mining until all 8 buffer slots are filled before submitting to Base L2!`);
        return;
    }

    // Sort ascending by hash value to guarantee strictly increasing digests d[0] < d[1] < ... < d[7]
    kmvBuffer.sort((a, b) => {
        const valA = BigInt(a.hash);
        const valB = BigInt(b.hash);
        return valA < valB ? -1 : (valA > valB ? 1 : 0);
    });

    const targetRound = (kmvBuffer[0] && typeof kmvBuffer[0].round === 'number') ? kmvBuffer[0].round : currentEpochRound;
    await submitProofPayloadNow(targetRound, [...kmvBuffer], { skipEarlyConfirm: false, fromTransitBanner: false });
}

async function submitProofPayloadNow(targetRound, proofPayload, { skipEarlyConfirm = false, fromTransitBanner = false } = {}) {
    hasUserGestureThisSession = true;
    if (isSoloSubmissionInFlight) {
        logTerminal(`⏳ [SUBMIT] Submission already in progress for Round #${targetRound}.`);
        return;
    }
    if (isAutoSubmitting && activeAutoSubmitPromise) {
        logTerminal(`⏳ [SUBMIT] Auto-submit in progress — waiting for completion before manual dispatch...`);
        try { await activeAutoSubmitPromise; } catch (_) {}
        if (localStorage.getItem('xbux_epoch_submitted') === 'true' && !fromTransitBanner) return;
    }
    if (pendingJitterTimeout) {
        clearTimeout(pendingJitterTimeout);
        pendingJitterTimeout = null;
    }

    const proofCount = proofPayload.length;
    const bestProof = proofPayload[0];
    const cutoffProof = proofPayload[proofPayload.length - 1];

    if (currentMode === 'live') {
        const activeEip1193 = (activeWalletType === 'smart_wallet' && coinbaseSmartProvider)
            ? coinbaseSmartProvider
            : (window.ethereum || null);

        if (!activeEip1193 && !signer) {
            alert("Web3 wallet not detected. Please connect your Base Smart Wallet or MetaMask before submitting work.");
            openWalletModal();
            return;
        }

        if (!signer || !userAddress) {
            if (activeWalletType === 'smart_wallet') {
                await connectCoinbaseSmartWallet();
            } else {
                await connectWallet();
            }
            if (!signer || !userAddress) {
                alert("Please connect your wallet to submit work on Base Sepolia.");
                return;
            }
        }

        if (provider && activeWalletType !== 'smart_wallet') {
            try {
                const network = await provider.getNetwork();
                if (Number(network.chainId) !== BASE_SEPOLIA_CHAIN_ID && activeEip1193.request) {
                    try {
                        await activeEip1193.request({
                            method: 'wallet_switchEthereumChain',
                            params: [{ chainId: '0x' + BASE_SEPOLIA_CHAIN_ID.toString(16) }]
                        });
                    } catch (switchErr) {
                        alert(`Please switch your wallet to Base Sepolia (Chain ID ${BASE_SEPOLIA_CHAIN_ID}) to submit work.`);
                        return;
                    }
                }
            } catch (netErr) {
                console.warn("Network check error:", netErr);
            }
        }

        // Verify that proofs belong to the target round on-chain challenge
        const readOnly = getLiveReadOnlyContract();
        if (readOnly) {
            try {
                if (typeof syncSoloVaultState === 'function') {
                    await syncSoloVaultState(false).catch(() => null);
                }
                const soloChallengeRecipient = (typeof getActiveSoloRecipient === 'function') ? getActiveSoloRecipient() : userAddress;
                const targetChallenge = await readOnly["challenge(uint256,address)"](targetRound, soloChallengeRecipient);
                const mismatch = proofPayload.some(p => p.challenge && p.challenge.toLowerCase() !== targetChallenge.toLowerCase());
                if (mismatch) {
                    alert(`⚠️ CHALLENGE MISMATCH DETECTED\n\nSome proofs in your buffer were mined against an unseeded or previous round challenge.\n\nClearing stale buffer so you can brew fresh, verified proofs for Round #${currentEpochRound}.`);
                    if (fromTransitBanner) {
                        clearPendingTransitSubmission();
                    } else {
                        kmvBuffer = [];
                        localStorage.removeItem('xbux_kmv_buffer');
                        renderKmvTable();
                    }
                    return;
                }
            } catch (errC) {
                console.warn("Challenge check error:", errC);
            }
        }
    }

    if (!skipEarlyConfirm) {
        // 3X WARNING SAFEGUARD (HARD-LOCKED): On-chain immutable invariant requires weightOf[r][recipient] == 0.
        // Submitting early locks the miner's round score and permanently prevents submitting higher-quality proofs or Motherlode discoveries.

        // PROMPT 1 OF 3: Primary Warning (No More Submissions Allowed)
        const step1 = confirm(
            `⚠️ WARNING: NO MORE SUBMITS ALLOWED THIS ROUND [Step 1 of 3]\n\n` +
            `You are about to manually submit ${proofCount} of 8 candidate proofs to Base L2.\n\n` +
            `CRITICAL: Once submitted, your work for this round is permanently locked on-chain. Any additional or better blocks (including rare Motherlode discoveries) found later in this round CANNOT be submitted.\n\n` +
            `Click OK to proceed, or Cancel to keep brewing.`
        );
        if (!step1) return;

        // PROMPT 2 OF 3: Proof Details & Finality Check
        const step2 = confirm(
            `⚠️ WARNING: NO MORE SUBMITS ALLOWED THIS ROUND [Step 2 of 3]\n\n` +
            `Are you SURE you want to finalize your round submission early?\n\n` +
            `• Proofs Being Submitted: ${proofCount} / 8\n` +
            `• Best Quality (Slot #1): ${bestProof.leadingZeroBits} zero bits\n` +
            `• Cutoff Quality (Slot #${proofCount}): ${cutoffProof.leadingZeroBits} zero bits\n` +
            `• Network: ${currentMode === 'live' ? 'Base Sepolia Testnet (Chain ID 84532)' : 'Instant Sandbox'}\n\n` +
            `If you leave this tab open, your device will auto-submit at round close anyway.\n\n` +
            `Click OK to continue to final confirmation.`
        );
        if (!step2) return;

        // PROMPT 3 OF 3: Final Irreversible Broadcast
        const step3 = confirm(
            `🚨 WARNING: NO MORE SUBMITS ALLOWED THIS ROUND [Step 3 of 3]\n\n` +
            `LAST CHANCE: Broadcast ${proofCount} proof(s) to ${currentMode === 'live' ? 'Base Sepolia L2' : 'Sandbox'} now?\n\n` +
            `THIS TRANSACTION IS PERMANENT. NO FURTHER SUBMISSIONS WILL BE PERMITTED FOR THIS ROUND.\n\n` +
            `Click OK to execute on-chain transaction.`
        );
        if (!step3) return;
    }

    if (currentMode === 'live') {
        isSoloSubmissionInFlight = true;
        autoSubmitAttemptedRounds.add(targetRound);
        const btnSubmit = document.getElementById('btnSubmitKmvWork');
        const btnTransit = document.getElementById('btnRoasterySubmitTransit');
        if (btnSubmit && !fromTransitBanner) {
            btnSubmit.innerHTML = `<span>⏳ BROADCASTING TO BASE L2...</span>`;
            btnSubmit.disabled = true;
        }
        if (btnTransit && fromTransitBanner) {
            btnTransit.textContent = '⏳ SUBMITTING...';
            btnTransit.disabled = true;
        }

        try {
            logTerminal(`🚀 [BROADCAST] Preparing 8 KMV proofs for Round #${targetRound}...`);
            const nonces = proofPayload.map(item => BigInt(item.nonce));
            const solutions = proofPayload.map(item => item.solution);

            const tokenAddr = (window.BASE_SEPOLIA_CONFIG && window.BASE_SEPOLIA_CONFIG.tokenAddress) || TESTNET_CONTRACT_ADDRESS;
            const tokenWithSigner = new ethers.Contract(tokenAddr, window.SPACE_BUCKS_ABI || SPACE_BUCKS_ABI, signer);
            const paymasterUrl = window.BASE_SEPOLIA_CONFIG && window.BASE_SEPOLIA_CONFIG.paymasterRpcUrl;
            if (typeof syncSoloVaultState === 'function') {
                await syncSoloVaultState(false).catch(() => null);
            }
            const manualSoloRecipient = (typeof getActiveSoloRecipient === 'function') ? getActiveSoloRecipient() : userAddress;
            const manualUseSoloVault = Boolean(
                typeof getSoloVaultFactoryAddress === 'function' &&
                getSoloVaultFactoryAddress() &&
                soloVaultState &&
                soloVaultState.predictedAddress &&
                manualSoloRecipient &&
                manualSoloRecipient.toLowerCase() === soloVaultState.predictedAddress.toLowerCase()
            );
            const manualVaultAbi = (typeof window !== 'undefined' && window.SOLO_VAULT_ABI) || (typeof SOLO_VAULT_ABI !== 'undefined' ? SOLO_VAULT_ABI : null);

            // Ensure round is seeded on-chain; if not seeded yet, poke it automatically!
            const readOnly = getLiveReadOnlyContract();
            if (readOnly) {
                try {
                    const currentSeed = await readOnly.seed(targetRound);
                    if (currentSeed === '0x0000000000000000000000000000000000000000000000000000000000000000') {
                        await autoPokeSeedIfNeeded(targetRound, 'user');
                        const refreshedSeed = await readOnly.seed(targetRound);
                        if (refreshedSeed === '0x0000000000000000000000000000000000000000000000000000000000000000' && signer && activeWalletType !== 'smart_wallet') {
                            logTerminal(`🌱 [AUTO-POKE] Round #${targetRound} seed uninitialized. Initializing entropy...`);
                            const pokeTx = await tokenWithSigner.pokeSeed();
                            await pokeTx.wait();
                            logTerminal(`✅ [AUTO-POKE CONFIRMED] Round #${targetRound} seed successfully set!`);
                            await syncOnChainState();
                        }
                    }
                } catch (pokeErr) {
                    console.warn("Auto-poke seed notice:", pokeErr);
                }
            }

            // Pre-flight staticCall simulation with explicit { from } (verifies proofs before deploying vault on first submit)
            try {
                const simTarget = readOnly || tokenWithSigner;
                if (manualUseSoloVault && soloVaultState.deployedAddress && manualVaultAbi) {
                    const vRead = new ethers.Contract(soloVaultState.deployedAddress, manualVaultAbi, getReadOnlyRpcProvider());
                    await vRead.submitWork.staticCall(targetRound, nonces, solutions, { from: userAddress });
                } else if (manualUseSoloVault) {
                    await simTarget["submitWork(uint256,address,uint256[8],bytes[8])"].staticCall(
                        targetRound,
                        manualSoloRecipient,
                        nonces,
                        solutions,
                        { from: manualSoloRecipient }
                    );
                } else {
                    await simTarget["submitWork(uint256,address,uint256[8],bytes[8])"].staticCall(
                        targetRound,
                        userAddress,
                        nonces,
                        solutions,
                        { from: userAddress }
                    );
                }
            } catch (simErr) {
                console.warn("Pre-flight submission check failed:", simErr);
                const reason = simErr.reason || simErr.message || "";
                if (reason.includes("Round transit buffer closed")) {
                    alert(`⚠️ ROUND #${targetRound} TRANSIT BUFFER CLOSED\n\nBy the time all 8 proofs were assembled, Round #${targetRound} closed on Base Sepolia.\n\nYour buffer will now reset for active Round #${currentEpochRound} so you can mine fresh solutions!`);
                    recordUnsubmittedRound(targetRound);
                    setTransitBannerFeedback('expired', targetRound, `Round #${targetRound} 30s transit buffer closed on-chain before submission.`);
                    clearPendingTransitSubmission();
                    if (!fromTransitBanner) {
                        kmvBuffer = [];
                        localStorage.removeItem('xbux_kmv_buffer');
                        renderKmvTable();
                    }
                    return;
                } else if (reason.includes("Already submitted this round")) {
                    alert(`⚠️ ALREADY SUBMITTED FOR ROUND #${targetRound}\n\nYou have already submitted work for Round #${targetRound}. The smart contract permits 1 submission per round.`);
                    clearPendingTransitSubmission();
                    if (!fromTransitBanner && Number(targetRound) === Number(currentEpochRound)) {
                        localStorage.setItem('xbux_epoch_submitted', 'true');
                        localStorage.setItem('xbux_last_submitted_round', String(targetRound));
                        renderKmvTable();
                    }
                    lockSoloRoundStandby(targetRound, { armAutoResume: true });
                    return;
                } else if (reason.includes("Stage 1 collision") || reason.includes("EquiX") || reason.includes("Ordering violation")) {
                    alert(`⚠️ STALE CHALLENGE DETECTED\n\n${simErr.reason || "Equi-X verification failed"}.\n\nThese proofs were mined while the round seed was still updating on Base Sepolia. Your buffer will now be reset so you can brew fresh, verified proofs for Round #${currentEpochRound}.`);
                    clearPendingTransitSubmission();
                    if (!fromTransitBanner) {
                        kmvBuffer = [];
                        localStorage.removeItem('xbux_kmv_buffer');
                        renderKmvTable();
                    }
                    return;
                }
                alert(`❌ Submission Failed: ${simErr.reason || simErr.message}`);
                return;
            }

            let txHash = null;
            let receipt = null;
            const readProvider = getReadOnlyRpcProvider();

            // Ensure personal SoloMinerVault is deployed (on first submit) when Solo Vault Factory is configured
            let manualVaultReady = { useVault: false, vaultAddress: null, submitterAuthorized: false };
            if (manualUseSoloVault) {
                manualVaultReady = await ensureSoloVaultReadyForSubmit();
            }

            // Route via EIP-5792 wallet_sendCalls if Smart Wallet is active
            if (activeWalletType === 'smart_wallet' && coinbaseSmartProvider) {
                let smartTo = tokenAddr;
                let callData;
                if (manualVaultReady.useVault && manualVaultReady.vaultAddress && manualVaultAbi) {
                    smartTo = manualVaultReady.vaultAddress;
                    const vIface = new ethers.Interface(manualVaultAbi);
                    callData = vIface.encodeFunctionData("submitWork", [targetRound, nonces, solutions]);
                } else {
                    const iface = new ethers.Interface(window.SPACE_BUCKS_ABI || SPACE_BUCKS_ABI);
                    callData = iface.encodeFunctionData("submitWork(uint256,address,uint256[8],bytes[8])", [
                        targetRound,
                        userAddress,
                        nonces,
                        solutions
                    ]);
                }
                const chainHex = '0x' + BASE_SEPOLIA_CHAIN_ID.toString(16);

                const sendSmartSubmit = async (usePaymaster) => {
                    const paramsObj = {
                        version: '1.0',
                        chainId: chainHex,
                        from: userAddress,
                        calls: [{ to: smartTo, value: '0x0', data: callData }]
                    };
                    if (usePaymaster && paymasterUrl) {
                        paramsObj.capabilities = { paymasterService: { url: paymasterUrl } };
                    }
                    return await coinbaseSmartProvider.request({
                        method: 'wallet_sendCalls',
                        params: [paramsObj]
                    });
                };

                let smartAborted = false;
                if (paymasterUrl) {
                    logTerminal(`⚡ [SPONSOR] Routing submitWork via Coinbase Paymaster (Zero Gas)...`);
                    try {
                        const sendCallsResult = await sendSmartSubmit(true);
                        logTerminal(`⚡ [SPONSOR SUCCESS] Batch identifier: ${typeof sendCallsResult === 'string' ? sendCallsResult : JSON.stringify(sendCallsResult)}`);
                        txHash = typeof sendCallsResult === 'string' ? sendCallsResult : (sendCallsResult.id || sendCallsResult[0] || 'sponsored');
                    } catch (sponsorErr) {
                        const errKind = classifySmartWalletCallError(sponsorErr);
                        if (errKind === 'rejected') {
                            logTerminal(`ℹ️ [SUBMIT CANCELLED] Smart Wallet authorization cancelled by user.`);
                            if (fromTransitBanner) {
                                setTransitBannerFeedback('failed', targetRound, 'Smart Wallet authorization cancelled — tap retry before grace expires.');
                            }
                            return;
                        }
                        if (errKind === 'chain_unsupported') {
                            smartAborted = true;
                            logTerminal(`⚠️ [SMART WALLET TESTNET GATE] keys.coinbase.com rejected Base Sepolia (84532) execution (#363). Checking Tier 2 Gas Tank...`);
                        } else {
                            logTerminal(`⚠️ [PAYMASTER FALLBACK] Sponsored route failed (${sponsorErr.message}). Checking self-funded Smart Wallet / Gas Tank...`);
                        }
                    }
                }

                // Tier 3 Self-funded wallet_sendCalls (without Paymaster) if Smart Wallet has ETH on Base Sepolia
                if (!txHash && !smartAborted) {
                    try {
                        const smartBal = await readProvider.getBalance(userAddress);
                        if (smartBal >= ethers.parseEther("0.00005")) {
                            logTerminal(`💳 [SMART SELF-FUND] Dispatching self-funded wallet_sendCalls on Base Sepolia...`);
                            const selfRes = await sendSmartSubmit(false);
                            txHash = typeof selfRes === 'string' ? selfRes : (selfRes.id || selfRes[0] || 'self_funded');
                        }
                    } catch (selfErr) {
                        if (classifySmartWalletCallError(selfErr) === 'rejected') {
                            logTerminal(`ℹ️ [SUBMIT CANCELLED] Smart Wallet authorization cancelled by user.`);
                            if (fromTransitBanner) {
                                setTransitBannerFeedback('failed', targetRound, 'Smart Wallet self-funded prompt cancelled — tap retry before grace expires.');
                            }
                            return;
                        }
                        console.warn("Smart wallet self-fund submitWork notice:", selfErr);
                    }
                }
            }

            // Fallback / Gas Tank (EOA Gas Tank only when recipient.code.length == 0 per SpaceBucksToken.sol)
            if (!txHash) {
                const sw = getOrCreateSessionWallet();
                const sessionBal = await fetchSafeBalanceWithMultiRpc(sw.address);
                const isDeployedContract = await isNonDelegatedContract(userAddress);
                const allowTankForManual = manualVaultReady.useVault
                    ? (manualVaultReady.submitterAuthorized && Boolean(manualVaultReady.vaultAddress && manualVaultAbi))
                    : !isDeployedContract;

                if (sessionBal >= ethers.parseEther("0.000003") && allowTankForManual) {
                    const maxTankAttempts = Math.min(3, (Array.isArray(BASE_SEPOLIA_RPC_POOL) ? BASE_SEPOLIA_RPC_POOL.length : 1));
                    for (let attempt = 0; attempt < maxTankAttempts && !txHash; attempt++) {
                        try {
                            const manualTankRes = await withGasTankLock('manualSubmitWork', async () => {
                                const curSw = getOrCreateSessionWallet();
                                const nextNonce = await curSw.provider.getTransactionCount(curSw.address, "pending");
                                let sentTx;
                                if (manualVaultReady.useVault && manualVaultReady.vaultAddress && manualVaultAbi) {
                                    logTerminal(`🛡️ [GAS TANK VAULT] Broadcasting submitWork via Gas Tank to SoloMinerVault (${manualVaultReady.vaultAddress.slice(0, 6)}...${manualVaultReady.vaultAddress.slice(-4)})${attempt > 0 ? ` (retry #${attempt + 1})` : ''} (Nonce #${nextNonce})...`);
                                    const vaultWithSession = new ethers.Contract(manualVaultReady.vaultAddress, manualVaultAbi, curSw);
                                    sentTx = await vaultWithSession.submitWork(targetRound, nonces, solutions, { nonce: nextNonce, gasLimit: 560000 });
                                } else {
                                    logTerminal(`⛽ [GAS TANK] Broadcasting submitWork via Gas Tank (Zero ${getActiveWalletDisplayName()} popups)${attempt > 0 ? ` (retry #${attempt + 1})` : ''} (Nonce #${nextNonce})...`);
                                    const tokenWithSession = new ethers.Contract(tokenAddr, window.SPACE_BUCKS_ABI || SPACE_BUCKS_ABI, curSw);
                                    sentTx = await tokenWithSession["submitWork(uint256,address,uint256[8],bytes[8])"](
                                        targetRound,
                                        userAddress,
                                        nonces,
                                        solutions,
                                        { nonce: nextNonce, gasLimit: 480000 }
                                    );
                                }
                                logTerminal(`⏳ [TX BROADCAST] Hash: ${sentTx.hash}`);
                                logTerminal(`🔗 Basescan: ${getActiveExplorerUrl()}/tx/${sentTx.hash}`);
                                const sentReceipt = await waitForReceiptSafe(sentTx.hash, 25000);
                                return { tx: sentTx, receipt: sentReceipt };
                            });
                            txHash = manualTankRes.tx.hash;
                            receipt = manualTankRes.receipt;
                            break;
                        } catch (sessionErr) {
                            const errMsg = sessionErr.reason || sessionErr.shortMessage || sessionErr.message || '';
                            console.warn(`Gas Tank submitWork failed (attempt ${attempt + 1}):`, sessionErr);
                            const lowerErr = errMsg.toLowerCase();
                            const isNonceIssue = lowerErr.includes('replacement fee too low') || lowerErr.includes('nonce too low') || lowerErr.includes('nonce has already been used') || lowerErr.includes('already known');
                            if (isNonceIssue && attempt + 1 < maxTankAttempts) {
                                logTerminal(`⚠️ [NONCE SYNC] Gas Tank nonce collision (${errMsg.slice(0, 36)}...). Waiting & retrying with fresh nonce...`);
                                await new Promise(r => setTimeout(r, 1500));
                                continue;
                            }
                            const isRpcIssue = errMsg.includes('408') || errMsg.includes('timeout') || errMsg.includes('fetch failed') || errMsg.includes('429') || errMsg.includes('503') || errMsg.includes('502') || errMsg.includes('network');
                            if (isRpcIssue && attempt + 1 < maxTankAttempts) {
                                logTerminal(`⚠️ [RPC FAILOVER] Gas Tank hit RPC timeout (${errMsg.slice(0, 32)}...). Rotating to fallback RPC...`);
                                rotateReadOnlyRpcProvider(errMsg);
                                await new Promise(r => setTimeout(r, 250));
                                continue;
                            }
                            break;
                        }
                    }
                } else if (activeWalletType === 'smart_wallet') {
                    if (isDeployedContract && sessionBal >= ethers.parseEther("0.000003")) {
                        logTerminal(`ℹ️ [GAS TANK SKIPPED] Deployed Smart Wallet (${userAddress.slice(0, 6)}...) enforces msg.sender == recipient; Gas Tank EOA cannot submit on its behalf.`);
                    }
                    logTerminal(`ℹ️ [SUBMIT PAUSED] Smart Wallet could not execute Base Sepolia submission.`);
                    if (fromTransitBanner) {
                        setTransitBannerFeedback('failed', targetRound, isDeployedContract
                            ? 'Deployed Smart Account could not complete execution on Base Sepolia (#363 / self-fund rejected).'
                            : 'Smart Wallet & 0-ETH Gas Tank could not complete Base Sepolia submission.');
                    }
                    showGasExhaustionModal(isDeployedContract
                        ? "Your Smart Wallet is already deployed on-chain, so the Gas Tank EOA cannot submit for it (SpaceBux enforces msg.sender == recipient). Switch to Syndicate Pool Mode ($0 gas) or use MetaMask / Coinbase Wallet Extension."
                        : "Smart Wallet Base Sepolia execution was unavailable and your Session Gas Tank is empty. Deposit to Gas Tank or use Syndicate Pool Mode ($0 gas).");
                    return;
                } else {
                    if (isDeployedContract && sessionBal >= ethers.parseEther("0.000003")) {
                        logTerminal(`ℹ️ [GAS TANK SKIPPED] EIP-7702/contract address (${userAddress.slice(0, 6)}...) requires direct self-submission (msg.sender == recipient).`);
                    }
                    let userBal = 0n;
                    try {
                        userBal = await readProvider.getBalance(userAddress);
                    } catch (_) {}

                    if (userBal < ethers.parseEther("0.00005")) {
                        logTerminal(`🛑 [GAS EXHAUSTED] Both Gas Tank and connected wallet have 0 ETH on Base Sepolia.`);
                        if (fromTransitBanner) {
                            setTransitBannerFeedback('failed', targetRound, 'Both Gas Tank & connected wallet have 0 ETH on Base Sepolia.');
                        }
                        showGasExhaustionModal(
                            "Both your Session Gas Tank and connected wallet have 0 ETH on Base Sepolia. Fund your Gas Tank (~0.0002 ETH) or switch to Syndicate Pool Mode ($0 gas).",
                            { title: '0 ETH in Gas Tank & Wallet', subtitle: 'Gas Required to Submit Proofs', icon: '🚨' }
                        );
                        return;
                    }

                    logTerminal(`💳 [SELF-FUND SUBMIT] Prompting wallet to cover standard Base gas (<$0.001 ETH)...`);
                    let tx;
                    if (manualVaultReady.useVault && manualVaultReady.vaultAddress && manualVaultAbi) {
                        logTerminal(`📡 [TX DISPATCH] Calling SoloMinerVault.submitWork(${targetRound}) -> ${manualVaultReady.vaultAddress.slice(0, 6)}...${manualVaultReady.vaultAddress.slice(-4)}...`);
                        const vaultWithSigner = new ethers.Contract(manualVaultReady.vaultAddress, manualVaultAbi, signer);
                        tx = await vaultWithSigner.submitWork(targetRound, nonces, solutions);
                    } else {
                        logTerminal(`📡 [TX DISPATCH] Calling SpaceBux.submitWork(${targetRound}, ${userAddress.slice(0, 6)}...${userAddress.slice(-4)})...`);
                        tx = await tokenWithSigner["submitWork(uint256,address,uint256[8],bytes[8])"](
                            targetRound,
                            userAddress,
                            nonces,
                            solutions
                        );
                    }
                    txHash = tx.hash;
                    logTerminal(`⏳ [TX BROADCAST] Hash: ${txHash}`);
                    logTerminal(`🔗 Basescan: ${getActiveExplorerUrl()}/tx/${txHash}`);
                    receipt = await tx.wait();
                }
            }

            logTerminal(`✅ [TX CONFIRMED] ${receipt ? `Block #${receipt.blockNumber} (Gas: ${receipt.gasUsed})` : 'Sponsored execution broadcast!'}`);
            logTerminal(`⚡ [VERIFY] 8x Native 0x09 BLAKE2F precompile executions confirmed!`);
            logTerminal(`🔒 [ROUND LOCKED] Hashrate weight locked on Base L2.`);
            inspectAndRecordSparkBountyFromReceipt(receipt, txHash);

            trackSubmittedRound(targetRound);
            clearTransitAlertForRound(targetRound);
            clearPendingTransitSubmission();
            if (!fromTransitBanner && Number(targetRound) === Number(currentEpochRound)) {
                localStorage.setItem('xbux_epoch_submitted', 'true');
            }
            const prevLastManual = parseInt(localStorage.getItem('xbux_last_submitted_round') || '-1', 10);
            if (!Number.isInteger(prevLastManual) || Number(targetRound) >= prevLastManual) {
                localStorage.setItem('xbux_last_submitted_round', targetRound.toString());
            }
            playChime(true);
            await syncOnChainState();
            await updateFeeBufferUI();
            renderKmvTable();
            refreshAccountLedger(false);

            lockSoloRoundStandby(targetRound, { armAutoResume: true });

            alert(`🎉 SUCCESS: 8 KMV proofs confirmed on Base Sepolia!\n\nTx Hash: ${txHash}\nBlock: #${receipt ? receipt.blockNumber : 'Confirmed'}\nGas Used: ${receipt ? receipt.gasUsed : 'Sponsored'}\n\nYour round weight is now recorded on-chain.`);
        } catch (err) {
            console.error("Live submitWork error:", err);
            const errMsg = err.reason || err.shortMessage || err.message || 'Transaction failed';
            logTerminal(`❌ [SUBMISSION FAILED] ${errMsg}`);
            if (fromTransitBanner || !isRoundTransitWindowOpen(targetRound)) {
                setTransitBannerFeedback(isRoundTransitWindowOpen(targetRound) ? 'failed' : 'expired', targetRound, errMsg);
            }
            alert(`❌ Submission Failed: ${errMsg}`);
        } finally {
            isSoloSubmissionInFlight = false;
            if (btnSubmit) {
                btnSubmit.disabled = false;
                renderKmvTable();
            }
            if (btnTransit) {
                btnTransit.textContent = '⚡ SUBMIT ROUND PROOFS (8/8)';
                btnTransit.disabled = false;
                updatePendingTransitUI();
            }
        }
    } else {
        if (Number(targetRound) === Number(currentEpochRound)) {
            localStorage.setItem('xbux_epoch_submitted', 'true');
            localStorage.setItem('xbux_last_submitted_round', targetRound.toString());
        }
        trackSubmittedRound(targetRound);
        playChime(true);
        logTerminal(`🚀 [MANUAL SUBMIT] Dispatching ${proofCount} KMV proof(s) to Simulated EVM...`);
        logTerminal(`⚡ [VERIFY] Native 0x09 BLAKE2F precompile executed ~${proofCount * 19741} gas. Status: CONFIRMED!`);
        logTerminal(`🔒 [ROUND LOCKED] Weight locked in Sandbox. No further submissions permitted this round.`);
        renderKmvTable();

        lockSoloRoundStandby(targetRound, { armAutoResume: true });

        alert(`✅ Successfully submitted ${proofCount} proof(s) to Sandbox!\n\nYour hashrate weight is now locked. Round rewards will distribute when the round closes.`);
    }
}

// Navigation Tabs
function switchTab(tabId, skipScroll = false) {
    if (tabId === 'paneWallet') tabId = 'wallet';
    const tabs = ['roastery', 'kmv', 'wallet', 'terminal', 'contract', 'faq'];
    tabs.forEach(t => {
        const pane = document.getElementById('pane' + capitalize(t));
        const tabBtn = document.getElementById('tab' + capitalize(t));
        if (!pane || !tabBtn) return;
        if (t === tabId) {
            pane.classList.remove('hidden');
            tabBtn.className = 'pb-3 border-b-2 border-amber-500 text-amber-400 flex items-center space-x-2 whitespace-nowrap';
        } else {
            pane.classList.add('hidden');
            tabBtn.className = 'pb-3 border-b-2 border-transparent text-gray-400 hover:text-gray-200 flex items-center space-x-2 whitespace-nowrap';
        }
    });
    const tabBenefactors = document.getElementById('tabBenefactors');
    if (tabBenefactors) {
        tabBenefactors.className = 'pb-3 border-b-2 border-transparent text-gray-400 hover:text-gray-200 flex items-center space-x-2 whitespace-nowrap';
    }
    if (tabId === 'wallet') {
        updateFeeBufferUI();
        refreshAccountLedger();
    }
    if (!skipScroll) {
        const stickyNav = document.getElementById('stickyNavTabs');
        const activePane = document.getElementById('pane' + capitalize(tabId));
        if (activePane) {
            const headerEl = document.getElementById('mainHeader');
            const headerH = headerEl ? headerEl.offsetHeight : 70;
            const navH = stickyNav ? stickyNav.offsetHeight : 45;
            // Always scroll smoothly to the active section so the pane fills the viewport below the sticky nav
            const targetTop = window.scrollY + activePane.getBoundingClientRect().top - headerH - navH - 12;
            window.scrollTo({ top: Math.max(0, targetTop), behavior: 'smooth' });
        }
    }
}

function capitalize(s) {
    return s.charAt(0).toUpperCase() + s.slice(1);
}

// --- Browser Web Worker Mining Engine ---

function updateMiningUIState(state) {
    const btn = document.getElementById('btnMine');
    const badge = document.getElementById('badgeMiningStatus');
    const brewPotEl = document.getElementById('brewPot');

    if (state === 'starting') {
        if (btn) {
            btn.disabled = true;
            btn.innerHTML = `<span class="flex items-center space-x-2"><svg class="animate-spin -ml-1 mr-2 h-4 w-4 text-amber-400 inline" fill="none" viewBox="0 0 24 24"><circle class="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" stroke-width="4"></circle><path class="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8v8H4z"></path></svg><span>CONNECTING ENGINE...</span></span>`;
            btn.className = 'w-full justify-center px-5 sm:px-8 py-4 sm:py-5 min-h-[58px] sm:min-h-[66px] text-base sm:text-lg font-black tracking-wider uppercase rounded-xl bg-cosmic-800 border border-amber-500/50 text-amber-300 font-mono cursor-wait opacity-85 transition flex items-center space-x-2';
        }
        if (badge) {
            badge.textContent = 'CONNECTING...';
            badge.className = 'px-2.5 py-1 text-[11px] font-mono rounded-full bg-amber-500/20 text-amber-300 border border-amber-500/40 animate-pulse';
        }
    } else if (state === 'seeding') {
        if (btn) {
            btn.disabled = true;
            btn.innerHTML = `<span>🌱 INITIALIZING ENTROPY...</span>`;
            btn.className = 'w-full justify-center px-5 sm:px-8 py-4 sm:py-5 min-h-[58px] sm:min-h-[66px] text-base sm:text-lg font-black tracking-wider uppercase rounded-xl bg-cyan-950 border border-cyan-500 text-cyan-300 font-mono cursor-wait animate-pulse transition flex items-center space-x-2';
        }
        if (badge) {
            badge.textContent = 'SEEDING ON-CHAIN...';
            badge.className = 'px-2.5 py-1 text-[11px] font-mono rounded-full bg-cyan-500/20 text-cyan-400 border border-cyan-500/40 animate-pulse';
        }
        const statHps = document.getElementById('statHps');
        if (statHps) statHps.textContent = '0 H/s';
        if (brewPotEl) brewPotEl.classList.remove('brew-glow');
    } else if (state === 'standby_unseeded') {
        const isPoolMode = (typeof currentMiningStrategy !== 'undefined' && currentMiningStrategy !== 'solo');
        if (isPoolMode) {
            if (isMiningDesired) {
                if (btn) {
                    btn.disabled = false;
                    btn.innerHTML = `<span>⏳ SYNCING POOL ROUND...</span>`;
                    btn.className = 'w-full justify-center px-5 sm:px-8 py-4 sm:py-5 min-h-[58px] sm:min-h-[66px] text-base sm:text-lg font-black tracking-wider uppercase rounded-xl bg-cosmic-800 border border-cyan-500/60 text-cyan-300 font-mono cursor-pointer hover:brightness-110 active:scale-95 transition flex items-center space-x-2';
                }
                if (badge) {
                    badge.textContent = 'SYNCING POOL JOB...';
                    badge.className = 'px-2.5 py-1 text-[11px] font-mono rounded-full bg-cyan-500/20 text-cyan-300 border border-cyan-500/40 animate-pulse';
                }
            } else {
                if (btn) {
                    btn.disabled = false;
                    btn.innerHTML = `<span>☕ START BREWING $XBUX</span>`;
                    btn.className = 'w-full justify-center px-5 sm:px-8 py-4 sm:py-5 min-h-[58px] sm:min-h-[66px] text-base sm:text-lg font-black tracking-wider uppercase rounded-xl bg-gradient-to-r from-amber-500 to-amber-dark text-black font-mono shadow-lg shadow-amber-500/25 hover:brightness-110 active:scale-95 transition cursor-pointer flex items-center space-x-2';
                }
                if (badge) {
                    badge.textContent = 'STANDBY';
                    badge.className = 'px-2.5 py-1 text-[11px] font-mono rounded-full bg-cosmic-700 text-gray-300 border border-cosmic-600';
                }
            }
        } else {
            if (btn) {
                btn.disabled = false;
                btn.innerHTML = `<span>🌱 SEED ROUND & BREW $XBUX</span>`;
                btn.className = 'w-full justify-center px-5 sm:px-8 py-4 sm:py-5 min-h-[58px] sm:min-h-[66px] text-base sm:text-lg font-black tracking-wider uppercase rounded-xl bg-gradient-to-r from-cyan-500 to-amber-500 text-black font-mono shadow-lg shadow-cyan-500/25 hover:brightness-110 active:scale-95 transition cursor-pointer flex items-center space-x-2';
            }
            if (badge) {
                badge.textContent = 'AWAITING ROUND SEED';
                badge.className = 'px-2.5 py-1 text-[11px] font-mono rounded-full bg-cyan-500/20 text-cyan-300 border border-cyan-500/40 animate-pulse';
            }
        }
        const statHps = document.getElementById('statHps');
        if (statHps) statHps.textContent = '0 H/s';
        if (brewPotEl) brewPotEl.classList.remove('brew-glow');
    } else if (state === 'brewing' || state === 'mining') {
        if (btn) {
            btn.disabled = false;
            btn.innerHTML = `<span>⏸ PAUSE BREWING</span>`;
            btn.className = 'w-full justify-center px-5 sm:px-8 py-4 sm:py-5 min-h-[58px] sm:min-h-[66px] text-base sm:text-lg font-black tracking-wider uppercase rounded-xl bg-cosmic-700 hover:bg-cosmic-600 border border-cosmic-600 text-amber-400 font-mono transition active:scale-95 cursor-pointer flex items-center space-x-2';
        }
        if (badge) {
            badge.textContent = 'BREWING XBUX...';
            badge.className = 'px-2.5 py-1 text-[11px] font-mono rounded-full bg-amber-500/20 text-amber-400 border border-amber-500/40 animate-pulse';
        }
        if (brewPotEl) brewPotEl.classList.add('brew-glow');
    } else if (state === 'pausing') {
        if (btn) {
            btn.disabled = true;
            btn.innerHTML = `<span>⏸ PAUSING WORKERS...</span>`;
            btn.className = 'w-full justify-center px-5 sm:px-8 py-4 sm:py-5 min-h-[58px] sm:min-h-[66px] text-base sm:text-lg font-black tracking-wider uppercase rounded-xl bg-cosmic-800 border border-cosmic-600 text-gray-400 font-mono cursor-wait opacity-75 transition flex items-center space-x-2';
        }
        if (badge) {
            badge.textContent = 'PAUSING...';
            badge.className = 'px-2.5 py-1 text-[11px] font-mono rounded-full bg-cosmic-700 text-gray-400 border border-cosmic-600';
        }
        if (brewPotEl) brewPotEl.classList.remove('brew-glow');
    } else if (state === 'round_locked') {
        const autoResumeArmed = (typeof isSoloAutoResumeArmedForCurrentRound === 'function')
            ? isSoloAutoResumeArmedForCurrentRound()
            : Boolean(typeof isMiningDesired !== 'undefined' && isMiningDesired);
        if (btn) {
            btn.disabled = false;
            if (autoResumeArmed) {
                btn.innerHTML = `<span>🔒 PROOFS LOCKED (8/8) · STANDBY (AUTO-RESUME)</span>`;
                btn.title = 'Proofs locked on-chain for this round. Auto-resumes mining next round — tap to disarm.';
                btn.className = 'w-full justify-center px-5 sm:px-8 py-4 sm:py-5 min-h-[58px] sm:min-h-[66px] text-base sm:text-lg font-black tracking-wider uppercase rounded-xl bg-emerald-950/80 border border-emerald-500/60 text-emerald-300 font-mono shadow-lg shadow-emerald-500/20 hover:brightness-110 active:scale-95 transition cursor-pointer flex items-center space-x-2';
            } else {
                btn.innerHTML = `<span>🔒 PROOFS LOCKED (8/8) · PAUSED (TAP TO ARM)</span>`;
                btn.title = 'Auto-resume is disarmed for next round. Tap to arm auto-resume when the next round begins.';
                btn.className = 'w-full justify-center px-5 sm:px-8 py-4 sm:py-5 min-h-[58px] sm:min-h-[66px] text-base sm:text-lg font-black tracking-wider uppercase rounded-xl bg-cosmic-800 border border-cosmic-600 text-gray-300 font-mono hover:border-emerald-500/50 hover:text-emerald-300 active:scale-95 transition cursor-pointer flex items-center space-x-2';
            }
        }
        if (badge) {
            badge.textContent = autoResumeArmed ? 'LOCKED · AUTO-RESUME' : 'PROOFS LOCKED (8/8)';
            badge.className = autoResumeArmed
                ? 'px-2.5 py-1 text-[11px] font-mono rounded-full bg-emerald-500/20 text-emerald-300 border border-emerald-500/40'
                : 'px-2.5 py-1 text-[11px] font-mono rounded-full bg-cosmic-700 text-gray-300 border border-cosmic-600';
        }
        const statHps = document.getElementById('statHps');
        if (statHps) statHps.textContent = autoResumeArmed ? '0 H/s (Standby)' : '0 H/s (Paused)';
        if (brewPotEl) brewPotEl.classList.remove('brew-glow');
    } else { // 'stopped' / 'standby'
        if (isSoloRoundAutoPaused()) {
            updateMiningUIState('round_locked');
            return;
        }
        if (btn) {
            btn.disabled = false;
            btn.innerHTML = `<span>☕ START BREWING $XBUX</span>`;
            btn.className = 'w-full justify-center px-5 sm:px-8 py-4 sm:py-5 min-h-[58px] sm:min-h-[66px] text-base sm:text-lg font-black tracking-wider uppercase rounded-xl bg-gradient-to-r from-amber-500 to-amber-dark text-black font-mono shadow-lg shadow-amber-500/25 hover:brightness-110 active:scale-95 transition cursor-pointer flex items-center space-x-2';
        }
        if (badge) {
            badge.textContent = 'STANDBY';
            badge.className = 'px-2.5 py-1 text-[11px] font-mono rounded-full bg-cosmic-700 text-gray-300 border border-cosmic-600';
        }
        const statHps = document.getElementById('statHps');
        if (statHps) statHps.textContent = '0 H/s';
        if (brewPotEl) brewPotEl.classList.remove('brew-glow');
    }
}

// Always start false on fresh page load/reload so the user is never hit with automatic MetaMask popups before clicking Start Brewing
let isMiningDesired = false;
localStorage.removeItem('xbux_mining_desired');
let isStartingMining = false;
let pausedMiningForClaimModal = false;

let latestSoloGasReadiness = null;

async function getSoloGasReadiness({ swBal = null, userBal = null, isDeployed = null, codeKind = null } = {}) {
    const sw = getOrCreateSessionWallet();
    const resolvedKindPromise = codeKind !== null
        ? Promise.resolve(codeKind)
        : (isDeployed !== null
            ? Promise.resolve(isDeployed ? (activeWalletType === 'smart_wallet' ? 'contract' : 'eip7702') : 'eoa')
            : (userAddress && userAddress.startsWith('0x') ? getRecipientCodeKind(userAddress) : Promise.resolve('eoa')));

    const priorSwBal = (latestSoloGasReadiness && typeof latestSoloGasReadiness.swBal === 'bigint') ? latestSoloGasReadiness.swBal : null;
    const priorUserBal = (latestSoloGasReadiness && typeof latestSoloGasReadiness.userBal === 'bigint') ? latestSoloGasReadiness.userBal : null;

    const [resolvedSwBal, resolvedUserBal, resolvedKind] = await Promise.all([
        swBal !== null ? Promise.resolve(swBal) : (sw && sw.address ? fetchSafeBalanceWithMultiRpc(sw.address, priorSwBal) : Promise.resolve(0n)),
        userBal !== null ? Promise.resolve(userBal) : (userAddress && userAddress.startsWith('0x') ? fetchSafeBalanceWithMultiRpc(userAddress, priorUserBal) : Promise.resolve(0n)),
        resolvedKindPromise
    ]);

    const isRpcError = Boolean(fetchSafeBalanceWithMultiRpc.lastError);
    const resolvedDeployed = isDeployed !== null ? Boolean(isDeployed) : (resolvedKind === 'contract');
    const tankFunded = resolvedSwBal >= ethers.parseEther("0.000003");
    const walletFunded = resolvedUserBal >= ethers.parseEther("0.00005");
    const canAutoTank = tankFunded && !resolvedDeployed;
    const canSelfFund = walletFunded;
    const level = canAutoTank ? 'ok' : (canSelfFund ? 'manual_only' : 'critical_zero');

    latestSoloGasReadiness = {
        swBal: resolvedSwBal,
        userBal: resolvedUserBal,
        tankFunded,
        walletFunded,
        isDeployed: resolvedDeployed,
        codeKind: resolvedKind,
        canAutoTank,
        canSelfFund,
        level,
        isRpcError,
        walletEthStr: parseFloat(ethers.formatEther(resolvedUserBal)).toFixed(5),
        tankEthStr: parseFloat(ethers.formatEther(resolvedSwBal)).toFixed(5)
    };
    return latestSoloGasReadiness;
}

async function updateSoloGasWarningUI(overrides = {}) {
    const card = document.getElementById('roasterySoloGasWarning');
    if (!card) return null;
    if (currentMode !== 'live' || (typeof currentMiningStrategy !== 'undefined' && currentMiningStrategy !== 'solo') || !userAddress || !userAddress.startsWith('0x')) {
        card.classList.add('hidden');
        return null;
    }

    const r = await getSoloGasReadiness(overrides);
    if (r.level === 'ok') {
        card.classList.add('hidden');
        return r;
    }

    const elIcon = document.getElementById('roasterySoloGasIcon');
    const elTitle = document.getElementById('lblRoasterySoloGasTitle');
    const elDesc = document.getElementById('lblRoasterySoloGasDesc');
    const btnDepositGas = document.getElementById('btnRoasteryDepositGas');
    const shortAddr = `${userAddress.slice(0, 6)}...${userAddress.slice(-4)}`;
    const walletLabel = typeof getActiveWalletDisplayName === 'function' ? getActiveWalletDisplayName() : 'Wallet';
    const isEip7702Eoa = r.codeKind === 'eip7702' && activeWalletType !== 'smart_wallet';
    const isMobileClient = /Android|webOS|iPhone|iPad|iPod|BlackBerry|IEMobile|Opera Mini/i.test(navigator.userAgent || '');

    if (btnDepositGas) {
        if (r.isDeployed) {
            btnDepositGas.classList.add('hidden');
        } else {
            btnDepositGas.classList.remove('hidden');
            const useSmallerDeposit = r.userBal >= ethers.parseEther("0.00005") && r.userBal < ethers.parseEther("0.00023");
            const depAmt = useSmallerDeposit ? '0.0001' : '0.0002';
            btnDepositGas.textContent = `⚡ Deposit ${depAmt} ETH`;
            btnDepositGas.setAttribute('onclick', `depositFeeBuffer('${depAmt}')`);
        }
    }

    if (r.level === 'critical_zero') {
        card.className = 'mt-3 p-3.5 rounded-xl bg-gradient-to-r from-red-950/75 via-cosmic-900 to-amber-950/70 border border-red-500/60 flex flex-col sm:flex-row sm:items-center justify-between gap-3';
        if (elIcon) elIcon.textContent = '🚨';
        if (elTitle) {
            elTitle.className = 'text-red-300';
            if (r.tankFunded && r.isDeployed) {
                const skipReason = isEip7702Eoa ? 'EIP-7702 Delegated EOA' : 'Deployed Smart Account';
                elTitle.textContent = `Gas Tank Skipped (${skipReason}; Tank has ${r.tankEthStr} ETH) · Connected ${walletLabel} (${shortAddr}) Empty (${r.walletEthStr} ETH)`;
            } else {
                elTitle.textContent = `Gas Tank Empty (${r.tankEthStr} ETH) · Connected ${walletLabel} (${shortAddr}) Empty (${r.walletEthStr} ETH)`;
            }
        }
        if (elDesc) {
            elDesc.textContent = isEip7702Eoa
                ? `Your ${walletLabel} (${shortAddr}) has 0 ETH and EIP-7702 delegation blocks Gas Tank relays on Base Sepolia. Fund your wallet directly or switch to Pool ($0).`
                : `Neither your Session Gas Tank nor your connected wallet (${shortAddr}) has Base ETH. ${getTransitGraceLabel()} grace at round close is too tight to deposit/bridge ETH—fund now or switch to Pool ($0).`;
        }
    } else {
        card.className = 'mt-3 p-3.5 rounded-xl bg-gradient-to-r from-amber-950/70 via-cosmic-900 to-amber-950/50 border border-amber-500/50 flex flex-col sm:flex-row sm:items-center justify-between gap-3';
        if (elIcon) elIcon.textContent = '⚠️';
        if (elTitle) {
            elTitle.className = 'text-amber-300';
            if (isEip7702Eoa) {
                elTitle.textContent = `Gas Tank Skipped (EIP-7702 Delegated EOA) · ${walletLabel} (${shortAddr}) has ${r.walletEthStr} ETH`;
            } else if (r.isDeployed) {
                elTitle.textContent = `Gas Tank Skipped (Deployed Smart Account) · Connected ${walletLabel} (${shortAddr}) has ${r.walletEthStr} ETH`;
            } else {
                elTitle.textContent = `Gas Tank Empty (0.00000 ETH) · Connected ${walletLabel} (${shortAddr}) has ${r.walletEthStr} ETH`;
            }
        }
        if (elDesc) {
            if (isEip7702Eoa) {
                elDesc.textContent = isMobileClient
                    ? `${walletLabel} (${shortAddr}) has an EIP-7702 Smart EOA delegation on Base Sepolia, so SpaceBux requires direct tx from ${shortAddr} (tap Submit inside the ${getTransitGraceLabel()} grace window, turn off Smart Account in MetaMask for Gas Tank auto-submit, or use Pool $0).`
                    : `${walletLabel} (${shortAddr}) has an EIP-7702 Smart EOA delegation, so SpaceBux blocks Gas Tank relays on Base Sepolia. Keep this tab active so ${walletLabel} can prompt directly at 00:00 (or disable EIP-7702 / switch to Pool $0).`;
            } else if (r.isDeployed) {
                elDesc.textContent = `Your Smart Account (${shortAddr}) holds ${r.walletEthStr} ETH on Base Sepolia, but deployed contracts require manual tap in The Roastery during the ${getTransitGraceLabel()} grace window at 00:00.`;
            } else {
                elDesc.textContent = `Unattended Gas Tank auto-submit is off (0 ETH in Tank). At 00:00, your connected wallet (${shortAddr}: ${r.walletEthStr} ETH) can pay Base L2 gas (~0.00005 ETH) via tap/prompt in the ${getTransitGraceLabel()} grace window—or fund Gas Tank.`;
            }
        }
    }
    card.classList.remove('hidden');
    return r;
}

async function verifySoloMiningGasFeasibility() {
    if (currentMode !== 'live' || (typeof currentMiningStrategy !== 'undefined' && currentMiningStrategy !== 'solo') || !userAddress) {
        return true;
    }
    const r = await updateSoloGasReadinessCheckAndModal();
    return r;
}

async function updateSoloGasReadinessCheckAndModal() {
    const r = await updateSoloGasWarningUI();
    if (!r || r.level === 'ok') {
        return true;
    }
    const shortAddr = `${userAddress.slice(0, 6)}...${userAddress.slice(-4)}`;
    const walletLabel = typeof getActiveWalletDisplayName === 'function' ? getActiveWalletDisplayName() : 'Wallet';

    if (r.level === 'critical_zero') {
        if (r.isRpcError) {
            console.warn('[SOLO GAS] Multi-RPC balance queries unconfirmed; skipping 0-ETH modal to prevent false positive.');
            return true;
        }
        return await askSoloGasFeasibilityModal({
            title: '0 ETH in Gas Tank & Wallet (Solo Risk)',
            subtitle: 'Submissions May Fail Without Base ETH',
            icon: '🚨',
            continueSoloLabel: '⚠️ Brew Solo Anyway (0 ETH — Fund Before 00:00)',
            reason: r.codeKind === 'eip7702'
                ? `Your ${walletLabel} (${shortAddr}) has 0 usable Base ETH and EIP-7702 delegation blocks Gas Tank relays on Base Sepolia. Submissions WILL FAIL at 00:00 unless you fund ${shortAddr} or switch to Pool ($0).`
                : `Both your connected wallet (${shortAddr}: ${r.walletEthStr} ETH) and Session Gas Tank (${r.tankEthStr} ETH) have 0 usable Base ETH. Submissions WILL FAIL at 00:00 (${getTransitGraceLabel()} grace is too tight to deposit or bridge ETH mid-round).`
        });
    }

    const isMobileClient = /Android|webOS|iPhone|iPad|iPod|BlackBerry|IEMobile|Opera Mini/i.test(navigator.userAgent);
    if (r.codeKind === 'eip7702' && activeWalletType !== 'smart_wallet' && (r.tankFunded || isMobileClient)) {
        return await askSoloGasFeasibilityModal({
            title: `EIP-7702 ${walletLabel} · Gas Tank Disabled on Testnet`,
            subtitle: `${walletLabel} (${shortAddr}) has ${r.walletEthStr} ETH`,
            icon: '⛽',
            continueSoloLabel: isMobileClient ? `⚡ Brew Solo (Manual ${getTransitGraceLabel()} Tap via Wallet)` : `⚡ Brew Solo (Auto-Prompt ${walletLabel} at 00:00)`,
            reason: `${walletLabel} (${shortAddr}) has EIP-7702 delegation bytecode on Base Sepolia, so SpaceBux refuses Gas Tank auto-submit (msg.sender == recipient). Keep this tab open to approve the ${walletLabel} popup at 00:00 using your ${r.walletEthStr} ETH—or switch to Pool ($0 gas).`
        });
    }

    if (!r.tankFunded && isMobileClient) {
        return await askSoloGasFeasibilityModal({
            title: '0 ETH in Gas Tank (Mobile Solo Mode)',
            subtitle: `Gas Tank Empty · Connected ${walletLabel} (${shortAddr}) has ${r.walletEthStr} ETH`,
            icon: '⛽',
            reason: `Your Session Gas Tank is 0.00000 ETH, while your connected wallet (${shortAddr}) holds ${r.walletEthStr} ETH on Base Sepolia. Mobile browsers block unattended background popups at round close, so tap '⚡ SUBMIT ROUND PROOFS (8/8)' inside the ${getTransitGraceLabel()} grace window (spending from your ${r.walletEthStr} ETH)—or deposit into Gas Tank.`
        });
    }

    return true;
}

async function toggleMining(triggerType = 'user') {
    // Synchronously prime AudioContext & iOS AudioSession on direct user gesture
    if (triggerType === 'user') {
        hasUserGestureThisSession = true;
        primeAndUnlockAudio();
    } else {
        getAudioContext();
    }

    if (isMiningActive) {
        updateMiningUIState('pausing');
        stopMining(triggerType === 'user');
        return;
    }

    // Re-entrancy lock to prevent zombie Web Workers during slow RPC / round transitions
    if (isStartingMining && triggerType !== 'user') {
        return;
    }

    if (isSoloRoundAutoPaused()) {
        if (triggerType !== 'user') {
            updateMiningUIState('round_locked');
            return;
        }
        // Toggle auto-resume intent for the next round without wasting hashpower on the already-submitted round
        if (isSoloAutoResumeArmedForCurrentRound()) {
            isMiningDesired = false;
            try { localStorage.setItem('xbux_mining_desired', 'false'); } catch (_) {}
            clearSoloAutoResumeRound();
            releaseScreenWakeLock();
            stopBackgroundKeepalive();
            logTerminal(`⏸️ [STANDBY DISARMED] Auto-resume cancelled. Mining will stay stopped after Round #${currentEpochRound}.`);
        } else {
            pausedMiningForClaimModal = false;
            isMiningDesired = true;
            try { localStorage.setItem('xbux_mining_desired', 'true'); } catch (_) {}
            setSoloAutoResumeRound(currentEpochRound);
            startBackgroundKeepalive();
            requestScreenWakeLock().catch(() => {});
            logTerminal(`🔒 [STANDBY ARMED] Proofs already locked for Round #${currentEpochRound}. Mining will auto-resume automatically when Round #${currentEpochRound + 1} begins.`);
        }
        updateMiningUIState('round_locked');
        return;
    }

    isStartingMining = true;

    if (triggerType === 'user') {
        pausedMiningForClaimModal = false;
        autoPausedRound = null;
        isMiningDesired = true;
        localStorage.setItem('xbux_mining_desired', 'true');
        startBackgroundKeepalive();
    }

    // Instantly provide tactile visual feedback
    updateMiningUIState('starting');

    try {
        if (currentMode === 'live') {
            if (!signer || !userAddress) {
                if (triggerType !== 'user') {
                    stopMining(false);
                    updateMiningUIState('stopped');
                    return;
                }
                pendingAutoStartMiningOnConnect = true;
                isMiningDesired = true;
                updateMiningUIState('stopped');

                if (localStorage.getItem('xbux_wallet_disconnected') === 'true' || activeWalletBrand === 'unknown') {
                    logTerminal(`☕ [BREW] Wallet required to brew. Opening Wallet Controller — brewing will start automatically once connected!`);
                    openWalletModal(true);
                    return;
                }
                if (activeWalletType === 'smart_wallet') {
                    const connected = await connectCoinbaseSmartWallet();
                    if (connected) {
                        pendingAutoStartMiningOnConnect = false;
                    }
                } else if (activeWalletBrand === 'coinbase' || (window.ethereum && window.ethereum.isCoinbaseWallet)) {
                    const connected = await connectWallet(window.coinbaseWalletExtension || window.ethereum);
                    if (connected) {
                        pendingAutoStartMiningOnConnect = false;
                    }
                } else if (window.ethereum) {
                    const connected = await connectWallet();
                    if (connected) {
                        pendingAutoStartMiningOnConnect = false;
                    }
                } else {
                    logTerminal(`☕ [BREW] Wallet required to brew. Opening Wallet Controller — brewing will start automatically once connected!`);
                    openWalletModal(true);
                    return;
                }
            }
            if (!signer || !userAddress || !userAddress.startsWith('0x') || userAddress.length !== 42) {
                updateMiningUIState('stopped');
                if (triggerType === 'user' && !pendingAutoStartMiningOnConnect) {
                    alert("⚠️ WALLET REQUIRED FOR LIVE MINING\n\nIn Base Sepolia Live Mode, each cryptographic proof is mathematically bound to your wallet address to prevent front-running.\n\nPlease connect your Web3 wallet (MetaMask / Coinbase Wallet) before brewing!");
                }
                return;
            }

            // Enforce EOA-only Solo Mining: Smart Wallets always brew via Syndicate or Hunter Pool (no 30s grace babysitting)
            if (activeWalletType === 'smart_wallet' && currentMiningStrategy === 'solo') {
                enforcePoolModeForSmartWallet({ notify: false });
            }

            // Pre-mining feasibility check for Solo Mode (EOA) so miners don't brew PoW into a dry gas tank silently
            if (triggerType === 'user' && (typeof currentMiningStrategy === 'undefined' || currentMiningStrategy === 'solo')) {
                const proceedSolo = await verifySoloMiningGasFeasibility();
                if (!proceedSolo) {
                    isMiningDesired = false;
                    localStorage.removeItem('xbux_mining_desired');
                    updateMiningUIState('stopped');
                    logTerminal(`⛽ [SOLO PAUSED] Solo mining paused: 0 ETH in Session Gas Tank. Deposit Gas Tank fuel, click 'Brew Solo Anyway', or use Syndicate Pool Mode ($0 gas).`);
                    return;
                }

                // One-time upfront SoloMinerVault clone deploy before Round 1 starts brewing (eliminates round-end popup risk)
                if (typeof getSoloVaultFactoryAddress === 'function' && getSoloVaultFactoryAddress()) {
                    await syncSoloVaultState(true).catch(() => null);
                    if (!soloVaultState || !soloVaultState.deployedAddress) {
                        logTerminal(`🛡️ [SOLO VAULT] One-time setup: deploying your personal anti-griefing vault before brewing...`);
                        try {
                            await ensureSoloVaultReadyForSubmit();
                            if (typeof updateSoloVaultUI === 'function') updateSoloVaultUI();
                        } catch (vaultErr) {
                            const vMsg = vaultErr.reason || vaultErr.shortMessage || vaultErr.message || 'Vault deployment cancelled or failed';
                            isMiningDesired = false;
                            localStorage.removeItem('xbux_mining_desired');
                            updateMiningUIState('stopped');
                            logTerminal(`⚠️ [SOLO VAULT SETUP PAUSED] ${vMsg}`);
                            return;
                        }
                    }
                }
            }

            if (typeof currentMiningStrategy !== 'undefined' && currentMiningStrategy !== 'solo' && typeof authorizePoolSessionIfNeeded === 'function') {
                await authorizePoolSessionIfNeeded();
            }

            const isPoolMode = (typeof currentMiningStrategy !== 'undefined' && currentMiningStrategy !== 'solo');
            const zeroHash = '0x0000000000000000000000000000000000000000000000000000000000000000';
            if (isPoolMode && SANDBOX_STATE.seed && SANDBOX_STATE.seed !== zeroHash && SANDBOX_STATE.challenge && Number(SANDBOX_STATE.round) === Number(currentEpochRound)) {
                // Fast-path: mining.notify already delivered seed & challenge for currentEpochRound
                syncOnChainState().catch(() => {});
            } else {
                await syncOnChainState(true);
            }

            // Cryptographic Staging Lock: Never allow workers to hash against an unseeded round!
            if (isPoolMode && SANDBOX_STATE.seed && SANDBOX_STATE.seed !== zeroHash && SANDBOX_STATE.challenge && Number(SANDBOX_STATE.round) === Number(currentEpochRound)) {
                logTerminal(`🔒 [POOL LOCKED] Round #${currentEpochRound} active from coordinator: ${SANDBOX_STATE.seed.slice(0, 10)}...`);
            } else {
                const readOnly = getLiveReadOnlyContract();
                if (readOnly) {
                    let s = await withRpcTimeout(readOnly.seed(currentEpochRound), RPC_VIEW_TIMEOUT_MS, 'toggleMining seed');
                    if (s === zeroHash) {
                        if (isPoolMode) {
                            logTerminal(`⏳ [POOL SYNC] Round #${currentEpochRound} rolling over. Syncing job with pool coordinator...`);
                            updateMiningUIState('standby_unseeded');
                            if (poolWebSocket && poolWebSocket.readyState === WebSocket.OPEN) {
                                sendPoolJsonRpc('mining.get_job', []).then(job => {
                                    if (job && job.seed && job.seed !== zeroHash && job.challenge) {
                                        currentEpochRound = Number(job.round);
                                        SANDBOX_STATE.round = Number(job.round);
                                        SANDBOX_STATE.seed = job.seed;
                                        SANDBOX_STATE.challenge = job.challenge;
                                    }
                                }).catch(() => {});
                            } else if (typeof connectPoolWebSocket === 'function') {
                                connectPoolWebSocket();
                            }
                            for (let attempt = 0; attempt < 4; attempt++) {
                                await new Promise(res => setTimeout(res, 1200));
                                if (SANDBOX_STATE.seed && SANDBOX_STATE.seed !== zeroHash && SANDBOX_STATE.challenge && Number(SANDBOX_STATE.round) === Number(currentEpochRound)) {
                                    s = SANDBOX_STATE.seed;
                                    break;
                                }
                                if (poolWebSocket && poolWebSocket.readyState === WebSocket.OPEN) {
                                    const job = await sendPoolJsonRpc('mining.get_job', []).catch(() => null);
                                    if (job && job.seed && job.seed !== zeroHash && job.challenge) {
                                        currentEpochRound = Number(job.round);
                                        SANDBOX_STATE.round = Number(job.round);
                                        SANDBOX_STATE.seed = job.seed;
                                        SANDBOX_STATE.challenge = job.challenge;
                                        s = job.seed;
                                        break;
                                    }
                                }
                                const rpcSeed = await withRpcTimeout(readOnly.seed(currentEpochRound), RPC_VIEW_TIMEOUT_MS, 'pool retry seed').catch(() => zeroHash);
                                if (rpcSeed && rpcSeed !== zeroHash) {
                                    s = rpcSeed;
                                    break;
                                }
                            }
                            if (s === zeroHash) {
                                logTerminal(`⏳ [POOL SYNC] Round #${currentEpochRound} coordinator seed pending. Retrying automatically...`);
                                stopMining(false);
                                updateMiningUIState('standby_unseeded');
                                setTimeout(() => {
                                    if (isMiningDesired && !isMiningActive && !isStartingMining && !pausedMiningForClaimModal) {
                                        toggleMining('auto');
                                    }
                                }, 2500);
                                return;
                            }
                        } else {
                            logTerminal(`🌱 [STAGING LOCK] Round #${currentEpochRound} unseeded. Awaiting on-chain entropy to prevent discarded hashes...`);
                            updateMiningUIState('seeding');
                            await autoPokeSeedIfNeeded(currentEpochRound, triggerType);
                            await syncOnChainState(true);
                            s = await withRpcTimeout(readOnly.seed(currentEpochRound), RPC_VIEW_TIMEOUT_MS, 'post-poke seed');
                            if (s === zeroHash) {
                                logTerminal(`⏳ [STANDBY] Round #${currentEpochRound} seed pending on Base Sepolia. Click 'Seed Round & Brew' to poke via wallet, or wait for autonomous watcher to hot-resume workers.`);
                                stopMining(false);
                                updateMiningUIState('standby_unseeded');
                                return;
                            }
                            logTerminal(`🔒 [SEED LOCKED] Round #${currentEpochRound} synchronized: ${s.slice(0, 10)}... (0% hash waste).`);
                        }
                    }
                    // Guarantee challenge parity with on-chain contract state
                    SANDBOX_STATE.seed = s;
                    if (!(isPoolMode && SANDBOX_STATE.challenge && Number(SANDBOX_STATE.round) === Number(currentEpochRound))) {
                        const challengeRecipient = getActiveMiningRecipient();
                        const confirmedChallenge = await withRpcTimeout(readOnly["challenge(uint256,address)"](currentEpochRound, challengeRecipient), RPC_VIEW_TIMEOUT_MS, 'toggleMining challenge');
                        SANDBOX_STATE.challenge = confirmedChallenge;
                    }
                }
            }
        }

        let wasmBytes = null;
        if (currentEngineMode === 'equix') {
            logTerminal(`[ENGINE] Initializing Equi-X Wasm Core...`);
            wasmBytes = await getEquiXWasmBytes();
            if (!wasmBytes) {
                logTerminal(`❌ [ABORT] Equi-X Wasm Core binary not available. Check network/credentials.`);
                if (triggerType === 'user') {
                    stopMining(true);
                } else {
                    autoResumeFailureCount++;
                    lastAutoResumeFailureTime = Date.now();
                    stopMining(false);
                    updateMiningUIState(isMiningDesired ? 'standby_unseeded' : 'stopped');
                }
                return;
            }
        }

        // Final post-await guard: ensure round did not roll over to an unseeded round while loading Wasm
        if (currentMode === 'live' && (!SANDBOX_STATE.seed || SANDBOX_STATE.seed === '0x0000000000000000000000000000000000000000000000000000000000000000')) {
            stopMining(false);
            updateMiningUIState('standby_unseeded');
            return;
        }

        autoResumeFailureCount = 0;
        lastAutoResumeFailureTime = 0;
        isMiningActive = true;
        totalHashesSession = 0;
        await requestScreenWakeLock();
        startBackgroundKeepalive();

        updateMiningUIState('brewing');

        threadHashRates = {};
        const THREAD_COUNT = minerThreads;
        updateThreadUI();

        const activeTarget = SANDBOX_STATE.equixTarget;
        logTerminal(`[MINER] Starting Proof-of-Roast (Equi-X Engine, ${THREAD_COUNT} thread(s)).`);

        // Always terminate any pre-existing workers before creating new ones to prevent zombie Wasm heaps
        if (workers && workers.length > 0) {
            workers.forEach(w => {
                try {
                    w.postMessage({ action: 'stop' });
                    w.terminate();
                } catch (e) {}
            });
        }
        workers = [];
        for (let i = 0; i < THREAD_COUNT; i++) {
            const w = new Worker('miner-worker.js?v=2.6');
            const startNonce = BigInt(Math.floor(Math.random() * 1000000000)) * BigInt(i + 1);

            w.onmessage = handleWorkerMessage;
            w.postMessage({
                action: 'start',
                challengeHex: SANDBOX_STATE.challenge,
                minerHex: getActiveMiningRecipient(),
                targetHex: activeTarget,
                startNonce: startNonce.toString(),
                threadId: i,
                wasmBytes: wasmBytes ? wasmBytes.slice(0) : null,
                workerId: (currentMiningStrategy !== 'solo' && poolWorkerId) ? poolWorkerId : 0
            });
            workers.push(w);
        }
    } catch (err) {
        console.error("toggleMining error:", err);
        rotateReadOnlyRpcProvider((err && err.message) || 'toggleMining error');
        stopMining(false);
        if (triggerType !== 'user' && isMiningDesired) {
            autoResumeFailureCount++;
            lastAutoResumeFailureTime = Date.now();
            updateMiningUIState('standby_unseeded');
        } else {
            // ARGON GUARANTEE: Never leave button stuck in 'seeding' or disabled on error
            try {
                const readOnly = getLiveReadOnlyContract();
                const curSeed = readOnly ? await withRpcTimeout(readOnly.seed(currentEpochRound), RPC_VIEW_TIMEOUT_MS, 'toggleMining catch seed').catch(() => null) : null;
                if (!curSeed || curSeed === '0x0000000000000000000000000000000000000000000000000000000000000000') {
                    updateMiningUIState('standby_unseeded');
                } else {
                    updateMiningUIState(isMiningDesired ? 'standby_unseeded' : 'stopped');
                }
            } catch (_) {
                updateMiningUIState(isMiningDesired ? 'standby_unseeded' : 'stopped');
            }
        }
    } finally {
        isStartingMining = false;
    }
}

function stopMining(isUserExplicit = false) {
    isMiningActive = false;
    isStartingMining = false;
    if (isUserExplicit) {
        pausedMiningForClaimModal = false;
        isMiningDesired = false;
        localStorage.setItem('xbux_mining_desired', 'false');
        clearSoloAutoResumeRound();
        releaseScreenWakeLock();
        stopBackgroundKeepalive();
    }
    if (workers && workers.length > 0) {
        workers.forEach(w => {
            try {
                w.postMessage({ action: 'stop' });
                w.terminate();
            } catch (e) {}
        });
    }
    workers = [];
    threadHashRates = {};
    const statHpsEl = document.getElementById('statHps');
    if (statHpsEl) {
        statHpsEl.textContent = '0 H/s';
        statHpsEl.title = '0 H/s';
    }
    const barRoast = document.getElementById('barRoast');
    if (barRoast) barRoast.style.width = '0%';
    updateThreadUI();

    if (isUserExplicit) {
        updateMiningUIState('stopped');
        logTerminal(`[MINER] Brewing paused.`);
    }
}

let threadHashRates = {};
function handleWorkerMessage(e) {
    const data = e.data;
    if (data.type === 'error') {
        logTerminal(`❌ [WORKER ERROR] ${data.message}`);
        stopMining();
        return;
    }
    if (data.type === 'telemetry') {
        totalHashesSession += data.hashes;
        threadHashRates[data.threadId] = data.hps;

        let totalHps = 0;
        for (let tid in threadHashRates) totalHps += threadHashRates[tid];

        const statHpsEl = document.getElementById('statHps');
        if (statHpsEl) {
            statHpsEl.textContent = formatHashrate(totalHps);
            statHpsEl.title = `${Math.round(totalHps).toLocaleString()} H/s`;
        }
        document.getElementById('statHashes').textContent = totalHashesSession.toLocaleString();

        const modulo = 5000;
        const pct = (totalHashesSession % modulo) / (modulo / 100);
        document.getElementById('barRoast').style.width = pct + '%';
    } else if (data.type === 'found') {
        if (typeof currentMiningStrategy !== 'undefined' && currentMiningStrategy !== 'solo') {
            onPoolBlockSolved(data.nonce, data.hash, data.solution, data.challenge);
        } else {
            onBlockSolved(data.nonce, data.hash, data.solution, data.challenge);
        }
    }
}

function onBlockSolved(nonce, hash, solution, challenge) {
    if (currentMode === 'live' && (!SANDBOX_STATE.seed || SANDBOX_STATE.seed === '0x0000000000000000000000000000000000000000000000000000000000000000')) {
        stopMining(false);
        updateMiningUIState('standby_unseeded');
        return;
    }
    if (challenge && challenge.toLowerCase() !== SANDBOX_STATE.challenge.toLowerCase()) {
        return;
    }
    // Immediately capture proof in KMV buffer
    recordKmvProof(nonce, hash, solution, challenge);
    commitBlockSubmission(nonce, hash, solution);
}

function commitBlockSubmission(nonce, hash, solution) {
    minedBlocksSession++;
    document.getElementById('statMinedCount').textContent = minedBlocksSession;

    const zeroBits = countLeadingZeroBits(hash);
    let rewardType = 'standard';

    if (isCanonicalMotherlodeDigest(hash)) {
        rewardType = 'motherlode';
        playMotherlodeWinningSound();
        const solverAddr = (typeof activeWalletAddress === 'string' && activeWalletAddress.length >= 10) ? `${activeWalletAddress.slice(0, 6)}...${activeWalletAddress.slice(-4)}` : 'You';
        const shockwavePot = (typeof currentMode !== 'undefined' && currentMode === 'live') ? (SANDBOX_STATE.motherlodeVault || 0) : Math.max(159817.35, SANDBOX_STATE.motherlodeVault || 0);
        triggerMotherlodeShockwave(solverAddr, Math.round(shockwavePot * 0.90));
        logTerminal(`🔥 [MOTHERLODE UNLOCKED!] Ultra-rare Golden Nonce discovered (${zeroBits} zero bits)!`);

        if (currentMode === 'live') {
            logTerminal(`💰 [VAULT PAYOUT] Golden Nonce captured in Slot #1! Round reward + 90% Motherlode vault split will mint on Base Sepolia when round closes.`);
        } else {
            const vaultAmount = Math.max(159817.35, SANDBOX_STATE.motherlodeVault);
            const rewardAmount = Math.round(vaultAmount * 0.90);
            const recycled = vaultAmount - rewardAmount;
            SANDBOX_STATE.motherlodeVault = 159817.35; // Reset to Era 1 active round baseline
            SANDBOX_STATE.balance += rewardAmount;
            SANDBOX_STATE.totalSupply += rewardAmount;
            SANDBOX_STATE.reservoir = (SANDBOX_STATE.reservoir || 0) + recycled;

            localStorage.setItem('xbux_balance', SANDBOX_STATE.balance.toString());
            localStorage.setItem('xbux_supply', SANDBOX_STATE.totalSupply.toString());
            localStorage.setItem('xbux_motherlode', '159817.35');
            localStorage.setItem('xbux_reservoir', SANDBOX_STATE.reservoir.toString());

            logTerminal(`💰 [VAULT PAYOUT] +${rewardAmount.toLocaleString()} $XBUX awarded (90% split amongst solvers at end of round, ${recycled.toLocaleString(undefined, {minimumFractionDigits: 2, maximumFractionDigits: 2})} $XBUX recycled into Reservoir)`);
            logTerminal(`👑 [MOTHERLODE SPONSOR] Immortalized in Motherlode Vault history: ${SANDBOX_STATE.marqueeSponsor}`);

            // Atomic Promotion of On-Deck Challenger to Stadium Marquee
            if (SANDBOX_STATE.onDeckRecord > 0) {
                logTerminal(`⚡ [MARQUEE PROMOTION] ${SANDBOX_STATE.onDeckSponsor} is promoted from On-Deck to Sovereign Stadium Marquee!`);
                SANDBOX_STATE.marqueeSponsor = SANDBOX_STATE.onDeckSponsor;
                SANDBOX_STATE.marqueeRecord = SANDBOX_STATE.onDeckRecord;
                SANDBOX_STATE.marqueeShield = true;
                SANDBOX_STATE.onDeckSponsor = '';
                SANDBOX_STATE.onDeckRecord = 0;
                localStorage.setItem('xbux_marquee_sponsor', SANDBOX_STATE.marqueeSponsor);
                localStorage.setItem('xbux_marquee_record', SANDBOX_STATE.marqueeRecord.toString());
                localStorage.setItem('xbux_marquee_shield', 'true');
                localStorage.removeItem('xbux_ondeck_sponsor');
                localStorage.removeItem('xbux_ondeck_record');
            } else {
                SANDBOX_STATE.marqueeShield = false;
                SANDBOX_STATE.marqueeRecord = 0;
                localStorage.setItem('xbux_marquee_shield', 'false');
                localStorage.setItem('xbux_marquee_record', '0');
            }
        }
    } else if (zeroBits >= 17) {
        rewardType = 'ultra';
        playSuperProofSound();
        const inTop8 = kmvBuffer.some(item => String(item.nonce) === String(nonce));
        logTerminal(`⚡ [ULTRA SUPER ROAST · 32X] Elite proof discovered (${zeroBits} zero bits · 32X KMV Weight Tier)! ${inTop8 ? 'Promoted in Top-8 KMV buffer.' : 'Recorded.'}`);
    } else if (zeroBits >= 15) {
        rewardType = 'super';
        playSuperProofSound();
        const inTop8 = kmvBuffer.some(item => String(item.nonce) === String(nonce));
        logTerminal(`⚡ [SUPER ROAST · 8X] High quality proof discovered (${zeroBits} zero bits · 8X KMV Weight Tier)! ${inTop8 ? 'Promoted in Top-8 KMV buffer.' : 'Recorded.'}`);
    } else {
        rewardType = 'standard';
        playProofBufferedSound();
        logTerminal(`🎯 [PROOF BUFFERED] Nonce: #${nonce} | Quality: ${zeroBits} zero bits. Buffered for Round #${currentEpochRound}.`);
    }

    addBlockToLedger(minedBlocksSession, userAddress, hash, rewardType, zeroBits, currentEpochRound);
    updateUI();
}

function addBlockToLedger(blockNum, miner, hash, rewardType = 'standard', zeroBits = 14, epoch = 1, nonce = null, shareMultiplier = 1) {
    const list = document.getElementById('recentBlocksList');
    if (!list) return;
    const placeholder = list.querySelector('#emptyRecentBlocksPlaceholder');
    if (placeholder) placeholder.remove();

    const safeMiner = (typeof miner === 'string' && miner.length >= 12) ? miner : (userAddress || getActiveMiningRecipient() || '0x0000000000000000000000000000000000000000');
    miner = safeMiner;

    const div = document.createElement('div');
    const isPoolEntry = nonce !== null && nonce !== undefined;
    const itemLabel = isPoolEntry ? `Share #${blockNum}` : `Solution #${blockNum}`;

    if (rewardType === 'motherlode') {
        // TIER 1: THE MOTHERLODE (Fiery Gold & Purple)
        div.className = 'p-3 rounded-xl bg-gradient-to-r from-purple-950/90 via-amber-950/80 to-purple-950/90 border-2 border-amber-400 shadow-lg shadow-amber-500/30 flex justify-between items-center animate-pulse';
        div.innerHTML = `
            <div>
                <div class="text-amber-300 font-black flex items-center space-x-1.5 text-xs">
                    <span class="text-base animate-bounce">🔥</span>
                    <span>${itemLabel} (MOTHERLODE VEIN)</span>
                    <span class="bg-gradient-to-r from-amber-400 to-amber-600 text-black text-[9px] px-1.5 py-0.5 rounded font-black tracking-wider uppercase ml-1 shadow">ROUND SETTLEMENT</span>
                </div>
                <div class="text-[10px] text-amber-200/70 font-mono">Round #${epoch} · Golden Nonce (${zeroBits} bits) · Solver: ${miner.slice(0, 8)}...${miner.slice(-4)}</div>
            </div>
            <div class="text-[10px] text-amber-300 font-mono font-bold">
                ${hash.slice(0, 12)}...
            </div>
        `;
    } else if (rewardType === 'ultra') {
        // TIER 2A: ULTRA SUPER ROAST (32X Bonus at N+5 = 17+ bits — Electric Violet / Fuchsia-Cyan)
        const multBadge = isPoolEntry ? '32X POOL SHARES' : '32X WEIGHT';
        div.className = 'p-2.5 rounded-xl bg-gradient-to-r from-fuchsia-950/80 via-cosmic-900/95 to-cyan-950/80 border border-fuchsia-400/60 flex justify-between items-center shadow-md shadow-fuchsia-500/15';
        div.innerHTML = `
            <div>
                <div class="text-fuchsia-300 font-bold text-xs flex items-center space-x-1.5">
                    <span>⚡ ${itemLabel}</span>
                    <span class="px-1.5 py-0.5 rounded bg-fuchsia-500/20 text-fuchsia-200 border border-fuchsia-400/50 text-[9px] uppercase font-extrabold">ULTRA SUPER ROAST · ${multBadge} (${zeroBits} BITS)</span>
                </div>
                <div class="text-[10px] text-fuchsia-200/80 font-mono">Round #${epoch} · Elite Quality (${zeroBits} bits · 32X Credit) · Solver: ${miner.slice(0, 8)}...${miner.slice(-4)}</div>
            </div>
            <div class="text-[10px] text-fuchsia-300 font-mono font-bold">
                ${hash.slice(0, 10)}...
            </div>
        `;
    } else if (rewardType === 'super') {
        // TIER 2B: SUPER ROAST (8X Bonus at N+3 = 15-16 bits — Neon Cyan)
        const multBadge = isPoolEntry ? '8X POOL SHARES' : '8X WEIGHT';
        div.className = 'p-2.5 rounded-xl bg-cosmic-900/90 border border-cyan-500/50 flex justify-between items-center shadow-sm shadow-cyan-500/10';
        div.innerHTML = `
            <div>
                <div class="text-neon-cyan font-bold text-xs flex items-center space-x-1.5">
                    <span>⚡ ${itemLabel}</span>
                    <span class="px-1.5 py-0.5 rounded bg-cyan-500/20 text-neon-cyan border border-cyan-500/40 text-[9px] uppercase font-bold">SUPER ROAST · ${multBadge} (${zeroBits} BITS)</span>
                </div>
                <div class="text-[10px] text-cyan-200/70 font-mono">Round #${epoch} · High Quality (${zeroBits} bits · 8X Credit) · Solver: ${miner.slice(0, 8)}...${miner.slice(-4)}</div>
            </div>
            <div class="text-[10px] text-cyan-400 font-mono">
                ${hash.slice(0, 10)}...
            </div>
        `;
    } else if (rewardType === 'share') {
        // TIER 3: POOL SHARE (Orange / Amber)
        div.className = 'p-2.5 rounded-xl bg-cosmic-900/80 border border-amber-500/40 flex justify-between items-center';
        const noncePart = nonce !== null && nonce !== undefined ? ` · Nonce #${nonce}` : '';
        div.innerHTML = `
            <div>
                <div class="text-amber-400 font-bold text-xs flex items-center space-x-1.5 font-mono">
                    <span>Share #${blockNum}</span>
                    <span class="px-1.5 py-0.5 rounded bg-amber-500/20 text-amber-300 border border-amber-500/40 text-[9px] uppercase font-bold">POOL SHARE (${zeroBits} BITS)</span>
                </div>
                <div class="text-[10px] text-gray-400 font-mono">Round #${epoch}${noncePart} · Solver: ${miner.slice(0, 8)}...${miner.slice(-4)}</div>
            </div>
            <div class="text-[10px] text-amber-400 font-mono">
                ${hash.slice(0, 10)}...
            </div>
        `;
    } else {
        // TIER 4: REGULAR BLOCK (Neon Green)
        div.className = 'p-2.5 rounded-xl bg-cosmic-900/80 border border-neon-green/30 flex justify-between items-center';
        div.innerHTML = `
            <div>
                <div class="text-neon-green font-bold text-xs flex items-center space-x-1.5">
                    <span>Solution #${blockNum}</span>
                    <span class="px-1.5 py-0.5 rounded bg-neon-green/10 text-neon-green text-[9px] font-bold border border-neon-green/30 uppercase">REGULAR</span>
                </div>
                <div class="text-[10px] text-gray-400 font-mono">Round #${epoch} · Standard Proof (${zeroBits} bits) · Solver: ${miner.slice(0, 8)}...${miner.slice(-4)}</div>
            </div>
            <div class="text-[10px] text-gray-400 font-mono">
                ${hash.slice(0, 10)}...
            </div>
        `;
    }

    list.prepend(div);
    while (list.children.length > 50) {
        list.removeChild(list.lastChild);
    }
}

function rehydrateRecentSolutionsFromKmvBuffer(activeRound) {
    if (typeof currentMiningStrategy !== 'undefined' && currentMiningStrategy !== 'solo') return;
    if (!Array.isArray(kmvBuffer) || kmvBuffer.length === 0) return;
    const list = document.getElementById('recentBlocksList');
    if (!list) return;
    const hasExistingItems = list.children.length > 0 && !list.querySelector('#emptyRecentBlocksPlaceholder');
    if (hasExistingItems) return;

    const sortedByTime = [...kmvBuffer].sort((a, b) => (a.timestamp || 0) - (b.timestamp || 0));
    const solverAddr = (userAddress && userAddress.length >= 12) ? userAddress : getActiveMiningRecipient();
    for (let i = 0; i < sortedByTime.length; i++) {
        const item = sortedByTime[i];
        if (!item || !item.hash) continue;
        minedBlocksSession++;
        const bits = item.leadingZeroBits || countLeadingZeroBits(item.hash);
        const rType = isCanonicalMotherlodeDigest(item.hash)
            ? 'motherlode'
            : (bits >= 17 ? 'ultra' : (bits >= 15 ? 'super' : 'standard'));
        addBlockToLedger(minedBlocksSession, solverAddr, item.hash, rType, bits, item.round ?? activeRound);
    }
    const statMinedEl = document.getElementById('statMinedCount');
    if (statMinedEl) statMinedEl.textContent = minedBlocksSession;
}

function copyAddress() {
    if (!userAddress) return;
    safeCopyToClipboard(userAddress).then((copied) => {
        if (copied) {
            alert("Copied address to clipboard: " + userAddress);
        } else {
            prompt("Wallet Address:", userAddress);
        }
    });
}

function logTerminal(msg) {
    const body = document.getElementById('terminalBody');
    if (!body) return;
    const time = new Date().toISOString().split('T')[1].slice(0, 8);
    const div = document.createElement('div');
    const tsSpan = document.createElement('span');
    tsSpan.className = 'text-gray-500';
    tsSpan.textContent = `[${time}] `;
    const msgSpan = document.createElement('span');
    msgSpan.textContent = String(msg ?? '');
    div.appendChild(tsSpan);
    div.appendChild(msgSpan);
    body.appendChild(div);
    while (body.children.length > 600) {
        body.removeChild(body.firstChild);
    }
    body.scrollTop = body.scrollHeight;
}

function clearTerminal() {
    document.getElementById('terminalBody').innerHTML = '<div class="text-gray-500">[SYSTEM] Terminal log cleared.</div>';
}

// ============================================================================
// GALACTIC WALL OF HONOR, BENEFACTOR LEADERBOARD & NPC SPONSORSHIP ENGINE
// ============================================================================

const DEFAULT_PATRONS = [
    {
        name: "Satoshi Nakamoto x The EVM",
        amount: 0,
        reserveFloor: 50000,
        highestSingle: 0,
        memo: "For the CPU in every pocket, and the world computer that never sleeps. ☕🚀✨",
        tier: "Genesis",
        lastActive: "Genesis Block",
        isGenesis: true,
        era: 1
    }
];

let lastUpdatedSponsorName = null;
let currentEraSelection = '1';

function onEraRollChange(val) {
    currentEraSelection = val;
    renderPatronLeaderboard();
}

function initPatrons() {
    const raw = localStorage.getItem('xbux_patron_leaderboard');
    if (raw) {
        try {
            const list = JSON.parse(raw);
            const dummyNames = new Set([
                "base ecosystem builders", "cypherpunk archive dao", "tokyo espresso club",
                "decentralized mesh protocol", "aerodrome liquidity syndicate", "0xspacebux"
            ]);
            // Purge legacy dummy patrons and simulated NPCs
            SANDBOX_STATE.patronLeaderboard = list.filter(p => {
                if (p.isGenesis) return true;
                if (!p.name) return false;
                if (p.name.startsWith('@')) return false;
                if (dummyNames.has(p.name.trim().toLowerCase())) return false;
                return true;
            });
            if (!SANDBOX_STATE.patronLeaderboard.some(p => p.isGenesis)) {
                SANDBOX_STATE.patronLeaderboard.unshift(DEFAULT_PATRONS[0]);
            }
            localStorage.setItem('xbux_patron_leaderboard', JSON.stringify(SANDBOX_STATE.patronLeaderboard));
        } catch (e) {
            SANDBOX_STATE.patronLeaderboard = [...DEFAULT_PATRONS];
        }
    } else {
        SANDBOX_STATE.patronLeaderboard = [...DEFAULT_PATRONS];
        localStorage.setItem('xbux_patron_leaderboard', JSON.stringify(SANDBOX_STATE.patronLeaderboard));
    }
    startBurnFeedTicker();
}

function getPatronTier(amount, isMarquee) {
    if (isMarquee) return 'Marquee';
    if (amount >= 25000) return 'Supernova';
    if (amount >= 10000) return 'Pulsar';
    return 'Comet';
}

function renderPatronLeaderboard() {
    const tableBody = document.getElementById('patronTableBody');
    if (!tableBody) return;

    // Filter by selected Era or All-Time Titans
    const badgeEra = document.getElementById('badgeEraStatus');
    const lblPoolTitle = document.getElementById('lblSponsoringPoolTitle');
    const thTotal = document.getElementById('thTotalSponsoring');
    const isAllTime = (currentEraSelection === 'alltime');

    let baseList = [];
    let genesisPatron = null;
    let communityPatrons = [];
    let displayList = [];
    let totalSponsored = 0;

    if (isAllTime) {
        if (badgeEra) {
            badgeEra.textContent = 'ALL-TIME TITANS';
            badgeEra.className = 'px-2 py-0.5 rounded text-[10px] font-bold bg-amber-500/20 text-amber-300 border border-amber-500/40';
        }
        if (lblPoolTitle) lblPoolTitle.textContent = 'ALL-TIME BURN TOTAL';
        if (thTotal) thTotal.textContent = 'All-Time Burn Total';

        baseList = [...SANDBOX_STATE.patronLeaderboard];
        genesisPatron = baseList.find(p => p.isGenesis);
        communityPatrons = baseList.filter(p => !p.isGenesis);

        // Sort community benefactors strictly by total burned amount descending
        communityPatrons.sort((a, b) => (b.amount || 0) - (a.amount || 0));

        // In All-Time Titans, pin Genesis Dedication as foundational Row 0
        displayList = genesisPatron ? [genesisPatron, ...communityPatrons] : communityPatrons;
        totalSponsored = communityPatrons.reduce((acc, p) => acc + (p.amount || 0), 0);
    } else {
        if (badgeEra) {
            badgeEra.textContent = `ACTIVE ERA ${currentEraSelection}`;
            badgeEra.className = 'px-2 py-0.5 rounded text-[10px] font-bold bg-neon-green/20 text-neon-green border border-neon-green/40';
        }
        if (lblPoolTitle) lblPoolTitle.textContent = `ERA ${currentEraSelection} BURN TOTAL`;
        if (thTotal) thTotal.textContent = `Era ${currentEraSelection} Burn Total`;

        // In current active era, do NOT display or pin Genesis Block; show strictly Era benefactors
        baseList = SANDBOX_STATE.patronLeaderboard.filter(p => !p.isGenesis && (!p.era || p.era.toString() === currentEraSelection));
        communityPatrons = baseList;
        communityPatrons.sort((a, b) => (b.amount || 0) - (a.amount || 0));
        displayList = communityPatrons;
        totalSponsored = communityPatrons.reduce((acc, p) => acc + (p.amount || 0), 0);
    }

    const elTotal = document.getElementById('statTotalSponsored');
    if (elTotal) elTotal.textContent = totalSponsored.toLocaleString() + ' $XBUX';

    // Update wallet balance for sponsor form
    const elSponsorBal = document.getElementById('lblSponsorWalletBalance');
    if (elSponsorBal) elSponsorBal.textContent = formatPrecisionBalance(SANDBOX_STATE.balance);

    // Update On-Deck Challenger Staging Display
    const elOnDeckSponsor = document.getElementById('onDeckSponsorDisplay');
    const elOnDeckRecord = document.getElementById('onDeckRecordDisplay');
    const elOnDeckMinBid = document.getElementById('onDeckMinBidDisplay');
    if (elOnDeckSponsor && elOnDeckRecord && elOnDeckMinBid) {
        if (SANDBOX_STATE.onDeckSponsor) {
            elOnDeckSponsor.textContent = `👑 ${SANDBOX_STATE.onDeckSponsor}`;
            elOnDeckRecord.textContent = (SANDBOX_STATE.onDeckRecord || 0).toLocaleString();
            const minChallenger = Math.floor(((SANDBOX_STATE.onDeckRecord || 0) * 110) / 100);
            elOnDeckMinBid.textContent = `${minChallenger.toLocaleString()} $XBUX`;
        } else {
            elOnDeckSponsor.textContent = 'None (Open from 50,000 $XBUX Floor)';
            elOnDeckRecord.textContent = '0';
            elOnDeckMinBid.textContent = '50,000 $XBUX';
        }
    }

    // Update preset button for Marquee or On-Deck
    const btnMarqueePreset = document.getElementById('btnMarqueePreset');
    if (btnMarqueePreset) {
        if (!SANDBOX_STATE.marqueeShield) {
            const currentRecord = SANDBOX_STATE.marqueeRecord || 0;
            const req = currentRecord === 0 ? 50000 : Math.max(50000, Math.floor((currentRecord * 110) / 100));
            btnMarqueePreset.textContent = `👑 Claim Stadium Marquee (${req.toLocaleString()} $XBUX)`;
        } else {
            const onDeckRecord = SANDBOX_STATE.onDeckRecord || 0;
            const req = onDeckRecord === 0 ? 50000 : Math.max(50000, Math.floor((onDeckRecord * 110) / 100));
            btnMarqueePreset.textContent = `⚡ Stage On-Deck for Motherlode #2 (${req.toLocaleString()} $XBUX)`;
        }
    }

    tableBody.innerHTML = '';

    if (displayList.length === 0) {
        tableBody.innerHTML = `<tr><td colspan="6" class="text-center py-8 text-gray-500 font-mono">No on-chain patrons recorded in Era ${escapeHtml(currentEraSelection)} yet. Be the first to fuel the reservoir! (Min: 1,000 $XBUX)</td></tr>`;
        return;
    }

    displayList.forEach((patron, index) => {
        const tr = document.createElement('tr');
        const isHighlight = lastUpdatedSponsorName && (patron.name === lastUpdatedSponsorName);
        tr.className = isHighlight 
            ? 'bg-amber-500/20 text-white transition-all duration-700 font-mono' 
            : 'hover:bg-cosmic-700/30 transition-colors font-mono';

        let rankHtml = '';
        let tierHtml = '';
        let amountHtml = '';

        if (patron.isGenesis) {
            rankHtml = `<span class="inline-flex items-center justify-center px-2 py-0.5 rounded text-[10px] font-bold bg-purple-500/20 text-purple-300 border border-purple-500/40">🏛️ GENESIS</span>`;
            tierHtml = `<span class="px-2 py-0.5 rounded text-[10px] font-bold bg-amber-500/20 text-amber-300 border border-amber-500/50">👑 GENESIS DEDICATION</span>`;
            amountHtml = `<div class="font-bold text-gray-400 font-mono">0.00 <span class="text-[10px] text-amber-400/90 font-normal">(500k Floor)</span></div>`;
        } else {
            const rankIndex = (isAllTime && genesisPatron) ? index : index + 1; // 1-based rank for community
            if (rankIndex === 1) {
                rankHtml = `<span class="text-amber-300 font-bold font-mono pl-2 text-xs">#1</span>`;
            } else if (rankIndex === 2) {
                rankHtml = `<span class="text-yellow-300 font-bold font-mono pl-2 text-xs">#2</span>`;
            } else if (rankIndex === 3) {
                rankHtml = `<span class="text-yellow-400 font-bold font-mono pl-2 text-xs">#3</span>`;
            } else {
                rankHtml = `<span class="text-gray-400 font-mono pl-2 text-xs">#${rankIndex}</span>`;
            }

            const isMarqueeHolder = (SANDBOX_STATE.marqueeSponsor && patron.name.toLowerCase() === SANDBOX_STATE.marqueeSponsor.toLowerCase());
            const isOnDeckHolder = (SANDBOX_STATE.onDeckSponsor && patron.name.toLowerCase() === SANDBOX_STATE.onDeckSponsor.toLowerCase());
            if (isMarqueeHolder) {
                tierHtml = `<span class="px-2 py-0.5 rounded text-[10px] font-bold bg-amber-500/20 text-amber-300 border border-amber-500/50">👑 MARQUEE</span>`;
            } else if (isOnDeckHolder) {
                tierHtml = `<span class="px-2 py-0.5 rounded text-[10px] font-bold bg-purple-500/20 text-purple-300 border border-purple-500/50">⚡ ON-DECK (MOTHERLODE #2)</span>`;
            } else if (rankIndex === 1) {
                tierHtml = `<span class="px-2 py-0.5 rounded text-[10px] font-bold bg-amber-500/20 text-amber-300 border border-amber-500/40">🏛️ GRAND PATRON</span>`;
            } else if (patron.amount >= 25000 || patron.tier === 'Supernova') {
                tierHtml = `<span class="px-2 py-0.5 rounded text-[10px] font-bold bg-yellow-500/20 text-yellow-300 border border-yellow-500/40">⭐ SUPERNOVA</span>`;
            } else if (patron.amount >= 10000 || patron.tier === 'Pulsar') {
                tierHtml = `<span class="px-2 py-0.5 rounded text-[10px] font-bold bg-cyan-500/20 text-cyan-300 border border-cyan-500/40">💫 PULSAR</span>`;
            } else {
                tierHtml = `<span class="px-2 py-0.5 rounded text-[10px] font-bold bg-orange-500/20 text-orange-300 border border-orange-500/40">☄️ COMET</span>`;
            }

            amountHtml = `<div class="font-bold text-neon-green font-mono">${(patron.amount || 0).toLocaleString()} <span class="text-[10px] text-gray-400 font-normal">$XBUX</span></div>`;
        }

        tr.innerHTML = `
            <td class="py-3 px-3 align-middle">${rankHtml}</td>
            <td class="py-3 px-3 align-middle">
                <div class="font-bold text-white flex items-center space-x-1.5">
                    <span>${escapeHtml(patron.name)}</span>
                </div>
            </td>
            <td class="py-3 px-3 align-middle">${tierHtml}</td>
            <td class="py-3 px-3 align-middle">${amountHtml}</td>
            <td class="py-3 px-3 align-middle">
                <div class="text-gray-300 text-[11px] truncate max-w-md" title="${escapeHtml(patron.memo || '')}">
                    <span class="italic ${patron.isGenesis ? 'text-amber-200/90 font-medium' : 'text-gray-300'}">"${escapeHtml(patron.memo || 'Supporting SpaceBux Reservoir')}"</span>
                </div>
            </td>
            <td class="py-3 px-3 align-middle text-right text-[10px] text-gray-400">
                ${escapeHtml(patron.lastActive || 'Round #1')}
            </td>
        `;
        tableBody.appendChild(tr);
    });
}

function updateLiveTicker(text) {
    const ticker = document.getElementById('patronLiveTicker');
    if (ticker) {
        ticker.textContent = text;
        ticker.classList.remove('text-amber-300');
        void ticker.offsetWidth; // Trigger reflow for animation
        ticker.classList.add('text-amber-300');
    }
    const topTicker = document.getElementById('topPatronLiveTicker');
    if (topTicker) {
        topTicker.textContent = text;
        topTicker.classList.remove('text-amber-300');
        void topTicker.offsetWidth; // Trigger reflow for animation
        topTicker.classList.add('text-amber-300');
    }
}

let burnFeedIndex = 0;
let burnTickerInterval = null;

function rotateBurnFeedTicker() {
    const list = (SANDBOX_STATE.patronLeaderboard || []).filter(p => p.memo && p.memo.trim().length > 0);
    if (!list || list.length === 0) return;
    const patron = list[burnFeedIndex % list.length];
    burnFeedIndex++;
    const amtStr = (patron.amount && patron.amount > 0)
        ? `+${patron.amount.toLocaleString()} $XBUX`
        : (patron.isGenesis ? 'Genesis Dedication' : 'Benefactor');
    const text = `${patron.name} (${amtStr}): "${patron.memo}"`;
    updateLiveTicker(text);
}

function startBurnFeedTicker() {
    if (burnTickerInterval) clearInterval(burnTickerInterval);
    rotateBurnFeedTicker();
    burnTickerInterval = setInterval(rotateBurnFeedTicker, 5000);
}

function syncNpcEngineUI() {
    // Decommissioned: Base Sepolia live testnet uses purely real on-chain sponsorships
}
function toggleNpcSimulation() {}

function toggleSponsorForm() {
    const panel = document.getElementById('sponsorFormPanel');
    if (!panel) return;
    panel.classList.toggle('hidden');
    const balEl = document.getElementById('lblSponsorWalletBalance');
    if (balEl) balEl.textContent = formatPrecisionBalance(SANDBOX_STATE.balance);
}

function setSponsorPreset(amt) {
    const el = document.getElementById('inputSponsorAmount');
    if (el) el.value = amt;
}

function setSponsorMarqueePreset() {
    const el = document.getElementById('inputSponsorAmount');
    if (!SANDBOX_STATE.marqueeShield) {
        const record = SANDBOX_STATE.marqueeRecord || 0;
        const req = record === 0 ? 50000 : Math.max(50000, Math.floor((record * 110) / 100));
        if (el) el.value = req;
    } else {
        const onDeck = SANDBOX_STATE.onDeckRecord || 0;
        const req = onDeck === 0 ? 50000 : Math.max(50000, Math.floor((onDeck * 110) / 100));
        if (el) el.value = req;
    }
}

function setSponsorOnDeckPreset() {
    const el = document.getElementById('inputSponsorAmount');
    const onDeck = SANDBOX_STATE.onDeckRecord || 0;
    const req = onDeck === 0 ? 50000 : Math.max(50000, Math.floor((onDeck * 110) / 100));
    if (el) el.value = req;
}

async function submitUserSponsorship() {
    const nameEl = document.getElementById('inputSponsorName');
    const amtEl = document.getElementById('inputSponsorAmount');
    const memoEl = document.getElementById('inputSponsorMemo');

    const name = (nameEl ? nameEl.value.trim() : '') || 'Anonymous Benefactor';
    const amount = parseFloat(amtEl ? amtEl.value : '0');
    const memo = (memoEl ? memoEl.value.trim() : '') || 'Roasting blocks on open silicon! ☕🚀';

    if (isNaN(amount) || amount < 1000) {
        alert("Minimum sponsorship contribution is 1,000 $XBUX.");
        return;
    }

    if (amount > SANDBOX_STATE.balance) {
        alert(`Insufficient $XBUX balance!\n\nYour balance: ${SANDBOX_STATE.balance.toLocaleString()} $XBUX\nRequired: ${amount.toLocaleString()} $XBUX\n\nTip: Brew some blocks in the Roastery or claim testnet tokens from the Wallet tab!`);
        return;
    }

    // Confirm burn
    const confirmed = confirm(
        `🔥 CONFIRM RESERVOIR SPONSORSHIP (BURN-ON-DEPOSIT)\n\n` +
        `Benefactor: ${name}\n` +
        `Amount to Burn: ${amount.toLocaleString()} $XBUX\n` +
        `Network: ${currentMode === 'live' ? 'Base Sepolia Testnet (Chain ID 84532)' : 'Instant Sandbox'}\n` +
        `Destination: 100% permanently burned into the Hydrological Reservoir (dripping 2 bps/round: 80% to Routine Miner Rain, 20% to Motherlode Vault)\n\n` +
        `Tokens are permanently burned to preserve the 21 Billion hard cap.\nProceed?`
    );
    if (!confirmed) return;

    if (currentMode === 'live') {
        if (!signer || !userAddress) {
            if (activeWalletType === 'smart_wallet') {
                await connectCoinbaseSmartWallet();
            } else if (window.ethereum) {
                await connectWallet();
            } else {
                openWalletModal();
            }
            if (!signer) return;
        }
        try {
            const tokenAddr = (window.BASE_SEPOLIA_CONFIG && window.BASE_SEPOLIA_CONFIG.tokenAddress) || TESTNET_CONTRACT_ADDRESS;
            const parsedAmount = ethers.parseEther(amount.toString());
            const readProvider = getReadOnlyRpcProvider();
            let confirmedTxHash = null;
            let confirmedBlock = null;

            if (activeWalletType === 'smart_wallet' && coinbaseSmartProvider) {
                logTerminal(`⚡ [SPONSOR] Routing ${amount} $XBUX Reservoir burn via Coinbase Paymaster (with self-funded fallback)...`);
                const tokenAbi = window.SPACE_BUCKS_ABI || SPACE_BUCKS_ABI;
                const iface = new ethers.Interface(tokenAbi);
                const callData = iface.encodeFunctionData("sponsorReservoir", [parsedAmount, name, memo]);
                const tokenRead = new ethers.Contract(tokenAddr, tokenAbi, readProvider);
                const prevRes = await tokenRead.hydrologicalReservoir().catch(() => 0n);

                const resolved = await sendSmartWalletVaultCall(tokenAddr, callData, async () => {
                    const curRes = await tokenRead.hydrologicalReservoir().catch(() => 0n);
                    return curRes >= prevRes + parsedAmount;
                });
                confirmedTxHash = resolved.txHash || resolved.hash;
                logTerminal(`✅ [SPONSOR CONFIRMED] Smart Wallet Reservoir burn completed (${confirmedTxHash})`);
            } else {
                const userBal = await readProvider.getBalance(userAddress).catch(() => 0n);
                if (userBal < ethers.parseEther("0.00002")) {
                    logTerminal(`🛑 [GAS EXHAUSTED] Wallet holds 0 ETH on Base Sepolia for Reservoir burn gas.`);
                    showGasExhaustionModal(
                        "Your wallet holds 0 ETH on Base Sepolia to cover the Reservoir burn transaction gas (<$0.001).",
                        { title: '0 ETH for Reservoir Burn Gas', subtitle: 'Base Sepolia Gas Required', icon: '⛽' }
                    );
                    return;
                }
                const token = new ethers.Contract(tokenAddr, window.SPACE_BUCKS_ABI || SPACE_BUCKS_ABI, signer);
                logTerminal(`🔥 [SPONSOR] Dispatching ${amount} $XBUX burn to Hydrological Reservoir on Base Sepolia...`);
                const tx = await token.sponsorReservoir(parsedAmount, name, memo);
                logTerminal(`⏳ [TX BROADCAST] Hash: ${tx.hash}`);
                logTerminal(`🔗 View on Basescan: ${getActiveExplorerUrl()}/tx/${tx.hash}`);
                const receipt = await tx.wait();
                confirmedTxHash = tx.hash;
                confirmedBlock = receipt ? receipt.blockNumber : null;
                logTerminal(`✅ [SPONSOR CONFIRMED] Block #${receipt.blockNumber} Gas Used: ${receipt.gasUsed}`);
            }
            playChime(true);

            // Record sponsorship into Leaderboard state & localStorage
            let patron = SANDBOX_STATE.patronLeaderboard.find(p => p.name.toLowerCase() === name.toLowerCase());
            if (patron) {
                patron.amount = (patron.amount || 0) + amount;
                patron.highestSingle = Math.max(patron.highestSingle || 0, amount);
                patron.memo = memo;
                patron.lastActive = "Base Sepolia Verified";
                patron.era = 1;
            } else {
                patron = {
                    name: name,
                    amount: amount,
                    highestSingle: amount,
                    memo: memo,
                    tier: getPatronTier(amount, false),
                    era: 1,
                    lastActive: "Base Sepolia Verified"
                };
                SANDBOX_STATE.patronLeaderboard.push(patron);
            }
            localStorage.setItem('xbux_patron_leaderboard', JSON.stringify(SANDBOX_STATE.patronLeaderboard));
            lastUpdatedSponsorName = name;

            // Also record into sponsorship burns ledger
            try {
                const burnKey = getAccountStorageKey('sponsorship_burns');
                let userBurns = JSON.parse(localStorage.getItem(burnKey) || '[]');
                if (confirmedTxHash && !userBurns.some(b => b.txHash === confirmedTxHash)) {
                    userBurns.unshift({
                        amount: amount,
                        name: name,
                        memo: memo,
                        txHash: confirmedTxHash,
                        block: confirmedBlock,
                        timestamp: Date.now()
                    });
                    if (userBurns.length > 300) userBurns = userBurns.slice(0, 300);
                    localStorage.setItem(burnKey, JSON.stringify(userBurns));
                }
            } catch (bErr) {}

            const amtEl = document.getElementById('inputSponsorAmount');
            const memoEl = document.getElementById('inputSponsorMemo');
            if (amtEl) amtEl.value = '';
            if (memoEl) memoEl.value = '';

            await syncOnChainState(true);
            refreshAccountLedger();
            alert(`🎉 Successfully sponsored the Reservoir on Base Sepolia with ${amount.toLocaleString()} $XBUX!\nTx: ${confirmedTxHash}`);
        } catch (err) {
            console.error("Sponsor error:", err);
            logTerminal(`❌ [SPONSOR FAILED] ${err.reason || err.message}`);
            alert(`Sponsorship failed: ${err.reason || err.message}`);
        }
        return;
    }

    // Deduct from wallet & burn from circulating supply to preserve 21B hard cap
    SANDBOX_STATE.balance -= amount;
    SANDBOX_STATE.totalSupply = Math.max(0, SANDBOX_STATE.totalSupply - amount);
    localStorage.setItem('xbux_balance', SANDBOX_STATE.balance.toString());
    localStorage.setItem('xbux_supply', SANDBOX_STATE.totalSupply.toString());

    // 100% of burn enters Hydrological Reservoir
    SANDBOX_STATE.reservoir = (SANDBOX_STATE.reservoir || 0) + amount;
    localStorage.setItem('xbux_reservoir', SANDBOX_STATE.reservoir.toString());

    // Update or add to leaderboard
    let patron = SANDBOX_STATE.patronLeaderboard.find(p => p.name.toLowerCase() === name.toLowerCase());
    if (patron) {
        patron.amount += amount;
        patron.highestSingle = Math.max(patron.highestSingle || 0, amount);
        patron.memo = memo;
        patron.lastActive = "Just now";
    } else {
        patron = {
            name: name,
            amount: amount,
            highestSingle: amount,
            memo: memo,
            tier: getPatronTier(amount, false),
            era: 1,
            lastActive: "Just now"
        };
        SANDBOX_STATE.patronLeaderboard.push(patron);
    }

    // Check Marquee or On-Deck claim
    if (!SANDBOX_STATE.marqueeShield) {
        const currentRecord = SANDBOX_STATE.marqueeRecord || 0;
        const minMarqueeThreshold = currentRecord === 0 ? 50000 : Math.floor((currentRecord * 110) / 100);

        if (amount >= minMarqueeThreshold && amount >= 50000) {
            SANDBOX_STATE.marqueeRecord = amount;
            SANDBOX_STATE.marqueeSponsor = name;
            SANDBOX_STATE.marqueeShield = true;
            localStorage.setItem('xbux_marquee_record', amount.toString());
            localStorage.setItem('xbux_marquee_sponsor', SANDBOX_STATE.marqueeSponsor);
            localStorage.setItem('xbux_marquee_shield', 'true');
            patron.tier = 'Marquee';

            playChime(true);
            logTerminal(`👑 [MARQUEE CLAIMED] You (${name}) claimed the Stadium Marquee with ${amount.toLocaleString()} $XBUX! (Shielded for 1 Motherlode or 90 Rounds)`);
        } else {
            playChime(true);
            logTerminal(`🔥 [SPONSORSHIP CONFIRMED] ${name} burned ${amount.toLocaleString()} $XBUX into the Hydrological Reservoir!`);
        }
    } else {
        const currentOnDeck = SANDBOX_STATE.onDeckRecord || 0;
        const minOnDeckThreshold = currentOnDeck === 0 ? 50000 : Math.floor((currentOnDeck * 110) / 100);

        if (amount >= minOnDeckThreshold && amount >= 50000) {
            SANDBOX_STATE.onDeckRecord = amount;
            SANDBOX_STATE.onDeckSponsor = name;
            localStorage.setItem('xbux_ondeck_record', amount.toString());
            localStorage.setItem('xbux_ondeck_sponsor', name);

            playChime(true);
            logTerminal(`⚡ [ON-DECK STAGED] You (${name}) staged as On-Deck Presenter for the NEXT Motherlode with ${amount.toLocaleString()} $XBUX!`);
        } else {
            playChime(true);
            logTerminal(`🔥 [SPONSORSHIP CONFIRMED] ${name} burned ${amount.toLocaleString()} $XBUX into the Hydrological Reservoir!`);
        }
    }

    lastUpdatedSponsorName = name;
    localStorage.setItem('xbux_patron_leaderboard', JSON.stringify(SANDBOX_STATE.patronLeaderboard));
    updateLiveTicker(`${name} sponsored +${amount.toLocaleString()} $XBUX: "${memo}"`);

    // Reset inputs
    if (amtEl) amtEl.value = '';
    if (memoEl) memoEl.value = '';

    updateUI();
    renderPatronLeaderboard();

    alert(`🎉 Sponsorship successful!\n\nYou burned ${amount.toLocaleString()} $XBUX into the SpaceBux Hydrological Reservoir. Check the Wall of Honor!`);
}

function resetPatronLeaderboard() {
    if (!confirm("Reset the Patron Wall of Honor back to Genesis default?")) return;
    localStorage.removeItem('xbux_patron_leaderboard');
    localStorage.removeItem('xbux_marquee_record');
    localStorage.removeItem('xbux_marquee_sponsor');
    localStorage.removeItem('xbux_marquee_url');
    localStorage.removeItem('xbux_marquee_shield');
    localStorage.removeItem('xbux_ondeck_sponsor');
    localStorage.removeItem('xbux_ondeck_record');
    SANDBOX_STATE.marqueeSponsor = 'Satoshi Nakamoto x The EVM';
    SANDBOX_STATE.marqueeUrl = 'https://ethereum.org';
    SANDBOX_STATE.marqueeRecord = 0;
    SANDBOX_STATE.marqueeShield = false;
    SANDBOX_STATE.onDeckSponsor = '';
    SANDBOX_STATE.onDeckRecord = 0;
    initPatrons();
    setupWalletListeners();
    updateUI();
    renderPatronLeaderboard();
    logTerminal(`[LEADERBOARD] Reset to Genesis default.`);
}

function scrollToLeaderboard() {
    switchTab('roastery', true);
    const tabRoastery = document.getElementById('tabRoastery');
    const tabBenefactors = document.getElementById('tabBenefactors');
    if (tabRoastery) {
        tabRoastery.className = 'pb-3 border-b-2 border-transparent text-gray-400 hover:text-gray-200 flex items-center space-x-2 whitespace-nowrap';
    }
    if (tabBenefactors) {
        tabBenefactors.className = 'pb-3 border-b-2 border-amber-500 text-amber-400 flex items-center space-x-2 whitespace-nowrap';
    }
    const el = document.getElementById('patronWallSection');
    if (el) {
        el.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }
}

// Dynamically sync sticky header height so the pinned Navigation Tabs row locks cleanly right below the top header
function syncStickyHeaderOffset() {
    const headerEl = document.getElementById('mainHeader');
    if (headerEl) {
        document.documentElement.style.setProperty('--header-height', `${headerEl.offsetHeight}px`);
    }
}
window.addEventListener('resize', syncStickyHeaderOffset);

// ============================================================================
// [REC-09, REC-10, REC-11] POOL COORDINATOR & MINING STRATEGY ENGINE
// ============================================================================

currentMiningStrategy = localStorage.getItem('xbux_mining_strategy') || currentMiningStrategy || 'syndicate';
let poolWorkerId = 0;
let poolAuthorizedAddress = '';
let poolWebSocket = null;
let poolWsRequestId = 1;
let poolPendingRequests = new Map();

function authorizePoolSessionIfNeeded() {
    if (currentMiningStrategy === 'solo') return Promise.resolve(null);
    if (!poolWebSocket || poolWebSocket.readyState !== WebSocket.OPEN) {
        connectPoolWebSocket();
        return Promise.resolve(null);
    }
    const minerAddr = (typeof userAddress !== 'undefined' && userAddress && userAddress.startsWith('0x') && userAddress.length === 42)
        ? userAddress
        : '0x0000000000000000000000000000000000000000';
    if (poolAuthorizedAddress && poolAuthorizedAddress.toLowerCase() === minerAddr.toLowerCase()) {
        return Promise.resolve(null);
    }
    poolAuthorizedAddress = minerAddr;
    const prevWorkerId = poolWorkerId;
    return sendPoolJsonRpc('mining.authorize', [minerAddr, 'x']).then((authResult) => {
        if (authResult && authResult.workerId) {
            poolWorkerId = Number(authResult.workerId);
            logTerminal(`[POOL WS] 🆔 Authorized ${minerAddr.slice(0, 6)}...${minerAddr.slice(-4)} → Worker ID #${poolWorkerId}`);
            if (isMiningActive && prevWorkerId !== poolWorkerId && workers && workers.length > 0) {
                stopMining(false);
                setTimeout(() => { toggleMining('system'); }, 150);
            }
        }
        return authResult;
    }).catch((err) => {
        poolAuthorizedAddress = '';
        console.warn("[POOL WS] Re-authorization notice:", err);
        return null;
    });
}
let poolAcceptedShares = 0;
let poolRejectedShares = 0;
let poolRoundAcceptedShares = 0;
let poolRoundRejectedShares = 0;
let poolCurrentTrackedRound = 0;
let poolActiveWorkers = 0;
let poolRoundTotalShares = 0;
let poolReconnectTimer = null;
let poolHeartbeatTimer = null;
let isPoolConnecting = false;

function applyPoolStats(stats) {
    if (!stats || typeof stats !== 'object') return;
    if (stats.activeWorkers !== undefined) {
        poolActiveWorkers = Math.max(0, Number(stats.activeWorkers) || 0);
    }
    if (stats.totalRoundShares !== undefined) {
        poolRoundTotalShares = Math.max(0, Number(stats.totalRoundShares) || 0);
    }
    if (typeof updateStrategyUI === 'function') updateStrategyUI();
    if (typeof updateUI === 'function') updateUI();
}

function ensurePoolRoundTracking(roundNum) {
    const r = Number(roundNum || 0);
    if (r > 0 && poolCurrentTrackedRound !== r) {
        poolCurrentTrackedRound = r;
        poolRoundAcceptedShares = 0;
        poolRoundRejectedShares = 0;
        poolRoundTotalShares = 0;
        poolSharesHistory = [];
        if (typeof updateStrategyUI === 'function') updateStrategyUI();
        if (typeof updateUI === 'function') updateUI();
        if (typeof renderKmvTable === 'function') renderKmvTable();
    }
}

function normalizePoolHost(raw) {
    if (!raw || typeof raw !== 'string') return '';
    let host = raw.trim();
    host = host.replace(/^(wss?|https?):\/\//i, '');
    host = host.split(/[/?#]/)[0].trim();
    if (!host || !/^[a-zA-Z0-9.-]+(:[0-9]{1,5})?$/.test(host)) return '';
    const hostname = host.split(':')[0].toLowerCase();
    const isClientLocal = typeof window !== 'undefined' && window.location && (window.location.hostname === 'localhost' || window.location.hostname === '127.0.0.1');
    if (!isClientLocal && (hostname === 'localhost' || hostname === '127.0.0.1' || hostname.startsWith('10.') || hostname.startsWith('192.168.') || /^172\.(1[6-9]|2\d|3[01])\./.test(hostname))) {
        return '';
    }
    return host;
}

function updateCustomPoolBadge() {
    const btn = typeof document !== 'undefined' ? document.getElementById('btnCustomPoolHost') : null;
    if (!btn) return;
    const customPool = typeof localStorage !== 'undefined' ? localStorage.getItem('xbux_custom_pool_host') : null;
    if (customPool) {
        btn.textContent = `⚙️ ${customPool}`;
        btn.className = 'text-[10px] font-mono px-2 py-0.5 rounded-full bg-cyan-500/20 hover:bg-cyan-500/30 text-cyan-300 border border-cyan-500/50 transition cursor-pointer max-w-[160px] truncate';
    } else {
        btn.textContent = '⚙️ Pool Host';
        btn.className = 'text-[10px] font-mono px-2 py-0.5 rounded-full bg-cosmic-800 hover:bg-cosmic-700 text-gray-300 border border-cosmic-700 transition cursor-pointer';
    }
}

function openCustomPoolModal() {
    const modal = document.getElementById('customPoolModal');
    const input = document.getElementById('customPoolHostInput');
    if (input) input.value = localStorage.getItem('xbux_custom_pool_host') || '';
    if (modal) modal.classList.remove('hidden');
}

function closeCustomPoolModal() {
    const modal = document.getElementById('customPoolModal');
    if (modal) modal.classList.add('hidden');
}

function applyCustomPoolHost(host) {
    if (host) {
        localStorage.setItem('xbux_custom_pool_host', host);
        logTerminal(`🌐 [POOL HOST] Switched pool relay to wss://${host} — reconnecting automatically...`);
    } else {
        localStorage.removeItem('xbux_custom_pool_host');
        logTerminal(`🌐 [POOL HOST] Reset pool relay to default host — reconnecting automatically...`);
    }
    updateCustomPoolBadge();
    closeCustomPoolModal();
    if (typeof disconnectPoolWebSocket === 'function') disconnectPoolWebSocket();
    if (currentMiningStrategy !== 'solo' && typeof connectPoolWebSocket === 'function') {
        connectPoolWebSocket();
    }
}

function saveCustomPoolHost() {
    const input = document.getElementById('customPoolHostInput');
    const host = normalizePoolHost(input ? input.value : '');
    applyCustomPoolHost(host);
}

function resetCustomPoolHost() {
    const input = document.getElementById('customPoolHostInput');
    if (input) input.value = '';
    applyCustomPoolHost('');
}

function getPoolWebSocketUrl(strategy) {
    const pool = POOL_REGISTRY[strategy] || POOL_REGISTRY.syndicate;
    const customPool = localStorage.getItem('xbux_custom_pool_host');
    if (customPool) {
        return `wss://${customPool}${pool.wsPath}`;
    }
    const isLocal = window.location.hostname === 'localhost' || window.location.hostname === '127.0.0.1';
    if (isLocal) {
        return `ws://localhost:${pool.wsPort}`;
    }
    // Decoupled Cloudflare Edge coordinator with custom community pool override support
    const defaultPoolHost = (typeof window !== 'undefined' && window.BASE_SEPOLIA_CONFIG && window.BASE_SEPOLIA_CONFIG.poolHost) || 'pool.spacebux.fyi';
    return `wss://${defaultPoolHost}${pool.wsPath}`;
}

function enforcePoolModeForSmartWallet({ notify = false, preferredPool = 'syndicate' } = {}) {
    if (activeWalletType !== 'smart_wallet') return false;
    const wasSolo = currentMiningStrategy === 'solo';
    const validPoolKeys = Object.keys(POOL_REGISTRY);
    const targetPool = validPoolKeys.includes(preferredPool) ? preferredPool : 'syndicate';

    if (wasSolo) {
        currentMiningStrategy = targetPool;
        localStorage.setItem('xbux_mining_strategy', targetPool);
        const poolMeta = POOL_REGISTRY[targetPool] || POOL_REGISTRY.syndicate;
        logTerminal(`🛡️ [EOA-ONLY SOLO] Smart Wallets use Pool Modes (${poolMeta.label}) so you never have to babysit the ${getTransitGraceLabel()} grace timer at 00:00. Switched to ${targetPool.toUpperCase()} POOL ($0 gas).`);
        if (typeof updateSoloGasWarningUI === 'function') updateSoloGasWarningUI().catch(() => {});
        if (typeof updatePendingTransitUI === 'function') updatePendingTransitUI();
        if (typeof updateStrategyUI === 'function') updateStrategyUI();
        if (typeof renderKmvTable === 'function') renderKmvTable();
        if (typeof connectPoolWebSocket === 'function') connectPoolWebSocket();
        if (isMiningActive) {
            stopMining(false);
            setTimeout(() => { toggleMining('system'); }, 250);
        }
    } else if (typeof updateStrategyUI === 'function') {
        updateStrategyUI();
    }

    if (notify) {
        alert(
            "⚡ Solo Mining is EOA-Only (MetaMask / Coinbase Wallet App)\n\n" +
            "Smart Wallets require biometric approval per transaction and cannot use the automated Gas Tank once deployed, meaning you would have to babysit every 30-second round transition.\n\n" +
            "Smart Wallet users can choose:\n" +
            "• 🤝 Syndicate Pool — smoothed shares, $0 gas\n" +
            "• 🎯 Hunter Pool — 100% Motherlode finder upside ('solo feel'), $0 gas!"
        );
    }
    return true;
}

async function setMiningStrategy(strategy) {
    getAudioContext();
    const validStrategies = [...Object.keys(POOL_REGISTRY), 'solo'];
    if (!validStrategies.includes(strategy)) strategy = 'syndicate';
    if (strategy === 'solo' && activeWalletType === 'smart_wallet') {
        enforcePoolModeForSmartWallet({ notify: true, preferredPool: POOL_REGISTRY[currentMiningStrategy] ? currentMiningStrategy : 'syndicate' });
        return;
    }
    const prevStrategy = currentMiningStrategy;
    currentMiningStrategy = strategy;

    if (prevStrategy === 'solo' && strategy !== 'solo') {
        autoPausedRound = null;
        clearSoloAutoResumeRound();
    }

    if (prevStrategy !== strategy && poolWebSocket) {
        disconnectPoolWebSocket();
    }

    if (strategy === 'solo' && isMiningActive) {
        const proceedSolo = await verifySoloMiningGasFeasibility();
        if (!proceedSolo) {
            currentMiningStrategy = prevStrategy;
            updateStrategyUI();
            updateSoloGasWarningUI().catch(() => {});
            logTerminal(`⛽ [SOLO PAUSED] Kept ${prevStrategy.toUpperCase()} POOL active after Solo gas feasibility check.`);
            return;
        }
    }

    localStorage.setItem('xbux_mining_strategy', strategy);

    updateStrategyUI();
    renderKmvTable();

    if (strategy === 'solo') {
        disconnectPoolWebSocket();
        logTerminal(`[STRATEGY] Switched to SOLO MINING (Direct on-chain submission).`);
        updateSoloGasWarningUI().then(r => {
            if (r && r.level === 'critical_zero') {
                logTerminal(`🚨 [0 ETH WARNING] Both Gas Tank (${r.tankEthStr} ETH) and wallet (${r.walletEthStr} ETH) have 0 ETH — fund before 00:00 or Solo submissions will fail.`);
            }
        }).catch(() => {});
    } else {
        updateSoloGasWarningUI().catch(() => {});
        logTerminal(`[STRATEGY] Switched to ${strategy.toUpperCase()} POOL. Connecting to coordinator...`);
        connectPoolWebSocket();
    }

    if (isMiningActive) {
        logTerminal(`🔄 [STRATEGY SWITCH] Re-synchronizing worker threads for ${strategy.toUpperCase()} challenge...`);
        stopMining(false);
        setTimeout(() => { toggleMining('system'); }, 250);
    } else {
        syncOnChainState(true);
    }
}

function updateStrategyUI() {
    const btnSyndicate = document.getElementById('btnStrategySyndicate');
    const btnHunter = document.getElementById('btnStrategyHunter');
    const btnSolo = document.getElementById('btnStrategySolo');
    const dotPoolWs = document.getElementById('dotPoolWs');
    const lblPoolWsStatus = document.getElementById('lblPoolWsStatus');
    const badgeSoloMode = document.getElementById('badgeSoloStrategyMode');
    const lblSoloFooter = document.getElementById('lblSoloFooterMode');

    if (!btnSyndicate || !btnHunter || !btnSolo) return;

    // Reset base styles for all registered pools + solo
    const baseBtnStyle = 'p-2.5 rounded-lg border text-left transition flex flex-col justify-between bg-cosmic-800/60 border-cosmic-700 hover:border-cosmic-600';
    [btnSyndicate, btnHunter, btnSolo].forEach(btn => {
        btn.className = baseBtnStyle;
    });
    Object.values(POOL_REGISTRY).forEach(p => {
        const customBtn = document.getElementById(p.btnId);
        if (customBtn) customBtn.className = baseBtnStyle;
    });

    const isSmartWalletLockedOut = activeWalletType === 'smart_wallet';
    if (badgeSoloMode) {
        badgeSoloMode.textContent = isSmartWalletLockedOut ? 'EOA ONLY' : 'Direct L2';
        badgeSoloMode.className = isSmartWalletLockedOut
            ? 'text-[9px] font-mono px-1.5 py-0.5 bg-amber-500/20 text-amber-300 rounded font-bold border border-amber-500/40'
            : 'text-[9px] font-mono px-1.5 py-0.5 bg-neon-cyan/20 text-neon-cyan rounded font-bold border border-neon-cyan/30';
    }
    if (lblSoloFooter) {
        lblSoloFooter.textContent = isSmartWalletLockedOut ? 'Smart Wallet → Pool Only' : 'On-Chain Direct';
    }
    if (isSmartWalletLockedOut) {
        btnSolo.className = 'p-2.5 rounded-lg border text-left transition flex flex-col justify-between bg-cosmic-900/50 border-cosmic-700/60 opacity-65 hover:opacity-85';
    }

    const isWsOpen = poolWebSocket && poolWebSocket.readyState === WebSocket.OPEN;

    if (currentMiningStrategy === 'syndicate') {
        btnSyndicate.className = 'p-2.5 rounded-lg border text-left transition flex flex-col justify-between bg-gradient-to-br from-amber-500/20 to-cosmic-800 border-amber-500/60 shadow-md shadow-amber-500/10';
        if (lblPoolWsStatus) lblPoolWsStatus.textContent = isWsOpen ? 'Syndicate Pool (Connected)' : 'Syndicate Pool (Connecting...)';
        if (dotPoolWs) dotPoolWs.className = isWsOpen ? 'w-1.5 h-1.5 rounded-full bg-neon-green animate-pulse' : 'w-1.5 h-1.5 rounded-full bg-amber-400';
    } else if (currentMiningStrategy === 'hunter') {
        btnHunter.className = 'p-2.5 rounded-lg border text-left transition flex flex-col justify-between bg-gradient-to-br from-purple-500/20 to-cosmic-800 border-purple-500/60 shadow-md shadow-purple-500/10';
        if (lblPoolWsStatus) lblPoolWsStatus.textContent = isWsOpen ? 'Hunter Pool (Connected)' : 'Hunter Pool (Connecting...)';
        if (dotPoolWs) dotPoolWs.className = isWsOpen ? 'w-1.5 h-1.5 rounded-full bg-neon-green animate-pulse' : 'w-1.5 h-1.5 rounded-full bg-purple-400';
    } else if (currentMiningStrategy === 'solo') {
        btnSolo.className = 'p-2.5 rounded-lg border text-left transition flex flex-col justify-between bg-gradient-to-br from-neon-cyan/20 to-cosmic-800 border-neon-cyan/60 shadow-md shadow-neon-cyan/10';
        const hasVaultFactory = (typeof getSoloVaultFactoryAddress === 'function') && Boolean(getSoloVaultFactoryAddress());
        if (lblPoolWsStatus) lblPoolWsStatus.textContent = hasVaultFactory ? 'Solo Mining (🛡️ Vault)' : 'Solo Mining (Direct)';
        if (dotPoolWs) dotPoolWs.className = 'w-1.5 h-1.5 rounded-full bg-neon-cyan';
    } else if (POOL_REGISTRY[currentMiningStrategy]) {
        const activePool = POOL_REGISTRY[currentMiningStrategy];
        const activeBtn = document.getElementById(activePool.btnId);
        if (activeBtn) {
            activeBtn.className = `p-2.5 rounded-lg border text-left transition flex flex-col justify-between bg-gradient-to-br from-${activePool.color}-500/20 to-cosmic-800 border-${activePool.color}-500/60 shadow-md`;
        }
        if (lblPoolWsStatus) lblPoolWsStatus.textContent = isWsOpen ? `${activePool.label} (Connected)` : `${activePool.label} (Connecting...)`;
        if (dotPoolWs) dotPoolWs.className = isWsOpen ? 'w-1.5 h-1.5 rounded-full bg-neon-green animate-pulse' : `w-1.5 h-1.5 rounded-full bg-${activePool.color}-400`;
    }

    const headingEl = document.getElementById('lblRecentBlocksHeading');
    const emptyPlaceholder = document.getElementById('emptyRecentBlocksPlaceholder');
    if (headingEl) {
        if (currentMiningStrategy === 'solo') {
            headingEl.textContent = 'Recently Solved Solutions';
            headingEl.className = 'text-xs font-mono text-neon-green uppercase tracking-wider font-bold';
            if (emptyPlaceholder) emptyPlaceholder.textContent = 'No solutions buffered yet this session. Click Start Brewing!';
        } else {
            headingEl.textContent = 'Recently Solved Shares';
            headingEl.className = 'text-xs font-mono text-amber-400 uppercase tracking-wider font-bold';
            if (emptyPlaceholder) emptyPlaceholder.textContent = 'No shares found yet this session. Click Start Brewing!';
        }
    }
    if (typeof updateSoloVaultUI === 'function') updateSoloVaultUI();
}

const poolShareOutbox = [];
let isFlushingPoolOutbox = false;

async function flushPoolShareOutbox() {
    if (isFlushingPoolOutbox || poolShareOutbox.length === 0) return;
    if (!poolWebSocket || poolWebSocket.readyState !== WebSocket.OPEN) return;
    isFlushingPoolOutbox = true;
    try {
        while (poolShareOutbox.length > 0) {
            const item = poolShareOutbox[0];
            if (SANDBOX_STATE.round && item.curRound !== SANDBOX_STATE.round) {
                poolShareOutbox.shift();
                continue;
            }
            if (SANDBOX_STATE.challenge && item.challenge && SANDBOX_STATE.challenge.toLowerCase() !== item.challenge.toLowerCase()) {
                poolShareOutbox.shift();
                continue;
            }
            try {
                const res = await sendPoolJsonRpc('mining.submit', [item.minerAddr, item.curRound, item.nonce.toString(), item.solution]);
                poolShareOutbox.shift();
                const shareMultiplier = Math.max(1, Number((res && res.shareMultiplier) || (item.zeroBits >= 17 ? 32 : (item.zeroBits >= 15 ? 8 : 1))));
                poolAcceptedShares += shareMultiplier;
                if (item.curRound === poolCurrentTrackedRound || poolCurrentTrackedRound === 0) {
                    poolRoundAcceptedShares += shareMultiplier;
                    poolRoundTotalShares = Math.max(poolRoundTotalShares + shareMultiplier, poolRoundAcceptedShares);
                }
                if (item.shareEntry) {
                    item.shareEntry.status = 'ACCEPTED';
                    item.shareEntry.shareMultiplier = shareMultiplier;
                }
                const verifiedDigest = (res && (res.digest || res.digestHex)) || item.hash;
                const isMotherlodeHit = Boolean(res && res.isMotherlode) || isCanonicalMotherlodeDigest(verifiedDigest);
                const shareRewardType = isMotherlodeHit
                    ? 'motherlode'
                    : ((shareMultiplier >= 32 || item.zeroBits >= 17) ? 'ultra' : ((shareMultiplier >= 8 || item.zeroBits >= 15) ? 'super' : 'share'));
                addBlockToLedger(minedBlocksSession, item.minerAddr, verifiedDigest, shareRewardType, item.zeroBits, item.curRound, item.nonce, shareMultiplier);
                logTerminal(`📤 [OUTBOX FLUSHED] Queued share for Round #${item.curRound} delivered & accepted!`);
                updateStrategyUI();
                updateUI();
                renderKmvTable();
            } catch (flushErr) {
                const msg = String((flushErr && flushErr.message) || '');
                if ((flushErr && flushErr.isWsTransportError) || /not connected|closed before response/i.test(msg)) {
                    break;
                }
                poolShareOutbox.shift();
                if (item.shareEntry) item.shareEntry.status = 'REJECTED';
            }
        }
    } finally {
        isFlushingPoolOutbox = false;
    }
}

function connectPoolWebSocket() {

    if (currentMiningStrategy === 'solo') return;
    const wsUrl = getPoolWebSocketUrl(currentMiningStrategy);

    if (poolWebSocket && (poolWebSocket.readyState === WebSocket.OPEN || poolWebSocket.readyState === WebSocket.CONNECTING)) {
        if (poolWebSocket.url === wsUrl) {
            if (poolWebSocket.readyState === WebSocket.OPEN) {
                authorizePoolSessionIfNeeded();
            }
            return;
        }
        disconnectPoolWebSocket();
    }

    if (poolReconnectTimer) clearTimeout(poolReconnectTimer);
    if (poolHeartbeatTimer) clearInterval(poolHeartbeatTimer);

    const dotPoolWs = document.getElementById('dotPoolWs');
    const lblPoolWsStatus = document.getElementById('lblPoolWsStatus');
    const activePool = POOL_REGISTRY[currentMiningStrategy] || POOL_REGISTRY.syndicate;

    if (lblPoolWsStatus) lblPoolWsStatus.textContent = `${activePool.label} (Connecting...)`;
    if (dotPoolWs) dotPoolWs.className = 'w-1.5 h-1.5 rounded-full bg-amber-400 animate-pulse';

    try {
        poolWebSocket = new WebSocket(wsUrl);

        poolWebSocket.onopen = () => {
            logTerminal(`[POOL WS] 🟢 Connected to ${currentMiningStrategy.toUpperCase()} pool via TLS.`);
            updateStrategyUI();

            // Handshake: mining.subscribe
            sendPoolJsonRpc('mining.subscribe', ['xbux-web-miner/1.0']).then(() => {
                const minerAddr = (typeof userAddress !== 'undefined' && userAddress && userAddress.startsWith('0x') && userAddress.length === 42)
                    ? userAddress
                    : '0x0000000000000000000000000000000000000000';
                poolAuthorizedAddress = minerAddr;
                return sendPoolJsonRpc('mining.authorize', [minerAddr, 'x']);
            }).then((authResult) => {
                if (authResult && authResult.workerId) {
                    const prevWid = poolWorkerId;
                    poolWorkerId = Number(authResult.workerId);
                    logTerminal(`[POOL WS] 🆔 Assigned Deterministic Worker ID #${poolWorkerId} (Phase 1 Anti-Theft Active)`);
                    if (isMiningActive && prevWid !== poolWorkerId && workers && workers.length > 0) {
                        stopMining(false);
                        setTimeout(() => { toggleMining('system'); }, 150);
                    }
                }
                flushPoolShareOutbox().catch(() => {});
                return sendPoolJsonRpc('pool.get_stats', []);
            }).then(stats => {
                applyPoolStats(stats);
            }).catch(e => {
                poolAuthorizedAddress = '';
                console.warn("[POOL WS] Handshake notice:", e);
            });

            // Heartbeat every 25 seconds
            poolHeartbeatTimer = setInterval(() => {
                if (poolWebSocket && poolWebSocket.readyState === WebSocket.OPEN) {
                    sendPoolJsonRpc('pool.get_stats', []).then(applyPoolStats).catch(() => {});
                }
            }, 25000);
        };

        poolWebSocket.onmessage = (event) => {
            try {
                const msg = JSON.parse(event.data);
                if (msg.method === 'mining.notify' && Array.isArray(msg.params)) {
                    const [rawRound, nSeed, nChallenge, nVault, nDiff, nWorkerId] = msg.params;
                    const nRound = Number(rawRound);
                    if (!Number.isSafeInteger(nRound) || nRound < 0) return;

                    const isCustomPool = Boolean(localStorage.getItem('xbux_custom_pool_host'));
                    const canonicalPool = POOL_REGISTRY[currentMiningStrategy];
                    const pinnedVault = (!isCustomPool && canonicalPool && canonicalPool.vaultAddress)
                        ? canonicalPool.vaultAddress
                        : (ethers.isAddress(nVault) ? ethers.getAddress(nVault) : getActiveVaultAddress());

                    if (!isCustomPool && canonicalPool && canonicalPool.vaultAddress && nVault && ethers.isAddress(nVault)) {
                        if (ethers.getAddress(nVault).toLowerCase() !== canonicalPool.vaultAddress.toLowerCase()) {
                            logTerminal(`🚨 [POOL SECURITY] Rejected mining.notify with mismatched vault ${nVault} (expected ${canonicalPool.vaultAddress}).`);
                            return;
                        }
                    }

                    const hasValidWsSeed = Boolean(nSeed && /^0x[0-9a-fA-F]{64}$/.test(nSeed) && nSeed !== ethers.ZeroHash);
                    const hasValidChainSeed = Boolean(
                        SANDBOX_STATE.round === nRound &&
                        SANDBOX_STATE.seed &&
                        /^0x[0-9a-fA-F]{64}$/.test(SANDBOX_STATE.seed) &&
                        SANDBOX_STATE.seed !== ethers.ZeroHash
                    );
                    if (hasValidChainSeed && hasValidWsSeed && nSeed.toLowerCase() !== SANDBOX_STATE.seed.toLowerCase()) {
                        logTerminal(`🚨 [POOL SECURITY] Rejected mining.notify with mismatched seed for Round #${nRound} (expected on-chain seed).`);
                        return;
                    }
                    const effectiveSeed = hasValidChainSeed
                        ? SANDBOX_STATE.seed
                        : (hasValidWsSeed ? nSeed : null);
                    if (!effectiveSeed || effectiveSeed === ethers.ZeroHash) {
                        logTerminal(`🚨 [POOL SECURITY] Rejected mining.notify with missing/zero seed for Round #${nRound}.`);
                        return;
                    }
                    const tokenAddr = (typeof window !== 'undefined' && window.BASE_SEPOLIA_CONFIG && window.BASE_SEPOLIA_CONFIG.tokenAddress) || TESTNET_CONTRACT_ADDRESS;
                    if (typeof ethers !== 'undefined' && ethers.AbiCoder && effectiveSeed && effectiveSeed !== ethers.ZeroHash && ethers.isAddress(tokenAddr) && ethers.isAddress(pinnedVault)) {
                        const expectedChallenge = ethers.keccak256(
                            ethers.AbiCoder.defaultAbiCoder().encode(
                                ['uint256', 'address', 'uint256', 'bytes32', 'address'],
                                [Number(BASE_SEPOLIA_CHAIN_ID), tokenAddr, nRound, effectiveSeed, pinnedVault]
                            )
                        );
                        if (!nChallenge || String(nChallenge).toLowerCase() !== expectedChallenge.toLowerCase()) {
                            logTerminal(`🚨 [POOL SECURITY] Rejected forged mining.notify challenge for Round #${nRound} (vault mismatch / challenge hijack attempt).`);
                            return;
                        }
                    }

                    const challengeChanged = !SANDBOX_STATE.challenge || (nChallenge && SANDBOX_STATE.challenge.toLowerCase() !== nChallenge.toLowerCase());
                    const parsedWorkerId = Number(nWorkerId);
                    const workerIdChanged = Number.isSafeInteger(parsedWorkerId) && parsedWorkerId > 0 && poolWorkerId !== parsedWorkerId;

                    if (Number.isSafeInteger(parsedWorkerId) && parsedWorkerId > 0) {
                        poolWorkerId = parsedWorkerId;
                    }
                    if (nChallenge && typeof SANDBOX_STATE !== 'undefined' && SANDBOX_STATE) {
                        currentEpochRound = nRound;
                        localStorage.setItem('xbux_epoch_round', String(currentEpochRound));
                        SANDBOX_STATE.round = nRound;
                        if (effectiveSeed) {
                            SANDBOX_STATE.seed = effectiveSeed;
                        }
                        SANDBOX_STATE.challenge = nChallenge;
                        ensurePoolRoundTracking(nRound);
                        const parsedDiff = Number(nDiff || 1);
                        SANDBOX_STATE.poolShareDifficulty = parsedDiff > 1 ? parsedDiff : 1;
                        if (parsedDiff > 1) {
                            const poolTargetBig = ((1n << 256n) - 1n) / BigInt(Math.floor(parsedDiff));
                            const nextTargetHex = '0x' + poolTargetBig.toString(16).padStart(64, '0');
                            const targetChanged = SANDBOX_STATE.equixTarget !== nextTargetHex;
                            SANDBOX_STATE.equixTarget = nextTargetHex;
                            if (targetChanged && isMiningActive && workers && workers.length > 0) {
                                stopMining(false);
                                setTimeout(() => { toggleMining('system'); }, 150);
                            }
                        }
                    }
                    if (!pausedMiningForClaimModal && (isMiningActive || isMiningDesired)) {
                        if (!isMiningActive || !workers || workers.length === 0 || challengeChanged || workerIdChanged) {
                            logTerminal(`🔄 [POOL NOTIFY] Round #${nRound} job ready (Worker #${poolWorkerId}). ${isMiningActive ? 'Refreshing' : 'Resuming'} workers...`);
                            stopMining(false);
                            setTimeout(() => { toggleMining('system'); }, 150);
                        }
                    }

                    // On round change, check if previous closed round has a settled reward proof for this user
                    if (nRound >= 1 && userAddress && userAddress.startsWith('0x') && userAddress !== '0x0000000000000000000000000000000000000000') {
                        const prevR = nRound - 1;
                        sendPoolJsonRpc('pool.get_merkle_proof', [prevR, userAddress]).then(async (proofInfo) => {
                            if (proofInfo && proofInfo.amount && BigInt(proofInfo.amount) > 0n) {
                                if (window.VaultCache) {
                                    await window.VaultCache.saveReceipt({
                                        round: prevR,
                                        miner: userAddress,
                                        vaultAddress: pinnedVault,
                                        amountWei: proofInfo.amount.toString(),
                                        merkleProof: proofInfo.proof,
                                        claimed: false
                                    });
                                    await updateVaultClaimsUI();
                                }
                                refreshAccountLedger();
                            }
                        }).catch(() => {});
                    }
                } else if (msg.method === 'pool.round_settled' && Array.isArray(msg.params)) {
                    const [settleData] = msg.params;
                    if (!settleData || typeof settleData !== 'object') return;
                    const r = Number(settleData.round);
                    if (!Number.isSafeInteger(r) || r < 0) return;
                    logTerminal(`🎉 [POOL SETTLEMENT] Round #${r} settled on-chain! Querying your reward allocation...`);
                    if (userAddress && userAddress.startsWith('0x') && userAddress !== '0x0000000000000000000000000000000000000000') {
                        const isCustomPool = Boolean(localStorage.getItem('xbux_custom_pool_host'));
                        const canonicalPool = POOL_REGISTRY[currentMiningStrategy];
                        const settledVault = (!isCustomPool && canonicalPool && canonicalPool.vaultAddress)
                            ? canonicalPool.vaultAddress
                            : (ethers.isAddress(settleData.vaultAddress) ? ethers.getAddress(settleData.vaultAddress) : getActiveVaultAddress());
                        const hasBountyInRound = (settleData.motherlodeFinder && settleData.motherlodeFinder.toLowerCase() === userAddress.toLowerCase())
                            || (Array.isArray(settleData.motherlodeFinders) && settleData.motherlodeFinders.some(f => f && f.toLowerCase() === userAddress.toLowerCase()))
                            || (settleData.finderBountyWei && BigInt(settleData.finderBountyWei) > 0n);
                        if (hasBountyInRound && ethers.isAddress(settledVault)) {
                            (async () => {
                                try {
                                    const vContract = new ethers.Contract(settledVault, VAULT_PERMIT_ABI, getReadOnlyRpcProvider());
                                    const fState = await resolveUserFinderBountyOnChain(vContract, Number(r), userAddress);
                                    if (fState.settled && fState.isFinder && fState.amountWei > 0n && !fState.claimed) {
                                        saveFinderBountyCandidate(userAddress, r, settledVault, {
                                            amountWei: fState.amountWei.toString(),
                                            claimed: false
                                        });
                                        const fbXbux = parseFloat(ethers.formatUnits(fState.amountWei, 18)).toFixed(2);
                                        logTerminal(`🏆 [FINDER BOUNTY READY] Your Golden Nonce won +${fbXbux} $XBUX Finder Bounty in Round #${r}!`);
                                        playChime(true);
                                        updateFinderBountyUI().catch(() => {});
                                        refreshAccountLedger();
                                    }
                                } catch (_) {}
                            })();
                        }
                        sendPoolJsonRpc('pool.get_merkle_proof', [r, userAddress]).then(async (proofInfo) => {
                            if (proofInfo && proofInfo.amount && BigInt(proofInfo.amount) > 0n) {
                                const xbuxAmt = parseFloat(ethers.formatUnits(proofInfo.amount, 18)).toFixed(2);
                                logTerminal(`💰 [POOL REWARD READY] You earned +${xbuxAmt} $XBUX in Round #${r}! Claim via Zero-ETH Permit or Vault Claim card.`);
                                playChime(true);
                                if (window.VaultCache) {
                                    await window.VaultCache.saveReceipt({
                                        round: r,
                                        miner: userAddress,
                                        vaultAddress: settledVault,
                                        amountWei: proofInfo.amount.toString(),
                                        merkleProof: proofInfo.proof,
                                        merkleRoot: settleData.merkleRoot,
                                        claimed: false
                                    });
                                    await updateVaultClaimsUI();
                                }
                                refreshAccountLedger();
                            }
                        }).catch(() => {});
                    }
                }

                if (msg.id && poolPendingRequests.has(msg.id)) {
                    const pendingReq = poolPendingRequests.get(msg.id);
                    poolPendingRequests.delete(msg.id);
                    if (pendingReq.timer) clearTimeout(pendingReq.timer);
                    if (msg.error) pendingReq.reject(new Error(msg.error.message || JSON.stringify(msg.error)));
                    else pendingReq.resolve((msg.result === true && msg.workerId !== undefined) ? { result: true, workerId: msg.workerId } : msg.result);
                }
            } catch (err) {
                console.error("[POOL WS] Failed to parse message:", err);
            }
        };

        poolWebSocket.onclose = () => {
            poolAuthorizedAddress = '';
            if (poolPendingRequests.size > 0) {
                for (const [, pendingReq] of poolPendingRequests.entries()) {
                    if (pendingReq.timer) clearTimeout(pendingReq.timer);
                    const wsErr = new Error("Pool WebSocket connection closed before response.");
                    wsErr.isWsTransportError = true;
                    pendingReq.reject(wsErr);
                }
                poolPendingRequests.clear();
            }
            updateStrategyUI();
            if (currentMiningStrategy !== 'solo') {
                poolReconnectTimer = setTimeout(() => {
                    connectPoolWebSocket();
                }, 1000);
            }
        };

        poolWebSocket.onerror = (err) => {
            console.warn("[POOL WS] Socket error:", err);
        };
    } catch (err) {
        console.error("[POOL WS] Connection failed:", err);
        if (currentMiningStrategy !== 'solo') {
            poolReconnectTimer = setTimeout(() => connectPoolWebSocket(), 1000);
        }
    }
}

let poolWsProbeInFlight = false;
function ensurePoolWebSocketHealthy() {
    if (currentMiningStrategy === 'solo') return false;
    if (!poolWebSocket || poolWebSocket.readyState === WebSocket.CLOSED || poolWebSocket.readyState === WebSocket.CLOSING) {
        if (poolReconnectTimer) clearTimeout(poolReconnectTimer);
        connectPoolWebSocket();
        return false;
    }
    if (poolWebSocket.readyState === WebSocket.CONNECTING) {
        return false;
    }
    if (poolWebSocket.readyState === WebSocket.OPEN && !poolWsProbeInFlight) {
        poolWsProbeInFlight = true;
        sendPoolJsonRpc('pool.get_stats', [], 2500)
            .then(applyPoolStats)
            .catch(() => {
                if (currentMiningStrategy !== 'solo') {
                    disconnectPoolWebSocket();
                    connectPoolWebSocket();
                }
            })
            .finally(() => {
                poolWsProbeInFlight = false;
            });
    }
    return true;
}

async function waitForPoolWebSocketReady(maxWaitMs = 2000) {
    if (currentMiningStrategy === 'solo') return false;
    ensurePoolWebSocketHealthy();
    const deadline = Date.now() + maxWaitMs;
    while (Date.now() < deadline) {
        if (poolWebSocket && poolWebSocket.readyState === WebSocket.OPEN && poolAuthorizedAddress) {
            return true;
        }
        await new Promise(r => setTimeout(r, 100));
    }
    return Boolean(poolWebSocket && poolWebSocket.readyState === WebSocket.OPEN);
}

function disconnectPoolWebSocket() {
    if (poolReconnectTimer) clearTimeout(poolReconnectTimer);
    if (poolHeartbeatTimer) clearInterval(poolHeartbeatTimer);
    poolAuthorizedAddress = '';
    if (poolWebSocket) {
        try {
            poolWebSocket.onclose = null;
            poolWebSocket.onerror = null;
            poolWebSocket.onmessage = null;
            poolWebSocket.close();
        } catch (e) {}
        poolWebSocket = null;
    }
    updateStrategyUI();
}

function sendPoolJsonRpc(method, params, timeoutMs = null) {
    return new Promise((resolve, reject) => {
        if (!poolWebSocket || poolWebSocket.readyState !== WebSocket.OPEN) {
            const wsErr = new Error("Pool WebSocket is not connected.");
            wsErr.isWsTransportError = true;
            return reject(wsErr);
        }
        const effectiveTimeout = timeoutMs || ((method === 'pool.relay_permit' || method === 'pool.relay_finder_permit') ? 65000 : 12000);
        const id = poolWsRequestId++;
        const timer = setTimeout(() => {
            if (poolPendingRequests.has(id)) {
                poolPendingRequests.delete(id);
                const err = new Error(`Pool RPC '${method}' timed out after ${effectiveTimeout}ms`);
                err.isWsTransportError = true;
                reject(err);
            }
        }, effectiveTimeout);
        poolPendingRequests.set(id, { resolve, reject, timer });
        poolWebSocket.send(JSON.stringify({ id, method, params }));
    });
}

let lastPoolShareAudioTime = 0;
const POOL_SHARE_AUDIO_DEBOUNCE_MS = 1500;

function onPoolBlockSolved(nonce, hash, solution, challenge) {
    minedBlocksSession++;
    const statMinedCount = document.getElementById('statMinedCount');
    if (statMinedCount) statMinedCount.textContent = minedBlocksSession;

    const zeroBits = countLeadingZeroBits(hash);
    const minerAddr = (typeof userAddress !== 'undefined' && userAddress) ? userAddress : '0x0000000000000000000000000000000000000000';
    const curRound = Number((typeof SANDBOX_STATE !== 'undefined' && SANDBOX_STATE.round) ? SANDBOX_STATE.round : currentEpochRound);
    ensurePoolRoundTracking(curRound);

    // Populate Tab 1 Recently Solved Shares only after coordinator accepts (prevents false Motherlode signals on rejected/stale shares)
    const shareEntry = {
        nonce: nonce.toString(),
        hash,
        solution,
        challenge,
        leadingZeroBits: zeroBits,
        timestamp: Date.now(),
        status: 'SUBMITTING'
    };
    poolSharesHistory.unshift(shareEntry);
    if (poolSharesHistory.length > 8) poolSharesHistory.pop();
    renderKmvTable();

    // Send Equi-X solution share to coordinator (auto-reauthorize/reconnect cleanly if iOS dropped WS)
    const submitShare = () => sendPoolJsonRpc('mining.submit', [minerAddr, curRound, nonce.toString(), solution]);
    submitShare().catch(async (err) => {
        const msg = String((err && err.message) || '');
        if ((err && err.isWsTransportError) || /not connected|closed before response/i.test(msg)) {
            const wsReady = await waitForPoolWebSocketReady(2500);
            if (!wsReady) {
                if (poolShareOutbox.length < 64) {
                    poolShareOutbox.push({ minerAddr, curRound, nonce, solution, challenge, hash, zeroBits, shareEntry });
                    shareEntry.status = 'QUEUED';
                    renderKmvTable();
                    logTerminal(`[POOL SHARE] ⏳ WS offline — queued Round #${curRound} share in outbox for automatic delivery on reconnect.`);
                    return { queuedInOutbox: true };
                }
                throw err;
            }
            if (SANDBOX_STATE.challenge && challenge && SANDBOX_STATE.challenge.toLowerCase() !== challenge.toLowerCase()) {
                return { staleDropped: true };
            }
            return await submitShare();
        }
        if (/not match authorized session|not authorized/i.test(msg)) {
            poolAuthorizedAddress = '';
            await authorizePoolSessionIfNeeded();
            return await submitShare();
        }
        throw err;
    }).then((res) => {
        if (res && (res.staleDropped || res.queuedInOutbox)) return;
        const shareMultiplier = Math.max(1, Number((res && res.shareMultiplier) || (zeroBits >= 17 ? 32 : (zeroBits >= 15 ? 8 : 1))));
        poolAcceptedShares += shareMultiplier;
        if (curRound === poolCurrentTrackedRound || poolCurrentTrackedRound === 0) {
            poolRoundAcceptedShares += shareMultiplier;
            poolRoundTotalShares = Math.max(poolRoundTotalShares + shareMultiplier, poolRoundAcceptedShares);
        }
        shareEntry.status = 'ACCEPTED';
        shareEntry.shareMultiplier = shareMultiplier;
        updateStrategyUI();
        updateUI();
        renderKmvTable();
        const multLabel = shareMultiplier > 1 ? ` [+${shareMultiplier}X BONUS SHARES]` : '';
        logTerminal(`💰 [POOL SHARE] ✅ Share accepted by coordinator!${multLabel} (Round #${curRound} Shares: ${poolRoundAcceptedShares} | Session Total: ${poolAcceptedShares})`);

        const verifiedDigest = (res && (res.digest || res.digestHex)) || hash;
        const digestMatchesMotherlode = isCanonicalMotherlodeDigest(verifiedDigest);
        const isMotherlodeHit = Boolean(res && res.isMotherlode) || digestMatchesMotherlode;
        const shareRewardType = isMotherlodeHit
            ? 'motherlode'
            : ((shareMultiplier >= 32 || zeroBits >= 17) ? 'ultra' : ((shareMultiplier >= 8 || zeroBits >= 15) ? 'super' : 'share'));
        addBlockToLedger(minedBlocksSession, minerAddr, verifiedDigest, shareRewardType, zeroBits, curRound, nonce, shareMultiplier);

        // Cache accepted share in IndexedDB (Failsafe 1)
        if (window.VaultCache && minerAddr.startsWith('0x') && minerAddr !== '0x0000000000000000000000000000000000000000') {
            window.VaultCache.saveActiveShare({
                round: curRound,
                miner: minerAddr,
                nonce: nonce.toString(),
                solution: solution,
                digest: verifiedDigest,
                shareMultiplier,
                isTop8: res ? res.isTop8 : false,
                isMotherlode: isMotherlodeHit,
                rank: res ? (res.rank ?? res.currentRank ?? 0) : 0,
                timestamp: Date.now()
            }).catch(() => {});
        }

        if (isMotherlodeHit) {
            saveFinderBountyCandidate(minerAddr, curRound, getActiveVaultAddress(), { claimed: false });
            playMotherlodeWinningSound();
            const shortSolver = (typeof minerAddr === 'string' && minerAddr.length >= 10) ? `${minerAddr.slice(0, 6)}...${minerAddr.slice(-4)}` : 'Pool Miner';
            const shockwavePot = (typeof currentMode !== 'undefined' && currentMode === 'live') ? (SANDBOX_STATE.motherlodeVault || 0) : Math.max(159817.35, SANDBOX_STATE.motherlodeVault || 0);
            triggerMotherlodeShockwave(shortSolver, Math.round(shockwavePot * 0.90));
            logTerminal(`🔥 [MOTHERLODE VEIN DISCOVERED IN POOL!] Golden Nonce (${zeroBits} zero bits) submitted to coordinator! Finder bounty staged for Round #${curRound} payout!`);
        } else if (shareRewardType === 'ultra') {
            playSuperProofSound();
            lastPoolShareAudioTime = Date.now();
            logTerminal(`⚡ [ULTRA SUPER ROAST · 32X] Elite pool share discovered (${zeroBits} zero bits)! Credited +32X PPLNS shares by coordinator.`);
        } else if (shareRewardType === 'super') {
            playSuperProofSound();
            lastPoolShareAudioTime = Date.now();
            logTerminal(`⚡ [SUPER ROAST · 8X] High quality pool share discovered (${zeroBits} zero bits)! Credited +8X PPLNS shares by coordinator.`);
        } else {
            const now = Date.now();
            if (now - lastPoolShareAudioTime >= POOL_SHARE_AUDIO_DEBOUNCE_MS) {
                lastPoolShareAudioTime = now;
                playProofBufferedSound();
            }
        }
    }).catch(err => {
        poolRejectedShares++;
        if (curRound === poolCurrentTrackedRound || poolCurrentTrackedRound === 0) {
            poolRoundRejectedShares++;
        }
        shareEntry.status = 'REJECTED';
        updateStrategyUI();
        renderKmvTable();
        logTerminal(`⚠️ [POOL SHARE] ❌ Share rejected: ${err.message}`);
    });
}

// ============================================================================
// [REC-10] EIP-712 ZERO-ETH PERMIT CLAIM ENGINE
// ============================================================================

let currentPermitClaimData = null;
let currentPermitClaimMode = 'routine';
let isClaimPermitInFlight = false;

const VAULT_PERMIT_ABI = [
    "function nonces(address miner) view returns (uint256)",
    "function coordinator() view returns (address)",
    "function hasClaimedRoutine(uint256 r, address miner) view returns (bool)",
    "function FINDER_CLAIM_PERMIT_TYPEHASH() view returns (bytes32)",
    "function settlements(uint256 r) view returns (bytes32 merkleRoot, uint256 routineTokensClaimable, uint256 motherlodePotTotal, uint256 finderBountyAmount, address motherlodeFinder, bool settled, bool finderClaimed)",
    "function finderGoldenCount(uint256 r, address finder) view returns (uint256)",
    "function totalGoldenNonces(uint256 r) view returns (uint256)",
    "function finderClaimedCount(uint256 r) view returns (uint256)",
    "function hasClaimedFinder(uint256 r, address finder) view returns (bool)",
    "function claimShare(uint256 r, uint256 amount, bytes32[] calldata proof) external",
    "function claimShareBatch(uint256[] calldata rounds, uint256[] calldata amounts, bytes32[][] calldata proofs) external",
    "function claimFinderBounty(uint256 r) external",
    "function claimWithPermit((address miner, address relayer, uint256 roundId, uint256 grossReward, uint256 relayerFeeXbux, uint256 deadline) claimData, bytes32[] calldata proof, bytes calldata signature) external",
    "function claimFinderBountyWithPermit((address finder, address relayer, uint256 roundId, uint256 grossReward, uint256 relayerFeeXbux, uint256 deadline) claimData, bytes calldata signature) external"
];

/**
 * Resolves Design A1 proportional multi-finder / multi-hit Motherlode bounty state on-chain,
 * falling back cleanly to single-finder V1 settlement fields if V2 views are absent.
 */
async function resolveUserFinderBountyOnChain(vaultContract, roundNum, userAddr) {
    const r = Number(roundNum);
    const [s, finderCount, totalNonces, hasClaimed] = await withRpcTimeout(Promise.all([
        vaultContract.settlements(r),
        typeof vaultContract.finderGoldenCount === 'function'
            ? vaultContract.finderGoldenCount(r, userAddr).catch(() => null)
            : Promise.resolve(null),
        typeof vaultContract.totalGoldenNonces === 'function'
            ? vaultContract.totalGoldenNonces(r).catch(() => null)
            : Promise.resolve(null),
        typeof vaultContract.hasClaimedFinder === 'function'
            ? vaultContract.hasClaimedFinder(r, userAddr).catch(() => null)
            : Promise.resolve(null)
    ]), RPC_VIEW_TIMEOUT_MS, 'resolveUserFinderBountyOnChain');

    if (!s || !s.settled) {
        return { settled: false, isFinder: false, claimed: false, amountWei: 0n, settlement: s };
    }
    const bountyWei = BigInt(s.finderBountyAmount || 0n);
    const totalN = totalNonces !== null ? BigInt(totalNonces) : 0n;
    const userN = finderCount !== null ? BigInt(finderCount) : 0n;

    if (totalN > 0n) {
        const isFinder = bountyWei > 0n && userN > 0n;
        const amountWei = isFinder ? (bountyWei * userN) / totalN : 0n;
        const claimed = Boolean((hasClaimed !== null && hasClaimed) || s.finderClaimed);
        return { settled: true, isFinder, claimed, amountWei, settlement: s };
    }

    const onChainFinder = (s.motherlodeFinder || '').toLowerCase();
    const isFinder = bountyWei > 0n && onChainFinder === (userAddr || '').toLowerCase();
    return {
        settled: true,
        isFinder,
        claimed: Boolean(s.finderClaimed),
        amountWei: isFinder ? bountyWei : 0n,
        settlement: s
    };
}

function getPoolStrategyForVault(vaultAddress) {
    if (vaultAddress && typeof vaultAddress === 'string') {
        const lower = vaultAddress.toLowerCase();
        const match = Object.values(POOL_REGISTRY).find(p => p.vaultAddress.toLowerCase() === lower || p.id.toLowerCase() === lower);
        if (match) return match.id;
    }
    return POOL_REGISTRY[currentMiningStrategy] ? currentMiningStrategy : 'syndicate';
}

const onDemandPoolChannels = new Map(); // wsUrl -> { ws, pending: Map, sendQueue: string[], nextId: number }

function getOrOpenOnDemandPoolChannel(wsUrl) {
    const existing = onDemandPoolChannels.get(wsUrl);
    if (existing && existing.ws && (existing.ws.readyState === 0 || existing.ws.readyState === WebSocket.OPEN)) {
        return existing;
    }
    const ws = new WebSocket(wsUrl);
    const channel = { ws, pending: new Map(), sendQueue: [], nextId: 1 };
    onDemandPoolChannels.set(wsUrl, channel);

    const teardown = (err) => {
        if (onDemandPoolChannels.get(wsUrl) === channel) {
            onDemandPoolChannels.delete(wsUrl);
        }
        for (const [, entry] of channel.pending.entries()) {
            clearTimeout(entry.timer);
            entry.reject(err);
        }
        channel.pending.clear();
        channel.sendQueue = [];
        try { ws.close(); } catch (_) {}
    };

    ws.onopen = () => {
        while (channel.sendQueue.length > 0 && ws.readyState === WebSocket.OPEN) {
            ws.send(channel.sendQueue.shift());
        }
    };
    ws.onmessage = (evt) => {
        try {
            const data = JSON.parse(evt.data);
            let entry = null;
            if (data.id !== undefined && data.id !== null && channel.pending.has(data.id)) {
                entry = channel.pending.get(data.id);
                channel.pending.delete(data.id);
            } else if (channel.pending.size === 1) {
                const firstKey = channel.pending.keys().next().value;
                entry = channel.pending.get(firstKey);
                channel.pending.delete(firstKey);
            }
            if (!entry) return;
            clearTimeout(entry.timer);
            if (data.error) {
                entry.reject(new Error(data.error.message || "Pool RPC Error"));
            } else {
                entry.resolve(data.result);
            }
            if (channel.pending.size === 0 && onDemandPoolChannels.get(wsUrl) === channel) {
                onDemandPoolChannels.delete(wsUrl);
                try { ws.close(); } catch (_) {}
            }
        } catch (e) {
            teardown(e);
        }
    };
    ws.onerror = () => {
        const err = new Error("Failed to connect to pool WebSocket");
        err.isWsTransportError = true;
        teardown(err);
    };
    ws.onclose = () => {
        if (channel.pending.size > 0) {
            const err = new Error("Pool WebSocket connection closed before response.");
            err.isWsTransportError = true;
            teardown(err);
        } else if (onDemandPoolChannels.get(wsUrl) === channel) {
            onDemandPoolChannels.delete(wsUrl);
        }
    };
    return channel;
}

/**
 * On-Demand Pool JSON-RPC query routed strictly to the target vault's pool coordinator
 */
async function queryPoolRpcOnDemand(method, params, targetVaultOrStrategy = null, timeoutMs = null) {
    const targetStrategy = getPoolStrategyForVault(targetVaultOrStrategy);
    const isRelay = (method === 'pool.relay_permit' || method === 'pool.relay_finder_permit');
    const effectiveTimeout = timeoutMs || (isRelay ? 65000 : 3500);
    if (poolWebSocket && poolWebSocket.readyState === WebSocket.OPEN && currentMiningStrategy === targetStrategy) {
        try {
            return await sendPoolJsonRpc(method, params, effectiveTimeout);
        } catch (wsPrimaryErr) {
            if (wsPrimaryErr && wsPrimaryErr.isWsTransportError && !isRelay) {
                try { connectPoolWebSocket(); } catch (_) {}
            } else {
                throw wsPrimaryErr;
            }
        }
    }
    return new Promise((resolve, reject) => {
        const wsUrl = getPoolWebSocketUrl(targetStrategy);
        try {
            const channel = getOrOpenOnDemandPoolChannel(wsUrl);
            const id = channel.nextId++;
            const timer = setTimeout(() => {
                if (!channel.pending.has(id)) return;
                channel.pending.delete(id);
                if (channel.pending.size === 0 && onDemandPoolChannels.get(wsUrl) === channel) {
                    onDemandPoolChannels.delete(wsUrl);
                    try { channel.ws.close(); } catch (_) {}
                }
                const err = new Error(`Pool query '${method}' timed out after ${effectiveTimeout}ms`);
                err.isWsTransportError = true;
                reject(err);
            }, effectiveTimeout);

            channel.pending.set(id, { resolve, reject, timer });
            const frame = JSON.stringify({ id, method, params });
            if (channel.ws.readyState === WebSocket.OPEN) {
                channel.ws.send(frame);
            } else {
                channel.sendQueue.push(frame);
            }
        } catch (e) {
            e.isWsTransportError = true;
            reject(e);
        }
    });
}

let currentSelectedPermitRound = null;
let currentSelectedPermitVault = null;
let currentPermitCurRoundBound = 0;
let permitModalRequestSeq = 0;
let modalUnclaimedReceiptsCache = null; // { address, items: [...] }

async function getVerifiedUnclaimedVaultReceipts(forceRefresh = false) {
    if (!window.VaultCache || !userAddress || !ethers.isAddress(userAddress)) return [];
    const normUser = userAddress.toLowerCase();
    if (!forceRefresh && modalUnclaimedReceiptsCache && modalUnclaimedReceiptsCache.address === normUser) {
        return modalUnclaimedReceiptsCache.items;
    }

    const rawReceipts = await window.VaultCache.getUnclaimedReceipts(userAddress);
    const readProvider = getReadOnlyRpcProvider();
    const verified = await batchVerifyVaultReceiptsOnChain(rawReceipts, userAddress, readProvider, { checkMerkleRoot: true });
    modalUnclaimedReceiptsCache = { address: normUser, items: verified, verifiedAt: Date.now() };
    updateLedgerUnclaimedBadge(verified.length);
    return verified;
}

function renderPermitModalUnclaimedPills(unclaimedList, activeRound, activeVault) {
    const container = document.getElementById('modalPermitUnclaimedContainer');
    const countEl = document.getElementById('modalPermitUnclaimedCount');
    const pillsEl = document.getElementById('modalPermitUnclaimedPills');
    const btnPrevUnclaimed = document.getElementById('btnPermitPrevUnclaimed');
    const btnNextUnclaimed = document.getElementById('btnPermitNextUnclaimed');
    if (!container || !pillsEl) return;

    if (!Array.isArray(unclaimedList) || unclaimedList.length === 0) {
        container.classList.add('hidden');
        pillsEl.innerHTML = '';
        if (countEl) countEl.textContent = '0';
        return;
    }

    container.classList.remove('hidden');
    if (countEl) countEl.textContent = String(unclaimedList.length);
    pillsEl.innerHTML = '';

    const activeVaultLower = (activeVault || '').toLowerCase();
    const hasMixedVaults = new Set(unclaimedList.map(i => i.vaultAddress.toLowerCase())).size > 1;

    for (const item of unclaimedList) {
        const pillBtn = document.createElement('button');
        pillBtn.type = 'button';
        const isCurrent = item.round === activeRound && item.vaultAddress.toLowerCase() === activeVaultLower;
        pillBtn.className = isCurrent
            ? 'px-2 py-1 rounded-lg bg-amber-400 text-black text-[10px] font-bold border border-amber-300 shadow-sm cursor-pointer'
            : 'px-2 py-1 rounded-lg bg-cosmic-800 hover:bg-cosmic-700 text-amber-200 text-[10px] font-mono border border-amber-500/30 cursor-pointer';

        let amtStr = '';
        try {
            const amt = Number(ethers.formatUnits(item.amountWei || '0', 18));
            amtStr = ` · ${amt.toLocaleString(undefined, { maximumFractionDigits: 1 })} $XBUX`;
        } catch (_) {}
        const poolMeta = Object.values(POOL_REGISTRY).find(p => p.vaultAddress.toLowerCase() === item.vaultAddress.toLowerCase());
        const poolTag = hasMixedVaults && poolMeta ? ` [${poolMeta.tag}]` : '';

        pillBtn.textContent = `#${item.round}${poolTag}${amtStr}`;
        pillBtn.addEventListener('click', () => {
            if (!isClaimPermitInFlight) {
                openGaslessClaimModal(item.round, item.vaultAddress, { keepUnclaimedCache: true });
            }
        });
        pillsEl.appendChild(pillBtn);
    }

    // unclaimedList is sorted descending (newest first):
    // "Earlier Unclaimed" = item with round < activeRound (or lower index in asc order)
    // "Newer Unclaimed" = item with round > activeRound
    const hasEarlier = unclaimedList.some(i =>
        i.round < activeRound || (i.round === activeRound && i.vaultAddress.toLowerCase() !== activeVaultLower)
    );
    const hasNewer = unclaimedList.some(i => i.round > activeRound);
    if (btnPrevUnclaimed) btnPrevUnclaimed.disabled = !hasEarlier;
    if (btnNextUnclaimed) btnNextUnclaimed.disabled = !hasNewer;
}

function stepUnclaimedPermitRound(delta) {
    if (isClaimPermitInFlight) return;
    const list = (modalUnclaimedReceiptsCache && Array.isArray(modalUnclaimedReceiptsCache.items))
        ? modalUnclaimedReceiptsCache.items
        : [];
    if (list.length === 0) return;

    const curRound = currentSelectedPermitRound !== null ? currentSelectedPermitRound : 0;
    const curVaultLower = (currentSelectedPermitVault || '').toLowerCase();

    if (delta < 0) {
        // Earlier (lower round number)
        const earlier = list.find(i =>
            i.round < curRound || (i.round === curRound && i.vaultAddress.toLowerCase() !== curVaultLower)
        );
        if (earlier) {
            openGaslessClaimModal(earlier.round, earlier.vaultAddress, { keepUnclaimedCache: true });
        }
    } else {
        // Newer (higher round number) — find smallest round > curRound
        const newerCandidates = list.filter(i => i.round > curRound).sort((a, b) => a.round - b.round);
        if (newerCandidates.length > 0) {
            const target = newerCandidates[0];
            openGaslessClaimModal(target.round, target.vaultAddress, { keepUnclaimedCache: true });
        }
    }
}

async function discoverRecentUnclaimedProofs(candidateRounds, vaultAddress, readProvider, seq) {
    if (!Array.isArray(candidateRounds) || candidateRounds.length === 0) {
        return { discovered: [], coordinatorOffline: false };
    }
    let coordinatorOffline = false;
    const proofResponses = await Promise.all(candidateRounds.map(async (r) => {
        try {
            const res = await queryPoolRpcOnDemand("pool.get_merkle_proof", [r, userAddress], vaultAddress);
            return { round: r, proofInfo: res };
        } catch (err) {
            if (err && err.isWsTransportError) coordinatorOffline = true;
            return { round: r, proofInfo: null };
        }
    }));
    if (seq !== permitModalRequestSeq) return { discovered: [], coordinatorOffline };

    const alreadyClaimedEntries = proofResponses.filter(e =>
        e.proofInfo && e.proofInfo.claimed && e.proofInfo.amount && BigInt(e.proofInfo.amount.toString()) > 0n
    );
    if (alreadyClaimedEntries.length > 0 && window.VaultCache) {
        await Promise.all(alreadyClaimedEntries.map(e =>
            window.VaultCache.markClaimed(e.round, userAddress, vaultAddress, e.proofInfo.claimTxHash || null, {
                amountWei: e.proofInfo.amount.toString(),
                merkleProof: Array.isArray(e.proofInfo.proof) ? e.proofInfo.proof : [],
                claimType: 'gasless_smart_wallet'
            }).catch(() => {})
        ));
    }

    const positiveEntries = proofResponses.filter(e =>
        e.proofInfo && !e.proofInfo.claimed && e.proofInfo.amount && BigInt(e.proofInfo.amount.toString()) > 0n
    );
    if (positiveEntries.length === 0) {
        return { discovered: [], coordinatorOffline };
    }

    const candidateEntries = positiveEntries.map(({ round: r, proofInfo }) => ({
        round: r,
        miner: userAddress,
        vaultAddress,
        amountWei: proofInfo.amount.toString(),
        merkleProof: Array.isArray(proofInfo.proof) ? proofInfo.proof : []
    }));
    const discovered = await batchVerifyVaultReceiptsOnChain(candidateEntries, userAddress, readProvider, { checkMerkleRoot: false });
    if (discovered.length > 0 && window.VaultCache) {
        await Promise.all(discovered.map(item =>
            window.VaultCache.saveReceipt({
                round: item.round,
                miner: userAddress,
                vaultAddress: item.vaultAddress,
                amountWei: item.amountWei,
                merkleProof: item.merkleProof,
                merkleRoot: item._settlement && item._settlement.merkleRoot,
                claimed: false
            }).catch(() => {})
        ));
    }

    return {
        discovered,
        coordinatorOffline
    };
}

function pauseMiningForClaimModalIfActive() {
    if (!isMiningActive) return;
    pausedMiningForClaimModal = true;
    stopMining(false);
    const badge = document.getElementById('badgeMiningStatus');
    if (badge) {
        badge.textContent = 'PAUSED FOR CLAIM...';
        badge.className = 'px-2.5 py-1 text-[11px] font-mono rounded-full bg-cyan-500/20 text-cyan-300 border border-cyan-500/40';
    }
}

/**
 * Open the EIP-712 Permit Claim Modal and hydrate on-chain nonces, unclaimed pills & round state
 */
async function openGaslessClaimModal(requestedRound = null, requestedVaultAddress = null, options = {}) {
    if (!userAddress || !signer) {
        openWalletModal();
        return;
    }

    const modal = document.getElementById('permitClaimModal');
    if (!modal) return;

    currentPermitClaimMode = 'routine';
    const titleEl = document.getElementById('modalPermitTitle');
    const grossLabelEl = document.getElementById('modalPermitGrossLabel');
    if (titleEl) titleEl.textContent = 'EIP-712 Gasless Reward Claim';
    if (grossLabelEl) grossLabelEl.textContent = 'Gross PPLNS Reward';

    const seq = ++permitModalRequestSeq;
    const readProvider = getReadOnlyRpcProvider();
    const tokenRead = getLiveReadOnlyContract();

    const btnSign = document.getElementById('btnSignPermitClaim');
    const btnFallback = document.getElementById('btnFallbackDirectClaim');
    const btnBatchGasless = document.getElementById('btnBatchGaslessClaim');
    const btnBatchDirect = document.getElementById('btnBatchDirectClaim');
    const btnNext = document.getElementById('btnPermitNextRound');
    const btnPrev = document.getElementById('btnPermitPrevRound');
    const statusBanner = document.getElementById('modalPermitStatus');
    const statusText = document.getElementById('modalPermitStatusText');
    const poolLabelEl = document.getElementById('modalPermitPoolLabel');

    // Open modal immediately (<16ms on iOS) with live syncing state so tap feels instantaneous
    modal.classList.remove('hidden');
    if (!options.keepUnclaimedCache) {
        const roundEl = document.getElementById('modalPermitRound');
        const grossEl = document.getElementById('modalPermitGross');
        const feeEl = document.getElementById('modalPermitFee');
        const netEl = document.getElementById('modalPermitNet');
        if (roundEl) roundEl.textContent = '⏳...';
        if (grossEl) grossEl.textContent = 'Syncing...';
        if (feeEl) feeEl.textContent = '0.00 $XBUX';
        if (netEl) netEl.textContent = 'Syncing...';
        if (activeWalletType === 'smart_wallet') {
            if (btnSign) {
                btnSign.disabled = true;
                btnSign.classList.add('hidden');
            }
            if (btnFallback) {
                btnFallback.disabled = true;
                btnFallback.textContent = '⏳ SYNCING CLAIMABLE ROUNDS...';
                btnFallback.className = "w-full py-2.5 bg-gray-700 text-gray-300 font-mono font-bold text-xs rounded-xl flex items-center justify-center space-x-2 cursor-wait opacity-75";
            }
        } else {
            if (btnSign) {
                btnSign.disabled = true;
                btnSign.classList.remove('hidden');
                btnSign.className = "w-full py-2.5 bg-gray-700 text-gray-300 font-mono font-bold text-xs rounded-xl flex items-center justify-center space-x-2 cursor-wait opacity-75";
                btnSign.textContent = '⏳ LOADING ROUND PROOF...';
            }
            if (btnFallback) btnFallback.disabled = true;
        }
        if (btnBatchGasless) btnBatchGasless.classList.add('hidden');
        if (btnBatchDirect) btnBatchDirect.classList.add('hidden');
        if (statusBanner && statusText) {
            statusBanner.className = "p-2.5 rounded-lg text-xs font-mono flex items-center space-x-2 bg-cyan-500/15 text-cyan-200 border border-cyan-500/40";
            statusBanner.classList.remove('hidden');
            statusText.textContent = 'Syncing settled pool rounds & Merkle proofs...';
        }
        if (modalUnclaimedReceiptsCache && modalUnclaimedReceiptsCache.address === userAddress.toLowerCase()) {
            const cachedPreview = modalUnclaimedReceiptsCache.items || [];
            renderPermitModalUnclaimedPills(
                cachedPreview,
                requestedRound !== null ? Number(requestedRound) : ((cachedPreview[0] && cachedPreview[0].round) || 0),
                requestedVaultAddress || getActiveVaultAddress()
            );
        }
    }

    try {
        // Sync current on-chain round, closedRounds & verified unclaimed receipts in parallel
        let curRound = (typeof SANDBOX_STATE !== 'undefined' && SANDBOX_STATE.round) ? Number(SANDBOX_STATE.round) : 0;
        let closedCount = 0;
        const [chainRoundInfo, initialUnclaimedList] = await Promise.all([
            tokenRead
                ? Promise.all([
                    withRpcTimeout(tokenRead.currentRound(), RPC_VIEW_TIMEOUT_MS, 'currentRound'),
                    withRpcTimeout(tokenRead.closedRounds(), RPC_VIEW_TIMEOUT_MS, 'closedRounds')
                ]).catch(() => null)
                : Promise.resolve(null),
            getVerifiedUnclaimedVaultReceipts(!options.keepUnclaimedCache)
        ]);
        if (seq !== permitModalRequestSeq) return;
        if (chainRoundInfo) {
            curRound = Number(chainRoundInfo[0]);
            closedCount = Number(chainRoundInfo[1]);
        }
        currentPermitCurRoundBound = curRound;

        let unclaimedList = Array.isArray(initialUnclaimedList) ? [...initialUnclaimedList] : [];
        let targetRound = requestedRound !== null ? Number(requestedRound) : null;
        let vaultAddress = (requestedVaultAddress && ethers.isAddress(requestedVaultAddress))
            ? ethers.getAddress(requestedVaultAddress)
            : null;

        let cachedReceipt = null;
        if (targetRound === null) {
            if (unclaimedList.length > 0) {
                cachedReceipt = unclaimedList[0];
                targetRound = cachedReceipt.round;
                vaultAddress = cachedReceipt.vaultAddress;
                logTerminal(`🎯 [PERMIT CLAIM] Selected unclaimed Round #${targetRound} from VaultCache.`);
            } else {
                targetRound = curRound > 0 ? curRound - 1 : 0;
            }
        } else {
            cachedReceipt = unclaimedList.find(r =>
                r.round === targetRound && (!vaultAddress || r.vaultAddress.toLowerCase() === vaultAddress.toLowerCase())
            ) || null;
            if (!vaultAddress && cachedReceipt) {
                vaultAddress = cachedReceipt.vaultAddress;
            }
        }

        if (!vaultAddress) {
            vaultAddress = getActiveVaultAddress();
        }

        currentSelectedPermitRound = targetRound;
        currentSelectedPermitVault = vaultAddress;
        if (poolLabelEl) poolLabelEl.textContent = getVaultDisplayLabel(vaultAddress);
        if (btnPrev) btnPrev.disabled = targetRound <= 0;
        if (btnNext) btnNext.disabled = curRound > 0 && targetRound >= curRound;
        renderPermitModalUnclaimedPills(unclaimedList, targetRound, vaultAddress);

        let proofInfo = null;
        let matchedVerified = cachedReceipt;
        let coordinatorOffline = false;

        if (cachedReceipt && Array.isArray(cachedReceipt.merkleProof)) {
            proofInfo = {
                round: cachedReceipt.round,
                amount: cachedReceipt.amountWei,
                proof: cachedReceipt.merkleProof,
                fromVaultCache: true
            };
        } else if (requestedRound === null) {
            logTerminal(`⏳ [PERMIT CLAIM] Scanning recent settled rounds in parallel on coordinator...`);
            const startScan = curRound > 0 ? curRound - 1 : 0;
            const wave1 = [];
            for (let r = startScan; r >= Math.max(0, startScan - 5); r--) wave1.push(r);
            let scanRes = await discoverRecentUnclaimedProofs(wave1, vaultAddress, readProvider, seq);
            if (seq !== permitModalRequestSeq) return;
            coordinatorOffline = scanRes.coordinatorOffline;

            if (scanRes.discovered.length === 0 && !coordinatorOffline && startScan - 6 >= 0) {
                const wave2 = [];
                for (let r = startScan - 6; r >= Math.max(0, startScan - 10); r--) wave2.push(r);
                scanRes = await discoverRecentUnclaimedProofs(wave2, vaultAddress, readProvider, seq);
                if (seq !== permitModalRequestSeq) return;
                coordinatorOffline = scanRes.coordinatorOffline;
            }

            if (scanRes.discovered.length > 0) {
                const existingKeys = new Set(unclaimedList.map(i => `${i.vaultAddress.toLowerCase()}_${i.round}`));
                for (const item of scanRes.discovered) {
                    const key = `${item.vaultAddress.toLowerCase()}_${item.round}`;
                    if (!existingKeys.has(key)) {
                        existingKeys.add(key);
                        unclaimedList.push(item);
                    }
                }
                unclaimedList.sort((a, b) => b.round - a.round);
                modalUnclaimedReceiptsCache = { address: userAddress.toLowerCase(), items: unclaimedList, verifiedAt: Date.now() };
                updateLedgerUnclaimedBadge(unclaimedList.length);

                matchedVerified = scanRes.discovered[0];
                targetRound = matchedVerified.round;
                currentSelectedPermitRound = targetRound;
                proofInfo = {
                    round: matchedVerified.round,
                    amount: matchedVerified.amountWei,
                    proof: matchedVerified.merkleProof,
                    fromVaultCache: false
                };
                logTerminal(`🎯 [PERMIT CLAIM] Discovered ${scanRes.discovered.length} unclaimed settled round(s) (latest: #${targetRound})!`);
            }
        } else {
            logTerminal(`⏳ [PERMIT CLAIM] Querying coordinator for settled Merkle proof (Round #${targetRound})...`);
            try {
                proofInfo = await queryPoolRpcOnDemand("pool.get_merkle_proof", [targetRound, userAddress], vaultAddress);
            } catch (wsErr) {
                if (wsErr && wsErr.isWsTransportError) coordinatorOffline = true;
                console.warn("[PERMIT CLAIM] Coordinator proof query notice:", wsErr.message || wsErr);
            }
            if (seq !== permitModalRequestSeq) return;
        }

        const vault = new ethers.Contract(vaultAddress, VAULT_PERMIT_ABI, readProvider);
        const hasVerifiedMeta = Boolean(
            matchedVerified &&
            matchedVerified.round === targetRound &&
            matchedVerified.vaultAddress.toLowerCase() === vaultAddress.toLowerCase() &&
            matchedVerified._settlement
        );

        let onChainNonce = 0n;
        let coordinatorAddr = '0x7bE6b18C60D360fbeA146337e56bE8012d7F91B5';
        let alreadyClaimed = false;
        let settlement = hasVerifiedMeta ? matchedVerified._settlement : null;

        if (hasVerifiedMeta) {
            const [nonceRes, coordRes] = await Promise.all([
                withRpcTimeout(vault.nonces(userAddress), RPC_VIEW_TIMEOUT_MS, 'nonces').catch(() => 0n),
                withRpcTimeout(vault.coordinator(), RPC_VIEW_TIMEOUT_MS, 'coordinator').catch(() => coordinatorAddr)
            ]);
            onChainNonce = nonceRes;
            coordinatorAddr = coordRes;
        } else {
            [onChainNonce, coordinatorAddr, alreadyClaimed, settlement] = await Promise.all([
                withRpcTimeout(vault.nonces(userAddress), RPC_VIEW_TIMEOUT_MS, 'nonces').catch(() => 0n),
                withRpcTimeout(vault.coordinator(), RPC_VIEW_TIMEOUT_MS, 'coordinator').catch(() => coordinatorAddr),
                withRpcTimeout(vault.hasClaimedRoutine(targetRound, userAddress), RPC_VIEW_TIMEOUT_MS, 'hasClaimedRoutine').catch(() => false),
                withRpcTimeout(vault.settlements(targetRound), RPC_VIEW_TIMEOUT_MS, 'settlements').catch(() => null)
            ]);
            if (proofInfo && proofInfo.claimed) {
                alreadyClaimed = true;
                if (window.VaultCache) {
                    await window.VaultCache.markClaimed(targetRound, userAddress, vaultAddress, proofInfo.claimTxHash || null, {
                        amountWei: proofInfo.amount ? proofInfo.amount.toString() : '0',
                        merkleProof: Array.isArray(proofInfo.proof) ? proofInfo.proof : [],
                        claimType: 'gasless_smart_wallet'
                    }).catch(() => {});
                }
            }
            if (
                !alreadyClaimed &&
                proofInfo &&
                !proofInfo.claimed &&
                proofInfo.amount &&
                BigInt(proofInfo.amount.toString()) > 0n &&
                settlement &&
                settlement.settled &&
                settlement.merkleRoot !== ethers.ZeroHash
            ) {
                const normVault = ethers.getAddress(vaultAddress);
                const amountStr = proofInfo.amount.toString();
                const merkleProof = Array.isArray(proofInfo.proof) ? proofInfo.proof : [];
                if (window.VaultCache) {
                    await window.VaultCache.saveReceipt({
                        round: targetRound,
                        miner: userAddress,
                        vaultAddress: normVault,
                        amountWei: amountStr,
                        merkleProof,
                        merkleRoot: settlement.merkleRoot,
                        claimed: false
                    }).catch(() => {});
                }
                const newEntry = {
                    round: targetRound,
                    miner: userAddress.toLowerCase(),
                    vaultAddress: normVault,
                    amountWei: amountStr,
                    merkleProof,
                    merkleRoot: settlement.merkleRoot,
                    claimed: false,
                    _settlement: settlement
                };
                if (!unclaimedList.some(i => i.round === targetRound && i.vaultAddress.toLowerCase() === normVault.toLowerCase())) {
                    unclaimedList.push(newEntry);
                    unclaimedList.sort((a, b) => b.round - a.round);
                    modalUnclaimedReceiptsCache = { address: userAddress.toLowerCase(), items: unclaimedList, verifiedAt: Date.now() };
                    updateLedgerUnclaimedBadge(unclaimedList.length);
                }
            }
        }
        if (proofInfo && proofInfo.amount && BigInt(proofInfo.amount) > 0n && !proofInfo.relayerAddress) {
            try {
                const liveProof = await queryPoolRpcOnDemand("pool.get_merkle_proof", [targetRound, userAddress], vaultAddress, 10000);
                if (liveProof && liveProof.relayerAddress) {
                    proofInfo.relayerAddress = liveProof.relayerAddress;
                    coordinatorAddr = liveProof.relayerAddress;
                    if (matchedVerified) matchedVerified.relayerAddress = liveProof.relayerAddress;
                }
            } catch (_) {}
        }
        if (seq !== permitModalRequestSeq) return;

        const resolvedRelayerAddr = (proofInfo && proofInfo.relayerAddress) || ethers.ZeroAddress;
        document.getElementById('modalPermitRound').textContent = `#${targetRound}`;
        document.getElementById('modalPermitRelayer').textContent = resolvedRelayerAddr;
        document.getElementById('modalPermitNonce').textContent = onChainNonce.toString();
        document.getElementById('modalPermitDeadline').textContent = "60 Mins (Vault tokens never expire)";
        if (btnPrev) btnPrev.disabled = targetRound <= 0;
        if (btnNext) btnNext.disabled = curRound > 0 && targetRound >= curRound;
        renderPermitModalUnclaimedPills(unclaimedList, targetRound, vaultAddress);

        const sameVaultUnclaimed = unclaimedList.filter(i => i.vaultAddress.toLowerCase() === vaultAddress.toLowerCase());
        const isSmartAccount = (activeWalletType === 'smart_wallet') || await isNonDelegatedContract(userAddress).catch(() => false);
        const btnBatchGasless = document.getElementById('btnBatchGaslessClaim');
        const btnBatchDirect = document.getElementById('btnBatchDirectClaim');
        if (btnBatchGasless) {
            if (sameVaultUnclaimed.length > 1 && !isSmartAccount) {
                const runCount = Math.min(20, sameVaultUnclaimed.length);
                btnBatchGasless.textContent = `🔥 GASLESS BATCH CLAIM ALL (${runCount} ROUNDS · EOA · 0 ETH)`;
                btnBatchGasless.disabled = false;
                btnBatchGasless.classList.remove('hidden');
            } else {
                btnBatchGasless.classList.add('hidden');
            }
        }
        if (btnBatchDirect) {
            if (sameVaultUnclaimed.length > 1) {
                const batchCount = Math.min(100, sameVaultUnclaimed.length);
                btnBatchDirect.textContent = isSmartAccount
                    ? `📦 BATCH CLAIM ALL ${batchCount} ROUNDS (Smart Wallet · 1 Tx · 0 ETH Gas Sponsored)`
                    : `📦 Batch Self-Claim All ${batchCount} Rounds (EOA · 1 Tx · Pay Base ETH Gas · 0% Fee)`;
                btnBatchDirect.disabled = false;
                btnBatchDirect.classList.remove('hidden');
            } else {
                btnBatchDirect.classList.add('hidden');
            }
        }

        const disableActionButtons = (signLabel) => {
            if (btnSign) {
                btnSign.disabled = true;
                btnSign.className = "w-full py-2.5 bg-gray-700 text-gray-400 font-mono font-bold text-xs rounded-xl flex items-center justify-center space-x-2 cursor-not-allowed opacity-60";
                btnSign.textContent = signLabel;
            }
            if (btnFallback) {
                btnFallback.disabled = true;
                btnFallback.className = "w-full py-2 bg-gray-800 text-gray-500 border border-gray-700 font-mono text-[11px] rounded-xl flex items-center justify-center space-x-1.5 cursor-not-allowed opacity-50";
            }
        };

        if (alreadyClaimed) {
            currentPermitClaimData = null;
            document.getElementById('modalPermitGross').textContent = `0.00 $XBUX (Claimed)`;
            document.getElementById('modalPermitFee').textContent = `-0.00 $XBUX`;
            document.getElementById('modalPermitNet').textContent = `0.00 $XBUX`;
            disableActionButtons(`✅ ROUND #${targetRound} ALREADY CLAIMED`);

            statusBanner.className = "p-2.5 rounded-lg text-xs font-mono flex items-center space-x-2 bg-emerald-500/20 text-emerald-300 border border-emerald-500/40";
            statusBanner.classList.remove('hidden');
            statusText.textContent = unclaimedList.length > 0
                ? `You have already claimed Round #${targetRound} on-chain. Pick an unclaimed round above or use ◀ / ▶.`
                : `You have already claimed your rewards for Round #${targetRound} on-chain.`;
            modal.classList.remove('hidden');
            return;
        }

        if (proofInfo && proofInfo.amount && BigInt(proofInfo.amount) > 0n) {
            const grossBig = BigInt(proofInfo.amount.toString());
            const merkleProof = Array.isArray(proofInfo.proof) ? proofInfo.proof : [];
            // Canonical Pool Relayer policy: 0.00% fee across the board (relayer sponsors Base L2 gas)
            const relayerFee = 0n;
            const netPayout = grossBig - relayerFee;
            const deadline = Math.floor(Date.now() / 1000) + 3600;

            currentPermitClaimData = {
                miner: userAddress,
                round: targetRound,
                grossRewardWei: grossBig.toString(),
                relayerFeeWei: relayerFee.toString(),
                netPayoutWei: netPayout.toString(),
                merkleProof,
                vaultAddress,
                coordinatorAddress: (proofInfo && proofInfo.relayerAddress) || ethers.ZeroAddress,
                nonce: Number(onChainNonce),
                deadline
            };

            document.getElementById('modalPermitRound').textContent = `#${targetRound}`;
            document.getElementById('modalPermitGross').textContent = `${(Number(grossBig) / 1e18).toFixed(2)} $XBUX`;
            document.getElementById('modalPermitFee').textContent = `0.00 $XBUX (0.0% Fee · Canonical Pool)`;
            document.getElementById('modalPermitNet').textContent = `${(Number(netPayout) / 1e18).toFixed(2)} $XBUX`;

            if (isSmartAccount) {
                // XBUXPoolVault claimWithPermit uses ECDSA.recover (EOA-only); Smart Wallets claim via claimShare / claimShareBatch (Paymaster-sponsored, 0% fee)
                if (btnSign) {
                    btnSign.disabled = true;
                    btnSign.classList.add('hidden');
                }
                if (btnBatchGasless) {
                    btnBatchGasless.disabled = true;
                    btnBatchGasless.classList.add('hidden');
                }
                if (sameVaultUnclaimed.length > 1) {
                    const batchCount = Math.min(100, sameVaultUnclaimed.length);
                    if (btnBatchDirect) {
                        btnBatchDirect.textContent = `⚡ CLAIM ALL ${batchCount} ROUNDS (Smart Wallet · 1 Tx · 0 ETH Gas Sponsored)`;
                        btnBatchDirect.className = "w-full py-2.5 bg-gradient-to-r from-orange-600 to-amber-600 hover:from-orange-500 hover:to-amber-500 text-white font-mono font-bold text-xs rounded-xl transition flex items-center justify-center space-x-2 shadow-lg shadow-orange-600/25 active:scale-95 cursor-pointer";
                        btnBatchDirect.disabled = false;
                        btnBatchDirect.classList.remove('hidden');
                    }
                    if (btnFallback) {
                        btnFallback.disabled = false;
                        btnFallback.textContent = `⚡ Direct Claim Round #${targetRound} Only (1 Tx)`;
                        btnFallback.className = "w-full py-2 bg-orange-950/60 hover:bg-orange-900/70 border border-orange-500/50 text-orange-200 font-mono font-medium text-[11px] rounded-xl transition flex items-center justify-center space-x-1.5 active:scale-95 cursor-pointer";
                        btnFallback.classList.remove('hidden');
                    }
                } else {
                    if (btnBatchDirect) btnBatchDirect.classList.add('hidden');
                    if (btnFallback) {
                        btnFallback.disabled = false;
                        btnFallback.textContent = `⚡ CLAIM ROUND #${targetRound} (Smart Wallet · 1 Tx · 0 ETH Gas Sponsored)`;
                        btnFallback.className = "w-full py-2.5 bg-gradient-to-r from-orange-600 to-amber-600 hover:from-orange-500 hover:to-amber-500 text-white font-mono font-bold text-xs rounded-xl transition flex items-center justify-center space-x-2 shadow-lg shadow-orange-600/25 active:scale-95 cursor-pointer";
                        btnFallback.classList.remove('hidden');
                    }
                }
                statusBanner.className = "p-2.5 rounded-lg text-xs font-mono flex items-center space-x-2 bg-amber-500/15 text-amber-200 border border-amber-500/40";
                statusBanner.classList.remove('hidden');
                statusText.textContent = sameVaultUnclaimed.length > 1
                    ? `Smart Wallet Mode: Direct Vault claimShareBatch routes via Paymaster with 0% relayer fee (${sameVaultUnclaimed.length} rounds ready to batch in 1 Tx).`
                    : `Smart Wallet Mode: Direct Vault claimShare routes via Paymaster with 0% relayer fee (EOA permits omitted).`;
            } else {
                if (sameVaultUnclaimed.length > 1) {
                    const runCount = Math.min(20, sameVaultUnclaimed.length);
                    const batchCount = Math.min(100, sameVaultUnclaimed.length);
                    if (btnBatchGasless) {
                        btnBatchGasless.textContent = `🔥 GASLESS BATCH CLAIM ALL (${runCount} ROUNDS · 0 ETH · Relayed)`;
                        btnBatchGasless.className = "w-full py-2.5 bg-gradient-to-r from-orange-600 to-amber-600 hover:from-orange-500 hover:to-amber-500 text-white font-mono font-bold text-xs rounded-xl transition flex items-center justify-center space-x-2 shadow-lg shadow-orange-600/25 active:scale-95 cursor-pointer";
                        btnBatchGasless.disabled = false;
                        btnBatchGasless.classList.remove('hidden');
                    }
                    if (btnBatchDirect) {
                        btnBatchDirect.textContent = `⚡ DIRECT CLAIM ALL (${batchCount} ROUNDS · 1 Tx · On-Chain)`;
                        btnBatchDirect.className = "w-full py-2 bg-amber-950/70 hover:bg-amber-900/80 border border-amber-500/50 text-amber-200 font-mono font-bold text-[11px] rounded-xl transition flex items-center justify-center space-x-1.5 cursor-pointer";
                        btnBatchDirect.disabled = false;
                        btnBatchDirect.classList.remove('hidden');
                    }
                    if (btnSign) {
                        btnSign.textContent = `✍️ Sign Gasless Claim (Round #${targetRound} Only · 0 ETH)`;
                        btnSign.className = "w-full py-1.5 bg-transparent hover:bg-cosmic-800/60 text-gray-400 hover:text-amber-300 font-mono text-[11px] rounded-lg transition flex items-center justify-center space-x-1.5 active:scale-95 cursor-pointer underline";
                        btnSign.disabled = false;
                        btnSign.classList.remove('hidden');
                    }
                    if (btnFallback) {
                        btnFallback.classList.add('hidden');
                    }
                } else {
                    if (btnBatchGasless) btnBatchGasless.classList.add('hidden');
                    if (btnBatchDirect) btnBatchDirect.classList.add('hidden');
                    if (btnSign) {
                        btnSign.disabled = false;
                        btnSign.className = "w-full py-2.5 bg-gradient-to-r from-orange-600 to-amber-600 hover:from-orange-500 hover:to-amber-500 text-white font-mono font-bold text-xs rounded-xl transition flex items-center justify-center space-x-2 shadow-lg shadow-orange-600/25 active:scale-95 cursor-pointer";
                        btnSign.textContent = `✍️ SIGN GASLESS CLAIM (Round #${targetRound} · 0 ETH · Relayed)`;
                        btnSign.classList.remove('hidden');
                    }
                    if (btnFallback) {
                        btnFallback.disabled = false;
                        btnFallback.textContent = `⚡ DIRECT CLAIM ROUND #${targetRound} (1 Tx · On-Chain)`;
                        btnFallback.className = "w-full py-2 bg-orange-950/60 hover:bg-orange-900/70 border border-orange-500/50 text-orange-200 font-mono font-medium text-[11px] rounded-xl transition flex items-center justify-center space-x-1.5 active:scale-95 cursor-pointer";
                        btnFallback.classList.remove('hidden');
                    }
                }
                statusBanner.classList.add('hidden');
            }
            modal.classList.remove('hidden');
            return;
        }

        // Proof missing: differentiate Coordinator Offline vs Active Round vs Historical Inactive/No-Shares
        currentPermitClaimData = null;
        document.getElementById('modalPermitRound').textContent = `#${targetRound}`;

        const isSettledOnChain = Boolean(settlement && settlement.settled);
        const isCurrentActiveRound = curRound > 0 && targetRound >= curRound;
        const isInTransitWindow = closedCount > 0 && targetRound >= closedCount && targetRound < curRound;

        if (coordinatorOffline) {
            document.getElementById('modalPermitGross').textContent = `Unavailable (Offline)`;
            document.getElementById('modalPermitFee').textContent = `-0.00 $XBUX`;
            document.getElementById('modalPermitNet').textContent = `Unavailable`;
            disableActionButtons(`⚠️ POOL COORDINATOR UNREACHABLE`);
            statusBanner.className = "p-2.5 rounded-lg text-xs font-mono flex items-center space-x-2 bg-amber-500/20 text-amber-300 border border-amber-500/40";
            statusBanner.classList.remove('hidden');
            statusText.textContent = unclaimedList.length > 0
                ? `Coordinator WebSocket is unreachable for Round #${targetRound}. Select an offline-cached unclaimed round above.`
                : `Coordinator WebSocket is unreachable and no local VaultCache receipt exists for Round #${targetRound}.`;
        } else if (isCurrentActiveRound) {
            const estRewardVal = calculateEstimatedReward();
            const estShareTokens = estRewardVal > 0 ? formatPrecisionBalance(estRewardVal) : "0.00";
            document.getElementById('modalPermitGross').textContent = `~${estShareTokens} $XBUX (Active Round)`;
            document.getElementById('modalPermitFee').textContent = `-0.00 $XBUX`;
            document.getElementById('modalPermitNet').textContent = `~${estShareTokens} $XBUX`;
            disableActionButtons(`⏳ ROUND #${targetRound} IN PROGRESS`);
            statusBanner.className = "p-2.5 rounded-lg text-xs font-mono flex items-center space-x-2 bg-cyan-500/20 text-cyan-300 border border-cyan-500/40";
            statusBanner.classList.remove('hidden');
            statusText.textContent = unclaimedList.length > 0
                ? `Round #${targetRound} is still active. Click an unclaimed round above to claim earlier earnings.`
                : `Round #${targetRound} is still active and will become claimable after round settlement.`;
        } else if (isInTransitWindow && !isSettledOnChain) {
            document.getElementById('modalPermitGross').textContent = `Pending Settlement`;
            document.getElementById('modalPermitFee').textContent = `-0.00 $XBUX`;
            document.getElementById('modalPermitNet').textContent = `Pending`;
            disableActionButtons(`⏳ AWAITING ROUND SETTLEMENT`);
            statusBanner.className = "p-2.5 rounded-lg text-xs font-mono flex items-center space-x-2 bg-amber-500/20 text-amber-300 border border-amber-500/40";
            statusBanner.classList.remove('hidden');
            statusText.textContent = `Round #${targetRound} just closed and is awaiting coordinator Merkle settlement.`;
        } else {
            document.getElementById('modalPermitGross').textContent = `0.00 $XBUX (No Pool Shares)`;
            document.getElementById('modalPermitFee').textContent = `-0.00 $XBUX`;
            document.getElementById('modalPermitNet').textContent = `0.00 $XBUX`;
            disableActionButtons(`— NO POOL EARNINGS IN ROUND #${targetRound}`);
            statusBanner.className = "p-2.5 rounded-lg text-xs font-mono flex items-center space-x-2 bg-cosmic-800 text-gray-300 border border-cosmic-600";
            statusBanner.classList.remove('hidden');
            const roundDesc = isSettledOnChain
                ? `Round #${targetRound} is settled — your wallet had no pool shares in this round.`
                : `Round #${targetRound} closed with no pool settlement for your wallet.`;
            statusText.textContent = unclaimedList.length > 0
                ? `${roundDesc} Use the Unclaimed Settled Rounds pills above to jump straight to claimable rewards.`
                : roundDesc;
        }

        modal.classList.remove('hidden');
    } catch (err) {
        console.error("[PERMIT CLAIM] Failed to initialize modal:", err);
        if (statusBanner && statusText) {
            statusBanner.className = "p-2.5 rounded-lg text-xs font-mono flex items-center space-x-2 bg-rose-500/20 text-rose-300 border border-rose-500/40";
            statusBanner.classList.remove('hidden');
            statusText.textContent = `Failed to load claim details: ${err.message}`;
        }
        alert(`Failed to prepare gasless claim: ${err.message}`);
    }
}

function stepPermitRound(delta) {
    if (isClaimPermitInFlight) return;
    if (currentPermitClaimMode === 'finder') return;
    const cur = currentSelectedPermitRound !== null ? currentSelectedPermitRound : 0;
    const maxBound = currentPermitCurRoundBound > 0 ? currentPermitCurRoundBound : cur + Math.max(0, delta);
    const nextRound = Math.max(0, Math.min(maxBound, cur + delta));
    openGaslessClaimModal(nextRound, currentSelectedPermitVault, { keepUnclaimedCache: true });
}

async function openFinderBountyClaimModal(requestedRound, requestedVaultAddress = null) {
    if (!userAddress || !signer) {
        openWalletModal();
        return;
    }
    const modal = document.getElementById('permitClaimModal');
    if (!modal) return;

    pauseMiningForClaimModalIfActive();
    currentPermitClaimMode = 'finder';
    const seq = ++permitModalRequestSeq;
    const targetRound = Number(requestedRound);
    const vaultAddress = (requestedVaultAddress && ethers.isAddress(requestedVaultAddress))
        ? ethers.getAddress(requestedVaultAddress)
        : getActiveVaultAddress();

    currentSelectedPermitRound = targetRound;
    currentSelectedPermitVault = vaultAddress;

    const titleEl = document.getElementById('modalPermitTitle');
    const grossLabelEl = document.getElementById('modalPermitGrossLabel');
    const poolLabelEl = document.getElementById('modalPermitPoolLabel');
    const unclaimedContainer = document.getElementById('modalPermitUnclaimedContainer');
    const btnSign = document.getElementById('btnSignPermitClaim');
    const btnFallback = document.getElementById('btnFallbackDirectClaim');
    const btnBatchGasless = document.getElementById('btnBatchGaslessClaim');
    const btnBatchDirect = document.getElementById('btnBatchDirectClaim');
    const btnNext = document.getElementById('btnPermitNextRound');
    const btnPrev = document.getElementById('btnPermitPrevRound');
    const statusBanner = document.getElementById('modalPermitStatus');
    const statusText = document.getElementById('modalPermitStatusText');

    if (titleEl) titleEl.textContent = '🏆 Claim Motherlode Finder Bounty';
    if (grossLabelEl) grossLabelEl.textContent = 'Gross Motherlode Finder Bounty';
    if (poolLabelEl) poolLabelEl.textContent = getVaultDisplayLabel(vaultAddress);
    if (unclaimedContainer) unclaimedContainer.classList.add('hidden');
    if (btnBatchGasless) btnBatchGasless.classList.add('hidden');
    if (btnBatchDirect) btnBatchDirect.classList.add('hidden');
    if (btnPrev) btnPrev.disabled = true;
    if (btnNext) btnNext.disabled = true;

    try {
        const readProvider = getReadOnlyRpcProvider();
        const vault = new ethers.Contract(vaultAddress, VAULT_PERMIT_ABI, readProvider);
        const [finderState, coordinatorAddr, onChainNonce, finderTypehash] = await Promise.all([
            resolveUserFinderBountyOnChain(vault, targetRound, userAddress),
            withRpcTimeout(vault.coordinator(), RPC_VIEW_TIMEOUT_MS, 'coordinator').catch(() => ethers.ZeroAddress),
            withRpcTimeout(vault.nonces(userAddress), RPC_VIEW_TIMEOUT_MS, 'nonces').catch(() => 0n),
            withRpcTimeout(vault.FINDER_CLAIM_PERMIT_TYPEHASH(), RPC_VIEW_TIMEOUT_MS, 'FINDER_CLAIM_PERMIT_TYPEHASH').catch(() => null)
        ]);
        if (seq !== permitModalRequestSeq) return;

        document.getElementById('modalPermitRound').textContent = `#${targetRound}`;
        document.getElementById('modalPermitRelayer').textContent = coordinatorAddr || ethers.ZeroAddress;
        document.getElementById('modalPermitNonce').textContent = onChainNonce.toString();
        document.getElementById('modalPermitDeadline').textContent = "60 Mins (Finder bounty never expires)";

        const bountyWei = finderState.amountWei;
        const isFinder = finderState.settled && finderState.isFinder && bountyWei > 0n;
        const alreadyClaimed = finderState.claimed;

        if (alreadyClaimed || !isFinder) {
            currentPermitClaimData = null;
            document.getElementById('modalPermitGross').textContent = alreadyClaimed ? `0.00 $XBUX (Claimed)` : `0.00 $XBUX`;
            document.getElementById('modalPermitFee').textContent = `-0.00 $XBUX`;
            document.getElementById('modalPermitNet').textContent = `0.00 $XBUX`;
            if (btnSign) {
                btnSign.disabled = true;
                btnSign.classList.remove('hidden');
                btnSign.className = "w-full py-2.5 bg-gray-700 text-gray-400 font-mono font-bold text-xs rounded-xl flex items-center justify-center space-x-2 cursor-not-allowed opacity-60";
                btnSign.textContent = alreadyClaimed ? `✅ FINDER BOUNTY CLAIMED` : `— NO FINDER BOUNTY IN ROUND #${targetRound}`;
            }
            if (btnFallback) btnFallback.disabled = true;
            if (statusBanner && statusText) {
                statusBanner.className = "p-2.5 rounded-lg text-xs font-mono flex items-center space-x-2 bg-emerald-500/20 text-emerald-300 border border-emerald-500/40";
                statusBanner.classList.remove('hidden');
                statusText.textContent = alreadyClaimed
                    ? `Motherlode Finder Bounty for Round #${targetRound} has already been claimed on-chain.`
                    : `No unclaimed Motherlode Finder Bounty found on-chain for your wallet in Round #${targetRound}.`;
            }
            if (alreadyClaimed) {
                saveFinderBountyCandidate(userAddress, targetRound, vaultAddress, { claimed: true, amountWei: bountyWei.toString() });
            }
            modal.classList.remove('hidden');
            return;
        }

        const isSmartAccount = (activeWalletType === 'smart_wallet') || await isNonDelegatedContract(userAddress).catch(() => false);
        const supportsFinderPermit = Boolean(finderTypehash) && finderTypehash !== ethers.ZeroHash && !isSmartAccount && coordinatorAddr && coordinatorAddr !== ethers.ZeroAddress;
        // Canonical Pool Relayer policy: 0.00% fee across the board
        const relayerFee = 0n;
        const netPayout = bountyWei - relayerFee;
        const deadline = Math.floor(Date.now() / 1000) + 3600;

        currentPermitClaimData = {
            kind: 'pool_finder',
            miner: userAddress,
            finder: userAddress,
            round: targetRound,
            grossRewardWei: bountyWei.toString(),
            relayerFeeWei: relayerFee.toString(),
            netPayoutWei: netPayout.toString(),
            merkleProof: [],
            vaultAddress,
            coordinatorAddress: coordinatorAddr,
            nonce: Number(onChainNonce),
            deadline,
            supportsFinderPermit
        };

        document.getElementById('modalPermitGross').textContent = `${(Number(bountyWei) / 1e18).toFixed(2)} $XBUX`;
        document.getElementById('modalPermitFee').textContent = `0.00 $XBUX (0.0% Fee · Canonical Pool)`;
        document.getElementById('modalPermitNet').textContent = `${(Number(netPayout) / 1e18).toFixed(2)} $XBUX`;

        if (supportsFinderPermit) {
            if (btnSign) {
                btnSign.disabled = false;
                btnSign.classList.remove('hidden');
                btnSign.className = "w-full py-2.5 bg-gradient-to-r from-amber-500 to-yellow-500 hover:brightness-110 text-black font-mono font-bold text-xs rounded-xl transition flex items-center justify-center space-x-2 shadow-lg shadow-amber-500/25 active:scale-95 cursor-pointer";
                btnSign.textContent = `✍️ SIGN & CLAIM FINDER BOUNTY (0 ETH)`;
            }
            if (btnFallback) {
                btnFallback.disabled = false;
                btnFallback.textContent = `⚡ Fallback: claimFinderBounty on Base L2 (Pay ETH Gas)`;
                btnFallback.className = "w-full py-2 bg-cosmic-800 hover:bg-cosmic-700 border border-cosmic-700 text-gray-300 font-mono text-[11px] rounded-xl transition flex items-center justify-center space-x-1.5 cursor-pointer";
            }
            if (statusBanner) statusBanner.classList.add('hidden');
        } else {
            if (btnSign) {
                btnSign.disabled = true;
                btnSign.classList.add('hidden');
            }
            if (btnFallback) {
                btnFallback.disabled = false;
                btnFallback.textContent = `🏆 CLAIM FINDER BOUNTY DIRECTLY (0% FEE)`;
                btnFallback.className = "w-full py-2.5 bg-gradient-to-r from-amber-500 to-yellow-400 hover:brightness-110 text-black font-mono font-bold text-xs rounded-xl transition flex items-center justify-center space-x-2 shadow-lg shadow-amber-500/25 active:scale-95 cursor-pointer";
            }
            if (statusBanner && statusText) {
                statusBanner.className = "p-2.5 rounded-lg text-xs font-mono flex items-center space-x-2 bg-cyan-500/15 text-cyan-200 border border-cyan-500/40";
                statusBanner.classList.remove('hidden');
                statusText.textContent = isSmartAccount
                    ? `Smart Wallet Mode: Direct Vault claimFinderBounty routes via Paymaster with 0% relayer fee.`
                    : `Vault Direct Claim Mode: This vault executes claimFinderBounty(${targetRound}) directly on-chain with 0% fee.`;
            }
        }
        modal.classList.remove('hidden');
    } catch (err) {
        console.error("[FINDER BOUNTY MODAL] Failed to open:", err);
        if (modal.classList.contains('hidden')) {
            closePermitClaimModal();
        }
        alert(`Failed to load Finder Bounty claim: ${err.message}`);
    }
}

function closePermitClaimModal() {
    if (isClaimPermitInFlight) return;
    const modal = document.getElementById('permitClaimModal');
    if (modal) modal.classList.add('hidden');
    if ((pausedMiningForClaimModal || isMiningDesired) && !isMiningActive && !isStartingMining) {
        pausedMiningForClaimModal = false;
        const resumeDelay = (currentMiningStrategy !== 'solo')
            ? waitForPoolWebSocketReady(1800)
            : Promise.resolve();
        resumeDelay.then(() => {
            setTimeout(() => {
                if (isMiningDesired && !isMiningActive && !isStartingMining && !pausedMiningForClaimModal) {
                    toggleMining('system');
                }
            }, 150);
        });
    } else {
        pausedMiningForClaimModal = false;
    }
}

/**
 * Universal Dual-Provider EIP-712 Signature Dispatcher
 */
async function signPermitTypedData(signerInstance, account, typedData) {
    // 1. Try Ethers v6 signer.signTypedData
    if (signerInstance && typeof signerInstance.signTypedData === 'function') {
        try {
            return await signerInstance.signTypedData(
                typedData.domain,
                typedData.types,
                typedData.value
            );
        } catch (signErr) {
            const code = signErr?.code ?? signErr?.info?.error?.code;
            if (code === 4001 || code === 'ACTION_REJECTED') {
                throw signErr;
            }
            console.warn("[PERMIT] signer.signTypedData rejected/unsupported, attempting EIP-712 v4 fallback:", signErr);
        }
    }

    // 2. Fallback to eth_signTypedData_v4 with full EIP712Domain + primaryType + message payload
    const fallbackEip = getActiveEip1193Provider() || window.ethereum;
    if (fallbackEip && typeof fallbackEip.request === 'function') {
        const v4Payload = (typeof ethers !== 'undefined' && ethers.TypedDataEncoder && typeof ethers.TypedDataEncoder.getPayload === 'function')
            ? ethers.TypedDataEncoder.getPayload(typedData.domain, typedData.types, typedData.value)
            : {
                types: {
                    EIP712Domain: [
                        { name: "name", type: "string" },
                        { name: "version", type: "string" },
                        { name: "chainId", type: "uint256" },
                        { name: "verifyingContract", type: "address" }
                    ],
                    ...typedData.types
                },
                primaryType: Object.keys(typedData.types)[0],
                domain: typedData.domain,
                message: typedData.value
            };
        const sanitizedData = JSON.stringify(v4Payload, (k, v) =>
            typeof v === 'bigint' ? v.toString() : v
        );
        return await fallbackEip.request({
            method: 'eth_signTypedData_v4',
            params: [account, sanitizedData]
        });
    }

    throw new Error("No supported EIP-712 signing provider detected in connected wallet.");
}

async function relayFinderPermitWithReconcile(permitData, vaultRead, userAddr, statusTextEl = null) {
    const [finderState, freshNonce] = await Promise.all([
        resolveUserFinderBountyOnChain(vaultRead, permitData.round, userAddr),
        withRpcTimeout(vaultRead.nonces(userAddr), RPC_VIEW_TIMEOUT_MS, 'nonces')
    ]);

    if (finderState && finderState.claimed) {
        saveFinderBountyCandidate(userAddr, permitData.round, permitData.vaultAddress, {
            claimed: true,
            amountWei: permitData.grossRewardWei
        });
        return { alreadyClaimed: true, txHash: null };
    }

    const domain = {
        name: "XBUXPoolVault",
        version: "1",
        chainId: Number(BASE_SEPOLIA_CHAIN_ID),
        verifyingContract: permitData.vaultAddress
    };

    const types = {
        FinderClaimPermit: [
            { name: "finder", type: "address" },
            { name: "relayer", type: "address" },
            { name: "roundId", type: "uint256" },
            { name: "grossReward", type: "uint256" },
            { name: "relayerFeeXbux", type: "uint256" },
            { name: "deadline", type: "uint256" },
            { name: "nonce", type: "uint256" }
        ]
    };

    const deadline = Math.floor(Date.now() / 1000) + 3600;
    const value = {
        finder: userAddr,
        relayer: permitData.coordinatorAddress,
        roundId: permitData.round,
        grossReward: permitData.grossRewardWei,
        relayerFeeXbux: permitData.relayerFeeWei,
        deadline,
        nonce: Number(freshNonce)
    };

    const signature = await signPermitTypedData(signer, userAddr, { domain, types, value });
    if (statusTextEl) {
        statusTextEl.textContent = `Round #${permitData.round} Finder Bounty signed! Waiting for pool relayer tx confirmation...`;
    }

    const relayPayload = {
        finder: value.finder,
        relayer: value.relayer,
        roundId: value.roundId,
        grossReward: value.grossReward,
        relayerFeeXbux: value.relayerFeeXbux,
        deadline: value.deadline
    };

    let relayRes = null;
    try {
        relayRes = await queryPoolRpcOnDemand(
            "pool.relay_finder_permit",
            [relayPayload, signature],
            permitData.vaultAddress,
            65000
        );
    } catch (relayErr) {
        if (relayErr && relayErr.isWsTransportError) {
            let sCheck = await resolveUserFinderBountyOnChain(vaultRead, permitData.round, userAddr).catch(() => null);
            if (!sCheck || !sCheck.claimed) {
                await new Promise(r => setTimeout(r, 2500));
                sCheck = await resolveUserFinderBountyOnChain(vaultRead, permitData.round, userAddr).catch(() => null);
            }
            if (sCheck && sCheck.claimed) {
                saveFinderBountyCandidate(userAddr, permitData.round, permitData.vaultAddress, {
                    claimed: true,
                    amountWei: permitData.grossRewardWei
                });
                return { reconciledOnChain: true, txHash: null };
            }
        }
        throw relayErr;
    }

    if (relayRes && relayRes.txHash) {
        saveFinderBountyCandidate(userAddr, permitData.round, permitData.vaultAddress, {
            claimed: true,
            txHash: relayRes.txHash,
            amountWei: permitData.grossRewardWei
        });
        return { txHash: relayRes.txHash };
    }
    throw new Error("Relayer returned empty transaction response for Finder Bounty.");
}

/**
 * Shared single-round EIP-712 permit sign, relay & on-chain post-timeout reconciliation helper
 */
async function relaySinglePermitWithReconcile(permitData, vaultRead, userAddr, statusTextEl = null) {
    // 1. Always read fresh on-chain claim status & nonce right before signing (prevents stale nonce bricking)
    const [alreadyClaimed, freshNonce] = await Promise.all([
        withRpcTimeout(vaultRead.hasClaimedRoutine(permitData.round, userAddr), RPC_VIEW_TIMEOUT_MS, 'hasClaimedRoutine'),
        withRpcTimeout(vaultRead.nonces(userAddr), RPC_VIEW_TIMEOUT_MS, 'nonces')
    ]);

    if (alreadyClaimed) {
        if (window.VaultCache) {
            await window.VaultCache.markClaimed(permitData.round, userAddr, permitData.vaultAddress, null, {
                amountWei: permitData.netPayoutWei,
                grossAmountWei: permitData.grossRewardWei,
                relayerFeeWei: permitData.relayerFeeWei,
                merkleProof: permitData.merkleProof,
                claimType: 'gasless'
            });
        }
        return { alreadyClaimed: true, txHash: null };
    }

    const domain = {
        name: "XBUXPoolVault",
        version: "1",
        chainId: Number(BASE_SEPOLIA_CHAIN_ID),
        verifyingContract: permitData.vaultAddress
    };

    const types = {
        ClaimPermit: [
            { name: "miner", type: "address" },
            { name: "relayer", type: "address" },
            { name: "roundId", type: "uint256" },
            { name: "grossReward", type: "uint256" },
            { name: "relayerFeeXbux", type: "uint256" },
            { name: "deadline", type: "uint256" },
            { name: "nonce", type: "uint256" }
        ]
    };

    const deadline = Math.floor(Date.now() / 1000) + 3600;
    const value = {
        miner: userAddr,
        relayer: permitData.coordinatorAddress,
        roundId: permitData.round,
        grossReward: permitData.grossRewardWei,
        relayerFeeXbux: permitData.relayerFeeWei,
        deadline,
        nonce: Number(freshNonce)
    };

    const signature = await signPermitTypedData(signer, userAddr, { domain, types, value });
    if (statusTextEl) {
        statusTextEl.textContent = `Round #${permitData.round} signed! Waiting for pool relayer tx confirmation...`;
    }

    const relayPayload = {
        miner: value.miner,
        relayer: value.relayer,
        roundId: value.roundId,
        grossReward: value.grossReward,
        relayerFeeXbux: value.relayerFeeXbux,
        deadline: value.deadline
    };

    let relayRes = null;
    try {
        relayRes = await queryPoolRpcOnDemand(
            "pool.relay_permit",
            [relayPayload, permitData.merkleProof, signature],
            permitData.vaultAddress,
            65000
        );
    } catch (relayErr) {
        if (relayErr && relayErr.isWsTransportError) {
            // Reconcile on-chain truth before claiming relayer is unreachable (handles tx that confirmed right after WS timeout)
            let claimedOnChain = await withRpcTimeout(vaultRead.hasClaimedRoutine(permitData.round, userAddr), RPC_VIEW_TIMEOUT_MS, 'hasClaimedRoutine').catch(() => false);
            if (!claimedOnChain) {
                await new Promise(r => setTimeout(r, 2500));
                claimedOnChain = await withRpcTimeout(vaultRead.hasClaimedRoutine(permitData.round, userAddr), RPC_VIEW_TIMEOUT_MS, 'hasClaimedRoutine').catch(() => false);
            }
            if (claimedOnChain) {
                if (window.VaultCache) {
                    await window.VaultCache.markClaimed(permitData.round, userAddr, permitData.vaultAddress, null, {
                        amountWei: permitData.netPayoutWei,
                        grossAmountWei: permitData.grossRewardWei,
                        relayerFeeWei: permitData.relayerFeeWei,
                        merkleProof: permitData.merkleProof,
                        claimType: 'gasless'
                    });
                }
                return { reconciledOnChain: true, txHash: null };
            }
        }
        throw relayErr;
    }

    if (relayRes && relayRes.txHash) {
        if (window.VaultCache) {
            await window.VaultCache.markClaimed(
                permitData.round,
                userAddr,
                permitData.vaultAddress,
                relayRes.txHash,
                {
                    amountWei: permitData.netPayoutWei,
                    grossAmountWei: permitData.grossRewardWei,
                    relayerFeeWei: permitData.relayerFeeWei,
                    merkleProof: permitData.merkleProof,
                    claimType: 'gasless'
                }
            );
        }
        return { txHash: relayRes.txHash };
    }
    throw new Error("Relayer returned empty transaction response.");
}

async function refreshUnclaimedAfterClaim(skipRoutineFetch = false) {
    modalUnclaimedReceiptsCache = null;
    const remaining = skipRoutineFetch ? [] : await getVerifiedUnclaimedVaultReceipts(true);
    await updateVaultClaimsUI();
    refreshAccountLedger(false);
    return remaining;
}

function setPermitModalButtonsDisabled(disabled, activeBtnId = null, customText = null) {
    ['btnSignPermitClaim', 'btnBatchGaslessClaim', 'btnFallbackDirectClaim', 'btnBatchDirectClaim'].forEach(id => {
        const el = document.getElementById(id);
        if (!el) return;
        el.disabled = disabled;
        if (disabled) {
            el.classList.add('cursor-wait');
            if (id === activeBtnId) {
                if (!el.dataset.origHtml) el.dataset.origHtml = el.innerHTML;
                el.innerHTML = `<span class="animate-spin inline-block mr-1">⌛</span>${customText || 'Processing...'}`;
            }
        } else {
            el.classList.remove('cursor-wait');
            if (el.dataset.origHtml) {
                el.innerHTML = el.dataset.origHtml;
                delete el.dataset.origHtml;
            }
        }
    });
}

/**
 * Execute EIP-712 Signature and Relay to Coordinator
 */
async function executeGaslessPermitClaim() {
    pauseMiningForClaimModalIfActive();
    if (!currentPermitClaimData) {
        alert("Cannot execute gasless claim: Merkle proof is not available or round is still pending settlement. Please select an unclaimed settled round.");
        return;
    }
    if (currentPermitClaimMode === 'finder' && !currentPermitClaimData.supportsFinderPermit) {
        await executeDirectFallbackClaim();
        return;
    }
    if (activeWalletType === 'smart_wallet' || await isNonDelegatedContract(userAddress).catch(() => false)) {
        await executeDirectFallbackClaim();
        return;
    }
    if (!userAddress || (currentPermitClaimData.miner && currentPermitClaimData.miner.toLowerCase() !== userAddress.toLowerCase())) {
        alert("Connected wallet changed since opening the claim modal. Refreshing claim details...");
        if (currentPermitClaimMode === 'finder') {
            openFinderBountyClaimModal(currentPermitClaimData.round, currentPermitClaimData.vaultAddress);
        } else {
            openGaslessClaimModal(currentPermitClaimData.round, currentPermitClaimData.vaultAddress);
        }
        return;
    }
    if (isClaimPermitInFlight) return;
    isClaimPermitInFlight = true;

    const statusBanner = document.getElementById('modalPermitStatus');
    const statusText = document.getElementById('modalPermitStatusText');

    setPermitModalButtonsDisabled(true, 'btnSignPermitClaim', 'Submitting Permit (0 ETH)...');
    statusBanner.className = "p-2.5 rounded-lg text-xs font-mono flex items-center space-x-2 bg-amber-500/20 text-amber-300 border border-amber-500/40";
    statusBanner.classList.remove('hidden');
    statusText.textContent = currentPermitClaimMode === 'finder'
        ? "Please sign the EIP-712 Finder Bounty Permit in your wallet (0 ETH)..."
        : "Please sign the EIP-712 Permit Claim in your wallet (0 ETH)...";

    try {
        const readProvider = getReadOnlyRpcProvider();
        const vaultRead = new ethers.Contract(currentPermitClaimData.vaultAddress, VAULT_PERMIT_ABI, readProvider);
        const targetRound = currentPermitClaimData.round;
        const targetVault = currentPermitClaimData.vaultAddress;

        const outcome = currentPermitClaimMode === 'finder'
            ? await relayFinderPermitWithReconcile(currentPermitClaimData, vaultRead, userAddress, statusText)
            : await relaySinglePermitWithReconcile(currentPermitClaimData, vaultRead, userAddress, statusText);
        const shortTx = outcome.txHash ? `Tx: ${outcome.txHash.slice(0, 10)}...` : 'Confirmed on Base Sepolia!';
        statusBanner.className = "p-2.5 rounded-lg text-xs font-mono flex items-center space-x-2 bg-emerald-500/20 text-emerald-300 border border-emerald-500/40";
        statusText.textContent = outcome.alreadyClaimed
            ? `✅ Round #${targetRound} was already claimed on-chain.`
            : `🎉 Round #${targetRound} claimed! ${shortTx}`;
        logTerminal(`🎉 [GASLESS ${currentPermitClaimMode === 'finder' ? 'FINDER ' : ''}CLAIM CONFIRMED] Round #${targetRound} ${outcome.txHash ? `Tx: ${outcome.txHash}` : 'verified on-chain.'}`);
        playChime(true);

        const remaining = await refreshUnclaimedAfterClaim(currentPermitClaimMode === 'finder');
        isClaimPermitInFlight = false;
        setPermitModalButtonsDisabled(false);

        if (remaining.length > 0) {
            await openGaslessClaimModal(remaining[0].round, remaining[0].vaultAddress, { keepUnclaimedCache: true });
            const nextStatusBanner = document.getElementById('modalPermitStatus');
            const nextStatusText = document.getElementById('modalPermitStatusText');
            if (nextStatusBanner && nextStatusText) {
                nextStatusBanner.className = "p-2.5 rounded-lg text-xs font-mono flex items-center space-x-2 bg-emerald-500/20 text-emerald-300 border border-emerald-500/40";
                nextStatusBanner.classList.remove('hidden');
                nextStatusText.textContent = `🎉 Round #${targetRound} claimed! ${remaining.length} unclaimed round(s) remaining.`;
            }
            syncOnChainState();
        } else {
            setTimeout(() => {
                if (!isClaimPermitInFlight) {
                    closePermitClaimModal();
                    syncOnChainState();
                }
            }, 2500);
        }
        return;
    } catch (err) {
        console.error("[PERMIT CLAIM ERROR]:", err);
        statusBanner.className = "p-2.5 rounded-lg text-xs font-mono flex items-center space-x-2 bg-rose-500/20 text-rose-300 border border-rose-500/40";
        statusText.textContent = (err && err.isWsTransportError)
            ? "Pool relayer is unreachable — click 'Fallback: Self-Claim on Base L2' or 'Batch Self-Claim All' below to claim directly."
            : `Claim failed: ${err.reason || err.message}`;
        logTerminal(`❌ [GASLESS CLAIM FAILED]: ${err.reason || err.message}`);
    } finally {
        isClaimPermitInFlight = false;
        setPermitModalButtonsDisabled(false);
    }
}

/**
 * Sequential Gasless Batch Claim (signs & relays each round with a fresh on-chain nonce)
 */
async function executeBatchGaslessPermitClaim() {
    pauseMiningForClaimModalIfActive();
    if (!userAddress || !signer) {
        openWalletModal();
        return;
    }
    if (activeWalletType === 'smart_wallet' || await isNonDelegatedContract(userAddress).catch(() => false)) {
        await executeBatchDirectClaim();
        return;
    }
    if (isClaimPermitInFlight) return;

    const targetVault = currentSelectedPermitVault || (currentPermitClaimData && currentPermitClaimData.vaultAddress) || getActiveVaultAddress();
    const statusBanner = document.getElementById('modalPermitStatus');
    const statusText = document.getElementById('modalPermitStatusText');

    isClaimPermitInFlight = true;
    setPermitModalButtonsDisabled(true, 'btnBatchGaslessClaim', 'Processing Gasless Batch...');
    statusBanner.className = "p-2.5 rounded-lg text-xs font-mono flex items-center space-x-2 bg-amber-500/20 text-amber-300 border border-amber-500/40";
    statusBanner.classList.remove('hidden');

    let succeeded = 0;
    try {
        // Ensure EOA wallet (Rabby/MetaMask/Coinbase) is on Base Sepolia (84532) before EIP-712 signing
        if (provider && typeof provider.getNetwork === 'function') {
            const net = await provider.getNetwork().catch(() => null);
            if (net && Number(net.chainId) !== BASE_SEPOLIA_CHAIN_ID && typeof switchOrAddNetwork === 'function') {
                statusText.textContent = `Switching wallet to Base Sepolia (${BASE_SEPOLIA_CHAIN_ID}) for gasless permit signature...`;
                await switchOrAddNetwork();
                signer = await provider.getSigner();
            }
        }
        const allUnclaimed = await getVerifiedUnclaimedVaultReceipts(true);
        const queue = allUnclaimed
            .filter(i => i.vaultAddress.toLowerCase() === targetVault.toLowerCase())
            .slice(0, 20);

        if (queue.length === 0) {
            statusText.textContent = "All rounds in this vault are already claimed!";
            return;
        }

        const readProvider = getReadOnlyRpcProvider();
        const vaultRead = new ethers.Contract(targetVault, VAULT_PERMIT_ABI, readProvider);
        let coordinatorAddr = await withRpcTimeout(vaultRead.coordinator(), RPC_VIEW_TIMEOUT_MS, 'coordinator')
            .catch(() => '0x7bE6b18C60D360fbeA146337e56bE8012d7F91B5');

        for (let i = 0; i < queue.length; i++) {
            const item = queue[i];
            let merkleProof = Array.isArray(item.merkleProof) && item.merkleProof.length > 0 ? item.merkleProof : null;
            let grossStr = item.amountWei;
            let itemRelayerAddr = item.relayerAddress || (currentPermitClaimData && currentPermitClaimData.coordinatorAddress) || null;
            if (!merkleProof || !itemRelayerAddr) {
                statusText.textContent = `Fetching proof for Round #${item.round} (${i + 1}/${queue.length})...`;
                const proofInfo = await queryPoolRpcOnDemand("pool.get_merkle_proof", [item.round, userAddress], targetVault, 10000);
                if (proofInfo && proofInfo.relayerAddress) {
                    itemRelayerAddr = proofInfo.relayerAddress;
                    coordinatorAddr = proofInfo.relayerAddress;
                }
                if (!merkleProof) {
                    if (!proofInfo || !Array.isArray(proofInfo.proof)) {
                        throw new Error(`Merkle proof unavailable for Round #${item.round}. Try Batch Self-Claim or retry later.`);
                    }
                    merkleProof = proofInfo.proof;
                    if (proofInfo.amount) grossStr = proofInfo.amount.toString();
                }
            }

            const grossBig = BigInt(grossStr || '0');
            // Canonical Pool Relayer policy: 0.00% fee across the board
            const relayerFee = 0n;
            const netPayout = grossBig - relayerFee;

            statusBanner.className = "p-2.5 rounded-lg text-xs font-mono flex items-center space-x-2 bg-amber-500/20 text-amber-300 border border-amber-500/40";
            statusText.textContent = `Batch ${i + 1}/${queue.length}: Sign EIP-712 permit for Round #${item.round} (0 ETH)...`;

            await relaySinglePermitWithReconcile({
                miner: userAddress,
                round: item.round,
                grossRewardWei: grossBig.toString(),
                relayerFeeWei: relayerFee.toString(),
                netPayoutWei: netPayout.toString(),
                merkleProof,
                vaultAddress: targetVault,
                coordinatorAddress: itemRelayerAddr || coordinatorAddr
            }, vaultRead, userAddress, statusText);

            succeeded++;
            logTerminal(`🎉 [GASLESS BATCH ${succeeded}/${queue.length}] Claimed Round #${item.round}.`);
        }

        statusBanner.className = "p-2.5 rounded-lg text-xs font-mono flex items-center space-x-2 bg-emerald-500/20 text-emerald-300 border border-emerald-500/40";
        statusText.textContent = `🎉 Gasless Batch complete: claimed ${succeeded} round(s)!`;
        playChime(true);
        const remaining = await refreshUnclaimedAfterClaim(false);
        isClaimPermitInFlight = false;
        setPermitModalButtonsDisabled(false);
        if (remaining.length > 0) {
            await openGaslessClaimModal(remaining[0].round, remaining[0].vaultAddress, { keepUnclaimedCache: true });
        } else {
            setTimeout(() => {
                if (!isClaimPermitInFlight) {
                    closePermitClaimModal();
                    syncOnChainState();
                }
            }, 2500);
        }
    } catch (err) {
        console.error("[GASLESS BATCH ERROR]:", err);
        isClaimPermitInFlight = false;
        setPermitModalButtonsDisabled(false);
        statusBanner.className = "p-2.5 rounded-lg text-xs font-mono flex items-center space-x-2 bg-rose-500/20 text-rose-300 border border-rose-500/40";
        const partialNote = succeeded > 0 ? ` (${succeeded} earlier round(s) already succeeded).` : '';
        statusText.textContent = (err && err.isWsTransportError)
            ? `Pool relayer unreachable${partialNote} Use '📦 Batch Self-Claim All' below (1 Tx · 0% Fee) to claim the rest directly.`
            : `Batch stopped${partialNote}: ${err.reason || err.message}`;
        modalUnclaimedReceiptsCache = null;
        updateVaultClaimsUI().catch(() => {});
        refreshAccountLedger(true);
    } finally {
        isClaimPermitInFlight = false;
        setPermitModalButtonsDisabled(false);
    }
}

/**
 * Fallback to direct on-chain self-claim if relayer is unavailable
 */
async function executeDirectFallbackClaim() {
    pauseMiningForClaimModalIfActive();
    if (!currentPermitClaimData) {
        alert("Cannot execute direct claim: reward proof is not available for this round. Please select an unclaimed settled round.");
        return;
    }
    if (!signer || !userAddress) {
        openWalletModal();
        return;
    }
    if (currentPermitClaimData.miner && currentPermitClaimData.miner.toLowerCase() !== userAddress.toLowerCase()) {
        alert("Connected wallet changed since opening the claim modal. Refreshing claim details...");
        await openGaslessClaimModal(currentPermitClaimData.round, currentPermitClaimData.vaultAddress);
        return;
    }
    if (isClaimPermitInFlight) return;
    isClaimPermitInFlight = true;
    setPermitModalButtonsDisabled(true, 'btnFallbackDirectClaim', 'Broadcasting Claim...');

    try {
        if (currentPermitClaimMode === 'finder' || currentPermitClaimData.kind === 'pool_finder') {
            logTerminal(`⏳ [FINDER CLAIM] Initiating direct claimFinderBounty for Round #${currentPermitClaimData.round}...`);
            const res = await dispatchFinderDirectClaim(currentPermitClaimData.vaultAddress, currentPermitClaimData.round);
            logTerminal(`🎉 [FINDER BOUNTY CLAIMED] Round #${currentPermitClaimData.round} Tx/Batch: ${res.hash}`);
            playChime(true);

            await updateVaultClaimsUI();
            refreshAccountLedger(true);

            isClaimPermitInFlight = false;
            setPermitModalButtonsDisabled(false);
            closePermitClaimModal();
            syncOnChainState();
            return;
        }

        logTerminal(`⏳ [FALLBACK CLAIM] Initiating direct on-chain self-claim for Round #${currentPermitClaimData.round}...`);
        const singleReceipt = [{
            round: currentPermitClaimData.round,
            vaultAddress: currentPermitClaimData.vaultAddress,
            amountWei: currentPermitClaimData.grossRewardWei,
            merkleProof: currentPermitClaimData.merkleProof
        }];
        const res = await dispatchVaultDirectClaim(currentPermitClaimData.vaultAddress, singleReceipt, {
            skipPreVerify: activeWalletType === 'smart_wallet'
        });
        logTerminal(`🎉 [DIRECT CLAIM CONFIRMED] Tx/Batch: ${res.hash}`);
        playChime(true);

        const remaining = await refreshUnclaimedAfterClaim(false);

        isClaimPermitInFlight = false;
        setPermitModalButtonsDisabled(false);
        if (remaining.length > 0) {
            await openGaslessClaimModal(remaining[0].round, remaining[0].vaultAddress, { keepUnclaimedCache: true });
        } else {
            closePermitClaimModal();
        }
        syncOnChainState();
    } catch (err) {
        console.error("Direct fallback claim failed:", err);
        alert(`Direct claim failed: ${err.reason || err.message}`);
    } finally {
        isClaimPermitInFlight = false;
        setPermitModalButtonsDisabled(false);
    }
}

/**
 * Batch Self-Claim all unclaimed settled rounds for the active vault in 1 on-chain transaction (claimShareBatch · 0% Fee)
 */
async function executeBatchDirectClaim() {
    pauseMiningForClaimModalIfActive();
    if (!signer || !userAddress) {
        openWalletModal();
        return;
    }
    if (isClaimPermitInFlight) return;
    const targetVault = currentSelectedPermitVault || (currentPermitClaimData && currentPermitClaimData.vaultAddress) || getActiveVaultAddress();
    const statusBanner = document.getElementById('modalPermitStatus');
    const statusText = document.getElementById('modalPermitStatusText');

    isClaimPermitInFlight = true;
    setPermitModalButtonsDisabled(true, 'btnBatchDirectClaim', 'Broadcasting 1-Tx Batch...');
    if (statusBanner && statusText) {
        statusBanner.className = "p-2.5 rounded-lg text-xs font-mono flex items-center space-x-2 bg-cyan-500/20 text-cyan-300 border border-cyan-500/40";
        statusBanner.classList.remove('hidden');
        statusText.textContent = "Preparing 1-Tx Batch Self-Claim (claimShareBatch)...";
    }

    try {
        const normUser = userAddress.toLowerCase();
        const cachedItems = (modalUnclaimedReceiptsCache && modalUnclaimedReceiptsCache.address === normUser && Array.isArray(modalUnclaimedReceiptsCache.items))
            ? modalUnclaimedReceiptsCache.items
            : null;
        const allUnclaimed = cachedItems && cachedItems.length > 0
            ? cachedItems
            : await getVerifiedUnclaimedVaultReceipts(false);
        const vaultReceipts = allUnclaimed
            .filter(i => i.vaultAddress.toLowerCase() === targetVault.toLowerCase())
            .slice(0, 100);

        if (vaultReceipts.length === 0) {
            throw new Error("No settled unclaimed rounds found on-chain for this vault.");
        }

        const allHaveProofs = vaultReceipts.every(r => Array.isArray(r.merkleProof) && r.amountWei);
        let prepared;
        if (allHaveProofs) {
            prepared = vaultReceipts.map(r => ({
                round: r.round,
                vaultAddress: targetVault,
                amountWei: r.amountWei,
                merkleProof: r.merkleProof,
                _settlement: r._settlement
            }));
        } else {
            const preparedList = await Promise.all(vaultReceipts.map(async (r) => {
                let proof = Array.isArray(r.merkleProof) ? r.merkleProof : null;
                let amt = r.amountWei;
                if (!proof) {
                    const info = await queryPoolRpcOnDemand("pool.get_merkle_proof", [r.round, userAddress], targetVault, 8000).catch(() => null);
                    if (info && Array.isArray(info.proof)) {
                        proof = info.proof;
                        if (info.amount) amt = info.amount.toString();
                    }
                }
                if (!proof) return null;
                return {
                    round: r.round,
                    vaultAddress: targetVault,
                    amountWei: amt,
                    merkleProof: proof,
                    _settlement: r._settlement
                };
            }));
            prepared = preparedList.filter(Boolean);
        }

        if (prepared.length === 0) {
            throw new Error("Missing Merkle proofs for settled rounds (coordinator offline and no cached proof found).");
        }

        if (statusText) {
            statusText.textContent = `Confirm 1-Tx Batch Claim (${prepared.length} rounds) in your wallet...`;
        }
        logTerminal(`📦 [BATCH DIRECT CLAIM] Executing claimShareBatch for ${prepared.length} round(s) on ${targetVault}...`);
        const res = await dispatchVaultDirectClaim(targetVault, prepared, {
            skipPreVerify: activeWalletType === 'smart_wallet'
        });
        logTerminal(`🎉 [BATCH DIRECT CLAIM CONFIRMED] ${prepared.length} round(s) claimed in Tx: ${res.hash}`);
        playChime(true);

        const remaining = await refreshUnclaimedAfterClaim(false);

        isClaimPermitInFlight = false;
        setPermitModalButtonsDisabled(false);
        if (remaining.length > 0) {
            await openGaslessClaimModal(remaining[0].round, remaining[0].vaultAddress, { keepUnclaimedCache: true });
            if (statusBanner && statusText) {
                statusBanner.className = "p-2.5 rounded-lg text-xs font-mono flex items-center space-x-2 bg-emerald-500/20 text-emerald-300 border border-emerald-500/40";
                statusBanner.classList.remove('hidden');
                statusText.textContent = `🎉 Claimed ${prepared.length} rounds in 1 Tx! ${remaining.length} round(s) remain in another pool vault.`;
            }
        } else {
            if (statusBanner && statusText) {
                statusBanner.className = "p-2.5 rounded-lg text-xs font-mono flex items-center space-x-2 bg-emerald-500/20 text-emerald-300 border border-emerald-500/40";
                statusBanner.classList.remove('hidden');
                statusText.textContent = `🎉 Claimed all ${prepared.length} settled round(s) in 1 transaction!`;
            }
            setTimeout(() => {
                if (!isClaimPermitInFlight) {
                    closePermitClaimModal();
                }
            }, 2200);
        }
        syncOnChainState();
    } catch (err) {
        console.error("Batch direct claim failed:", err);
        if (statusBanner && statusText) {
            statusBanner.className = "p-2.5 rounded-lg text-xs font-mono flex items-center space-x-2 bg-rose-500/20 text-rose-300 border border-rose-500/40";
            statusBanner.classList.remove('hidden');
            statusText.textContent = `Batch claim failed: ${err.reason || err.message}`;
        }
        logTerminal(`❌ [BATCH DIRECT CLAIM FAILED] ${err.reason || err.message}`);
    } finally {
        isClaimPermitInFlight = false;
        setPermitModalButtonsDisabled(false);
    }
}

// Network online reconnection watcher: auto-recovers hung claim state and flushes dead sockets
if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
    window.addEventListener('online', () => {
        console.log('[NETWORK] Connection restored (online). Re-syncing claim state and releasing mutexes.');
        if (typeof unlockClaimMutex === 'function') unlockClaimMutex();
        if (typeof rotateReadOnlyRpcProvider === 'function') rotateReadOnlyRpcProvider('Online reconnection');
        if (typeof updateClaimableRoundsUI === 'function') updateClaimableRoundsUI().catch(() => {});
        if (typeof refreshAccountLedger === 'function') refreshAccountLedger(false);
    });
}

// Execute boot registration at EOF after all top-level let/const bindings are initialized
if (typeof document !== 'undefined' && document.readyState !== 'loading') {
    bootSpaceBuxApp();
} else if (typeof window !== 'undefined') {
    window.addEventListener('DOMContentLoaded', bootSpaceBuxApp);
}
