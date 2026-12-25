// renderer/js/settings.js
// Comprehensive Settings View: Appearance, Gym Branding, Access Rules, Integrations & DB Backup/Restore

import { showToast, confirmDialog, unwrapIpc, applyTheme, getSavedTheme, escapeHtml as escHtml, escAttr } from './app.js';
import { isAdmin } from './auth.js';
import { testDoorAndNotify, refreshHardwareBadge } from './attendance.js';
import { t, setLang, getLang } from './i18n.js';
import { svgIcon } from './icons.js';
import { SoundFX } from './sounds.js';

let _bound = false;
let _pendingLogoDataUrl = null;

function hexToRgb(hex) {
  const clean = String(hex || '').replace('#', '').trim();
  const full = clean.length === 3 ? clean.split('').map((c) => c + c).join('') : clean;
  if (!/^[0-9a-fA-F]{6}$/.test(full)) return [16, 185, 129];
  return [
    parseInt(full.slice(0, 2), 16),
    parseInt(full.slice(2, 4), 16),
    parseInt(full.slice(4, 6), 16),
  ];
}

export function applyAccentColor(color) {
  const cleaned = /^#[0-9a-fA-F]{6}$/.test(String(color || '').trim())
    ? String(color).trim().toUpperCase()
    : '#4F9A68';
  const [r, g, b] = hexToRgb(cleaned);
  const dr = Math.max(0, Math.round(r * 0.84));
  const dg = Math.max(0, Math.round(g * 0.84));
  const db = Math.max(0, Math.round(b * 0.84));
  const luminance = (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255;
  const root = document.documentElement;
  root.style.setProperty('--accent-color', cleaned);
  root.style.setProperty('--accent-hover', `rgb(${dr}, ${dg}, ${db})`);
  root.style.setProperty('--accent-foreground', luminance > 0.58 ? '#172019' : '#FFFFFF');
  root.style.setProperty('--accent-emerald', cleaned);
  root.style.setProperty('--accent-rgb', `${r}, ${g}, ${b}`);
  root.style.setProperty('--accent-soft', `rgba(${r}, ${g}, ${b}, 0.14)`);
  root.style.setProperty('--accent-soft-hover', `rgba(${r}, ${g}, ${b}, 0.22)`);
  root.style.setProperty('--accent-border', `rgba(${r}, ${g}, ${b}, 0.42)`);
  root.style.setProperty('--accent-glow', 'transparent');
  try { localStorage.setItem('smartgym-accent', cleaned); } catch {}

  document.querySelectorAll('.accent-swatch').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.color?.toUpperCase() === cleaned);
  });
  const customPicker = document.getElementById('set-accent-custom');
  if (customPicker && customPicker.value.toUpperCase() !== cleaned) customPicker.value = cleaned;

  window.dispatchEvent(new CustomEvent('theme-changed'));
}

export function applySavedVisualPrefs() {
  try {
    const acc = localStorage.getItem('smartgym-accent');
    if (acc) applyAccentColor(acc);
  } catch {}
}

// Accepts a partial patch: always draw from the merged settings, so saving one
// section (AI key, session...) never resets the name or logo.
export function applyGymBranding(patch) {
  const settings = { ...(window.__gymSettings || {}), ...patch };
  window.__gymSettings = settings;
  const gymName = settings.gym_name || 'Smart Gym';
  document.querySelectorAll('.brand-name, .login-title').forEach((el) => {
    el.textContent = gymName;
  });
  // The settings preview is excluded: it may show a new logo that is not saved yet.
  document.querySelectorAll('.brand-logo:not(#set-logo-preview)').forEach((el) => {
    if (settings.gym_logo) {
      el.innerHTML = `<img src="${settings.gym_logo}" alt="Logo" style="width:100%;height:100%;object-fit:cover;border-radius:inherit;" />`;
    } else {
      el.textContent = 'SG';
    }
  });
}

export async function hydratePublicBranding() {
  try {
    const data = unwrapIpc(await window.gymAPI.getBranding(), {});
    applyGymBranding(data);
  } catch {}
}

export async function hydrateSettingsFromServer() {
  try {
    const data = unwrapIpc(await window.gymAPI.getAllSettings(), {});
    if (data.accent_color) applyAccentColor(data.accent_color);
    if (data.sound_fx_enabled !== undefined) SoundFX.setEnabled(data.sound_fx_enabled !== '0');
    applyGymBranding(data);
    return data;
  } catch {
    return null;
  }
}

export async function initSettings() {
  if (!_bound) {
    bindSettingsEvents();
    _bound = true;
  }
  syncAppearanceButtons();
  const data = await hydrateSettingsFromServer();
  if (!data) {
    // Never show an empty form after a failed read: saving it would erase the logo and other values.
    showToast('error', t('toast_error'), t('toast_error'));
    return;
  }
  populateSettingsForm(data);
  if (isAdmin()) {
    await loadSerialPortsIntoSelect(data.arduino_port || '');
  }
}

function syncAppearanceButtons() {
  const curTheme = getSavedTheme();
  document.querySelectorAll('.set-theme-opt').forEach((b) => {
    b.classList.toggle('active', b.dataset.setTheme === curTheme);
  });
  const curLang = getLang();
  document.querySelectorAll('.set-lang-opt').forEach((b) => {
    b.classList.toggle('active', b.dataset.setLang === curLang);
  });
  const currentAccent = localStorage.getItem('smartgym-accent') || '#4F9A68';
  document.querySelectorAll('.accent-swatch').forEach((b) => {
    b.classList.toggle('active', b.dataset.color?.toUpperCase() === currentAccent.toUpperCase());
  });
  const picker = document.getElementById('set-accent-custom');
  if (picker && picker.value.toUpperCase() !== currentAccent.toUpperCase()) picker.value = currentAccent;
}

function populateSettingsForm(data) {
  if (!isAdmin()) return;
  const setVal = (id, v) => { const el = document.getElementById(id); if (el) el.value = v ?? ''; };
  setVal('set-gym-name', data.gym_name || 'Smart Gym');
  setVal('set-gym-phone', data.gym_phone || '');
  setVal('set-gym-address', data.gym_address || '');
  setVal('set-daypass-price', data.day_pass_price ?? '200');
  setVal('set-cooldown-hours', data.cooldown_hours ?? '24');
  setVal('set-relay-duration', data.relay_duration_sec ?? '4');

  const voiceEl = document.getElementById('set-voice-enabled');
  if (voiceEl) voiceEl.checked = data.voice_enabled !== '0';

  const soundEl = document.getElementById('set-sound-fx');
  if (soundEl) soundEl.checked = data.sound_fx_enabled !== '0';

  setVal('set-session-duration', data.session_duration_minutes ?? '480');
  setVal('set-idle-lock', data.idle_lock_minutes ?? '10');
  setVal('set-reopen-behavior', data.reopen_behavior || 'direct');

  setVal('set-ai-mode', data.ai_mode || 'offline');
  setVal('set-ai-provider', data.ai_provider || 'gemini');
  setVal('set-ai-endpoint', data.ai_custom_endpoint || '');
  setVal('set-ai-key', data.ai_api_key || '');
  setVal('set-ai-model', data.ai_model || '');
  document.getElementById('set-ai-endpoint-wrap')?.classList.toggle('hidden', data.ai_provider !== 'custom_compatible');

const DEFAULT_SESSION_PACKAGES = [
  { sessions: 12, price: 1500 },
  { sessions: 16, price: 2000 },
  { sessions: 30, price: 2500 },
  { sessions: null, price: 3000 },
];

function parseSessionPackages(raw) {
  try {
    const arr = typeof raw === 'string' ? JSON.parse(raw) : raw;
    if (Array.isArray(arr) && arr.length >= 4) return arr;
  } catch {}
  return DEFAULT_SESSION_PACKAGES;
}

  const sessToggle = document.getElementById('set-enable-sessions');
  const sessWrap   = document.getElementById('set-session-packages-wrap');
  const sessOn     = data.enable_session_tracking === '1';
  if (sessToggle) sessToggle.checked = sessOn;
  if (sessWrap)   sessWrap.classList.toggle('hidden', !sessOn);

  const pkgs = parseSessionPackages(data.session_packages);
  setVal('set-pkg-s1', pkgs[0]?.sessions ?? 12);
  setVal('set-pkg-p1', pkgs[0]?.price ?? 1500);
  setVal('set-pkg-s2', pkgs[1]?.sessions ?? 16);
  setVal('set-pkg-p2', pkgs[1]?.price ?? 2000);
  setVal('set-pkg-s3', pkgs[2]?.sessions ?? 30);
  setVal('set-pkg-p3', pkgs[2]?.price ?? 2500);
  setVal('set-pkg-pu', pkgs[3]?.price ?? 3000);

  _pendingLogoDataUrl = data.gym_logo || '';
  renderLogoPreview(_pendingLogoDataUrl);

  const abEnabled = document.getElementById('set-auto-backup-enabled');
  if (abEnabled) abEnabled.checked = data.auto_backup_enabled !== '0';
  setVal('set-auto-backup-interval', data.auto_backup_interval || '24h');
  setVal('set-auto-backup-retention', data.auto_backup_retention || '15');
  setVal('set-auto-backup-folder', data.auto_backup_folder || '');
  const lastBackupEl = document.getElementById('set-last-backup-at');
  if (lastBackupEl) {
    lastBackupEl.textContent = formatBackupTime(data.last_auto_backup_at);
  }
}

function formatBackupTime(iso) {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  return d.toLocaleString(getLang() === 'en' ? 'en-GB' : 'ar-DZ', {
    year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit',
  });
}

function renderLogoPreview(dataUrl) {
  const prev = document.getElementById('set-logo-preview');
  const clrBtn = document.getElementById('btn-set-clear-logo');
  if (!prev) return;
  if (dataUrl) {
    prev.innerHTML = `<img src="${dataUrl}" alt="Logo" />`;
    clrBtn?.classList.remove('hidden');
  } else {
    prev.textContent = 'SG';
    clrBtn?.classList.add('hidden');
  }
}

async function loadSerialPortsIntoSelect(selectedPort = '') {
  const sel = document.getElementById('set-arduino-port');
  if (!sel) return;
  try {
    const ports = unwrapIpc(await window.gymAPI.listSerialPorts(), []);
    // Keep an unplugged controller selected, otherwise saving would silently drop it.
    if (selectedPort && !ports.some((p) => p.path === selectedPort)) ports.unshift({ path: selectedPort });
    sel.innerHTML = `<option value="">${t('hw_sim_opt')}</option>` + ports.map((p) =>
      `<option value="${escAttr(p.path)}" ${p.path === selectedPort ? 'selected' : ''}>${escHtml(p.friendlyName || p.path)}</option>`
    ).join('');
  } catch {}
}

function bindSettingsEvents() {
  document.querySelectorAll('.set-theme-opt').forEach((btn) => {
    btn.addEventListener('click', () => {
      applyTheme(btn.dataset.setTheme);
      syncAppearanceButtons();
    });
  });

  // Theme & Lang quick switches
  document.querySelectorAll('.set-lang-opt').forEach((btn) => {
    btn.addEventListener('click', () => {
      setLang(btn.dataset.setLang);
      syncAppearanceButtons();
    });
  });

  document.getElementById('set-accent-swatches')?.addEventListener('click', async (e) => {
    const swatch = e.target.closest('.accent-swatch');
    if (!swatch) return;
    const color = swatch.dataset.color;
    applyAccentColor(color);
    try { await window.gymAPI.saveSettingsBatch({ accent_color: color }); } catch {}
  });
  document.getElementById('set-accent-custom')?.addEventListener('change', async (e) => {
    const color = e.target.value;
    applyAccentColor(color);
    try { await window.gymAPI.saveSettingsBatch({ accent_color: color }); } catch {}
  });

  // Logo uploader (resized to 160x160 PNG/JPEG dataUrl)
  const logoFile = document.getElementById('set-logo-file');
  document.getElementById('btn-set-upload-logo')?.addEventListener('click', () => logoFile?.click());
  logoFile?.addEventListener('change', () => {
    const file = logoFile.files?.[0];
    logoFile.value = ''; // allows choosing the same file again after removing it
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      const img = new Image();
      img.onload = () => {
        const size = 160;
        const canvas = document.createElement('canvas');
        canvas.width = size;
        canvas.height = size;
        const ctx = canvas.getContext('2d');
        const minSide = Math.min(img.width, img.height);
        ctx.drawImage(img, (img.width - minSide) / 2, (img.height - minSide) / 2, minSide, minSide, 0, 0, size, size);
        _pendingLogoDataUrl = canvas.toDataURL('image/png');
        renderLogoPreview(_pendingLogoDataUrl);
      };
      img.onerror = () => showToast('error', t('toast_error'), t('toast_error'));
      img.src = reader.result;
    };
    reader.readAsDataURL(file);
  });

  document.getElementById('btn-set-clear-logo')?.addEventListener('click', () => {
    _pendingLogoDataUrl = '';
    renderLogoPreview('');
  });

  document.getElementById('set-enable-sessions')?.addEventListener('change', (e) => {
    document.getElementById('set-session-packages-wrap')?.classList.toggle('hidden', !e.target.checked);
  });

  document.getElementById('set-sound-fx')?.addEventListener('change', (e) => {
    SoundFX.setEnabled(e.target.checked);
  });

  document.getElementById('btn-test-sound-fx')?.addEventListener('click', () => {
    SoundFX.playSuccess(true);
  });

  // Section B: Branding & Access Rules Save
  document.getElementById('settings-branding-form')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const numVal = (id, fb) => {
      const n = parseInt(document.getElementById(id)?.value, 10);
      return Number.isFinite(n) && n >= 0 ? n : fb;
    };
    const packages = [
      { sessions: Math.max(1, numVal('set-pkg-s1', 12)), price: numVal('set-pkg-p1', 1500) },
      { sessions: Math.max(1, numVal('set-pkg-s2', 16)), price: numVal('set-pkg-p2', 2000) },
      { sessions: Math.max(1, numVal('set-pkg-s3', 30)), price: numVal('set-pkg-p3', 2500) },
      { sessions: null, price: numVal('set-pkg-pu', 3000) },
    ];
    const patch = {
      gym_name: document.getElementById('set-gym-name')?.value.trim() || 'Smart Gym',
      gym_phone: document.getElementById('set-gym-phone')?.value.trim() || '',
      gym_address: document.getElementById('set-gym-address')?.value.trim() || '',
      gym_logo: _pendingLogoDataUrl || '',
      day_pass_price: document.getElementById('set-daypass-price')?.value || '200',
      cooldown_hours: document.getElementById('set-cooldown-hours')?.value || '24',
      voice_enabled: document.getElementById('set-voice-enabled')?.checked ? '1' : '0',
      sound_fx_enabled: document.getElementById('set-sound-fx')?.checked ? '1' : '0',
      enable_session_tracking: document.getElementById('set-enable-sessions')?.checked ? '1' : '0',
      default_monthly_sessions: String(packages[0].sessions),
      session_packages: JSON.stringify(packages),
    };
    try {
      const res = await window.gymAPI.saveSettingsBatch(patch);
      if (res?.success) {
        applyGymBranding(patch);
        showToast('success', t('toast_saved'), t('msg_settings_saved'));
      } else {
        showToast('error', t('toast_error'), t('toast_error'));
      }
    } catch {
      showToast('error', t('toast_error'), t('toast_error'));
    }
  });

  // Session & Auto-Lock Settings Save
  document.getElementById('settings-session-form')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const patch = {
      session_duration_minutes: document.getElementById('set-session-duration')?.value ?? '480',
      idle_lock_minutes: document.getElementById('set-idle-lock')?.value ?? '10',
      reopen_behavior: document.getElementById('set-reopen-behavior')?.value || 'direct',
    };
    try {
      const res = await window.gymAPI.saveSettingsBatch(patch);
      if (res?.success) {
        applyGymBranding(patch);
        window.dispatchEvent(new CustomEvent('session-settings-updated', { detail: patch }));
        showToast('success', t('toast_saved'), t('msg_settings_saved'));
      } else {
        showToast('error', t('toast_error'), t('toast_error'));
      }
    } catch {
      showToast('error', t('toast_error'), t('toast_error'));
    }
  });

  // AI Coach Engine Settings
  document.getElementById('set-ai-provider')?.addEventListener('change', (e) => {
    document.getElementById('set-ai-endpoint-wrap')?.classList.toggle('hidden', e.target.value !== 'custom_compatible');
  });

  document.getElementById('btn-set-toggle-ai-key')?.addEventListener('click', (e) => {
    const inp = document.getElementById('set-ai-key');
    if (inp) {
      const isPw = inp.type === 'password';
      inp.type = isPw ? 'text' : 'password';
      e.currentTarget.innerHTML = svgIcon(isPw ? 'eye-off' : 'eye', 15);
    }
  });

  document.getElementById('btn-test-ai-conn')?.addEventListener('click', async (e) => {
    const btn = e.currentTarget;
    btn.disabled = true;
    try {
      const res = unwrapIpc(await window.gymAPI.testAiConnection({
        provider: document.getElementById('set-ai-provider')?.value || 'gemini',
        apiKey: document.getElementById('set-ai-key')?.value.trim() || '',
        customEndpoint: document.getElementById('set-ai-endpoint')?.value.trim() || '',
        model: document.getElementById('set-ai-model')?.value.trim() || '',
      }), { ok: false });
      if (res?.ok) {
        SoundFX.playSuccess();
        showToast('success', t('toast_success'), t('msg_ai_conn_ok'));
      } else {
        SoundFX.playError();
        showToast('error', t('toast_error'), `${t('msg_ai_conn_fail')}: ${res?.error || 'ERROR'}`);
      }
    } catch {
      showToast('error', t('toast_error'), t('msg_ai_conn_fail'));
    } finally {
      btn.disabled = false;
    }
  });

  document.getElementById('settings-ai-form')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const patch = {
      ai_mode: document.getElementById('set-ai-mode')?.value || 'offline',
      ai_provider: document.getElementById('set-ai-provider')?.value || 'gemini',
      ai_custom_endpoint: document.getElementById('set-ai-endpoint')?.value.trim() || '',
      ai_api_key: document.getElementById('set-ai-key')?.value.trim() || '',
      ai_model: document.getElementById('set-ai-model')?.value.trim() || '',
    };
    try {
      const res = await window.gymAPI.saveSettingsBatch(patch);
      if (res?.success) {
        applyGymBranding(patch);
        window.dispatchEvent(new CustomEvent('ai-settings-updated', { detail: patch }));
        showToast('success', t('toast_saved'), t('msg_settings_saved'));
      } else {
        showToast('error', t('toast_error'), t('toast_error'));
      }
    } catch {
      showToast('error', t('toast_error'), t('toast_error'));
    }
  });

  // Section C: Hardware & Door Relay
  document.getElementById('btn-set-refresh-ports')?.addEventListener('click', async () => {
    const sel = document.getElementById('set-arduino-port');
    await loadSerialPortsIntoSelect(sel?.value || '');
    showToast('success', t('toast_updated'), t('toast_updated'));
  });

  document.getElementById('settings-integrations-form')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const patch = {
      arduino_port: document.getElementById('set-arduino-port')?.value || '',
      relay_duration_sec: document.getElementById('set-relay-duration')?.value || '4',
    };
    try {
      const res = await window.gymAPI.saveSettingsBatch(patch);
      if (res?.success) {
        await refreshHardwareBadge();
        showToast('success', t('toast_saved'), t('msg_settings_saved'));
      } else {
        showToast('error', t('toast_error'), t('toast_error'));
      }
    } catch {
      showToast('error', t('toast_error'), t('toast_error'));
    }
  });

  document.getElementById('btn-set-test-gate')?.addEventListener('click', testDoorAndNotify);

  // Section D-Auto: Automated Backups
  document.getElementById('btn-auto-backup-browse')?.addEventListener('click', async () => {
    try {
      const res = await window.gymAPI.chooseBackupFolder();
      if (!res?.canceled && res?.folderPath) {
        const inp = document.getElementById('set-auto-backup-folder');
        if (inp) inp.value = res.folderPath;
      }
    } catch {
      showToast('error', t('toast_error'), t('toast_error'));
    }
  });

  document.getElementById('btn-auto-backup-open')?.addEventListener('click', async () => {
    try {
      await window.gymAPI.openBackupFolder();
    } catch {
      showToast('error', t('toast_error'), t('toast_error'));
    }
  });

  document.getElementById('settings-auto-backup-form')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const patch = {
      auto_backup_enabled: document.getElementById('set-auto-backup-enabled')?.checked ? '1' : '0',
      auto_backup_interval: document.getElementById('set-auto-backup-interval')?.value || '24h',
      auto_backup_retention: document.getElementById('set-auto-backup-retention')?.value || '15',
      auto_backup_folder: document.getElementById('set-auto-backup-folder')?.value.trim() || '',
    };
    try {
      const res = await window.gymAPI.saveSettingsBatch(patch);
      if (res?.success) {
        showToast('success', t('toast_saved'), t('msg_settings_saved'));
      } else {
        showToast('error', t('toast_error'), t('toast_error'));
      }
    } catch {
      showToast('error', t('toast_error'), t('toast_error'));
    }
  });

  document.getElementById('btn-auto-backup-now')?.addEventListener('click', async (e) => {
    const btn = e.currentTarget;
    btn.disabled = true;
    try {
      const res = unwrapIpc(await window.gymAPI.runAutoBackupNow(), { success: false });
      if (res?.success) {
        const lastEl = document.getElementById('set-last-backup-at');
        if (lastEl) lastEl.textContent = formatBackupTime(res.timestamp);
        SoundFX.playSuccess();
        showToast('success', t('msg_backup_ok_title'), t('msg_auto_backup_ok', { file: res.fileName || '' }));
      } else {
        showToast('error', t('toast_error'), t('msg_backup_err'));
      }
    } catch {
      showToast('error', t('toast_error'), t('msg_backup_err'));
    } finally {
      btn.disabled = false;
    }
  });

  // Section D: Backup & Restore
  document.getElementById('btn-set-backup-db')?.addEventListener('click', async () => {
    try {
      const res = await window.gymAPI.backupDb();
      if (res?.canceled) return;
      if (res?.success) showToast('success', t('msg_backup_ok_title'), t('msg_backup_ok'));
      else showToast('error', t('toast_error'), t('msg_backup_err'));
    } catch {
      showToast('error', t('toast_error'), t('msg_backup_err'));
    }
  });

  document.getElementById('btn-set-restore-db')?.addEventListener('click', async () => {
    const ok = await confirmDialog(t('confirm_restore_db'), { confirmLabel: t('btn_confirm_restore') });
    if (!ok) return;
    try {
      const res = await window.gymAPI.restoreDb();
      if (res?.canceled) return;
      if (res?.success) {
        showToast('success', t('toast_success'), t('msg_restore_ok'));
        setTimeout(() => window.location.reload(), 1200); // sign in again on the restored data
      } else {
        showToast('error', t('toast_error'), t('msg_restore_err'));
      }
    } catch {
      showToast('error', t('toast_error'), t('toast_error'));
    }
  });
}
