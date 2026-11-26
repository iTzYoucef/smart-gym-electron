// renderer/js/app.js
// Orchestrator: navigation, modal system, toast system, module initialization

import { initDashboard, refreshDashboard } from './dashboard.js';
import { initMembers }    from './members.js';
import { initSubscriptions, openSubModal } from './subscriptions.js';
import { initAttendance, destroyAttendance, bindTopbarBarcode, openHardwareSettingsModal, refreshHardwareBadge, openDayPassModal } from './attendance.js';
import { initAiCoach, refreshApiKeyBadge } from './aiCoach.js';
import { initPos } from './pos.js';
import { initAuth, initTeamView } from './auth.js';

// ═══════════════════════════════════════════════════════════
// VIEW METADATA
// ═══════════════════════════════════════════════════════════
const VIEW_META = {
  dashboard: {
    title:    'لوحة التحكم',
    subtitle: 'نظرة عامة على حالة النادي والأنشطة اليومية',
  },
  members: {
    title:    'الأعضاء',
    subtitle: 'إدارة ملفات الأعضاء والقياسات والأهداف',
  },
  subscriptions: {
    title:    'الاشتراكات',
    subtitle: 'إدارة الخطط والباقات وحالة الاشتراكات',
  },
  attendance: {
    title:    'الحضور والباركود',
    subtitle: 'تسجيل الحضور اليومي والتحقق السريع بالباركود',
  },
  pos: {
    title:    'نقطة البيع (POS)',
    subtitle: 'بيع المشروبات والمكملات وإدارة المخزون اليومي',
  },
  'ai-coach': {
    title:    'المدرب الذكي',
    subtitle: 'توليد برامج التمرين والتغذية بالذكاء الاصطناعي',
  },
  team: {
    title:    'إدارة المدربين',
    subtitle: 'إنشاء وإدارة حسابات الكوتش وصلاحيات الدخول',
  },
};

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
      const meta  = VIEW_META[targetView];

      navItems.forEach(item => item.classList.remove('active'));
      btn.classList.add('active');

      views.forEach(section => {
        section.classList.toggle('hidden', section.id !== `view-${targetView}`);
      });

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
  }
}

// ═══════════════════════════════════════════════════════════
// SYSTEM STATUS & BACKUP
// ═══════════════════════════════════════════════════════════
async function hydrateSystemStatus() {
  const dotEl        = document.getElementById('db-status-dot');
  const statusTextEl = document.getElementById('db-status-text');
  const versionMeta  = document.getElementById('app-version-meta');

  if (!window.gymAPI) {
    if (statusTextEl) statusTextEl.textContent = 'خطأ: واجهة النظام غير متاحة';
    return;
  }

  try {
    const appInfo = await window.gymAPI.getAppInfo();
    dotEl?.classList.add('connected');
    if (statusTextEl) statusTextEl.textContent = 'قاعدة البيانات متصلة';
    if (versionMeta)  versionMeta.textContent  = `Electron v${appInfo.electron} · Node v${appInfo.node}`;
  } catch (err) {
    if (statusTextEl) statusTextEl.textContent = 'تعذّر الاتصال بقاعدة البيانات';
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
        showToast('success', 'تم النسخ الاحتياطي', 'تم حفظ نسخة قاعدة البيانات بنجاح');
      } else {
        showToast('error', 'خطأ', 'تعذّر حفظ النسخة الاحتياطية');
      }
    } catch (err) {
      showToast('error', 'خطأ', 'حدث خطأ أثناء إنشاء النسخة الاحتياطية');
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
  }, 300);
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
  const safeName = String(fullName || '').replace(/[&<>"']/g, (c) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  }[c]));
  const initials = String(fullName || '؟').trim().split(/\s+/).slice(0, 2).map((w) => w[0]).join('') || '؟';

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
export function showToast(type, title, message, duration = 4000) {
  const container = document.getElementById('toast-container');
  if (!container) return;

  const toast = document.createElement('div');
  toast.className = `toast toast-${type}`;
  const icon = type === 'success'
    ? `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round"><polyline points="20 6 9 17 4 12"/></svg>`
    : `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round"><circle cx="12" cy="12" r="10"/><line x1="12" y1="8" x2="12" y2="12"/><line x1="12" y1="16" x2="12.01" y2="16"/></svg>`;

  toast.innerHTML = `
    <div class="toast-icon">${icon}</div>
    <div class="toast-body">
      <div class="toast-title">${escapeHtml(title)}</div>
      <div class="toast-msg">${escapeHtml(message)}</div>
    </div>
    <button class="toast-close" aria-label="إغلاق">×</button>
  `;

  container.appendChild(toast);
  requestAnimationFrame(() => toast.classList.add('show'));

  const dismiss = () => {
    toast.classList.remove('show');
    setTimeout(() => toast.remove(), 400);
  };
  toast.querySelector('.toast-close').addEventListener('click', dismiss);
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
          <button class="glass-btn" id="confirm-cancel">إلغاء</button>
          <button class="glass-btn glass-btn-danger" id="confirm-ok">تأكيد الحذف</button>
        </div>
      </div>
    `;
    openModal('تأكيد الإجراء', html);
    document.getElementById('confirm-cancel').addEventListener('click', () => { closeModal(); resolve(false); });
    document.getElementById('confirm-ok')    .addEventListener('click', () => { closeModal(); resolve(true);  });
  });
}

// ═══════════════════════════════════════════════════════════
// THEME SYSTEM (iOS 26 Dark / Light Liquid Glass)
// ═══════════════════════════════════════════════════════════
function getSavedTheme() {
  try {
    const t = localStorage.getItem('smartgym-theme');
    return t === 'light' ? 'light' : 'dark';
  } catch {
    return 'dark';
  }
}

function applyTheme(theme) {
  const next = theme === 'light' ? 'light' : 'dark';
  document.documentElement.setAttribute('data-theme', next);
  try { localStorage.setItem('smartgym-theme', next); } catch {}

  const iconEl  = document.getElementById('theme-toggle-icon');
  const labelEl = document.getElementById('theme-toggle-label');
  if (iconEl)  iconEl.textContent  = next === 'light' ? '🌙' : '☀️';
  if (labelEl) labelEl.textContent = next === 'light' ? 'داكن' : 'فاتح';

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

  document.getElementById('btn-theme-toggle')?.addEventListener('click', toggleTheme);
  document.getElementById('btn-hardware-settings')?.addEventListener('click', openHardwareSettingsModal);
  document.getElementById('btn-day-pass')?.addEventListener('click', openDayPassModal);

  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') closeModal();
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
// BOOT
// ═══════════════════════════════════════════════════════════
document.addEventListener('DOMContentLoaded', async () => {
  applyTheme(getSavedTheme());
  setupNavigation();
  setupGlobalEvents();
  bindTopbarBarcode();
  bindBackupButton();
  await hydrateSystemStatus();
  await refreshApiKeyBadge();
  await refreshHardwareBadge();
  initAuth(async () => {
    await initDashboard();
  });
});
