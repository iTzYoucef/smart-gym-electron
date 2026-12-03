// renderer/js/app.js
// Orchestrator: navigation, modal system, toast system, module initialization

import { initDashboard, refreshDashboard, initAnalytics } from './dashboard.js';
import { initMembers, openMemberModal } from './members.js';
import { initSubscriptions, openSubModal } from './subscriptions.js';
import { initAttendance, destroyAttendance, bindTopbarBarcode, openHardwareSettingsModal, refreshHardwareBadge, openDayPassModal } from './attendance.js';
import { initAiCoach, refreshApiKeyBadge } from './aiCoach.js';
import { initPos } from './pos.js';
import { initAuth, initTeamView, getAuthUser, forceSessionExpiredLogout } from './auth.js';
import { initAuditView } from './audit.js';
import { initSettings, hydrateSettingsFromServer, hydratePublicBranding, applySavedVisualPrefs } from './settings.js';
import { t, applyStaticTranslations, toggleLang, getLang } from './i18n.js';
import { svgIcon } from './icons.js';
import { SoundFX } from './sounds.js';

// ═══════════════════════════════════════════════════════════
// VIEW METADATA
// ═══════════════════════════════════════════════════════════
function getViewMeta(viewId) {
  const map = {
    dashboard:     ['view_dashboard_title', 'view_dashboard_sub'],
    analytics:     ['view_analytics_title', 'view_analytics_sub'],
    members:       ['view_members_title', 'view_members_sub'],
    subscriptions: ['view_subs_title', 'view_subs_sub'],
    attendance:    ['view_attendance_title', 'view_attendance_sub'],
    pos:           ['view_pos_title', 'view_pos_sub'],
    'ai-coach':    ['view_ai_title', 'view_ai_sub'],
    team:          ['view_team_title', 'view_team_sub'],
    audit:         ['view_audit_title', 'view_audit_sub'],
    settings:      ['view_settings_title', 'view_settings_sub'],
  };
  const keys = map[viewId];
  return keys ? { title: t(keys[0]), subtitle: t(keys[1]) } : null;
}

const _initialized = new Set();
let _activeView    = 'dashboard';

// ═══════════════════════════════════════════════════════════
// NAVIGATION
// ═══════════════════════════════════════════════════════════
function setupNavigation() {
  const navItems   = document.querySelectorAll('.nav-item');
  const views      = document.querySelectorAll('.view-container');
  const titleEl    = document.getElementById('view-title');
  const subtitleEl = document.getElementById('view-subtitle');

  navItems.forEach(btn => {
    btn.addEventListener('click', async () => {
      const targetView = btn.dataset.view;
      if (targetView === _activeView) return;

      if (_activeView === 'attendance') destroyAttendance();

      _activeView = targetView;
      const meta  = getViewMeta(targetView);

      navItems.forEach(item => item.classList.remove('active'));
      btn.classList.add('active');

      views.forEach(section => {
        section.classList.toggle('hidden', section.id !== `view-${targetView}`);
      });

      const viewsArea = document.querySelector('.views-area');
      if (viewsArea) viewsArea.scrollTop = 0;

      if (meta) {
        titleEl.textContent    = meta.title;
        subtitleEl.textContent = meta.subtitle;
      }

      await activateView(targetView);
    });
  });
}

async function activateView(viewId) {
  switch (viewId) {
    case 'dashboard':
      await refreshDashboard();
      break;
    case 'analytics':
      await initAnalytics();
      break;
    case 'members':
      await initMembers();
      break;
    case 'subscriptions':
      await initSubscriptions();
      break;
    case 'attendance':
      initAttendance();
      break;
    case 'pos':
      await initPos();
      break;
    case 'ai-coach':
      await initAiCoach();
      break;
    case 'team':
      await initTeamView();
      break;
    case 'audit':
      await initAuditView();
      break;
    case 'settings':
      await initSettings();
      break;
  }
}

// ═══════════════════════════════════════════════════════════
// SYSTEM STATUS & BACKUP
// ═══════════════════════════════════════════════════════════
async function hydrateSystemStatus() {
  const dotEl        = document.getElementById('db-status-dot');
  const statusTextEl = document.getElementById('db-status-text');
  const aboutEl      = document.getElementById('settings-about-version');

  if (!window.gymAPI) {
    if (statusTextEl) statusTextEl.textContent = t('api_unavailable');
    return;
  }

  try {
    const appInfo = await window.gymAPI.getAppInfo();
    dotEl?.classList.add('connected');
    if (statusTextEl) statusTextEl.textContent = t('db_connected');
    if (aboutEl)      aboutEl.textContent      = `Electron v${appInfo.electron} · Node v${appInfo.node}`;
  } catch (err) {
    if (statusTextEl) statusTextEl.textContent = t('db_error');
    console.error('hydrateSystemStatus error:', err);
  }
}

function bindBackupButton() {
  const btn = document.getElementById('btn-backup-db');
  if (!btn) return;
  btn.addEventListener('click', async () => {
    try {
      const res = await window.gymAPI.exportBackup();
      if (res?.canceled) return;
      if (res?.success) {
        showToast('success', t('msg_backup_ok_title'), t('msg_backup_ok'));
      } else {
        showToast('error', t('toast_error'), t('msg_backup_err'));
      }
    } catch (err) {
      showToast('error', t('toast_error'), t('msg_backup_err'));
    }
  });
}

// ═══════════════════════════════════════════════════════════
// MODAL SYSTEM
// ═══════════════════════════════════════════════════════════
let _modalCloseTimer = null;

export function openModal(title, bodyHtml) {
  const overlay    = document.getElementById('modal-overlay');
  const modalTitle = document.getElementById('modal-title');
  const modalBody  = document.getElementById('modal-body');
  if (!overlay) return;

  if (_modalCloseTimer) {
    clearTimeout(_modalCloseTimer);
    _modalCloseTimer = null;
  }

  modalTitle.textContent = title;
  modalBody.innerHTML    = bodyHtml;

  overlay.classList.remove('hidden');
  void overlay.offsetWidth;
  overlay.classList.add('visible');
}

export function closeModal() {
  const overlay = document.getElementById('modal-overlay');
  if (!overlay) return;
  overlay.classList.remove('visible');
  window.dispatchEvent(new CustomEvent('modal-closed'));
  if (_modalCloseTimer) clearTimeout(_modalCloseTimer);
  _modalCloseTimer = setTimeout(() => {
    overlay.classList.add('hidden');
    document.getElementById('modal-body').innerHTML = '';
    if (_activeView === 'dashboard') refreshDashboard();
  }, 160);
}

// ═══════════════════════════════════════════════════════════
// SHARED HELPERS (exported)
// ═══════════════════════════════════════════════════════════
export function unwrapIpc(res, fallback = []) {
  if (res && typeof res === 'object' && !Array.isArray(res) && 'success' in res) {
    if (!res.success) throw new Error(res.error || 'IPC_ERROR');
    return res.data ?? fallback;
  }
  return res ?? fallback;
}

function escapeHtml(v) {
  return String(v ?? '').replace(/[&<>"']/g, (c) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  }[c]));
}

export function renderAvatarHtml(fullName, photoPath, colorClass = 'avatar-cyan', sizeClass = '') {
  const safeName = escapeHtml(fullName || '');
  const initials = escapeHtml(String(fullName || '؟').trim().split(/\s+/).slice(0, 2).map((w) => w[0]).join('') || '؟');

  if (photoPath) {
    const safeFile = encodeURIComponent(photoPath);
    return `
      <span class="avatar avatar-circle ${colorClass} ${sizeClass}">
        <img class="avatar-img" src="gym-photo://${safeFile}" alt="${safeName}" onerror="this.remove();" />
        <span class="avatar-fallback">${initials}</span>
      </span>
    `;
  }
  return `<span class="avatar avatar-circle ${colorClass} ${sizeClass}">${initials}</span>`;
}

// ═══════════════════════════════════════════════════════════
// TOAST SYSTEM
// ═══════════════════════════════════════════════════════════
export function showToast(type, title, message, duration = 4000, action = null) {
  const container = document.getElementById('toast-container');
  if (!container) return;

  const toast = document.createElement('div');
  toast.className = `toast toast-${type}`;
  const icon = type === 'success'
    ? `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round"><polyline points="20 6 9 17 4 12"/></svg>`
    : `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round"><circle cx="12" cy="12" r="10"/><line x1="12" y1="8" x2="12" y2="12"/><line x1="12" y1="16" x2="12.01" y2="16"/></svg>`;

  const actionHtml = action?.label
    ? `<button type="button" class="glass-btn glass-btn-xs toast-action-btn">${escapeHtml(action.label)}</button>`
    : '';

  toast.innerHTML = `
    <div class="toast-icon">${icon}</div>
    <div class="toast-body">
      <div class="toast-title">${escapeHtml(title)} ${actionHtml}</div>
      <div class="toast-msg">${escapeHtml(message)}</div>
    </div>
    <button class="toast-close" aria-label="إغلاق">×</button>
  `;

  container.appendChild(toast);
  requestAnimationFrame(() => toast.classList.add('show'));

  const dismiss = () => {
    toast.classList.remove('show');
    setTimeout(() => toast.remove(), 160);
  };
  toast.querySelector('.toast-close').addEventListener('click', dismiss);
  if (action?.label && typeof action?.onClick === 'function') {
    toast.querySelector('.toast-action-btn')?.addEventListener('click', async () => {
      await action.onClick();
      dismiss();
    });
  }
  setTimeout(dismiss, duration);
}

// ═══════════════════════════════════════════════════════════
// CONFIRM DIALOG
// ═══════════════════════════════════════════════════════════
export function confirmDialog(message) {
  return new Promise(resolve => {
    const html = `
      <div class="confirm-body">
        <p>${escapeHtml(message)}</p>
        <div class="modal-footer">
          <button class="glass-btn" id="confirm-cancel">${t('btn_cancel')}</button>
          <button class="glass-btn glass-btn-danger" id="confirm-ok">${t('btn_confirm_delete')}</button>
        </div>
      </div>
    `;
    openModal(t('confirm_title'), html);
    document.getElementById('confirm-cancel').addEventListener('click', () => { closeModal(); resolve(false); });
    document.getElementById('confirm-ok')    .addEventListener('click', () => { closeModal(); resolve(true);  });
  });
}

// ═══════════════════════════════════════════════════════════
// THEME SYSTEM (iOS 26 Dark / Light Liquid Glass)
// ═══════════════════════════════════════════════════════════
export function getSavedTheme() {
  try {
    const t = localStorage.getItem('smartgym-theme');
    return t === 'light' ? 'light' : 'dark';
  } catch {
    return 'dark';
  }
}

export function applyTheme(theme) {
  const next = theme === 'light' ? 'light' : 'dark';
  document.documentElement.setAttribute('data-theme', next);
  try { localStorage.setItem('smartgym-theme', next); } catch {}

  const iconEl  = document.getElementById('theme-toggle-icon');
  const labelEl = document.getElementById('theme-toggle-label');
  if (iconEl)  iconEl.innerHTML    = next === 'light' ? svgIcon('moon', 15) : svgIcon('sun', 15);
  if (labelEl) labelEl.textContent = next === 'light' ? t('theme_dark') : t('theme_light');

  window.dispatchEvent(new CustomEvent('theme-changed', { detail: { theme: next } }));
}

function toggleTheme() {
  const current = document.documentElement.getAttribute('data-theme') || getSavedTheme();
  applyTheme(current === 'light' ? 'dark' : 'light');
}

// ═══════════════════════════════════════════════════════════
// GLOBAL EVENT WIRING
// ═══════════════════════════════════════════════════════════
function setupGlobalEvents() {
  document.getElementById('modal-overlay')?.addEventListener('click', (e) => {
    if (e.target.id === 'modal-overlay') closeModal();
  });

  document.getElementById('modal-close')?.addEventListener('click', closeModal);

  document.getElementById('btn-lang-toggle')?.addEventListener('click', toggleLang);
  document.getElementById('btn-login-lang-toggle')?.addEventListener('click', toggleLang);
  document.getElementById('btn-theme-toggle')?.addEventListener('click', toggleTheme);

  window.addEventListener('lang-changed', () => {
    const meta = getViewMeta(_activeView);
    const titleEl    = document.getElementById('view-title');
    const subtitleEl = document.getElementById('view-subtitle');
    if (meta) {
      if (titleEl) titleEl.textContent = meta.title;
      if (subtitleEl) subtitleEl.textContent = meta.subtitle;
    }
    const labelEl = document.getElementById('theme-toggle-label');
    const curTheme = document.documentElement.getAttribute('data-theme') || 'dark';
    if (labelEl) labelEl.textContent = curTheme === 'light' ? t('theme_dark') : t('theme_light');
    window.updateClock?.();
    hydrateSystemStatus();
  });
  document.getElementById('btn-hardware-settings')?.addEventListener('click', openHardwareSettingsModal);
  document.getElementById('btn-day-pass')?.addEventListener('click', openDayPassModal);
  document.getElementById('btn-open-kiosk')?.addEventListener('click', () => {
    window.gymAPI?.openKiosk?.();
  });
  document.getElementById('btn-lock-screen')?.addEventListener('click', openPrivacyLock);
  bindPrivacyLockEvents();

  document.addEventListener('keydown', (e) => {
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'l') {
      e.preventDefault();
      openPrivacyLock();
      return;
    }
    if (e.key === 'Escape') { closeModal(); return; }

    const tag = document.activeElement?.tagName;
    const isTyping = tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT';

    if (e.key === 'F2' || (e.key === '/' && !isTyping)) {
      e.preventDefault();
      const scan = document.getElementById('barcode-quick-scan');
      scan?.focus();
      scan?.select();
      return;
    }

    if (e.altKey && ['1', '2', '3', '4'].includes(e.key)) {
      e.preventDefault();
      if (!getAuthUser()) return;
      if (e.key === '1') { openMemberModal(null); return; }
      if (e.key === '2') { openSubModal(); return; }
      const map = { '3': 'attendance', '4': 'ai-coach' };
      document.querySelector(`.nav-item[data-view="${map[e.key]}"]`)?.click();
    }
  });

  document.querySelectorAll('[data-quick-action]').forEach((btn) => {
    btn.addEventListener('click', () => {
      if (btn.dataset.quickAction === 'add-member') openMemberModal(null);
      else if (btn.dataset.quickAction === 'add-sub') openSubModal();
    });
  });

  window.addEventListener('dashboard-refresh-needed', () => {
    if (!document.getElementById('view-dashboard')?.classList.contains('hidden')) {
      refreshDashboard();
    }
  });

  document.querySelectorAll('[data-nav-to]').forEach(btn => {
    btn.addEventListener('click', () => {
      const target = document.querySelector(`.nav-item[data-view="${btn.dataset.navTo}"]`);
      target?.click();
    });
  });

  // Global listener so Renew buttons on Dashboard can open the subscription modal directly
  document.addEventListener('open-add-sub', (e) => {
    openSubModal(e.detail.member_id, e.detail.member_name);
  });
}

// ═══════════════════════════════════════════════════════════
// QUICK RECEPTION LOCK / PRIVACY MODE (Ctrl+L)
// ═══════════════════════════════════════════════════════════
let _lockClockTimer = null;

function openPrivacyLock() {
  const overlay = document.getElementById('privacy-lock-overlay');
  if (!overlay) return;
  const loginOverlay = document.getElementById('login-overlay');
  if (loginOverlay && !loginOverlay.classList.contains('hidden')) return;
  SoundFX.playClick();

  const brandName = window.__gymSettings?.gym_name || 'Smart Gym';
  const brandLogo = window.__gymSettings?.gym_logo || '';
  const nameEl = document.getElementById('lock-gym-name');
  const logoEl = document.getElementById('lock-gym-logo');
  const userEl = document.getElementById('lock-user-name');
  if (nameEl) nameEl.textContent = brandName;
  if (logoEl) {
    if (brandLogo) logoEl.innerHTML = `<img src="${brandLogo}" alt="Logo" />`;
    else logoEl.textContent = brandName.slice(0, 2).toUpperCase();
  }
  if (userEl) userEl.textContent = document.getElementById('user-display-name')?.textContent || '—';

  const pwInp = document.getElementById('lock-password-input');
  const errEl = document.getElementById('lock-error');
  const scanInp = document.getElementById('lock-barcode-input');
  if (pwInp) pwInp.value = '';
  if (errEl) errEl.classList.add('hidden');
  overlay.classList.remove('hidden');

  const tick = () => {
    const lt = document.getElementById('lock-live-time');
    if (lt) lt.textContent = new Date().toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit' });
  };
  tick();
  clearInterval(_lockClockTimer);
  _lockClockTimer = setInterval(tick, 1000);

  setTimeout(() => scanInp?.focus(), 60);
}

function closePrivacyLock() {
  const overlay = document.getElementById('privacy-lock-overlay');
  if (overlay) overlay.classList.add('hidden');
  clearInterval(_lockClockTimer);
  _lockClockTimer = null;
  resetIdleTimer();
}

function bindPrivacyLockEvents() {
  const form = document.getElementById('lock-unlock-form');
  const pwInp = document.getElementById('lock-password-input');
  const errEl = document.getElementById('lock-error');
  const scanInp = document.getElementById('lock-barcode-input');
  const fbEl = document.getElementById('lock-scan-feedback');

  form?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const pw = pwInp?.value || '';
    if (!pw) return;
    errEl?.classList.add('hidden');
    try {
      const res = unwrapIpc(await window.gymAPI.verifyCurrentPassword(pw), { valid: false });
      if (res?.valid) {
        SoundFX.playClick();
        closePrivacyLock();
      } else if (errEl) {
        SoundFX.playError();
        errEl.textContent = t('lock_err_invalid');
        errEl.classList.remove('hidden');
        pwInp?.select();
      }
    } catch {
      if (errEl) {
        errEl.textContent = t('lock_err_invalid');
        errEl.classList.remove('hidden');
      }
    }
  });

  // Hidden / auto-focused Barcode/NFC listener while locked (never exposes financial data or overrides)
  scanInp?.addEventListener('keydown', async (e) => {
    if (e.key !== 'Enter') return;
    e.preventDefault();
    const code = scanInp.value.trim();
    scanInp.value = '';
    if (!code) return;
    try {
      const res = await window.gymAPI.checkIn(code, {});
      if (fbEl) {
        fbEl.classList.remove('hidden', 'ok', 'err');
        if (res?.success) {
          fbEl.classList.add('ok');
          fbEl.textContent = `${res.member?.full_name || code} — ${t('checkin_success_label')}`;
        } else {
          fbEl.classList.add('err');
          fbEl.textContent = t('err_denied_title');
        }
        setTimeout(() => fbEl.classList.add('hidden'), 3500);
      }
    } catch {}
  });
}

// ═══════════════════════════════════════════════════════════
// SMART SESSION EXPIRY & INACTIVITY AUTO-LOCK
// ═══════════════════════════════════════════════════════════
let _sessionExpiresAt = null;
let _sessionCheckTimer = null;
let _idleLockTimer = null;
let _idleEventsBound = false;

function resetIdleTimer() {
  clearTimeout(_idleLockTimer);
  _idleLockTimer = null;
  if (!getAuthUser()) return;
  const lockOverlay = document.getElementById('privacy-lock-overlay');
  if (lockOverlay && !lockOverlay.classList.contains('hidden')) return;

  const idleMin = Math.max(0, parseInt(window.__gymSettings?.idle_lock_minutes ?? '10', 10) || 0);
  if (idleMin > 0) {
    _idleLockTimer = setTimeout(() => {
      if (getAuthUser()) openPrivacyLock();
    }, idleMin * 60 * 1000);
  }
}

function startSessionMonitors(sessionInfo = {}) {
  _sessionExpiresAt = sessionInfo?.expiresAt || null;
  clearInterval(_sessionCheckTimer);
  _sessionCheckTimer = setInterval(async () => {
    if (!getAuthUser() || !_sessionExpiresAt) return;
    if (Date.now() >= _sessionExpiresAt) {
      stopSessionMonitors();
      try { await window.gymAPI.expireSession(); } catch {}
      forceSessionExpiredLogout();
    }
  }, 30000);

  if (!_idleEventsBound) {
    _idleEventsBound = true;
    ['mousemove', 'keydown', 'click', 'scroll'].forEach((ev) => {
      window.addEventListener(ev, resetIdleTimer, { passive: true });
    });
    window.addEventListener('session-settings-updated', resetIdleTimer);
    window.addEventListener('session-ended', stopSessionMonitors);
  }
  resetIdleTimer();
}

function stopSessionMonitors() {
  _sessionExpiresAt = null;
  clearInterval(_sessionCheckTimer);
  clearTimeout(_idleLockTimer);
  _sessionCheckTimer = null;
  _idleLockTimer = null;
}

// ═══════════════════════════════════════════════════════════
// BOOT
// ═══════════════════════════════════════════════════════════
document.addEventListener('DOMContentLoaded', async () => {
  applyStaticTranslations();
  applyTheme(getSavedTheme());
  applySavedVisualPrefs();
  setupNavigation();
  setupGlobalEvents();
  bindTopbarBarcode();
  bindBackupButton();
  await hydrateSystemStatus();
  await hydratePublicBranding();
  await refreshApiKeyBadge();
  await refreshHardwareBadge();

  initAuth(async (_user, sessionInfo = {}) => {
    await hydrateSettingsFromServer();
    await initDashboard();
    startSessionMonitors(sessionInfo);
    if (sessionInfo?.isRestored && sessionInfo?.reopenBehavior === 'password_only') {
      openPrivacyLock();
    } else {
      setTimeout(() => document.getElementById('barcode-quick-scan')?.focus(), 120);
    }
  });
});
