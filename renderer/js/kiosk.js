// renderer/js/kiosk.js
// Customer-Facing Second Screen / Kiosk Display

let _idleTimer = null;

function escHtml(v) {
  return String(v ?? '').replace(/[&<>"']/g, (c) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  }[c]));
}

function updateKioskClocks() {
  const now = new Date();
  const time = now.toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit' });
  const date = now.toLocaleDateString('ar-DZ-u-nu-latn', { weekday: 'long', day: 'numeric', month: 'long' });
  const top = document.getElementById('kiosk-top-clock');
  const big = document.getElementById('kiosk-big-time');
  const dt = document.getElementById('kiosk-big-date');
  if (top) top.textContent = time;
  if (big) big.textContent = time;
  if (dt) dt.textContent = date;
}

function renderBranding(branding = {}) {
  const nameEl = document.getElementById('kiosk-gym-name');
  const logoEl = document.getElementById('kiosk-gym-logo');
  if (nameEl) nameEl.textContent = branding.gym_name || 'Smart Gym';
  if (logoEl) {
    if (branding.gym_logo) {
      logoEl.innerHTML = `<img src="${branding.gym_logo}" alt="Logo" />`;
    } else {
      logoEl.textContent = (branding.gym_name || 'SG').slice(0, 2).toUpperCase();
    }
  }
}

function renderLeaderboard(rows = []) {
  const listEl = document.getElementById('kiosk-lb-list');
  if (!listEl) return;
  if (!rows.length) {
    listEl.innerHTML = `<div style="color:#71717A;text-align:center;padding:18px;">لا توجد زيارات مسجلة هذا الشهر</div>`;
    return;
  }
  const rankClasses = ['rank-gold', 'rank-silver', 'rank-bronze'];
  listEl.innerHTML = rows.slice(0, 5).map((r, i) => `
    <div class="kiosk-lb-row">
      <div class="kiosk-lb-left">
        <span class="lb-rank-badge ${rankClasses[i] || 'rank-other'}">#${i + 1}</span>
        <span class="kiosk-lb-name">${escHtml(r.full_name)}</span>
      </div>
      <span class="kiosk-lb-meta">${r.visits} زيارة${r.streak > 1 ? ` · ${r.streak}d` : ''}</span>
    </div>
  `).join('');
}

function showCheckinCard(payload) {
  const idleEl = document.getElementById('kiosk-idle-view');
  const cardEl = document.getElementById('kiosk-checkin-view');
  if (!idleEl || !cardEl) return;

  const granted = payload?.status === 'granted';
  const member = payload?.member || {};
  const sub = payload?.subscription || {};
  const name = member.full_name || 'زائر / Guest';
  const initials = name.trim().split(/\s+/).slice(0, 2).map((w) => w[0] || '').join('').toUpperCase() || 'GY';
  const avatarHtml = member.photo_path
    ? `<img src="gym-photo://${encodeURIComponent(member.photo_path)}" alt="${escHtml(name)}" />`
    : escHtml(initials);

  let subDetail = '';
  if (granted && sub) {
    const sessOn = payload?.enable_session_tracking && sub.sessions_total !== null && sub.sessions_total !== undefined;
    if (sessOn) {
      subDetail = `المتبقي: ${sub.sessions_remaining ?? 0} / ${sub.sessions_total} حصة · Remaining: ${sub.sessions_remaining ?? 0} / ${sub.sessions_total}`;
    } else if (payload?.days_remaining !== undefined && payload?.days_remaining !== null) {
      subDetail = `المتبقي: ${payload.days_remaining} يوم · ${payload.days_remaining} days left`;
    }
  } else if (!granted) {
    const errMap = {
      not_found: 'البطاقة غير مسجلة · Card Not Found',
      no_active_sub: 'الاشتراك منتهي · Subscription Expired',
      not_started: 'الاشتراك لم يبدأ بعد · Not Started Yet',
      frozen: 'الاشتراك مجمّد · Subscription Frozen',
      no_sessions: 'انتهت الحصص (0 متبقي) · No Sessions Left',
      cooldown: 'تم تسجيل الدخول مسبقاً · Already Checked In',
    };
    subDetail = errMap[payload?.error] || 'الدخول مرفوض · Access Denied';
  }

  const debtWarn = granted && Number(sub?.amount_due || 0) > 0
    ? `<div class="kiosk-status-banner denied" style="font-size:0.9rem;padding:6px 14px;">مستحقات متبقية: ${Number(sub.amount_due).toLocaleString('en-US')} DZD</div>`
    : '';

  cardEl.className = `kiosk-checkin-card ${granted ? 'is-granted' : 'is-denied'}`;
  cardEl.innerHTML = `
    <div class="kiosk-avatar">${avatarHtml}</div>
    <h1 class="kiosk-member-name">${escHtml(name)}</h1>
    <div class="kiosk-status-banner ${granted ? 'granted' : 'denied'}">
      ${granted ? 'مرحباً بك · Access Granted' : 'تنبيه · Access Restricted'}
    </div>
    ${subDetail ? `<div class="kiosk-sub-info">${escHtml(subDetail)}</div>` : ''}
    ${debtWarn}
  `;

  idleEl.classList.add('hidden');
  cardEl.classList.remove('hidden');

  if (Array.isArray(payload?.leaderboard)) renderLeaderboard(payload.leaderboard);

  clearTimeout(_idleTimer);
  _idleTimer = setTimeout(() => {
    cardEl.classList.add('hidden');
    idleEl.classList.remove('hidden');
  }, 6000);
}

async function init() {
  updateKioskClocks();
  setInterval(updateKioskClocks, 1000);

  document.getElementById('kiosk-close-btn')?.addEventListener('click', () => window.close());

  if (window.gymAPI?.getKioskInitData) {
    try {
      const res = await window.gymAPI.getKioskInitData();
      const data = res?.data || res || {};
      renderBranding(data.branding || {});
      renderLeaderboard(data.leaderboard || []);
    } catch {}
  }

  window.gymAPI?.onKioskCheckin?.((payload) => showCheckinCard(payload));
  window.gymAPI?.onKioskBranding?.((branding) => renderBranding(branding || {}));
  window.gymAPI?.onKioskLeaderboard?.((rows) => renderLeaderboard(rows || []));
}

init();
