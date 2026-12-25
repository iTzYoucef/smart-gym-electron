// renderer/js/insights.js
// Dashboard insights: the daily brief and the members likely to leave.

import { showToast, renderAvatarHtml, unwrapIpc, escapeHtml as escHtml, openWhatsApp } from './app.js';
import { getAuthUser } from './auth.js';
import { t, getLang } from './i18n.js';
import { svgIcon } from './icons.js';

const COLLAPSED_ROWS = 5;
let _bound = false;
let _data = null;
let _expanded = false;
let _request = 0;

const fmt = (n) => Number(n || 0).toLocaleString('en-US');
const isPrivate = () => {
  try { return localStorage.getItem('smartgym-privacy') === '1'; } catch { return false; }
};

export async function refreshInsights() {
  if (!getAuthUser()) return;
  bindEvents();
  const request = ++_request;
  try {
    const data = unwrapIpc(await window.gymAPI.getInsights(), null);
    if (request !== _request || !data) return;
    _data = data;
    render();
  } catch (err) {
    console.error('Failed to load insights:', err);
    const list = document.getElementById('churn-radar-list');
    if (list && !_data) list.innerHTML = `<div class="ai-history-empty">${t('insights_error')}</div>`;
  }
}

function render() {
  if (!_data) return;
  renderBrief(_data.brief, _data.churn);
  renderRadar(_data.churn);
}

// Daily brief
function comparison({ usual, diff_pct: diff }) {
  if (diff === null) return { text: t('brief_no_history'), tone: 'neutral' };
  if (Math.abs(diff) < 10) return { text: t('brief_as_usual'), tone: 'neutral' };
  return {
    text: t(diff > 0 ? 'brief_above' : 'brief_below', { pct: Math.abs(diff), usual: fmt(usual) }),
    tone: diff > 0 ? 'good' : 'bad',
  };
}

function renderBrief(brief, churn) {
  const el = document.getElementById('daily-brief-items');
  if (!el) return;
  const items = [];
  const add = (icon, title, detail, tone = 'neutral', target = '') => items.push({ icon, title, detail, tone, target });

  const visits = comparison(brief.visits);
  add('check-circle', t('brief_visits', { n: fmt(brief.visits.value) }), visits.text, visits.tone, 'attendance');

  if (brief.revenue) {
    const hidden = isPrivate();
    const revenue = comparison(brief.revenue);
    add('ticket', t('brief_revenue', { val: hidden ? '••••' : fmt(brief.revenue.value) }), hidden ? '' : revenue.text, hidden ? 'neutral' : revenue.tone, 'analytics');
  }
  if (brief.expiring_today) add('alert', t('brief_expiring', { n: brief.expiring_today }), t('brief_expiring_hint'), 'warn', 'subscriptions-expiring');
  if (churn.to_contact) add('alert-triangle', t('brief_risk', { n: churn.to_contact }), t('brief_risk_hint'), 'bad', 'radar');
  if (brief.low_stock.length) {
    add('ticket', t('brief_stock', { n: brief.low_stock.length }), brief.low_stock.map((p) => `${p.name} (${p.stock_qty})`).join('، '), 'warn', 'pos');
  }
  for (const u of brief.unusual || []) {
    add('zap', t('brief_unusual', { n: u.n, action: t(`audit_type_${u.type.toLowerCase()}`) }), t('brief_unusual_hint', { usual: u.usual }), 'bad', 'audit');
  }
  if (brief.backup_late) {
    add('alert', t('brief_backup'), brief.backup_days_ago === null ? t('brief_backup_never') : t('brief_backup_days', { n: brief.backup_days_ago }), 'warn', 'settings');
  }

  el.innerHTML = items.map((i) => `
    <button type="button" class="brief-item tone-${i.tone}" data-target="${i.target}">
      <span class="brief-icon">${svgIcon(i.icon, 16)}</span>
      <span class="brief-text">
        <strong>${escHtml(i.title)}</strong>
        ${i.detail ? `<small>${escHtml(i.detail)}</small>` : ''}
      </span>
    </button>
  `).join('');
}

// Members likely to leave
function reasonText({ code, n }) {
  if (code === 'ending' && n === 0) return t('status_expires_today');
  return t(`risk_${code}`, { n: fmt(n) });
}

function renderRadar(churn) {
  const listEl = document.getElementById('churn-radar-list');
  const countEl = document.getElementById('churn-radar-count');
  const moreEl = document.getElementById('churn-radar-more');
  if (!listEl) return;
  if (countEl) countEl.textContent = t('risk_count', { high: churn.high, total: churn.total });

  if (!churn.rows.length) {
    listEl.innerHTML = `<div class="ai-history-empty">${t('churn_empty')}</div>`;
    moreEl?.classList.add('hidden');
    return;
  }

  const rows = _expanded ? churn.rows : churn.rows.slice(0, COLLAPSED_ROWS);
  listEl.innerHTML = rows.map((r) => `
    <div class="risk-row ${r.recently_contacted ? 'is-contacted' : ''}">
      ${renderAvatarHtml(r.full_name, r.photo_path, 'avatar-amber')}
      <div class="risk-info">
        <strong>${escHtml(r.full_name)}</strong>
        <span>${r.reasons.slice(0, 3).map((x) => escHtml(reasonText(x))).join(' · ')}</span>
      </div>
      <span class="badge ${r.level === 'high' ? 'badge-expired' : 'badge-warning'}">${t(`risk_level_${r.level}`)} · ${r.score}</span>
      ${r.recently_contacted
        ? `<span class="risk-contacted">${svgIcon('check', 13)} ${r.contacted_days_ago === 0 ? t('risk_contacted_today') : t('risk_contacted_days', { n: r.contacted_days_ago })}</span>`
        : `<button type="button" class="glass-btn glass-btn-xs glass-btn-primary btn-risk-contact" data-id="${r.id}">${r.phone ? t('btn_wa_remind') : t('btn_mark_contacted')}</button>`}
    </div>
  `).join('');

  if (moreEl) {
    moreEl.classList.toggle('hidden', churn.rows.length <= COLLAPSED_ROWS);
    moreEl.textContent = _expanded ? t('risk_show_less') : t('risk_show_more', { n: churn.rows.length - COLLAPSED_ROWS });
  }
}

function followUpMessage(row) {
  const gym = window.__gymSettings?.gym_name || 'Smart Gym';
  const neverCame = row.reasons.some((r) => r.code === 'never_came');
  if (getLang() === 'en') {
    return neverCame
      ? `Hi ${row.full_name}, your membership at ${gym} is ready and we have not seen you yet. Shall we help you plan your first session?`
      : `Hi ${row.full_name}, we miss you at ${gym}! Your membership is still running. Is there anything we can help with?`;
  }
  return neverCame
    ? `السلام عليكم ${row.full_name}، اشتراكك في ${gym} جاهز ولم نرك بعد. هل نساعدك في تنظيم حصتك الأولى؟`
    : `السلام عليكم ${row.full_name}، اشتقنا لتواجدك في ${gym}! اشتراكك لا يزال سارياً. هل هناك ما يمكننا مساعدتك فيه؟`;
}

function bindEvents() {
  if (_bound) return;
  _bound = true;

  document.getElementById('daily-brief-items')?.addEventListener('click', (e) => {
    const target = e.target.closest('.brief-item')?.dataset.target;
    if (!target) return;
    if (target === 'radar') {
      document.getElementById('panel-churn-radar')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    } else if (target === 'subscriptions-expiring') {
      document.querySelector('.stat-clickable[data-kpi-nav="subscriptions-expiring"]')?.click();
    } else {
      document.querySelector(`.nav-item[data-view="${target}"]`)?.click();
    }
  });

  document.getElementById('churn-radar-more')?.addEventListener('click', () => {
    _expanded = !_expanded;
    if (_data) renderRadar(_data.churn);
  });

  document.getElementById('churn-radar-list')?.addEventListener('click', async (e) => {
    const btn = e.target.closest('.btn-risk-contact');
    const row = _data?.churn.rows.find((r) => r.id === Number(btn?.dataset.id));
    if (!btn || !row) return;
    btn.disabled = true;
    if (row.phone) openWhatsApp(row.phone, followUpMessage(row));
    try {
      unwrapIpc(await window.gymAPI.markMemberContacted(row.id), {});
      await refreshInsights();
    } catch {
      btn.disabled = false;
      showToast('error', t('toast_error'), t('toast_error'));
    }
  });

  window.addEventListener('lang-changed', render);
  window.addEventListener('privacy-changed', render);
  window.addEventListener('session-ended', () => {
    _data = null;
    _expanded = false;
    _request += 1;
    document.getElementById('daily-brief-items')?.replaceChildren();
    document.getElementById('churn-radar-list')?.replaceChildren();
  });
}
