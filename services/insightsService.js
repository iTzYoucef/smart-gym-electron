// services/insightsService.js
// Offline insights: churn-risk scoring and the daily brief. Transparent rules, no network.
// Every function takes the reference day so results are reproducible and testable.

const DAY_MS = 86400000;
const HIGH_RISK = 60;
const MEDIUM_RISK = 35;
const CONTACT_PAUSE_DAYS = 7;
const LOW_STOCK = 5; // same threshold as the POS screen

const toDay = (iso) => Math.round(Date.parse(`${String(iso).slice(0, 10)}T00:00:00Z`) / DAY_MS);
const clamp = (v, min = 0, max = 1) => Math.min(max, Math.max(min, v));

/**
 * Scores one member (0-100) and explains the score.
 * @param {object} m
 * @param {number[]} m.visits     sorted distinct visit days (day numbers), recent history
 * @param {number}   m.openSince  days the gym was open since the last visit (or since the start)
 * @param {number}   m.today      reference day number
 * @returns {{score:number, level:'high'|'medium'|'low', reasons:{code:string,n?:number}[]}}
 */
function scoreMember({ visits, openSince, today, daysToEnd, renewed, subsCount, amountDue }) {
  let score = 0;
  const reasons = [];
  const add = (points, code, n) => {
    const p = Math.round(points);
    if (p <= 0) return;
    score += p;
    reasons.push({ code, n, points: p });
  };

  if (!visits.length) {
    // Paid but never came: the strongest early sign, after one week.
    if (openSince >= 7) add(45 + 20 * clamp((openSince - 7) / 14), 'never_came', openSince);
  } else {
    // Absence compared with this member's own rhythm.
    const last = visits[visits.length - 1];
    const regular = visits.length >= 3;
    const gap = regular ? Math.max(1.5, (last - visits[0]) / (visits.length - 1)) : 4;
    if (openSince >= 5) add(50 * clamp((openSince / gap - 1.5) / 3), 'absent', openSince);

    // Fewer visits in the last two weeks than in the month before.
    const recent = visits.filter((d) => d > today - 14).length;
    const before = visits.filter((d) => d <= today - 14 && d > today - 42).length / 2;
    if (before >= 1.5) add(20 * clamp((before - recent) / before), 'declining', Math.round((1 - recent / before) * 100));
  }

  // These only matter once attendance already looks bad.
  if (score > 0) {
    if (!renewed && daysToEnd <= 7) add(15, 'ending', daysToEnd);
    if (subsCount <= 1) add(8, 'first_sub');
    if (amountDue > 0) add(7, 'debt', amountDue);
  }

  score = Math.min(100, score);
  reasons.sort((a, b) => b.points - a.points);
  return {
    score,
    level: score >= HIGH_RISK ? 'high' : score >= MEDIUM_RISK ? 'medium' : 'low',
    reasons: reasons.map(({ code, n }) => ({ code, n })),
  };
}

/** Members with a running subscription who are likely to leave, most at risk first. */
function getChurnRisk(db, { today, limit = 30 } = {}) {
  const day = today || db.prepare("SELECT date('now','localtime') AS d").get().d;
  const todayN = toDay(day);

  const members = db.prepare(`
    SELECT m.id, m.full_name, m.phone, m.barcode, m.photo_path,
           s.plan_name, s.start_date, s.end_date, s.amount_due,
           (SELECT COUNT(*) FROM subscriptions x WHERE x.member_id = m.id AND x.start_date <= @day) AS subs_count,
           EXISTS (SELECT 1 FROM subscriptions n WHERE n.member_id = m.id AND n.status = 'active' AND n.end_date > s.end_date) AS renewed,
           (SELECT MAX(contacted_at) FROM member_followups f WHERE f.member_id = m.id) AS contacted_at
    FROM members m
    JOIN subscriptions s ON s.id = (
      SELECT c.id FROM subscriptions c
      WHERE c.member_id = m.id AND c.status IN ('active','expired')
        AND c.start_date <= @day AND c.end_date >= @day
      ORDER BY c.end_date DESC, c.id DESC LIMIT 1
    )
    WHERE s.is_frozen = 0
  `).all({ day });

  // 120 days cover the rhythm of a regular member and keep the scan short.
  const visitsByMember = new Map();
  const openDays = new Set();
  for (const r of db.prepare(`
    SELECT DISTINCT member_id, date(check_in_time) AS d FROM attendance
    WHERE date(check_in_time) BETWEEN date(@day, '-120 days') AND @day
    ORDER BY d ASC
  `).all({ day })) {
    const n = toDay(r.d);
    openDays.add(n);
    if (!visitsByMember.has(r.member_id)) visitsByMember.set(r.member_id, []);
    visitsByMember.get(r.member_id).push(n);
  }
  // Days on which nobody came (closure, holiday) are not counted as absence.
  const openSorted = [...openDays].sort((a, b) => a - b);
  const openAfter = (n) => {
    let lo = 0;
    let hi = openSorted.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (openSorted[mid] <= n) lo = mid + 1; else hi = mid;
    }
    return openSorted.length - lo;
  };

  const rows = [];
  for (const m of members) {
    const visits = visitsByMember.get(m.id) || [];
    const startN = toDay(m.start_date);
    // After a break, absence counts from the new subscription, not from the old visits.
    const reference = Math.max(visits.length ? visits[visits.length - 1] : 0, startN - 1);
    const risk = scoreMember({
      visits,
      openSince: openAfter(reference),
      today: todayN,
      daysToEnd: toDay(m.end_date) - todayN,
      renewed: Boolean(m.renewed),
      subsCount: m.subs_count,
      amountDue: Number(m.amount_due || 0),
    });
    if (risk.level === 'low') continue;
    const contactedDaysAgo = m.contacted_at ? todayN - toDay(m.contacted_at) : null;
    rows.push({
      id: m.id,
      full_name: m.full_name,
      phone: m.phone,
      barcode: m.barcode,
      photo_path: m.photo_path,
      last_visit: visits.length ? new Date(visits[visits.length - 1] * DAY_MS).toISOString().slice(0, 10) : null,
      contacted_days_ago: contactedDaysAgo,
      recently_contacted: contactedDaysAgo !== null && contactedDaysAgo < CONTACT_PAUSE_DAYS,
      open_since: openAfter(reference),
      ...risk,
    });
  }

  // Not yet contacted first; for equal scores, whoever left most recently is easier to win back.
  rows.sort((a, b) => (a.recently_contacted - b.recently_contacted)
    || (b.score - a.score) || (a.open_since - b.open_since) || (a.id - b.id));

  return {
    total: rows.length,
    high: rows.filter((r) => r.level === 'high').length,
    to_contact: rows.filter((r) => r.level === 'high' && !r.recently_contacted).length,
    rows: rows.slice(0, limit),
  };
}

function getRevenueOn(db, day) {
  return db.prepare(`
    SELECT (SELECT COALESCE(SUM(amount_paid),0) FROM subscriptions WHERE start_date = @day)
         + (SELECT COALESCE(SUM(total_price),0) FROM sales WHERE date(sale_date) = @day)
         + (SELECT COALESCE(SUM(price),0) FROM day_passes WHERE date(pass_date) = @day AND voided_at IS NULL) AS r
  `).get({ day }).r;
}

/**
 * The daily brief: yesterday compared with the same weekday, today's work, and anything unusual.
 * Money and staff activity are included for admins only.
 */
function getDailyBrief(db, { today, admin = false } = {}) {
  const day = today || db.prepare("SELECT date('now','localtime') AS d").get().d;
  const shift = (n) => db.prepare('SELECT date(?, ?) AS d').get(day, `${n} days`).d;
  const yesterday = shift(-1);
  const sameWeekdays = [-8, -15, -22, -29].map(shift);

  const visitsOn = db.prepare('SELECT COUNT(*) AS c FROM attendance WHERE date(check_in_time) = ?');
  const compare = (value, history) => {
    const known = history.filter((v) => v > 0);
    if (known.length < 2) return { value, usual: null, diff_pct: null }; // too little history to judge
    const usual = known.reduce((a, b) => a + b, 0) / known.length;
    return { value, usual: Math.round(usual), diff_pct: Math.round(((value - usual) / usual) * 100) };
  };

  const brief = {
    date: day,
    yesterday,
    visits: compare(visitsOn.get(yesterday).c, sameWeekdays.map((d) => visitsOn.get(d).c)),
    expiring_today: db.prepare(`
      SELECT COUNT(*) AS c FROM subscriptions s
      WHERE s.status = 'active' AND s.is_frozen = 0 AND s.end_date = ?
        AND NOT EXISTS (SELECT 1 FROM subscriptions n WHERE n.member_id = s.member_id AND n.status = 'active' AND n.end_date > s.end_date)
    `).get(day).c,
    low_stock: db.prepare(`
      SELECT name, stock_qty FROM products WHERE is_active = 1 AND stock_qty <= ? ORDER BY stock_qty ASC, name ASC LIMIT 5
    `).all(LOW_STOCK),
  };
  if (!admin) return brief;

  brief.revenue = compare(getRevenueOn(db, yesterday), sameWeekdays.map((d) => getRevenueOn(db, d)));

  // Sensitive staff actions: yesterday against the daily average of the 28 days before.
  const actions = db.prepare(`
    SELECT action_type AS type,
           SUM(date(created_at) = @yesterday) AS n,
           SUM(date(created_at) < @yesterday) / 28.0 AS avg
    FROM audit_logs
    WHERE date(created_at) BETWEEN date(@yesterday, '-28 days') AND @yesterday
      AND action_type IN ('CHECKIN_OVERRIDE','DAY_PASS_VOID','SUBSCRIPTION_DELETE','MEMBER_DELETE','DOOR_TEST_UNLOCK')
    GROUP BY action_type
  `).all({ yesterday });
  brief.unusual = actions
    .filter((a) => a.n >= 3 && a.n >= a.avg * 2)
    .map((a) => ({ type: a.type, n: a.n, usual: Math.round(a.avg * 10) / 10 }));

  const setting = (key) => db.prepare('SELECT value FROM settings WHERE key = ?').get(key)?.value;
  const lastBackup = Date.parse(setting('last_auto_backup_at') || '');
  const backupAge = Number.isFinite(lastBackup) ? Math.floor((Date.now() - lastBackup) / DAY_MS) : null;
  brief.backup_days_ago = backupAge;
  brief.backup_late = backupAge === null || backupAge >= 7;
  return brief;
}

module.exports = { scoreMember, getChurnRisk, getDailyBrief };
