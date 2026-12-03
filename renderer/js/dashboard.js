// renderer/js/dashboard.js
// Statistical Dashboard, Chart.js visualizations & Expiration Alert System

import { showToast, renderAvatarHtml, unwrapIpc } from './app.js';
import { isAdmin } from './auth.js';
import { t, getLang, getDateLocale, translatePlanName } from './i18n.js';
import { svgIcon } from './icons.js';

function getGoalLabels() {
  return {
    muscle_gain:     t('goal_muscle_gain'),
    weight_loss:     t('goal_weight_loss'),
    endurance:       t('goal_endurance'),
    general_fitness: t('goal_general_fitness'),
    other:           t('goal_other'),
  };
}

const GOAL_COLORS = [
  'rgba(16, 185, 129, 0.88)',  // Athletic Emerald
  'rgba(228, 228, 231, 0.85)', // Zinc Silver
  'rgba(99, 102, 241, 0.88)',  // Indigo
  'rgba(245, 158, 11, 0.85)',  // Amber
  'rgba(239, 68, 68, 0.85)',   // Red
];

let _revenueChart    = null;
let _goalsChart      = null;
let _peakHoursChart  = null;
let _dashWeeklyChart = null;
let _boundEvents     = false;
let _lastStats      = null;
let _privacyMasked  = false;

try {
  _privacyMasked = localStorage.getItem('smartgym-privacy') === '1';
} catch {}

function getChartPalette() {
  const isLight = document.documentElement.getAttribute('data-theme') === 'light';
  return {
    tickColor:      isLight ? '#475569' : '#A1A1AA',
    legendColor:    isLight ? '#1e293b' : '#F4F4F5',
    gridColor:      isLight ? 'rgba(15, 23, 42, 0.08)' : 'rgba(255, 255, 255, 0.06)',
    tooltipBg:      isLight ? 'rgba(255, 255, 255, 0.94)' : '#181A1F',
    tooltipTitle:   isLight ? '#0f172a' : '#F4F4F5',
    tooltipBody:    isLight ? '#0284c7' : '#10B981',
    tooltipGoal:    isLight ? '#334155' : '#E4E4E7',
    tooltipBorder:  isLight ? 'rgba(15, 23, 42, 0.12)' : 'rgba(255, 255, 255, 0.12)',
    doughnutBorder: isLight ? 'rgba(255, 255, 255, 0.9)' : 'rgba(28, 31, 38, 0.9)',
  };
}

function updateChartsTheme() {
  const p = getChartPalette();
  const cs = getComputedStyle(document.documentElement);
  const accent = cs.getPropertyValue('--accent-color').trim() || cs.getPropertyValue('--accent-cyan').trim() || '#10B981';
  const rgb = cs.getPropertyValue('--accent-rgb').trim() || '16, 185, 129';
  if (_revenueChart) {
    const opts = _revenueChart.options;
    _revenueChart.data.datasets[0].borderColor = accent;
    _revenueChart.data.datasets[0].backgroundColor = `rgba(${rgb}, 0.52)`;
    opts.plugins.legend.labels.color = p.legendColor;
    opts.plugins.tooltip.backgroundColor = p.tooltipBg;
    opts.plugins.tooltip.titleColor = p.tooltipTitle;
    opts.plugins.tooltip.bodyColor = p.tooltipBody;
    opts.plugins.tooltip.borderColor = p.tooltipBorder;
    opts.scales.x.ticks.color = p.tickColor;
    opts.scales.y.ticks.color = p.tickColor;
    opts.scales.y.grid.color = p.gridColor;
    _revenueChart.update();
  }
  if (_goalsChart) {
    const opts = _goalsChart.options;
    _goalsChart.data.datasets[0].borderColor = p.doughnutBorder;
    opts.plugins.legend.labels.color = p.legendColor;
    opts.plugins.tooltip.backgroundColor = p.tooltipBg;
    opts.plugins.tooltip.titleColor = p.tooltipTitle;
    opts.plugins.tooltip.bodyColor = p.tooltipGoal;
    opts.plugins.tooltip.borderColor = p.tooltipBorder;
    _goalsChart.update();
  }
  if (_peakHoursChart) {
    const opts = _peakHoursChart.options;
    _peakHoursChart.data.datasets[0].borderColor = accent;
    _peakHoursChart.data.datasets[0].backgroundColor = `rgba(${rgb}, 0.25)`;
    opts.plugins.tooltip.backgroundColor = p.tooltipBg;
    opts.plugins.tooltip.titleColor = p.tooltipTitle;
    opts.plugins.tooltip.bodyColor = p.tooltipBody;
    opts.plugins.tooltip.borderColor = p.tooltipBorder;
    opts.scales.x.ticks.color = p.tickColor;
    opts.scales.y.ticks.color = p.tickColor;
    opts.scales.y.grid.color = p.gridColor;
    _peakHoursChart.update();
  }
  if (_dashWeeklyChart) {
    const opts = _dashWeeklyChart.options;
    _dashWeeklyChart.data.datasets[0].borderColor = accent;
    _dashWeeklyChart.data.datasets[0].backgroundColor = `rgba(${rgb}, 0.52)`;
    opts.scales.x.ticks.color = p.tickColor;
    opts.scales.y.ticks.color = p.tickColor;
    opts.scales.y.grid.color = p.gridColor;
    _dashWeeklyChart.update();
  }
}

// ─── Entry point ─────────────────────────────────────────────────────────────
function ensureDashboardBindings() {
  if (_boundEvents) return;
  bindAlertActions();
  bindPrivacyToggle();
  bindAiInsightsButton();
  bindKpiCardsNavigation();
  bindFinancialExportBar();
  window.addEventListener('theme-changed', updateChartsTheme);
  window.addEventListener('lang-changed', () => {
    if (_lastStats) renderKPIs(_lastStats);
    if (isAdmin() && _revenueChart) {
      _revenueChart.data.datasets[0].label = t('ds_subs');
      _revenueChart.data.datasets[1].label = t('ds_pos');
      _revenueChart.update();
    }
    if (_peakHoursChart) {
      _peakHoursChart.data.datasets[0].label = t('ds_visits');
      _peakHoursChart.update();
    }
    if (_dashWeeklyChart) {
      _dashWeeklyChart.data.datasets[0].label = t('ds_visits');
      _dashWeeklyChart.update();
    }
    refreshDashboard();
    if (!document.getElementById('view-analytics')?.classList.contains('hidden')) {
      refreshAnalytics();
    }
  });
  _boundEvents = true;
}

export async function initDashboard() {
  ensureDashboardBindings();
  updatePrivacyEyeUi();
  await refreshDashboard();
}

export async function initAnalytics() {
  ensureDashboardBindings();
  await refreshAnalytics();
  requestAnimationFrame(() => {
    _revenueChart?.resize();
    _goalsChart?.resize();
    _peakHoursChart?.resize();
    _dashWeeklyChart?.resize();
  });
}

function bindFinancialExportBar() {
  const periodSel = document.getElementById('export-period-type');
  const customWrap = document.getElementById('export-custom-dates');
  const startInp = document.getElementById('export-start-date');
  const endInp = document.getElementById('export-end-date');
  const btn = document.getElementById('btn-export-financial-csv');

  const today = new Date().toISOString().split('T')[0];
  if (startInp && !startInp.value) startInp.value = `${today.slice(0, 7)}-01`;
  if (endInp && !endInp.value) endInp.value = today;

  periodSel?.addEventListener('change', () => {
    customWrap?.classList.toggle('hidden', periodSel.value !== 'custom');
  });

  btn?.addEventListener('click', async () => {
    if (!isAdmin() || btn.disabled) return;
    btn.disabled = true;
    const labelSpan = btn.querySelector('[data-i18n]');
    const origText = labelSpan?.textContent || '';
    if (labelSpan) labelSpan.textContent = t('exporting_report');
    try {
      const res = unwrapIpc(await window.gymAPI.exportFinancialReport({
        periodType: periodSel?.value || 'month',
        startDate: startInp?.value || '',
        endDate: endInp?.value || '',
        lang: getLang(),
      }), null);
      if (res?.canceled) return;
      if (res?.exported) {
        showToast('success', t('toast_saved'), t('msg_export_financial_ok'));
      } else {
        showToast('error', t('toast_error'), t('toast_error'));
      }
    } catch {
      showToast('error', t('toast_error'), t('toast_error'));
    } finally {
      btn.disabled = false;
      if (labelSpan) labelSpan.textContent = origText;
    }
  });
}

function bindKpiCardsNavigation() {
  document.querySelectorAll('.stat-clickable[data-kpi-nav]').forEach((card) => {
    const go = () => {
      const target = card.dataset.kpiNav;
      if (target === 'subscriptions-expiring') {
        document.querySelector('.nav-item[data-view="subscriptions"]')?.click();
        setTimeout(() => {
          document.querySelector('.subs-filter-tab[data-filter="expiring"]')?.click();
        }, 60);
      } else {
        document.querySelector(`.nav-item[data-view="${target}"]`)?.click();
      }
    };
    card.addEventListener('click', (e) => {
      if (e.target.closest('#btn-privacy-eye')) return;
      go();
    });
    card.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        go();
      }
    });
  });
}

export async function refreshDashboard() {
  if (!window.gymAPI) return;

  try {
    const [statsRes, alertRes, todayRes] = await Promise.all([
      window.gymAPI.getDashboardStats(),
      window.gymAPI.getExpiringAlerts(),
      window.gymAPI.getTodayAttendance(),
    ]);

    _lastStats = unwrapIpc(statsRes, {});
    const alerts = unwrapIpc(alertRes, []);
    renderKPIs(_lastStats);
    renderExpirationAlerts(alerts);
    renderRecentCheckins(unwrapIpc(todayRes, []));
  } catch (err) {
    console.error('Failed to refresh dashboard:', err);
    showToast('error', t('toast_error'), t('toast_error'));
  }
}

function renderLeaderboard(rows = []) {
  const listEl = document.getElementById('leaderboard-list');
  if (!listEl) return;
  if (!rows.length) {
    listEl.innerHTML = `<div class="dash-recent-empty">${t('dash_no_data')}</div>`;
    return;
  }
  const rankClasses = ['rank-gold', 'rank-silver', 'rank-bronze'];
  const admin = isAdmin();
  listEl.innerHTML = rows.map((r, idx) => `
    <div class="leaderboard-row">
      <div class="leaderboard-left">
        <span class="lb-rank-badge ${rankClasses[idx] || 'rank-other'}">#${idx + 1}</span>
        ${renderAvatarHtml(r.full_name, r.photo_path, `avatar-${RECENT_AVATAR_COLORS[idx % RECENT_AVATAR_COLORS.length]}`)}
        <div class="leaderboard-info">
          <strong class="leaderboard-name">${escHtml(r.full_name)}</strong>
          <span class="leaderboard-meta">${t('lb_visits_streak', { v: r.visits, s: r.streak || 0 })}</span>
        </div>
      </div>
      ${admin && idx === 0
        ? `<button type="button" class="glass-btn glass-btn-xs glass-btn-primary btn-reward-top" data-member-id="${r.id}">${t('btn_reward_top')}</button>`
        : ''}
    </div>
  `).join('');

  listEl.querySelector('.btn-reward-top')?.addEventListener('click', async (e) => {
    const btn = e.currentTarget;
    const memberId = Number(btn.dataset.memberId);
    if (!memberId || btn.disabled) return;
    btn.disabled = true;
    try {
      const res = unwrapIpc(await window.gymAPI.rewardMember(memberId), null);
      if (res?.rewarded) {
        showToast('success', t('toast_saved'), t('msg_reward_granted', { name: res.memberName }));
      } else {
        showToast('error', t('toast_error'), t('toast_error'));
      }
    } catch {
      showToast('error', t('toast_error'), t('toast_error'));
    } finally {
      btn.disabled = false;
    }
  });
}

function renderAnalyticsWidgets(widgets = {}) {

  const fillMini = (id, items, mapFn) => {
    const el = document.getElementById(id);
    if (!el) return;
    el.innerHTML = items?.length
      ? items.map(mapFn).join('')
      : `<div class="dash-recent-empty">${t('dash_no_data')}</div>`;
  };

  fillMini('dash-tx-list', widgets.recentTransactions, (tx) => `
    <div class="dash-mini-row">
      <span title="${escAttr(tx.title)}">${escHtml(tx.title)}</span>
      <strong class="mono num-ltr">${Number(tx.amount || 0).toLocaleString('en-US')} DZD</strong>
    </div>
  `);
  fillMini('dash-exp-list', widgets.recentlyExpired, (ex) => `
    <div class="dash-mini-row">
      <span title="${escAttr(ex.full_name)}">${escHtml(ex.full_name)}</span>
      <span class="mono text-muted">${escHtml(ex.end_date)}</span>
    </div>
  `);
  fillMini('dash-absent-list', widgets.absentMembers, (ab) => `
    <div class="dash-mini-row">
      <span title="${escAttr(ab.full_name)}">${escHtml(ab.full_name)}</span>
      <span class="mono text-muted">${ab.last_visit ? escHtml(ab.last_visit.slice(0, 10)) : '—'}</span>
    </div>
  `);
}

function renderWeeklyAttendanceChart(rows = []) {
  const canvas = document.getElementById('chart-dash-weekly');
  if (!canvas || typeof window.Chart === 'undefined') return;

  const labels = rows.map((r) => r.day?.slice(5) || '');
  const data   = rows.map((r) => Number(r.count || 0));
  const p = getChartPalette();

  if (_dashWeeklyChart) {
    _dashWeeklyChart.data.labels = labels;
    _dashWeeklyChart.data.datasets[0].data = data;
    _dashWeeklyChart.update();
    return;
  }

  _dashWeeklyChart = new window.Chart(canvas.getContext('2d'), {
    type: 'bar',
    data: {
      labels,
      datasets: [{
        label: t('ds_visits'),
        data,
        backgroundColor: 'rgba(16, 185, 129, 0.52)',
        borderColor: '#10B981',
        borderWidth: 1.5,
        borderRadius: 8,
        maxBarThickness: 28,
      }],
    },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      plugins: { legend: { display: false } },
      scales: {
        x: { grid: { display: false }, ticks: { color: p.tickColor, font: { family: 'Cairo', size: 11 } } },
        y: { beginAtZero: true, grid: { color: p.gridColor }, ticks: { color: p.tickColor, stepSize: 1, font: { family: 'Cairo', size: 11 } } },
      },
    },
  });
}

export async function refreshAnalytics() {
  if (!window.gymAPI) return;

  try {
    const admin = isAdmin();
    const [statsRes, revRes, goalRes, peakRes, widgetsRes, lbRes] = await Promise.all([
      window.gymAPI.getDashboardStats(),
      admin ? window.gymAPI.getRevenueChart() : Promise.resolve({ success: true, data: [] }),
      window.gymAPI.getGoalDistribution(),
      window.gymAPI.getPeakHours(),
      window.gymAPI.getOverviewWidgets(),
      window.gymAPI.getLeaderboard(),
    ]);

    _lastStats = unwrapIpc(statsRes, {});
    const widgets = unwrapIpc(widgetsRes, {});
    renderKPIs(_lastStats);
    if (admin) renderRevenueChart(unwrapIpc(revRes, []));
    renderGoalsChart(unwrapIpc(goalRes, []));
    renderPeakHoursChart(unwrapIpc(peakRes, []));
    renderWeeklyAttendanceChart(widgets.weeklyAttendance || []);
    renderAnalyticsWidgets(widgets);
    renderLeaderboard(unwrapIpc(lbRes, []));
  } catch (err) {
    console.error('Failed to refresh analytics:', err);
    showToast('error', t('toast_error'), t('toast_error'));
  }
}

const RECENT_AVATAR_COLORS = ['cyan', 'blue', 'violet', 'emerald', 'amber'];

function renderRecentCheckins(rows) {
  const listEl  = document.getElementById('dash-recent-checkins-list');
  const countEl = document.getElementById('dash-recent-count');
  if (!listEl) return;

  if (countEl) countEl.textContent = String(rows.length);

  if (!rows.length) {
    listEl.innerHTML = `<div class="dash-recent-empty">${t('dash_recent_empty')}</div>`;
    return;
  }

  // Detect duplicate check-ins within 60 minutes
  const dupSet = new Set();
  for (let i = 0; i < rows.length; i++) {
    for (let j = i + 1; j < rows.length; j++) {
      if (rows[i].member_id && rows[i].member_id === rows[j].member_id) {
        const diffMs = Math.abs(new Date(rows[i].check_in_time) - new Date(rows[j].check_in_time));
        if (diffMs <= 60 * 60 * 1000) dupSet.add(rows[i].id);
      }
    }
  }

  const sessOn = window.__gymSettings?.enable_session_tracking === '1';
  listEl.innerHTML = rows.slice(0, 6).map((r) => {
    const time = new Date(r.check_in_time).toLocaleTimeString(getDateLocale(), { hour: '2-digit', minute: '2-digit' });
    const color = RECENT_AVATAR_COLORS[(r.member_id || 0) % RECENT_AVATAR_COLORS.length];
    let subPill = '';
    if (sessOn && r.sessions_total !== null && r.sessions_total !== undefined) {
      subPill = `<span class="badge badge-sessions">${r.sessions_remaining ?? 0}/${r.sessions_total}</span>`;
    } else if (r.days_remaining !== null && r.days_remaining !== undefined) {
      subPill = `<span class="panel-chip num-ltr">${r.days_remaining}d</span>`;
    }
    return `
      <div class="dash-recent-row">
        ${renderAvatarHtml(r.full_name, r.photo_path, `avatar-${color}`)}
        <span class="dash-recent-name" title="${escAttr(r.full_name)}">${escHtml(r.full_name)}</span>
        ${subPill}
        <span class="mono dash-recent-time num-ltr">${time}</span>
        ${r.is_override === 1 ? `<span class="recent-flag-icon flag-override" title="${escAttr(t('badge_override'))}">${svgIcon('zap', 14)}</span>` : ''}
        ${dupSet.has(r.id) ? `<span class="recent-flag-icon flag-dup" title="${escAttr(t('dash_dup_warn'))}">${svgIcon('alert-triangle', 14)}</span>` : ''}
      </div>
    `;
  }).join('');
}

// ─── Privacy Mode ────────────────────────────────────────────────────────────
function updatePrivacyEyeUi() {
  const btn = document.getElementById('btn-privacy-eye');
  if (btn) {
    btn.innerHTML = svgIcon(_privacyMasked ? 'eye-off' : 'eye', 14);
    btn.classList.toggle('active', _privacyMasked);
  }
}

function bindPrivacyToggle() {
  const btn = document.getElementById('btn-privacy-eye');
  if (!btn) return;
  btn.addEventListener('click', (e) => {
    e.preventDefault();
    e.stopPropagation();
    _privacyMasked = !_privacyMasked;
    try { localStorage.setItem('smartgym-privacy', _privacyMasked ? '1' : '0'); } catch {}
    updatePrivacyEyeUi();
    if (_lastStats) renderKPIs(_lastStats);
  });
  btn.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' || e.key === ' ') e.stopPropagation();
  });
}

// ─── KPI Cards ───────────────────────────────────────────────────────────────
function renderSparklineSvg(values, color, gradId) {
  const arr = Array.isArray(values) && values.length >= 2 ? values.map((v) => Number(v || 0)) : [0, 0, 0, 0, 0, 0, 0];
  const w = 160;
  const h = 32;
  const pad = 3;
  const min = Math.min(...arr);
  const max = Math.max(...arr);
  const span = max - min || 1;
  const pts = arr.map((v, i) => {
    const x = (i / (arr.length - 1)) * w;
    const y = h - pad - ((v - min) / span) * (h - pad * 2);
    return [Number(x.toFixed(1)), Number(y.toFixed(1))];
  });
  const lineD = pts.map((p, i) => `${i === 0 ? 'M' : 'L'}${p[0]},${p[1]}`).join(' ');
  const areaD = `${lineD} L${w},${h} L0,${h} Z`;
  return `
    <svg viewBox="0 0 ${w} ${h}" preserveAspectRatio="none" class="sparkline-svg" aria-hidden="true">
      <defs>
        <linearGradient id="${gradId}" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stop-color="${color}" stop-opacity="0.28"/>
          <stop offset="100%" stop-color="${color}" stop-opacity="0"/>
        </linearGradient>
      </defs>
      <path d="${areaD}" fill="url(#${gradId})"/>
      <path d="${lineD}" fill="none" stroke="${color}" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/>
    </svg>
  `;
}

function renderKPIs(stats) {
  const activeEl     = document.getElementById('stat-members');
  const revenueEl    = document.getElementById('stat-revenue');
  const revenueSubEl = document.getElementById('stat-revenue-subs');
  const revenuePosEl = document.getElementById('stat-revenue-pos');
  const checkinEl    = document.getElementById('stat-attendance');
  const expiringEl   = document.getElementById('stat-expiring');
  const posTodayEl   = document.getElementById('stat-pos-today');

  const fmtDzd = (val) => _privacyMasked ? '•••• DZD' : `${Number(val || 0).toLocaleString('en-US')} DZD`;

  if (activeEl)     activeEl.textContent     = stats.activeMembers ?? 0;
  if (revenueEl)    revenueEl.textContent    = fmtDzd(stats.monthlyRevenue);
  if (revenueSubEl) revenueSubEl.textContent = fmtDzd(stats.monthlySubRevenue);
  if (revenuePosEl) revenuePosEl.textContent = fmtDzd(stats.monthlyPosRevenue);
  if (checkinEl)    checkinEl.textContent    = stats.todayCheckins ?? 0;
  if (expiringEl)   expiringEl.textContent   = stats.expiringSoon ?? 0;

  const trendEl = document.getElementById('stat-attendance-trend');
  if (trendEl) {
    const cur = Number(stats.todayCheckins || 0);
    const prev = Number(stats.yesterdayCheckins || 0);
    trendEl.setAttribute('dir', getLang() === 'en' ? 'ltr' : 'rtl');
    if (prev > 0) {
      const pct = Math.round(((cur - prev) / prev) * 100);
      const arrow = pct >= 0 ? '↑' : '↓';
      trendEl.textContent = `${arrow} ${t('trend_vs_yesterday', { pct: Math.abs(pct) })}`;
      trendEl.className = `stat-trend ${pct >= 0 ? 'up' : 'down'}`;
    } else if (cur > 0) {
      trendEl.textContent = `↑ ${t('trend_vs_yesterday', { pct: 100 })}`;
      trendEl.className = 'stat-trend up';
    } else {
      trendEl.textContent = t('trend_vs_yesterday', { pct: 0 });
      trendEl.className = 'stat-trend neutral';
    }
  }
  if (posTodayEl)   posTodayEl.textContent   = _privacyMasked
    ? t('chart_pos_today_masked')
    : t('chart_pos_today', { val: `${Number(stats.todayPosRevenue || 0).toLocaleString('en-US')} DZD` });

  const sp = stats.sparklines || {};
  const setSpark = (id, vals, color) => {
    const el = document.getElementById(id);
    if (el) el.innerHTML = renderSparklineSvg(vals, color, `grad-${id}`);
  };
  setSpark('spark-members', sp.members, '#10B981');
  setSpark('spark-revenue', _privacyMasked ? [0, 0, 0, 0, 0, 0, 0] : sp.revenue, '#10B981');
  setSpark('spark-attendance', sp.checkins, '#818CF8');
  setSpark('spark-expiring', sp.expiring, '#F59E0B');
}

// ─── Chart 1: 6-Month Revenue (Subscriptions + POS Sales) ────────────────────
function renderRevenueChart(rows) {
  const canvas = document.getElementById('chart-revenue');
  if (!canvas || typeof window.Chart === 'undefined') return;

  const months  = buildLast6Months();
  const map     = new Map(rows.map((r) => [r.month, r]));
  const labels  = months.map(formatMonthLabel);
  const subData = months.map((m) => Number(map.get(m)?.sub_revenue || 0));
  const posData = months.map((m) => Number(map.get(m)?.pos_revenue || 0));

  if (_revenueChart) {
    _revenueChart.data.labels           = labels;
    _revenueChart.data.datasets[0].data = subData;
    _revenueChart.data.datasets[1].data = posData;
    _revenueChart.update();
    return;
  }

  const ctx = canvas.getContext('2d');
  const subGrad = ctx.createLinearGradient(0, 0, 0, 260);
  subGrad.addColorStop(0, 'rgba(16, 185, 129, 0.55)');
  subGrad.addColorStop(1, 'rgba(16, 185, 129, 0.08)');

  const posGrad = ctx.createLinearGradient(0, 0, 0, 260);
  posGrad.addColorStop(0, 'rgba(99, 102, 241, 0.55)');
  posGrad.addColorStop(1, 'rgba(99, 102, 241, 0.08)');

  const p = getChartPalette();

  _revenueChart = new window.Chart(ctx, {
    type: 'bar',
    data: {
      labels,
      datasets: [
        {
          label: t('ds_subs'),
          data: subData,
          backgroundColor: subGrad,
          borderColor: '#22d3ee',
          borderWidth: 1.5,
          borderRadius: 8,
          borderSkipped: false,
          maxBarThickness: 28,
        },
        {
          label: t('ds_pos'),
          data: posData,
          backgroundColor: posGrad,
          borderColor: '#a78bfa',
          borderWidth: 1.5,
          borderRadius: 8,
          borderSkipped: false,
          maxBarThickness: 28,
        },
      ],
    },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      plugins: {
        legend: {
          display: true,
          position: 'top',
          rtl: true,
          labels: {
            color: p.legendColor,
            usePointStyle: true,
            pointStyle: 'circle',
            font: { family: 'Cairo', size: 11 },
          },
        },
        tooltip: {
          rtl: true,
          backgroundColor: p.tooltipBg,
          titleColor: p.tooltipTitle,
          bodyColor: p.tooltipBody,
          borderColor: p.tooltipBorder,
          borderWidth: 1,
          padding: 10,
          callbacks: {
            label: (item) => ` ${item.dataset.label}: ${Number(item.raw).toLocaleString('en-US')} DZD`,
          },
        },
      },
      scales: {
        x: {
          grid: { display: false },
          ticks: { color: p.tickColor, font: { family: 'Cairo', size: 11 } },
        },
        y: {
          beginAtZero: true,
          grid: { color: p.gridColor },
          ticks: {
            color: p.tickColor,
            font: { family: 'Cairo', size: 11 },
            callback: (v) => Number(v).toLocaleString('en-US'),
          },
        },
      },
    },
  });
}

// ─── Chart 2: Member Goal Distribution (Doughnut) ────────────────────────────
function renderGoalsChart(rows) {
  const canvas = document.getElementById('chart-goals');
  const empty  = document.getElementById('goals-chart-empty');
  if (!canvas || typeof window.Chart === 'undefined') return;

  const total = rows.reduce((acc, r) => acc + Number(r.count || 0), 0);
  if (total === 0) {
    canvas.classList.add('hidden');
    empty?.classList.remove('hidden');
    if (_goalsChart) {
      _goalsChart.destroy();
      _goalsChart = null;
    }
    return;
  }

  canvas.classList.remove('hidden');
  empty?.classList.add('hidden');

  const goalLabels = getGoalLabels();
  const labels = rows.map((r) => goalLabels[r.goal] || r.goal);
  const data   = rows.map((r) => Number(r.count));
  const colors = rows.map((_, i) => GOAL_COLORS[i % GOAL_COLORS.length]);

  if (_goalsChart) {
    _goalsChart.data.labels                      = labels;
    _goalsChart.data.datasets[0].data            = data;
    _goalsChart.data.datasets[0].backgroundColor = colors;
    _goalsChart.update();
    return;
  }

  const p = getChartPalette();

  _goalsChart = new window.Chart(canvas.getContext('2d'), {
    type: 'doughnut',
    data: {
      labels,
      datasets: [
        {
          data,
          backgroundColor: colors,
          borderColor: p.doughnutBorder,
          borderWidth: 3,
          hoverOffset: 8,
        },
      ],
    },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      cutout: '66%',
      plugins: {
        legend: {
          position: 'bottom',
          rtl: true,
          labels: {
            color: p.legendColor,
            padding: 14,
            usePointStyle: true,
            pointStyle: 'circle',
            font: { family: 'Cairo', size: 11.5 },
          },
        },
        tooltip: {
          rtl: true,
          backgroundColor: p.tooltipBg,
          titleColor: p.tooltipTitle,
          bodyColor: p.tooltipGoal,
          borderColor: p.tooltipBorder,
          borderWidth: 1,
          padding: 10,
          callbacks: {
            label: (item) => ` ${item.label}: ${item.raw} ${t('unit_member')}`,
          },
        },
      },
    },
  });
}

// ─── Chart 3: Peak Hours Analytics (06:00 - 23:00) ───────────────────────────
function renderPeakHoursChart(rows) {
  const canvas = document.getElementById('chart-peak-hours');
  if (!canvas || typeof window.Chart === 'undefined') return;

  const labels = rows.map((r) => `${String(r.hour).padStart(2, '0')}:00`);
  const data   = rows.map((r) => Number(r.count || 0));

  if (_peakHoursChart) {
    _peakHoursChart.data.labels           = labels;
    _peakHoursChart.data.datasets[0].data = data;
    _peakHoursChart.update();
    return;
  }

  const ctx = canvas.getContext('2d');
  const grad = ctx.createLinearGradient(0, 0, 0, 220);
  grad.addColorStop(0, 'rgba(16, 185, 129, 0.42)');
  grad.addColorStop(1, 'rgba(16, 185, 129, 0.04)');

  const p = getChartPalette();

  _peakHoursChart = new window.Chart(ctx, {
    type: 'line',
    data: {
      labels,
      datasets: [
        {
          label: t('ds_visits'),
          data,
          borderColor: '#10B981',
          backgroundColor: grad,
          borderWidth: 2.2,
          fill: true,
          tension: 0.38,
          pointRadius: 3,
          pointBackgroundColor: '#22d3ee',
        },
      ],
    },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      plugins: {
        legend: { display: false },
        tooltip: {
          rtl: true,
          backgroundColor: p.tooltipBg,
          titleColor: p.tooltipTitle,
          bodyColor: p.tooltipBody,
          borderColor: p.tooltipBorder,
          borderWidth: 1,
          padding: 10,
          callbacks: {
            label: (item) => ` ${item.raw} ${t('unit_visit')}`,
          },
        },
      },
      scales: {
        x: {
          grid: { display: false },
          ticks: { color: p.tickColor, font: { family: 'Cairo', size: 10 }, maxRotation: 0 },
        },
        y: {
          beginAtZero: true,
          grid: { color: p.gridColor },
          ticks: {
            color: p.tickColor,
            stepSize: 1,
            font: { family: 'Cairo', size: 10.5 },
          },
        },
      },
    },
  });
}

// ─── AI Business Advisor ─────────────────────────────────────────────────────
function bindAiInsightsButton() {
  const btn = document.getElementById('btn-ai-insights');
  const body = document.getElementById('ai-insights-body');
  if (!btn || !body) return;

  btn.addEventListener('click', async () => {
    if (!navigator.onLine) {
      showToast('error', t('err_offline'), t('msg_offline_ai'));
      return;
    }
    btn.disabled = true;
    btn.textContent = t('ai_advisor_analyzing');
    body.innerHTML = `<div class="ai-insights-empty">${t('ai_advisor_loading')}</div>`;

    try {
      const res = await window.gymAPI.getAiInsights(getLang());
      if (!res?.success) {
        if (res?.error === 'GEMINI_API_KEY_MISSING') {
          showToast('error', t('toast_error'), 'API Key Missing');
        } else {
          showToast('error', t('toast_error'), res?.error || t('ai_advisor_fail'));
        }
        body.innerHTML = `<div class="ai-insights-empty">${t('ai_advisor_fail')}</div>`;
        return;
      }

      const data = res.data || res;
      const recs = Array.isArray(data.recommendations) ? data.recommendations : [];
      body.innerHTML = `
        <p class="ai-insights-summary">${escHtml(data.summary || '')}</p>
        <div class="ai-insights-list">
          ${recs.slice(0, 3).map((r, i) => `
            <div class="ai-insight-item">
              <div class="ai-insight-title"><span>${i + 1}.</span> ${escHtml(r.title)}</div>
              <div class="ai-insight-action">${escHtml(r.action)}</div>
              <div class="ai-insight-impact">${t('ai_advisor_impact')} ${escHtml(r.impact)}</div>
            </div>
          `).join('')}
        </div>
      `;
    } catch {
      showToast('error', t('toast_error'), t('ai_advisor_fail'));
    } finally {
      btn.disabled = false;
      btn.textContent = t('ai_advisor_btn');
    }
  });
}

// ─── Expiration Alerts Panel ─────────────────────────────────────────────────
function renderExpirationAlerts(alerts) {
  const listEl  = document.getElementById('expiry-alerts-list');
  const countEl = document.getElementById('expiry-alerts-count');
  if (!listEl) return;

  if (countEl) countEl.textContent = t('alerts_count', { n: alerts.length });

  if (!alerts.length) {
    listEl.innerHTML = `
      <div class="alerts-empty">
        <span class="alerts-empty-icon">${svgIcon('check-circle', 28)}</span>
        <p>${t('alerts_empty')}</p>
      </div>
    `;
    return;
  }

  const isEn = getLang() === 'en';
  listEl.innerHTML = alerts.map((item) => {
    const isExpired = item.status === 'expired' || item.days_remaining < 0;
    const badgeText = isExpired
      ? (isEn ? `Expired ${Math.abs(item.days_remaining)}d ago` : `منتهي منذ ${Math.abs(item.days_remaining)} يوم`)
      : item.days_remaining === 0
        ? (isEn ? 'Expires Today' : 'ينتهي اليوم')
        : (isEn ? `${item.days_remaining}d left` : `متبقي ${item.days_remaining} يوم`);
    const badgeCls = isExpired ? 'badge-expired' : 'badge-warning';

    return `
      <div class="alert-row">
        ${renderAvatarHtml(item.full_name, item.photo_path, isExpired ? 'avatar-violet' : 'avatar-cyan')}
        <div class="alert-member">
          <div class="alert-name">${escHtml(item.full_name)}</div>
          <div class="alert-meta">
            <span>${escHtml(translatePlanName(item.plan_name))}</span>
            <span>·</span>
            <span class="mono">${escHtml(item.phone || (isEn ? 'No phone' : 'بدون هاتف'))}</span>
          </div>
        </div>
        <span class="badge ${badgeCls}">${badgeText}</span>
        <div class="alert-actions">
          <button
            class="glass-btn glass-btn-xs btn-alert-whatsapp"
            type="button"
            data-name="${escAttr(item.full_name)}"
            data-days="${item.days_remaining}"
            data-end="${escAttr(item.end_date)}"
            title="${isEn ? 'Copy WhatsApp Reminder' : 'نسخ تذكير واتساب'}"
          >
            <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/></svg>
            <span>${isEn ? 'WhatsApp' : 'واتساب'}</span>
          </button>
          <button
            class="glass-btn glass-btn-xs glass-btn-primary btn-alert-renew"
            type="button"
            data-id="${item.id}"
            data-name="${escAttr(item.full_name)}"
            title="${t('btn_renew')}"
          >
            ${t('btn_renew')}
          </button>
        </div>
      </div>
    `;
  }).join('');
}

function bindAlertActions() {
  const listEl = document.getElementById('expiry-alerts-list');
  if (!listEl) return;

  listEl.addEventListener('click', async (e) => {
    const renewBtn = e.target.closest('.btn-alert-renew');
    const waBtn    = e.target.closest('.btn-alert-whatsapp');

    if (renewBtn) {
      document.dispatchEvent(new CustomEvent('open-add-sub', {
        detail: {
          member_id: Number(renewBtn.dataset.id),
          member_name: renewBtn.dataset.name,
        },
      }));
      return;
    }

    if (waBtn) {
      const name = waBtn.dataset.name;
      const days = Number(waBtn.dataset.days);
      const end  = waBtn.dataset.end;
      const msg  = days < 0
        ? `السلام عليكم ${name}، نود تذكيركم بأن اشتراككم في النادي الرياضي قد انتهى بتاريخ ${end}. يسعدنا تجديد اشتراككم للاستمرار معنا في تحقيق أهدافكم الرياضية! 💪`
        : `السلام عليكم ${name}، نود تذكيركم بأن اشتراككم في النادي الرياضي سينتهي قريباً (${days === 0 ? 'اليوم' : `خلال ${days} أيام`} - ${end}). يسعدنا تواصلكم لتجديد الاشتراك! 💪`;

      await window.gymAPI.copyToClipboard(msg);
      showToast('success', t('msg_copied_title'), t('msg_wa_copied', { name }));
    }
  });
}

// ─── Helpers ─────────────────────────────────────────────────────────────────
function buildLast6Months() {
  const result = [];
  const now    = new Date();
  for (let i = 5; i >= 0; i--) {
    const d = new Date(now.getFullYear(), now.getMonth() - i, 1);
    const m = String(d.getMonth() + 1).padStart(2, '0');
    result.push(`${d.getFullYear()}-${m}`);
  }
  return result;
}

function formatMonthLabel(ym) {
  const [y, m] = ym.split('-').map(Number);
  return new Date(y, m - 1, 1).toLocaleDateString(getDateLocale(), { month: 'short', year: '2-digit' });
}

function escHtml(v) {
  return String(v ?? '').replace(/[&<>"']/g, (c) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  }[c]));
}

function escAttr(v) {
  return String(v ?? '').replace(/"/g, '&quot;');
}
