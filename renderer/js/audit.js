// renderer/js/audit.js
// Admin-Only Audit & Activity Log View

import { showToast, confirmDialog, unwrapIpc, escapeHtml as escHtml, escAttr } from './app.js';
import { isAdmin } from './auth.js';
import { t, getDateLocale } from './i18n.js';

let _bound = false;
let _searchTimer = null;

const ACTION_BADGE_MAP = {
  SUBSCRIPTION:     { cls: 'badge-active',  key: 'audit_type_subscription' },
  DEBT_SETTLED:     { cls: 'badge-active',  key: 'audit_type_debt_settled' },
  FREEZE_RESUME:    { cls: 'badge-warning', key: 'audit_type_freeze_resume' },
  CHECKIN_OVERRIDE: { cls: 'badge-warning', key: 'audit_type_checkin_override' },
  DAY_PASS:         { cls: 'badge-info',    key: 'audit_type_day_pass' },
  POS_SALE:         { cls: 'badge-info',    key: 'audit_type_pos_sale' },
  MEMBER_DELETE:    { cls: 'badge-expired', key: 'audit_type_member_delete' },
  SETTINGS:         { cls: 'badge-frozen',  key: 'audit_type_settings' },
  AUTH:             { cls: 'badge-none',    key: 'audit_type_auth' },
  SESSION_START:    { cls: 'badge-none',    key: 'audit_type_session_start' },
  SESSION_EXPIRED:  { cls: 'badge-none',    key: 'audit_type_session_expired' },
  SUBSCRIPTION_DELETE: { cls: 'badge-expired', key: 'audit_type_subscription_delete' },
  DAY_PASS_VOID:    { cls: 'badge-expired', key: 'audit_type_day_pass_void' },
  POS_PRODUCT_ADD:  { cls: 'badge-info',    key: 'audit_type_pos_product_add' },
  POS_PRODUCT_UPDATE:  { cls: 'badge-info', key: 'audit_type_pos_product_update' },
  POS_PRODUCT_ARCHIVE: { cls: 'badge-expired', key: 'audit_type_pos_product_archive' },
  NFC_CARD_WRITTEN: { cls: 'badge-info',    key: 'audit_type_nfc_card_written' },
  DOOR_TEST_UNLOCK: { cls: 'badge-warning', key: 'audit_type_door_test_unlock' },
  AUTO_BACKUP_COMPLETED: { cls: 'badge-frozen', key: 'audit_type_auto_backup' },
  EXPORT:           { cls: 'badge-frozen',  key: 'audit_type_export' },
};

export async function initAuditView() {
  if (!isAdmin()) return;
  if (!_bound) {
    bindAuditEvents();
    _bound = true;
  }
  await loadAuditLogs();
}

function getFilters() {
  return {
    userName:   document.getElementById('audit-filter-user')?.value || '',
    actionType: document.getElementById('audit-filter-type')?.value || '',
    date:       document.getElementById('audit-filter-date')?.value || '',
    query:      document.getElementById('audit-filter-query')?.value.trim() || '',
  };
}

async function loadAuditLogs() {
  if (!isAdmin()) return;
  try {
    const data = unwrapIpc(await window.gymAPI.getAuditLogs(getFilters()), { logs: [], users: [] });
    populateUsersDropdown(data.users || []);
    renderAuditLogs(data.logs || []);
  } catch {
    showToast('error', t('toast_error'), t('toast_error'));
  }
}

function populateUsersDropdown(users) {
  const sel = document.getElementById('audit-filter-user');
  if (!sel) return;
  const current = sel.value;
  sel.innerHTML = `<option value="">${t('audit_all_users')}</option>` + users.map((u) =>
    `<option value="${escAttr(u)}">${escHtml(u)}</option>`
  ).join('');
  if (current && users.includes(current)) sel.value = current;
}

function renderAuditLogs(logs) {
  const tbody = document.getElementById('audit-tbody');
  const empty = document.getElementById('audit-empty');
  if (!tbody) return;

  if (!logs.length) {
    tbody.innerHTML = '';
    empty?.classList.remove('hidden');
    return;
  }
  empty?.classList.add('hidden');

  const locale = getDateLocale();
  tbody.innerHTML = logs.map((row) => {
    const meta = ACTION_BADGE_MAP[row.action_type] || { cls: 'badge-none', key: '' };
    const actionLabel = meta.key ? t(meta.key) : row.action_type;
    const roleLabel = row.user_role === 'admin' ? t('role_admin') : row.user_role === 'coach' ? t('role_coach') : t('role_system');
    const dt = row.created_at
      ? new Date(row.created_at).toLocaleString(locale, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })
      : '—';

    return `
      <tr>
        <td class="mono num-ltr text-muted" style="white-space:nowrap">${escHtml(dt)}</td>
        <td><strong>${escHtml(row.user_name)}</strong></td>
        <td><span class="badge ${row.user_role === 'admin' ? 'badge-active' : 'badge-frozen'}">${escHtml(roleLabel)}</span></td>
        <td><span class="badge ${meta.cls}">${escHtml(actionLabel)}</span></td>
        <td>${escHtml(row.details)}</td>
      </tr>
    `;
  }).join('');
}

function bindAuditEvents() {
  ['audit-filter-user', 'audit-filter-type', 'audit-filter-date'].forEach((id) => {
    document.getElementById(id)?.addEventListener('change', loadAuditLogs);
  });

  document.getElementById('audit-filter-query')?.addEventListener('input', () => {
    clearTimeout(_searchTimer);
    _searchTimer = setTimeout(loadAuditLogs, 180);
  });

  document.getElementById('btn-audit-export')?.addEventListener('click', async () => {
    try {
      const res = await window.gymAPI.exportAuditCsv(getFilters());
      if (res?.canceled) return;
      if (res?.success) showToast('success', t('toast_success'), t('msg_audit_exported'));
      else showToast('error', t('toast_error'), t('toast_error'));
    } catch {
      showToast('error', t('toast_error'), t('toast_error'));
    }
  });

  document.getElementById('btn-audit-clear')?.addEventListener('click', async () => {
    const ok = await confirmDialog(t('confirm_clear_audit'));
    if (!ok) return;
    try {
      const res = await window.gymAPI.clearOldAuditLogs();
      if (res?.success) {
        showToast('success', t('toast_deleted'), t('msg_audit_cleared', { n: res.changes || 0 }));
        await loadAuditLogs();
      }
    } catch {
      showToast('error', t('toast_error'), t('toast_error'));
    }
  });

  window.addEventListener('lang-changed', () => {
    if (!document.getElementById('view-audit')?.classList.contains('hidden')) {
      loadAuditLogs();
    }
  });
}
