// renderer/js/subscriptions.js
// Subscriptions list, Freeze/Unfreeze, Partial Payments & Debt Settlement
import { openModal, closeModal, showToast, confirmDialog, renderAvatarHtml, unwrapIpc } from './app.js';
import { isAdmin } from './auth.js';
import { t, getLang, getDateLocale, translatePlanName } from './i18n.js';
import { svgIcon } from './icons.js';
import { SoundFX } from './sounds.js';
import { getSavedPageSize, renderPaginationBar } from './pagination.js';

const SUBS_PAGE_SIZE_KEY = 'smartgym-page-size-subs';
let _subsPage = 1;
let _subsPageSize = getSavedPageSize(SUBS_PAGE_SIZE_KEY, 25);
let _subsTotal = 0;
let _subsSortBy = 'created';
let _subsSortDir = 'desc';

function getPlans() {
  return [
    { key: '1month',  label: t('plan_1month'),  days: 30  },
    { key: '3months', label: t('plan_3months'), days: 90  },
    { key: '6months', label: t('plan_6months'), days: 180 },
    { key: '1year',   label: t('plan_1year'),   days: 365 },
    { key: 'VIP',     label: t('plan_vip'),     days: 365 },
    { key: 'custom',  label: t('plan_custom'),  days: null},
  ];
}

let _currentFilter = 'all';
let _boundToolbar  = false;
let _boundRows     = false;

function syncSubsSortDirBtn() {
  const dirBtn = document.getElementById('subs-sort-dir');
  if (!dirBtn) return;
  dirBtn.dataset.dir = _subsSortDir;
  const lbl = dirBtn.querySelector('.sort-dir-label');
  if (lbl) lbl.textContent = _subsSortDir === 'asc' ? t('sort_asc') : t('sort_desc');
}

function bindSortControls() {
  const sortSelect = document.getElementById('subs-sort-by');
  const sortDirBtn = document.getElementById('subs-sort-dir');

  if (sortSelect) {
    sortSelect.addEventListener('change', () => {
      _subsSortBy = sortSelect.value || 'created';
      if (_subsSortBy === 'name') {
        _subsSortDir = 'asc';
        syncSubsSortDirBtn();
      }
      loadSubscriptions(_currentFilter, true);
    });
  }

  if (sortDirBtn) {
    syncSubsSortDirBtn();
    sortDirBtn.addEventListener('click', () => {
      _subsSortDir = _subsSortDir === 'asc' ? 'desc' : 'asc';
      syncSubsSortDirBtn();
      loadSubscriptions(_currentFilter, true);
    });
  }
}

// ─── Entry point ─────────────────────────────────────────────────────────────
export async function initSubscriptions(opts = {}) {
  if (!_boundToolbar) {
    bindFilterTabs();
    bindSortControls();
    bindAddBtn();
    window.addEventListener('lang-changed', () => {
      syncSubsSortDirBtn();
      if (!document.getElementById('view-subscriptions')?.classList.contains('hidden')) {
        loadSubscriptions(_currentFilter);
      }
    });
    _boundToolbar = true;
  }
  if (!_boundRows) {
    bindRowActions();
    _boundRows = true;
  }

  if (opts.member_id) {
    openSubModal(opts.member_id, opts.member_name);
  }

  await loadSubscriptions(_currentFilter);
}

// ─── Load & render ───────────────────────────────────────────────────────────
async function loadSubscriptions(filter = _currentFilter, resetPage = false) {
  if (filter !== _currentFilter || resetPage) _subsPage = 1;
  _currentFilter = filter;
  setLoading(true);
  try {
    const res = unwrapIpc(await window.gymAPI.getSubscriptionsPaginated({
      page: _subsPage,
      pageSize: _subsPageSize,
      search: '',
      statusFilter: _currentFilter,
      sortBy: _subsSortBy,
      sortDir: _subsSortDir,
    }), { rows: [], total: 0, page: 1, pageSize: _subsPageSize });

    const subs = Array.isArray(res?.rows) ? res.rows : [];
    _subsTotal = Number(res?.total || 0);
    _subsPage = Number(res?.page || 1);
    renderSubscriptions(subs);
    renderPaginationBar({
      containerId: 'subs-pagination',
      page: _subsPage,
      pageSize: _subsPageSize,
      total: _subsTotal,
      storageKey: SUBS_PAGE_SIZE_KEY,
      onPageChange: (nextPage) => {
        _subsPage = nextPage;
        loadSubscriptions(_currentFilter, false);
      },
      onPageSizeChange: (nextSize) => {
        _subsPageSize = nextSize;
        _subsPage = 1;
        loadSubscriptions(_currentFilter, true);
      },
    });
  } catch (e) {
    showToast('error', t('toast_error'), t('toast_error'));
  } finally {
    setLoading(false);
  }
}

function renderSubscriptions(subs) {
  const tbody = document.getElementById('subs-tbody');
  const empty = document.getElementById('subs-empty');
  if (!tbody) return;

  tbody.innerHTML = '';
  if (!subs.length) { empty.classList.remove('hidden'); return; }
  empty.classList.add('hidden');

  subs.forEach((s) => {
    const badge    = statusBadge(s.status, s.days_remaining, s.is_frozen);
    const hasDebt  = Number(s.amount_due || 0) > 0;
    const isFrozen = s.is_frozen === 1;
    const tr       = document.createElement('tr');

    tr.innerHTML = `
      <td>
        <div class="member-cell">
          ${renderAvatarHtml(s.full_name, s.photo_path, 'avatar-blue')}
          <div>
            <div class="member-name">${escHtml(s.full_name)}</div>
            <div class="member-id mono">${escHtml(s.member_barcode)}</div>
          </div>
        </div>
      </td>
      <td><span class="plan-chip">${escHtml(translatePlanName(s.plan_name))}</span></td>
      <td class="text-muted">${formatDate(s.start_date)}</td>
      <td class="text-muted">${formatDate(s.end_date)}</td>
      <td>
        ${badge}
        ${s.total_frozen_days > 0 ? `<div class="member-id">${t('lbl_freeze_days', { n: s.total_frozen_days })}</div>` : ''}
      </td>
      <td class="mono">
        <div>${Number(s.price).toLocaleString('en-US')} DZD</div>
        ${hasDebt ? `<span class="badge badge-debt">${t('lbl_remaining_debt', { val: Number(s.amount_due).toLocaleString('en-US') })}</span>` : ''}
      </td>
      <td>
        <div class="row-actions">
          ${s.status === 'active' ? (
            isFrozen
              ? `<button class="glass-btn glass-btn-xs glass-btn-primary btn-unfreeze-sub" data-id="${s.id}">${t('btn_unfreeze')}</button>`
              : `<button class="glass-btn glass-btn-xs btn-freeze-sub" data-id="${s.id}">${svgIcon('snowflake', 12)} ${t('btn_freeze')}</button>`
          ) : ''}
          ${hasDebt && isAdmin() ? `<button class="glass-btn glass-btn-xs btn-settle-debt" data-id="${s.id}">${t('btn_settle_debt')}</button>` : ''}
          <button class="glass-btn glass-btn-xs btn-renew-sub"
            data-member-id="${s.member_id}" data-member-name="${escAttr(s.full_name)}" title="${t('btn_renew')}">
            ${t('btn_renew')}
          </button>
          ${isAdmin() ? `
            <button class="glass-btn glass-btn-xs btn-danger btn-delete-sub" data-id="${s.id}" title="حذف">
              <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round"><polyline points="3 6 5 6 21 6"/><path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"/></svg>
            </button>
          ` : ''}
        </div>
      </td>
    `;
    tbody.appendChild(tr);
  });
}

// ─── Toolbar ─────────────────────────────────────────────────────────────────
function bindFilterTabs() {
  document.querySelectorAll('.subs-filter-tab').forEach((tab) => {
    tab.addEventListener('click', () => {
      document.querySelectorAll('.subs-filter-tab').forEach((t) => t.classList.remove('active'));
      tab.classList.add('active');
      loadSubscriptions(tab.dataset.filter);
    });
  });
}

function bindAddBtn() {
  document.getElementById('btn-open-add-sub')?.addEventListener('click', () => openSubModal());
}

// ─── Row actions ─────────────────────────────────────────────────────────────
function bindRowActions() {
  const tbody = document.getElementById('subs-tbody');
  if (!tbody) return;

  tbody.addEventListener('click', async (e) => {
    const renewBtn    = e.target.closest('.btn-renew-sub');
    const deleteBtn   = e.target.closest('.btn-delete-sub');
    const freezeBtn   = e.target.closest('.btn-freeze-sub');
    const unfreezeBtn = e.target.closest('.btn-unfreeze-sub');
    const settleBtn   = e.target.closest('.btn-settle-debt');

    if (freezeBtn) {
      try {
        const res = await window.gymAPI.freezeSubscription(Number(freezeBtn.dataset.id));
        if (res?.changes > 0) {
          showToast('success', t('toast_success'), t('msg_sub_frozen'));
          await loadSubscriptions(_currentFilter);
        window.dispatchEvent(new CustomEvent('dashboard-refresh-needed'));
        }
      } catch {
        showToast('error', t('toast_error'), t('toast_error'));
      }
      return;
    }

    if (unfreezeBtn) {
      try {
        const res = await window.gymAPI.unfreezeSubscription(Number(unfreezeBtn.dataset.id));
        if (res?.changes > 0) {
          showToast('success', t('toast_success'), t('msg_sub_unfrozen', { days: res.frozen_days, date: formatDate(res.new_end_date) }));
          await loadSubscriptions(_currentFilter);
        window.dispatchEvent(new CustomEvent('dashboard-refresh-needed'));
        }
      } catch (err) {
        showToast('error', t('toast_error'), t('toast_error'));
      }
      return;
    }

    if (settleBtn) {
      if (!isAdmin()) return;
      try {
        const res = await window.gymAPI.settleSubscriptionDebt(Number(settleBtn.dataset.id));
        if (res?.changes > 0) {
          SoundFX.playSuccess();
          showToast('success', t('toast_success'), t('msg_debt_settled'));
          await loadSubscriptions(_currentFilter);
        window.dispatchEvent(new CustomEvent('dashboard-refresh-needed'));
        }
      } catch {
        showToast('error', t('toast_error'), t('toast_error'));
      }
      return;
    }

    if (renewBtn) {
      openSubModal(Number(renewBtn.dataset.memberId), renewBtn.dataset.memberName);
      return;
    }

    if (deleteBtn) {
      const id = Number(deleteBtn.dataset.id);
      const confirmed = await confirmDialog(t('confirm_delete_sub'));
      if (!confirmed) return;
      try {
        const res = await window.gymAPI.deleteSubscription(id);
        if (res?.changes > 0) {
          showToast('success', t('toast_deleted'), t('msg_sub_deleted'));
          await loadSubscriptions(_currentFilter);
        window.dispatchEvent(new CustomEvent('dashboard-refresh-needed'));
        }
      } catch {
        showToast('error', t('toast_error'), t('toast_error'));
      }
    }
  });
}

// ─── Add Subscription Modal ───────────────────────────────────────────────────
export async function openSubModal(preselectedMemberId = null) {
  let members = [];
  try {
    members = unwrapIpc(await window.gymAPI.getMembersSimple(), []);
  } catch {
    showToast('error', t('toast_error'), t('toast_error'));
    return;
  }
  const today   = new Date().toISOString().split('T')[0];

  const memberOptions = members.map((m) =>
    `<option value="${m.id}" ${m.id === preselectedMemberId ? 'selected' : ''}>${escHtml(m.full_name)} — ${escHtml(m.barcode)}</option>`
  ).join('');

  const PLANS = getPlans();
  const planOptions = PLANS.map((p) =>
    `<option value="${p.key}">${p.label}${p.days ? ` (${p.days}${getLang() === 'en' ? 'd' : ' يوم'})` : ''}</option>`
  ).join('');

  const DEFAULT_PACKAGES = [
    { sessions: 12, price: 1500 },
    { sessions: 16, price: 2000 },
    { sessions: 30, price: 2500 },
    { sessions: null, price: 3000 },
  ];
  let sessionPackages = DEFAULT_PACKAGES;
  try {
    const parsed = JSON.parse(window.__gymSettings?.session_packages || 'null');
    if (Array.isArray(parsed) && parsed.length) sessionPackages = parsed;
  } catch {}

  const sessionTrackingOn = window.__gymSettings?.enable_session_tracking === '1';
  const defaultSessions   = Math.max(1, parseInt(sessionPackages[0]?.sessions ?? window.__gymSettings?.default_monthly_sessions ?? '12', 10) || 12);
  const presetsHtml = sessionTrackingOn
    ? `
      <div class="sub-presets-section">
        <label class="form-label">${t('lbl_session_presets')}</label>
        <div class="sub-presets-bar" id="sub-session-presets">
          ${sessionPackages.map((pkg, idx) => {
            const pFmt = Number(pkg.price || 0).toLocaleString('en-US');
            const label = pkg.sessions === null || pkg.sessions === undefined
              ? t('preset_unlimited_item', { p: pFmt })
              : t('preset_sessions_item', { s: pkg.sessions, p: pFmt });
            return `<button type="button" class="sub-preset-pill" data-pkg-idx="${idx}">${label}</button>`;
          }).join('')}
        </div>
      </div>`
    : '';
  const sessionsFieldHtml = sessionTrackingOn
    ? `
        <div class="form-group">
          <label class="form-label">${t('lbl_sessions_limit')}</label>
          <input class="glass-field mono" type="number" name="sessions_total" id="sub-sessions-input"
            min="1" max="365" value="${defaultSessions}" />
        </div>
        <div class="form-group sub-unlimited-wrap">
          <label class="setting-toggle-row sub-unlimited-pill" for="sub-sessions-unlimited">
            <input type="checkbox" id="sub-sessions-unlimited" name="sessions_unlimited" />
            <span>${t('lbl_sessions_unlimited')}</span>
          </label>
        </div>`
    : '';

  const html = `
    <form id="sub-form" class="modal-form" autocomplete="off" novalidate>
      ${presetsHtml}
      <div class="form-grid-2">
        <div class="form-group form-col-2">
          <label class="form-label">${t('lbl_member')} <span class="req">*</span></label>
          <select class="glass-field" name="member_id" id="sub-member-select" required>
            <option value="">${t('ai_select_member_opt')}</option>
            ${memberOptions}
          </select>
        </div>
        <div class="form-group">
          <label class="form-label">${t('lbl_plan')} <span class="req">*</span></label>
          <select class="glass-field" name="plan_key" id="plan-select" required>
            ${planOptions}
          </select>
        </div>
        <div class="form-group">
          <label class="form-label">${t('lbl_custom_days')}</label>
          <input class="glass-field" type="number" name="custom_days" id="custom-days-input"
            min="1" max="1095" value="30" placeholder="${t('ph_custom_days')}" disabled />
        </div>
        <div class="form-group">
          <label class="form-label">${t('lbl_total_price')} <span class="req">*</span></label>
          <input class="glass-field" type="number" name="price" id="sub-price-input" min="0" step="10" value="" placeholder="2500" required />
        </div>
        <div class="form-group">
          <label class="form-label">${t('lbl_amount_paid')}</label>
          <input class="glass-field" type="number" name="amount_paid" id="sub-paid-input" min="0" step="10" value="" placeholder="${t('ph_amount_paid')}" />
        </div>
        <div class="form-group">
          <label class="form-label">${t('lbl_start_date')}</label>
          <input class="glass-field" type="date" name="start_date" value="${today}" />
        </div>
        <div class="form-group">
          <label class="form-label">${t('lbl_plan_display_name')}</label>
          <input class="glass-field" type="text" name="plan_name" id="plan-name-input"
            placeholder="${PLANS[0].label}" value="${PLANS[0].label}" />
        </div>
        ${sessionsFieldHtml}
      </div>
      <div class="modal-footer">
        <button type="button" class="glass-btn" id="btn-cancel-sub">${t('btn_cancel')}</button>
        <button type="submit" class="glass-btn glass-btn-primary">${t('btn_activate_sub')}</button>
      </div>
    </form>
  `;

  openModal(t('modal_add_sub'), html);
  document.getElementById('btn-cancel-sub').addEventListener('click', closeModal);

  const planSel   = document.getElementById('plan-select');
  const custDays  = document.getElementById('custom-days-input');
  const planName  = document.getElementById('plan-name-input');
  const priceInp  = document.getElementById('sub-price-input');
  const paidInp   = document.getElementById('sub-paid-input');
  let paidEdited  = false;

  paidInp?.addEventListener('input', () => { paidEdited = true; });
  priceInp?.addEventListener('input', () => {
    if (!paidEdited && paidInp) paidInp.value = priceInp.value;
  });

  planSel.addEventListener('change', () => {
    const plan = PLANS.find((p) => p.key === planSel.value);
    if (plan) {
      planName.value    = plan.label;
      custDays.disabled = plan.key !== 'custom';
    }
  });

  const sessInp = document.getElementById('sub-sessions-input');
  const unlimChk = document.getElementById('sub-sessions-unlimited');
  const presetsBar = document.getElementById('sub-session-presets');
  const clearPresetActive = () => {
    presetsBar?.querySelectorAll('.sub-preset-pill').forEach((b) => b.classList.remove('active'));
  };

  presetsBar?.addEventListener('click', (e) => {
    const pill = e.target.closest('.sub-preset-pill');
    if (!pill) return;
    const pkg = sessionPackages[Number(pill.dataset.pkgIdx)];
    if (!pkg) return;

    clearPresetActive();
    pill.classList.add('active');

    if (pkg.sessions === null || pkg.sessions === undefined) {
      if (unlimChk) unlimChk.checked = true;
      if (sessInp) sessInp.disabled = true;
    } else {
      if (unlimChk) unlimChk.checked = false;
      if (sessInp) {
        sessInp.disabled = false;
        sessInp.value = String(pkg.sessions);
      }
    }
    if (priceInp) {
      priceInp.value = String(pkg.price ?? 0);
      if (!paidEdited && paidInp) paidInp.value = priceInp.value;
    }
  });

  sessInp?.addEventListener('input', clearPresetActive);
  priceInp?.addEventListener('input', clearPresetActive);

  unlimChk?.addEventListener('change', () => {
    clearPresetActive();
    if (!sessInp) return;
    sessInp.disabled = unlimChk.checked;
  });

  document.getElementById('sub-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const fd   = new FormData(e.target);
    const data = Object.fromEntries(fd.entries());
    if (sessionTrackingOn) {
      data.sessions_unlimited = Boolean(unlimChk?.checked);
      data.sessions_total = data.sessions_unlimited ? null : Math.max(1, parseInt(data.sessions_total, 10) || defaultSessions);
    } else {
      data.sessions_unlimited = true;
      data.sessions_total = null;
    }

    if (!data.member_id) { showToast('error', t('toast_error'), t('msg_choose_member')); return; }
    if (data.price === '' || isNaN(parseFloat(data.price)) || parseFloat(data.price) < 0) {
      showToast('error', t('toast_error'), t('msg_enter_valid_price'));
      return;
    }

    const submitBtn = e.target.querySelector('button[type="submit"]');
    if (submitBtn) submitBtn.disabled = true;
    try {
      const result = await window.gymAPI.addSubscription(data);
      if (result?.id) {
        SoundFX.playSuccess();
        closeModal();
        const memberName = members.find((m) => m.id === Number(data.member_id))?.full_name || '';
        const dueNote = result.amount_due > 0 ? ` (${t('lbl_remaining_debt', { val: Number(result.amount_due).toLocaleString('en-US') })})` : '';
        showToast('success', t('toast_success'), t('msg_sub_activated', { name: memberName, date: formatDate(result.end_date) }) + dueNote);
        await loadSubscriptions(_currentFilter);
        window.dispatchEvent(new CustomEvent('dashboard-refresh-needed'));
      } else {
        showToast('error', t('toast_error'), t('toast_error'));
      }
    } catch {
      showToast('error', t('toast_error'), t('toast_error'));
    } finally {
      if (submitBtn) submitBtn.disabled = false;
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

// ─── Helpers ─────────────────────────────────────────────────────────────────
function statusBadge(status, days, isFrozen) {
  if (isFrozen === 1)                   return `<span class="badge badge-frozen">${svgIcon('snowflake', 12)} ${t('status_frozen')}</span>`;
  if (status === 'active' && days > 3)  return `<span class="badge badge-active">${t('status_active_days', { days })}</span>`;
  if (status === 'active' && days <= 3) return `<span class="badge badge-warning">${t('status_expiring_days', { days })}</span>`;
  if (status === 'expired')             return `<span class="badge badge-expired">${t('status_expired')}</span>`;
  return `<span class="badge badge-none">—</span>`;
}

function formatDate(d) {
  if (!d) return '—';
  return new Date(d).toLocaleDateString(getDateLocale(), { year: 'numeric', month: 'short', day: 'numeric' });
}

function setLoading(on) {
  document.getElementById('subs-loading')?.classList.toggle('hidden', !on);
  document.getElementById('subs-table')  ?.classList.toggle('hidden', on);
}
