// renderer/js/subscriptions.js
// Subscriptions list, Freeze/Unfreeze, Partial Payments & Debt Settlement
import { openModal, closeModal, showToast, confirmDialog, renderAvatarHtml, unwrapIpc } from './app.js';
import { isAdmin } from './auth.js';

const PLANS = [
  { key: '1month',   label: 'شهر واحد',   days: 30  },
  { key: '3months',  label: '3 أشهر',      days: 90  },
  { key: '6months',  label: '6 أشهر',      days: 180 },
  { key: '1year',    label: 'سنة كاملة',   days: 365 },
  { key: 'VIP',      label: 'VIP سنة',     days: 365 },
  { key: 'custom',   label: 'مخصص',        days: null},
];

let _currentFilter = 'all';
let _boundToolbar  = false;
let _boundRows     = false;

// ─── Entry point ─────────────────────────────────────────────────────────────
export async function initSubscriptions(opts = {}) {
  if (!_boundToolbar) {
    bindFilterTabs();
    bindAddBtn();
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
async function loadSubscriptions(filter = 'all') {
  _currentFilter = filter;
  setLoading(true);
  try {
    const subs = unwrapIpc(await window.gymAPI.getAllSubscriptions(filter), []);
    renderSubscriptions(subs);
  } catch (e) {
    showToast('error', 'خطأ', 'تعذّر تحميل الاشتراكات');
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
      <td><span class="plan-chip">${escHtml(s.plan_name)}</span></td>
      <td class="text-muted">${formatDate(s.start_date)}</td>
      <td class="text-muted">${formatDate(s.end_date)}</td>
      <td>
        ${badge}
        ${s.total_frozen_days > 0 ? `<div class="member-id">تجميد: ${s.total_frozen_days} يوم</div>` : ''}
      </td>
      <td class="mono">
        <div>${Number(s.price).toLocaleString('en-US')} DZD</div>
        ${hasDebt ? `<span class="badge badge-debt">متبقي: ${Number(s.amount_due).toLocaleString('en-US')} DZD</span>` : ''}
      </td>
      <td>
        <div class="row-actions">
          ${s.status === 'active' ? (
            isFrozen
              ? `<button class="glass-btn glass-btn-xs glass-btn-primary btn-unfreeze-sub" data-id="${s.id}" title="إلغاء التجميد وتمديد الاشتراك">فك التجميد</button>`
              : `<button class="glass-btn glass-btn-xs btn-freeze-sub" data-id="${s.id}" title="تجميد الاشتراك مؤقتاً">تجميد ❄️</button>`
          ) : ''}
          ${hasDebt && isAdmin() ? `<button class="glass-btn glass-btn-xs btn-settle-debt" data-id="${s.id}" title="تسوية المبلغ المتبقي">تسوية الدين</button>` : ''}
          <button class="glass-btn glass-btn-xs btn-renew-sub"
            data-member-id="${s.member_id}" data-member-name="${escAttr(s.full_name)}" title="تجديد">
            تجديد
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
          showToast('success', 'تم التجميد', 'تم تجميد الاشتراك مؤقتاً');
          await loadSubscriptions(_currentFilter);
        }
      } catch {
        showToast('error', 'خطأ', 'تعذّر تجميد الاشتراك');
      }
      return;
    }

    if (unfreezeBtn) {
      try {
        const res = await window.gymAPI.unfreezeSubscription(Number(unfreezeBtn.dataset.id));
        if (res?.changes > 0) {
          showToast('success', 'تم فك التجميد', `تم تمديد الاشتراك بـ ${res.frozen_days} يوم حتى ${formatDate(res.new_end_date)}`);
          await loadSubscriptions(_currentFilter);
        } else {
          showToast('error', 'تنبيه', 'الاشتراك غير مجمّد حالياً');
        }
      } catch (err) {
        showToast('error', 'خطأ', 'تعذّر فك تجميد الاشتراك');
      }
      return;
    }

    if (settleBtn) {
      if (!isAdmin()) { showToast('error', 'غير مصرح', 'تسوية الديون متاحة للمدير العام فقط'); return; }
      try {
        const res = await window.gymAPI.settleSubscriptionDebt(Number(settleBtn.dataset.id));
        if (res?.changes > 0) {
          showToast('success', 'تمت التسوية', 'تم تسديد المبلغ المتبقي بالكامل');
          await loadSubscriptions(_currentFilter);
        }
      } catch {
        showToast('error', 'خطأ', 'تعذّر تسوية الدين');
      }
      return;
    }

    if (renewBtn) {
      openSubModal(Number(renewBtn.dataset.memberId), renewBtn.dataset.memberName);
      return;
    }

    if (deleteBtn) {
      const id = Number(deleteBtn.dataset.id);
      const confirmed = await confirmDialog('هل تريد حذف هذا الاشتراك؟');
      if (!confirmed) return;
      try {
        const res = await window.gymAPI.deleteSubscription(id);
        if (res?.changes > 0) {
          showToast('success', 'تم الحذف', 'تم حذف الاشتراك');
          await loadSubscriptions(_currentFilter);
        }
      } catch {
        showToast('error', 'خطأ', 'تعذّر حذف الاشتراك');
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
    showToast('error', 'خطأ', 'تعذّر تحميل قائمة الأعضاء');
    return;
  }
  const today   = new Date().toISOString().split('T')[0];

  const memberOptions = members.map((m) =>
    `<option value="${m.id}" ${m.id === preselectedMemberId ? 'selected' : ''}>${escHtml(m.full_name)} — ${escHtml(m.barcode)}</option>`
  ).join('');

  const planOptions = PLANS.map((p) =>
    `<option value="${p.key}">${p.label}${p.days ? ` (${p.days} يوم)` : ''}</option>`
  ).join('');

  const html = `
    <form id="sub-form" class="modal-form" autocomplete="off" novalidate>
      <div class="form-grid-2">
        <div class="form-group form-col-2">
          <label class="form-label">العضو <span class="req">*</span></label>
          <select class="glass-field" name="member_id" id="sub-member-select" required>
            <option value="">— اختر العضو —</option>
            ${memberOptions}
          </select>
        </div>
        <div class="form-group">
          <label class="form-label">الباقة <span class="req">*</span></label>
          <select class="glass-field" name="plan_key" id="plan-select" required>
            ${planOptions}
          </select>
        </div>
        <div class="form-group">
          <label class="form-label">الأيام المخصصة</label>
          <input class="glass-field" type="number" name="custom_days" id="custom-days-input"
            min="1" max="1095" value="30" placeholder="عدد الأيام" disabled />
        </div>
        <div class="form-group">
          <label class="form-label">السعر الإجمالي (DZD) <span class="req">*</span></label>
          <input class="glass-field" type="number" name="price" id="sub-price-input" min="0" step="10" value="" placeholder="2500" required />
        </div>
        <div class="form-group">
          <label class="form-label">المبلغ المدفوع (DZD)</label>
          <input class="glass-field" type="number" name="amount_paid" id="sub-paid-input" min="0" step="10" value="" placeholder="المدفوع الآن (اتركه للدفع الكامل)" />
        </div>
        <div class="form-group">
          <label class="form-label">تاريخ البداية</label>
          <input class="glass-field" type="date" name="start_date" value="${today}" />
        </div>
        <div class="form-group">
          <label class="form-label">الاسم المعروض للباقة</label>
          <input class="glass-field" type="text" name="plan_name" id="plan-name-input"
            placeholder="شهر واحد" value="${PLANS[0].label}" />
        </div>
      </div>
      <div class="modal-footer">
        <button type="button" class="glass-btn" id="btn-cancel-sub">إلغاء</button>
        <button type="submit" class="glass-btn glass-btn-primary">تفعيل الاشتراك</button>
      </div>
    </form>
  `;

  openModal('إضافة / تجديد اشتراك', html);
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

  document.getElementById('sub-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const fd   = new FormData(e.target);
    const data = Object.fromEntries(fd.entries());

    if (!data.member_id) { showToast('error', 'خطأ', 'يرجى اختيار العضو'); return; }
    if (data.price === '' || isNaN(parseFloat(data.price)) || parseFloat(data.price) < 0) {
      showToast('error', 'خطأ', 'يرجى إدخال سعر صحيح');
      return;
    }

    const submitBtn = e.target.querySelector('button[type="submit"]');
    if (submitBtn) submitBtn.disabled = true;
    try {
      const result = await window.gymAPI.addSubscription(data);
      if (result?.id) {
        closeModal();
        const memberName = members.find((m) => m.id === Number(data.member_id))?.full_name || '';
        const dueNote = result.amount_due > 0 ? ` (دين متبقي: ${Number(result.amount_due).toLocaleString('en-US')} DZD)` : '';
        showToast('success', 'تم التفعيل', `تم تفعيل اشتراك ${memberName} حتى ${formatDate(result.end_date)}${dueNote}`);
        await loadSubscriptions(_currentFilter);
      } else {
        showToast('error', 'خطأ', 'تعذّر تفعيل الاشتراك');
      }
    } catch {
      showToast('error', 'خطأ', 'حدث خطأ أثناء تفعيل الاشتراك');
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
  if (isFrozen === 1)                   return `<span class="badge badge-frozen">مجمّد ❄️</span>`;
  if (status === 'active' && days > 3)  return `<span class="badge badge-active">نشط · ${days} يوم</span>`;
  if (status === 'active' && days <= 3) return `<span class="badge badge-warning">ينتهي · ${days} يوم</span>`;
  if (status === 'expired')             return `<span class="badge badge-expired">منتهي</span>`;
  return `<span class="badge badge-none">—</span>`;
}

function formatDate(d) {
  if (!d) return '—';
  return new Date(d).toLocaleDateString('ar-DZ-u-nu-latn', { year: 'numeric', month: 'short', day: 'numeric' });
}

function setLoading(on) {
  document.getElementById('subs-loading')?.classList.toggle('hidden', !on);
  document.getElementById('subs-table')  ?.classList.toggle('hidden', on);
}
