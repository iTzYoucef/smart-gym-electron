// renderer/js/dashboard.js
// Statistical Dashboard, Chart.js visualizations & Expiration Alert System

import { showToast, renderAvatarHtml, unwrapIpc } from './app.js';

const GOAL_LABELS = {
  muscle_gain:     'بناء العضلات',
  weight_loss:     'خسارة الوزن',
  endurance:       'تحمّل ولياقة',
  general_fitness: 'لياقة عامة',
  other:           'غير محدد',
};

const GOAL_COLORS = [
  'rgba(34, 211, 238, 0.85)',  // Cyan
  'rgba(59, 130, 246, 0.85)',  // Blue
  'rgba(167, 139, 250, 0.85)', // Violet
  'rgba(16, 185, 129, 0.85)',  // Emerald
  'rgba(245, 158, 11, 0.85)',  // Amber
];

let _revenueChart = null;
let _goalsChart   = null;
let _boundEvents  = false;

function getChartPalette() {
  const isLight = document.documentElement.getAttribute('data-theme') === 'light';
  return {
    tickColor:      isLight ? '#475569' : '#8b9ab5',
    legendColor:    isLight ? '#1e293b' : '#cbd5e1',
    gridColor:      isLight ? 'rgba(15, 23, 42, 0.08)' : 'rgba(255, 255, 255, 0.06)',
    tooltipBg:      isLight ? 'rgba(255, 255, 255, 0.94)' : 'rgba(10, 14, 28, 0.92)',
    tooltipTitle:   isLight ? '#0f172a' : '#f0f2f8',
    tooltipBody:    isLight ? '#0284c7' : '#22d3ee',
    tooltipGoal:    isLight ? '#334155' : '#e2e8f0',
    tooltipBorder:  isLight ? 'rgba(15, 23, 42, 0.12)' : 'rgba(255,255,255,0.14)',
    doughnutBorder: isLight ? 'rgba(255, 255, 255, 0.9)' : 'rgba(10, 14, 28, 0.9)',
  };
}

function updateChartsTheme() {
  const p = getChartPalette();
  if (_revenueChart) {
    const opts = _revenueChart.options;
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
}

// ─── Entry point ─────────────────────────────────────────────────────────────
export async function initDashboard() {
  if (!_boundEvents) {
    bindAlertActions();
    window.addEventListener('theme-changed', updateChartsTheme);
    _boundEvents = true;
  }
  await refreshDashboard();
}

export async function refreshDashboard() {
  if (!window.gymAPI) return;

  try {
    const [statsRes, revRes, goalRes, alertRes] = await Promise.all([
      window.gymAPI.getDashboardStats(),
      window.gymAPI.getRevenueChart(),
      window.gymAPI.getGoalDistribution(),
      window.gymAPI.getExpiringAlerts(),
    ]);

    renderKPIs(unwrapIpc(statsRes, {}));
    renderRevenueChart(unwrapIpc(revRes, []));
    renderGoalsChart(unwrapIpc(goalRes, []));
    renderExpirationAlerts(unwrapIpc(alertRes, []));
  } catch (err) {
    console.error('Failed to refresh dashboard:', err);
    showToast('error', 'خطأ', 'تعذّر تحديث إحصائيات لوحة التحكم');
  }
}

// ─── KPI Cards ───────────────────────────────────────────────────────────────
function renderKPIs(stats) {
  const activeEl     = document.getElementById('stat-members');
  const revenueEl    = document.getElementById('stat-revenue');
  const revenueSubEl = document.getElementById('stat-revenue-subs');
  const revenuePosEl = document.getElementById('stat-revenue-pos');
  const checkinEl    = document.getElementById('stat-attendance');
  const expiringEl   = document.getElementById('stat-expiring');
  const posTodayEl   = document.getElementById('stat-pos-today');

  if (activeEl)     activeEl.textContent     = stats.activeMembers ?? 0;
  if (revenueEl)    revenueEl.textContent    = `${Number(stats.monthlyRevenue || 0).toLocaleString('en-US')} DZD`;
  if (revenueSubEl) revenueSubEl.textContent = `${Number(stats.monthlySubRevenue || 0).toLocaleString('en-US')} DZD`;
  if (revenuePosEl) revenuePosEl.textContent = `${Number(stats.monthlyPosRevenue || 0).toLocaleString('en-US')} DZD`;
  if (checkinEl)    checkinEl.textContent    = stats.todayCheckins ?? 0;
  if (expiringEl)   expiringEl.textContent   = stats.expiringSoon ?? 0;
  if (posTodayEl)   posTodayEl.textContent   = `مبيعات اليوم (POS): ${Number(stats.todayPosRevenue || 0).toLocaleString('en-US')} DZD`;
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
  subGrad.addColorStop(0, 'rgba(34, 211, 238, 0.55)');
  subGrad.addColorStop(1, 'rgba(59, 130, 246, 0.08)');

  const posGrad = ctx.createLinearGradient(0, 0, 0, 260);
  posGrad.addColorStop(0, 'rgba(167, 139, 250, 0.6)');
  posGrad.addColorStop(1, 'rgba(124, 58, 237, 0.1)');

  const p = getChartPalette();

  _revenueChart = new window.Chart(ctx, {
    type: 'bar',
    data: {
      labels,
      datasets: [
        {
          label: 'الاشتراكات (DZD)',
          data: subData,
          backgroundColor: subGrad,
          borderColor: '#22d3ee',
          borderWidth: 1.5,
          borderRadius: 8,
          borderSkipped: false,
          maxBarThickness: 28,
        },
        {
          label: 'مبيعات POS (DZD)',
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

  const labels = rows.map((r) => GOAL_LABELS[r.goal] || r.goal);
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
            label: (item) => ` ${item.label}: ${item.raw} عضو`,
          },
        },
      },
    },
  });
}

// ─── Expiration Alerts Panel ─────────────────────────────────────────────────
function renderExpirationAlerts(alerts) {
  const listEl  = document.getElementById('expiry-alerts-list');
  const countEl = document.getElementById('expiry-alerts-count');
  if (!listEl) return;

  if (countEl) countEl.textContent = `${alerts.length} تنبيه`;

  if (!alerts.length) {
    listEl.innerHTML = `
      <div class="alerts-empty">
        <span class="alerts-empty-icon">✅</span>
        <p>جميع الاشتراكات في حالة ممتازة، لا توجد تنبيهات حالياً.</p>
      </div>
    `;
    return;
  }

  listEl.innerHTML = alerts.map((item) => {
    const isExpired = item.status === 'expired' || item.days_remaining < 0;
    const badgeText = isExpired
      ? `منتهي منذ ${Math.abs(item.days_remaining)} يوم`
      : item.days_remaining === 0
        ? 'ينتهي اليوم'
        : `متبقي ${item.days_remaining} يوم`;
    const badgeCls = isExpired ? 'badge-expired' : 'badge-warning';

    return `
      <div class="alert-row">
        ${renderAvatarHtml(item.full_name, item.photo_path, isExpired ? 'avatar-violet' : 'avatar-cyan')}
        <div class="alert-member">
          <div class="alert-name">${escHtml(item.full_name)}</div>
          <div class="alert-meta">
            <span>${escHtml(item.plan_name)}</span>
            <span>·</span>
            <span class="mono">${escHtml(item.phone || 'بدون هاتف')}</span>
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
            title="نسخ رسالة تذكير واتساب"
          >
            نسخ تذكير واتساب
          </button>
          <button
            class="glass-btn glass-btn-xs glass-btn-primary btn-alert-renew"
            type="button"
            data-id="${item.id}"
            data-name="${escAttr(item.full_name)}"
            title="تجديد الاشتراك"
          >
            تجديد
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
      showToast('success', 'تم النسخ', `تم نسخ رسالة التذكير الخاصة بـ ${name} إلى الحافظة`);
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
  return new Date(y, m - 1, 1).toLocaleDateString('ar-DZ-u-nu-latn', { month: 'short', year: '2-digit' });
}

function escHtml(v) {
  return String(v ?? '').replace(/[&<>"']/g, (c) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  }[c]));
}

function escAttr(v) {
  return String(v ?? '').replace(/"/g, '&quot;');
}
