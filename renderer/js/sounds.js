// renderer/js/sounds.js
// Zero-dependency Native Web Audio API Sound Effects Engine (macOS / Apple Pay style)

const STORAGE_KEY = 'smartgym-sound-fx';
let _ctx = null;
let _unlockBound = false;

function ensureUnlockListener() {
  if (_unlockBound || typeof window === 'undefined') return;
  _unlockBound = true;
  const unlock = () => {
    if (_ctx && _ctx.state === 'suspended') {
      _ctx.resume().catch(() => {});
    }
  };
  window.addEventListener('pointerdown', unlock, { passive: true });
  window.addEventListener('keydown', unlock, { passive: true });
}

function getContext() {
  if (typeof window === 'undefined') return null;
  ensureUnlockListener();
  const AudioCtx = window.AudioContext || window.webkitAudioContext;
  if (!AudioCtx) return null;
  if (!_ctx) _ctx = new AudioCtx();
  if (_ctx.state === 'suspended') {
    _ctx.resume().catch(() => {});
  }
  return _ctx;
}

function isEnabled() {
  try {
    const ls = localStorage.getItem(STORAGE_KEY);
    if (ls === '0') return false;
    if (ls === '1') return true;
  } catch {}
  return window.__gymSettings?.sound_fx_enabled !== '0';
}

function setEnabled(on) {
  const val = on ? '1' : '0';
  try { localStorage.setItem(STORAGE_KEY, val); } catch {}
  if (window.__gymSettings) window.__gymSettings.sound_fx_enabled = val;
}

function playTone(ctx, { freq, freqEnd = null, start = 0, duration = 0.14, gainPeak = 0.12, type = 'sine' }) {
  const osc = ctx.createOscillator();
  const gain = ctx.createGain();
  osc.type = type;
  const t0 = ctx.currentTime + start;
  osc.frequency.setValueAtTime(freq, t0);
  if (freqEnd !== null) {
    osc.frequency.exponentialRampToValueAtTime(Math.max(20, freqEnd), t0 + duration);
  }
  gain.gain.setValueAtTime(0.0001, t0);
  gain.gain.linearRampToValueAtTime(gainPeak, t0 + 0.012);
  gain.gain.exponentialRampToValueAtTime(0.0001, t0 + duration);

  osc.connect(gain);
  gain.connect(ctx.destination);
  osc.start(t0);
  osc.stop(t0 + duration + 0.02);
}

export const SoundFX = {
  isEnabled,
  setEnabled,

  playSuccess(force = false) {
    if (!force && !isEnabled()) return;
    try {
      const ctx = getContext();
      if (!ctx) return;
      playTone(ctx, { freq: 523.25, start: 0, duration: 0.15, gainPeak: 0.12, type: 'sine' });
      playTone(ctx, { freq: 783.99, start: 0.09, duration: 0.24, gainPeak: 0.14, type: 'sine' });
    } catch {}
  },

  playWarning() {
    if (!isEnabled()) return;
    try {
      const ctx = getContext();
      if (!ctx) return;
      playTone(ctx, { freq: 329.63, start: 0, duration: 0.11, gainPeak: 0.11, type: 'sine' });
      playTone(ctx, { freq: 329.63, start: 0.15, duration: 0.14, gainPeak: 0.11, type: 'sine' });
    } catch {}
  },

  playError() {
    if (!isEnabled()) return;
    try {
      const ctx = getContext();
      if (!ctx) return;
      playTone(ctx, { freq: 180, freqEnd: 120, start: 0, duration: 0.22, gainPeak: 0.15, type: 'triangle' });
    } catch {}
  },

  playClick() {
    if (!isEnabled()) return;
    try {
      const ctx = getContext();
      if (!ctx) return;
      playTone(ctx, { freq: 600, start: 0, duration: 0.025, gainPeak: 0.06, type: 'sine' });
    } catch {}
  },
};
