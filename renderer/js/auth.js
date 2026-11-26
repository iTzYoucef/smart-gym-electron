// renderer/js/auth.js
// Role-Based Authentication (Admin & Coach), Login Screen & Team Management

import { openModal, closeModal, showToast, confirmDialog, unwrapIpc } from './app.js';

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
    roleEl.textContent = admin ? 'مدير' : 'كوتش';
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

export function initAuth(onAuthenticated) {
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
    eyeBtn.textContent = isPw ? '🙈' : '👁️';
  });

  form?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const username = userInp?.value.trim() || '';
    const password = pwInp?.value || '';
    errEl?.classList.add('hidden');

    if (!username || !password) {
      if (errEl) {
        errEl.textContent = 'يرجى إدخال اسم المستخدم وكلمة المرور';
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
            ? 'تم تعطيل هذا الحساب. يرجى مراجعة المدير العام.'
            : 'اسم المستخدم أو كلمة المرور غير صحيحة';
          errEl.classList.remove('hidden');
        }
        return;
      }

      _currentUser = res.user;
      applyRolePermissions(_currentUser);
      hideLoginOverlay();
      if (typeof onAuthenticated === 'function') {
        await onAuthenticated(_currentUser);
      }
    } catch {
      if (errEl) {
        errEl.textContent = 'حدث خطأ أثناء تسجيل الدخول';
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
    // Switch back to dashboard view cleanly before showing login
    document.querySelector('.nav-item[data-view="dashboard"]')?.click();
    showLoginOverlay();
  });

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
    showToast('error', 'خطأ', 'تعذّر تحميل قائمة الحسابات');
  }
}

function renderUsers(users) {
  const tbody = document.getElementById('team-tbody');
  if (!tbody) return;

  tbody.innerHTML = users.map((u) => {
    const isRowAdmin = u.role === 'admin';
    const activeBadge = u.is_active === 1
      ? `<span class="badge badge-active">نشط</span>`
      : `<span class="badge badge-expired">معطّل</span>`;
    const roleBadge = isRowAdmin
      ? `<span class="badge badge-active">مدير عام</span>`
      : `<span class="badge badge-frozen">كوتش</span>`;

    return `
      <tr>
        <td><strong>${escHtml(u.full_name)}</strong></td>
        <td class="mono">${escHtml(u.username)}</td>
        <td>${roleBadge}</td>
        <td>${activeBadge}</td>
        <td>
          <div class="row-actions">
            ${isRowAdmin ? `<span class="text-muted" style="font-size:0.78rem">الحساب الرئيسي</span>` : `
              <button type="button" class="glass-btn glass-btn-xs btn-toggle-coach" data-id="${u.id}">
                ${u.is_active === 1 ? 'تعطيل' : 'تفعيل'}
              </button>
              <button type="button" class="glass-btn glass-btn-xs btn-reset-coach-pw" data-id="${u.id}" data-name="${escAttr(u.full_name)}">
                كلمة المرور
              </button>
              <button type="button" class="glass-btn glass-btn-xs btn-danger btn-del-coach" data-id="${u.id}" data-name="${escAttr(u.full_name)}">
                حذف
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
          showToast('success', 'تم التحديث', res.is_active ? 'تم تفعيل حساب الكوتش' : 'تم تعطيل حساب الكوتش');
          await loadUsers();
        }
      } catch {
        showToast('error', 'خطأ', 'تعذّر تحديث حالة الحساب');
      }
      return;
    }

    if (resetBtn) {
      openResetCoachPasswordModal(Number(resetBtn.dataset.id), resetBtn.dataset.name);
      return;
    }

    if (delBtn) {
      const ok = await confirmDialog(`هل تريد حذف حساب الكوتش "${delBtn.dataset.name}"؟`);
      if (!ok) return;
      try {
        const res = await window.gymAPI.deleteCoach(Number(delBtn.dataset.id));
        if (res?.changes > 0) {
          showToast('success', 'تم الحذف', 'تم حذف حساب الكوتش');
          await loadUsers();
        }
      } catch {
        showToast('error', 'خطأ', 'تعذّر حذف الحساب');
      }
    }
  });
}

function openAddCoachModal() {
  const html = `
    <form id="add-coach-form" class="modal-form" autocomplete="off">
      <div class="form-group">
        <label class="form-label">الاسم الكامل للكوتش <span class="req">*</span></label>
        <input class="glass-field" type="text" name="full_name" placeholder="مثال: كريم بن علي" required />
      </div>
      <div class="form-group">
        <label class="form-label">اسم المستخدم <span class="req">*</span></label>
        <input class="glass-field mono" type="text" name="username" placeholder="coach_karim" required />
      </div>
      <div class="form-group">
        <label class="form-label">كلمة المرور (4 أحرف على الأقل) <span class="req">*</span></label>
        <input class="glass-field" type="password" name="password" minlength="4" placeholder="••••••" required />
      </div>
      <div class="modal-footer">
        <button type="button" class="glass-btn" id="btn-cancel-coach">إلغاء</button>
        <button type="submit" class="glass-btn glass-btn-primary">إنشاء حساب كوتش</button>
      </div>
    </form>
  `;
  openModal('إضافة حساب كوتش جديد', html);
  document.getElementById('btn-cancel-coach')?.addEventListener('click', closeModal);

  document.getElementById('add-coach-form')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const data = Object.fromEntries(new FormData(e.target).entries());
    try {
      const res = await window.gymAPI.createCoach(data);
      if (res?.error === 'USERNAME_EXISTS') {
        showToast('error', 'تنبيه', 'اسم المستخدم مستخدم بالفعل');
        return;
      }
      if (!res?.success) {
        showToast('error', 'خطأ', 'تأكد من صحة البيانات (كلمة المرور 4 أحرف على الأقل)');
        return;
      }
      closeModal();
      showToast('success', 'تمت الإضافة', `تم إنشاء حساب الكوتش ${data.full_name}`);
      await loadUsers();
    } catch {
      showToast('error', 'خطأ', 'تعذّر إنشاء الحساب');
    }
  });
}

function openResetCoachPasswordModal(id, name) {
  const html = `
    <form id="reset-coach-pw-form" class="modal-form" autocomplete="off">
      <p class="text-muted" style="margin-bottom:12px;">إعادة تعيين كلمة مرور: <strong>${escHtml(name)}</strong></p>
      <div class="form-group">
        <label class="form-label">كلمة المرور الجديدة (4 أحرف على الأقل)</label>
        <input class="glass-field" type="password" name="newPassword" minlength="4" placeholder="••••••" required />
      </div>
      <div class="modal-footer">
        <button type="button" class="glass-btn" id="btn-cancel-reset-pw">إلغاء</button>
        <button type="submit" class="glass-btn glass-btn-primary">تحديث كلمة المرور</button>
      </div>
    </form>
  `;
  openModal('إعادة تعيين كلمة المرور', html);
  document.getElementById('btn-cancel-reset-pw')?.addEventListener('click', closeModal);

  document.getElementById('reset-coach-pw-form')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const data = Object.fromEntries(new FormData(e.target).entries());
    try {
      const res = await window.gymAPI.resetCoachPassword({ id, newPassword: data.newPassword });
      if (res?.success) {
        closeModal();
        showToast('success', 'تم التحديث', 'تم تغيير كلمة مرور الكوتش بنجاح');
      } else {
        showToast('error', 'خطأ', 'تعذّر تغيير كلمة المرور');
      }
    } catch {
      showToast('error', 'خطأ', 'تعذّر تغيير كلمة المرور');
    }
  });
}

function openChangeAdminPasswordModal() {
  const html = `
    <form id="admin-pw-form" class="modal-form" autocomplete="off">
      <div class="form-group">
        <label class="form-label">كلمة المرور الحالية</label>
        <input class="glass-field" type="password" name="currentPassword" required />
      </div>
      <div class="form-group">
        <label class="form-label">كلمة المرور الجديدة (4 أحرف على الأقل)</label>
        <input class="glass-field" type="password" name="newPassword" minlength="4" required />
      </div>
      <div class="modal-footer">
        <button type="button" class="glass-btn" id="btn-cancel-admin-pw">إلغاء</button>
        <button type="submit" class="glass-btn glass-btn-primary">حفظ كلمة المرور</button>
      </div>
    </form>
  `;
  openModal('تغيير كلمة مرور المدير العام', html);
  document.getElementById('btn-cancel-admin-pw')?.addEventListener('click', closeModal);

  document.getElementById('admin-pw-form')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const data = Object.fromEntries(new FormData(e.target).entries());
    try {
      const res = await window.gymAPI.changeAdminPassword(data);
      if (res?.success) {
        closeModal();
        showToast('success', 'تم التحديث', 'تم تغيير كلمة مرور المدير بنجاح');
      } else {
        showToast('error', 'خطأ', 'كلمة المرور الحالية غير صحيحة');
      }
    } catch {
      showToast('error', 'خطأ', 'تعذّر تحديث كلمة المرور');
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
