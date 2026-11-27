// renderer/js/auth.js
// Role-Based Authentication (Admin & Coach), Login Screen & Team Management

import { openModal, closeModal, showToast, confirmDialog, unwrapIpc } from './app.js';
import { t } from './i18n.js';
import { svgIcon } from './icons.js';

let _currentUser = null;
let _authBound = false;
let _teamBound = false;

export function getAuthUser() {
  return _currentUser;
}

export function isAdmin() {
  return _currentUser?.role === 'admin';
}

function applyRolePermissions(user) {
  const admin = user?.role === 'admin';
  document.body.dataset.role = user?.role || 'guest';

  document.querySelectorAll('[data-admin-only]').forEach((el) => {
    el.classList.toggle('hidden', !admin);
  });

  const nameEl = document.getElementById('user-display-name');
  const roleEl = document.getElementById('user-role-badge');
  if (nameEl) nameEl.textContent = user?.full_name || '';
  if (roleEl) {
    roleEl.textContent = admin ? t('role_admin') : t('role_coach');
    roleEl.className = `badge role-badge ${admin ? 'badge-active' : 'badge-frozen'}`;
  }
}

export function showLoginOverlay() {
  const overlay = document.getElementById('login-overlay');
  const pwInput = document.getElementById('login-password');
  const errEl   = document.getElementById('login-error');
  if (pwInput) pwInput.value = '';
  errEl?.classList.add('hidden');
  overlay?.classList.remove('hidden');
  requestAnimationFrame(() => overlay?.classList.add('visible'));
  setTimeout(() => document.getElementById('login-username')?.focus(), 80);
}

function hideLoginOverlay() {
  const overlay = document.getElementById('login-overlay');
  overlay?.classList.remove('visible');
  setTimeout(() => overlay?.classList.add('hidden'), 260);
}

export function forceSessionExpiredLogout() {
  _currentUser = null;
  applyRolePermissions(null);
  document.getElementById('privacy-lock-overlay')?.classList.add('hidden');
  document.querySelector('.nav-item[data-view="dashboard"]')?.click();
  showLoginOverlay();
  showToast('warning', t('session_expired_title'), t('session_expired_msg'));
}

export async function initAuth(onAuthenticated) {
  if (_authBound) return;
  _authBound = true;

  const form     = document.getElementById('login-form');
  const userInp  = document.getElementById('login-username');
  const pwInp    = document.getElementById('login-password');
  const eyeBtn   = document.getElementById('btn-toggle-pw');
  const errEl    = document.getElementById('login-error');
  const submitBtn = document.getElementById('btn-login-submit');

  eyeBtn?.addEventListener('click', () => {
    if (!pwInp) return;
    const isPw = pwInp.type === 'password';
    pwInp.type = isPw ? 'text' : 'password';
    eyeBtn.innerHTML = svgIcon(isPw ? 'eye-off' : 'eye', 15);
  });

  form?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const username = userInp?.value.trim() || '';
    const password = pwInp?.value || '';
    errEl?.classList.add('hidden');

    if (!username || !password) {
      if (errEl) {
        errEl.textContent = t('login_err_empty');
        errEl.classList.remove('hidden');
      }
      return;
    }

    if (submitBtn) submitBtn.disabled = true;
    try {
      const res = await window.gymAPI.login({ username, password });
      if (!res?.success) {
        if (errEl) {
          errEl.textContent = res?.error === 'ACCOUNT_DISABLED'
            ? t('login_err_disabled')
            : t('login_err_invalid');
          errEl.classList.remove('hidden');
        }
        return;
      }

      _currentUser = res.user;
      applyRolePermissions(_currentUser);
      hideLoginOverlay();
      if (typeof onAuthenticated === 'function') {
        await onAuthenticated(_currentUser, res.session || {});
      }
    } catch {
      if (errEl) {
        errEl.textContent = t('login_err_generic');
        errEl.classList.remove('hidden');
      }
    } finally {
      if (submitBtn) submitBtn.disabled = false;
    }
  });

  document.getElementById('btn-logout')?.addEventListener('click', async () => {
    try {
      await window.gymAPI.logout();
    } catch {}
    _currentUser = null;
    applyRolePermissions(null);
    document.getElementById('privacy-lock-overlay')?.classList.add('hidden');
    window.dispatchEvent(new CustomEvent('session-ended'));
    // Switch back to dashboard view cleanly before showing login
    document.querySelector('.nav-item[data-view="dashboard"]')?.click();
    showLoginOverlay();
  });

  window.addEventListener('lang-changed', () => {
    if (_currentUser) applyRolePermissions(_currentUser);
    if (!document.getElementById('view-team')?.classList.contains('hidden') && isAdmin()) {
      loadUsers();
    }
  });

  try {
    const restored = await window.gymAPI.restoreSession?.();
    if (restored?.restored && restored?.user) {
      _currentUser = restored.user;
      applyRolePermissions(_currentUser);
      hideLoginOverlay();
      if (typeof onAuthenticated === 'function') {
        await onAuthenticated(_currentUser, {
          expiresAt: restored.expiresAt,
          idleLockMinutes: restored.idleLockMinutes,
          reopenBehavior: restored.reopenBehavior,
          isRestored: true,
        });
      }
      return;
    }
  } catch {}

  showLoginOverlay();
}

// ═══════════════════════════════════════════════════════════
// TEAM & COACHES MANAGEMENT (ADMIN ONLY)
// ═══════════════════════════════════════════════════════════
export async function initTeamView() {
  if (!isAdmin()) return;
  if (!_teamBound) {
    bindTeamEvents();
    _teamBound = true;
  }
  await loadUsers();
}

async function loadUsers() {
  try {
    const users = unwrapIpc(await window.gymAPI.getAllUsers(), []);
    renderUsers(users);
  } catch {
    showToast('error', t('toast_error'), t('toast_error'));
  }
}

function renderUsers(users) {
  const tbody = document.getElementById('team-tbody');
  if (!tbody) return;

  tbody.innerHTML = users.map((u) => {
    const isRowAdmin = u.role === 'admin';
    const activeBadge = u.is_active === 1
      ? `<span class="badge badge-active">${t('status_active_acc')}</span>`
      : `<span class="badge badge-expired">${t('status_disabled_acc')}</span>`;
    const roleBadge = isRowAdmin
      ? `<span class="badge badge-active">${t('role_admin_full')}</span>`
      : `<span class="badge badge-frozen">${t('role_coach')}</span>`;

    return `
      <tr>
        <td><strong>${escHtml(u.full_name)}</strong></td>
        <td class="mono">${escHtml(u.username)}</td>
        <td>${roleBadge}</td>
        <td>${activeBadge}</td>
        <td>
          <div class="row-actions">
            ${isRowAdmin ? `<span class="text-muted" style="font-size:0.78rem">${t('team_primary_acc')}</span>` : `
              <button type="button" class="glass-btn glass-btn-xs btn-toggle-coach" data-id="${u.id}">
                ${u.is_active === 1 ? t('btn_disable') : t('btn_enable')}
              </button>
              <button type="button" class="glass-btn glass-btn-xs btn-reset-coach-pw" data-id="${u.id}" data-name="${escAttr(u.full_name)}">
                ${t('btn_password')}
              </button>
              <button type="button" class="glass-btn glass-btn-xs btn-danger btn-del-coach" data-id="${u.id}" data-name="${escAttr(u.full_name)}">
                ${t('btn_delete')}
              </button>
            `}
          </div>
        </td>
      </tr>
    `;
  }).join('');
}

function bindTeamEvents() {
  document.getElementById('btn-open-add-coach')?.addEventListener('click', openAddCoachModal);
  document.getElementById('btn-change-admin-pw')?.addEventListener('click', openChangeAdminPasswordModal);

  document.getElementById('team-tbody')?.addEventListener('click', async (e) => {
    const toggleBtn = e.target.closest('.btn-toggle-coach');
    const resetBtn  = e.target.closest('.btn-reset-coach-pw');
    const delBtn    = e.target.closest('.btn-del-coach');

    if (toggleBtn) {
      try {
        const res = await window.gymAPI.toggleCoachActive(Number(toggleBtn.dataset.id));
        if (res?.success) {
          showToast('success', t('toast_updated'), res.is_active ? t('msg_coach_enabled') : t('msg_coach_disabled'));
          await loadUsers();
        }
      } catch {
        showToast('error', t('toast_error'), t('toast_error'));
      }
      return;
    }

    if (resetBtn) {
      openResetCoachPasswordModal(Number(resetBtn.dataset.id), resetBtn.dataset.name);
      return;
    }

    if (delBtn) {
      const ok = await confirmDialog(t('confirm_delete_coach', { name: delBtn.dataset.name }));
      if (!ok) return;
      try {
        const res = await window.gymAPI.deleteCoach(Number(delBtn.dataset.id));
        if (res?.changes > 0) {
          showToast('success', t('toast_deleted'), t('msg_coach_deleted'));
          await loadUsers();
        }
      } catch {
        showToast('error', t('toast_error'), t('toast_error'));
      }
    }
  });
}

function openAddCoachModal() {
  const html = `
    <form id="add-coach-form" class="modal-form" autocomplete="off">
      <div class="form-group">
        <label class="form-label">${t('lbl_coach_name')} <span class="req">*</span></label>
        <input class="glass-field" type="text" name="full_name" placeholder="Karim..." required />
      </div>
      <div class="form-group">
        <label class="form-label">${t('login_username')} <span class="req">*</span></label>
        <input class="glass-field mono" type="text" name="username" placeholder="coach_karim" required />
      </div>
      <div class="form-group">
        <label class="form-label">${t('lbl_pw_min4')} <span class="req">*</span></label>
        <input class="glass-field" type="password" name="password" minlength="4" placeholder="••••••" required />
      </div>
      <div class="modal-footer">
        <button type="button" class="glass-btn" id="btn-cancel-coach">${t('btn_cancel')}</button>
        <button type="submit" class="glass-btn glass-btn-primary">${t('btn_create_coach')}</button>
      </div>
    </form>
  `;
  openModal(t('modal_add_coach'), html);
  document.getElementById('btn-cancel-coach')?.addEventListener('click', closeModal);

  document.getElementById('add-coach-form')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const data = Object.fromEntries(new FormData(e.target).entries());
    try {
      const res = await window.gymAPI.createCoach(data);
      if (res?.error === 'USERNAME_EXISTS') {
        showToast('error', t('toast_warning'), t('msg_username_exists'));
        return;
      }
      if (!res?.success) {
        showToast('error', t('toast_error'), t('toast_error'));
        return;
      }
      closeModal();
      showToast('success', t('toast_added'), t('msg_coach_added', { name: data.full_name }));
      await loadUsers();
    } catch {
      showToast('error', t('toast_error'), t('toast_error'));
    }
  });
}

function openResetCoachPasswordModal(id, name) {
  const html = `
    <form id="reset-coach-pw-form" class="modal-form" autocomplete="off">
      <p class="text-muted" style="margin-bottom:12px;">${t('lbl_reset_pw_for')} <strong>${escHtml(name)}</strong></p>
      <div class="form-group">
        <label class="form-label">${t('lbl_new_pw_min4')}</label>
        <input class="glass-field" type="password" name="newPassword" minlength="4" placeholder="••••••" required />
      </div>
      <div class="modal-footer">
        <button type="button" class="glass-btn" id="btn-cancel-reset-pw">${t('btn_cancel')}</button>
        <button type="submit" class="glass-btn glass-btn-primary">${t('btn_update_pw')}</button>
      </div>
    </form>
  `;
  openModal(t('modal_reset_pw'), html);
  document.getElementById('btn-cancel-reset-pw')?.addEventListener('click', closeModal);

  document.getElementById('reset-coach-pw-form')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const data = Object.fromEntries(new FormData(e.target).entries());
    try {
      const res = await window.gymAPI.resetCoachPassword({ id, newPassword: data.newPassword });
      if (res?.success) {
        closeModal();
        showToast('success', t('toast_updated'), t('msg_pw_updated'));
      } else {
        showToast('error', t('toast_error'), t('toast_error'));
      }
    } catch {
      showToast('error', t('toast_error'), t('toast_error'));
    }
  });
}

function openChangeAdminPasswordModal() {
  const html = `
    <form id="admin-pw-form" class="modal-form" autocomplete="off">
      <div class="form-group">
        <label class="form-label">${t('lbl_cur_pw')}</label>
        <input class="glass-field" type="password" name="currentPassword" required />
      </div>
      <div class="form-group">
        <label class="form-label">${t('lbl_new_pw_min4')}</label>
        <input class="glass-field" type="password" name="newPassword" minlength="4" required />
      </div>
      <div class="modal-footer">
        <button type="button" class="glass-btn" id="btn-cancel-admin-pw">${t('btn_cancel')}</button>
        <button type="submit" class="glass-btn glass-btn-primary">${t('btn_save')}</button>
      </div>
    </form>
  `;
  openModal(t('modal_admin_pw'), html);
  document.getElementById('btn-cancel-admin-pw')?.addEventListener('click', closeModal);

  document.getElementById('admin-pw-form')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const data = Object.fromEntries(new FormData(e.target).entries());
    try {
      const res = await window.gymAPI.changeAdminPassword(data);
      if (res?.success) {
        closeModal();
        showToast('success', t('toast_updated'), t('msg_pw_updated'));
      } else {
        showToast('error', t('toast_error'), t('msg_cur_pw_wrong'));
      }
    } catch {
      showToast('error', t('toast_error'), t('toast_error'));
    }
  });
}

function escHtml(v) {
  return String(v ?? '').replace(/[&<>"']/g, (c) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  }[c]));
}

function escAttr(v) {
  return String(v ?? '').replace(/"/g, '&quot;');
}
