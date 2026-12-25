const { getDb } = require('../database/db');
const ctx = require('./context');

function registerSubscriptionsIpc() {
  const { safeHandle, requireAuth, requireAdmin, recordAudit, autoExpire, PLAN_DAYS, notRenewedSql } = ctx;

  const DAYS_LEFT = `CAST(julianday(s.end_date)-julianday(date('now','localtime')) AS INTEGER)`;
  const FILTERS = {
    active:   `s.status='active' AND s.is_frozen=0 AND ${DAYS_LEFT} > 3`,
    expiring: `s.status='active' AND s.is_frozen=0 AND ${DAYS_LEFT} <= 3 AND ${notRenewedSql('s')}`,
    expired:  `s.status='expired'`,
    frozen:   `s.status='active' AND s.is_frozen=1`,
    debt:     `s.amount_due > 0`,
  };

  safeHandle('subs:get-all', (_, filter = 'all') => {
    const db = getDb();
    autoExpire(db);
    return db.prepare(`
      SELECT s.*, m.full_name, m.barcode AS member_barcode, m.photo_path,
        CAST(julianday(s.end_date)-julianday(date('now','localtime')) AS INTEGER) AS days_remaining
      FROM subscriptions s JOIN members m ON s.member_id=m.id
      ${FILTERS[filter] ? `WHERE ${FILTERS[filter]}` : ''}
      ORDER BY s.id DESC
    `).all();
  }, []);

  safeHandle('subscriptions:getPaginated', (_, params = {}) => {
    const db = getDb();
    autoExpire(db);
    const page = Math.max(1, parseInt(params?.page, 10) || 1);
    const pageSize = [10, 25, 50, 100].includes(Number(params?.pageSize)) ? Number(params.pageSize) : 25;
    const offset = (page - 1) * pageSize;
    const rawSearch = String(params?.search || '').trim();
    const statusFilter = String(params?.statusFilter || 'all').trim();

    const conds = [];
    const sqlParams = [];
    if (FILTERS[statusFilter]) conds.push(FILTERS[statusFilter]);
    if (rawSearch) {
      const q = `%${rawSearch}%`;
      conds.push(`(LOWER(m.full_name) LIKE LOWER(?) OR LOWER(COALESCE(m.phone,'')) LIKE LOWER(?) OR LOWER(COALESCE(m.barcode,'')) LIKE LOWER(?) OR LOWER(COALESCE(s.plan_name,'')) LIKE LOWER(?))`);
      sqlParams.push(q, q, q, q);
    }

    const whereSql = conds.length ? `WHERE ${conds.join(' AND ')}` : '';
    const total = db.prepare(`SELECT COUNT(*) AS total FROM subscriptions s JOIN members m ON s.member_id=m.id ${whereSql}`).get(...sqlParams).total;

    const sortDir = params?.sortDir === 'asc' ? 'ASC' : 'DESC';
    const sortBy = String(params?.sortBy || 'created');
    let orderBySql = `ORDER BY s.id ${sortDir}`;
    if (sortBy === 'name') {
      orderBySql = `ORDER BY LOWER(m.full_name) ${sortDir}, s.id ${sortDir}`;
    } else if (sortBy === 'end_date') {
      orderBySql = `ORDER BY s.end_date ${sortDir}, s.id ${sortDir}`;
    } else if (sortBy === 'start_date') {
      orderBySql = `ORDER BY s.start_date ${sortDir}, s.id ${sortDir}`;
    }

    const rows = db.prepare(`
      SELECT s.*, m.full_name, m.barcode AS member_barcode, m.photo_path,
        CAST(julianday(s.end_date)-julianday(date('now','localtime')) AS INTEGER) AS days_remaining
      FROM subscriptions s JOIN members m ON s.member_id=m.id
      ${whereSql}
      ${orderBySql}
      LIMIT ? OFFSET ?
    `).all(...sqlParams, pageSize, offset);

    return { rows, total, page, pageSize };
  });

  safeHandle('subs:get-by-member', (_, member_id) => {
    const db = getDb();
    autoExpire(db);
    return db.prepare(`SELECT *,CAST(julianday(end_date)-julianday(date('now','localtime')) AS INTEGER) AS days_remaining FROM subscriptions WHERE member_id=? ORDER BY id DESC`).all(Number(member_id));
  }, []);

  safeHandle('subs:add', (_, data) => {
    requireAuth();
    const memberId = Number(data?.member_id);
    if (!memberId) return { success: false, data: null, error: 'member_required' };

    const db = getDb();
    const days = data.plan_key === 'custom' ? Math.max(1, parseInt(data.custom_days, 10) || 30) : (PLAN_DAYS[data.plan_key] || 30);
    const validStart = /^\d{4}-\d{2}-\d{2}$/.test(String(data.start_date || '')) ? data.start_date : null;
    const startDate = validStart || db.prepare(`SELECT date('now','localtime') AS d`).get().d;
    const endDate = db.prepare(`SELECT date(?,'+' || ? || ' days') AS d`).get(startDate, days).d;
    const price = Math.max(0, parseFloat(data.price) || 0);
    const rawPaid = data.amount_paid !== undefined && data.amount_paid !== '' ? parseFloat(data.amount_paid) : price;
    const paid = Math.min(price, Math.max(0, isNaN(rawPaid) ? price : rawPaid));
    const due = Math.max(0, price - paid);
    const planName = String(data.plan_name || '').trim() || 'اشتراك';

    const sessionTrackingRow = db.prepare("SELECT value FROM settings WHERE key = 'enable_session_tracking'").get();
    const sessionTrackingOn = sessionTrackingRow?.value === '1';
    let sessionsTotal = null;
    let sessionsRemaining = null;
    if (sessionTrackingOn && !data.sessions_unlimited && data.sessions_total !== null && data.sessions_total !== undefined && data.sessions_total !== '') {
      const parsedSessions = parseInt(data.sessions_total, 10);
      if (Number.isFinite(parsedSessions) && parsedSessions > 0) {
        sessionsTotal = parsedSessions;
        sessionsRemaining = parsedSessions;
      }
    }

    const memberRow = db.prepare('SELECT full_name FROM members WHERE id = ?').get(memberId);
    if (!memberRow) return { success: false, data: null, error: 'member_not_found' };

    const today = db.prepare(`SELECT date('now','localtime') AS d`).get().d;
    const result = db.transaction(() => {
      autoExpire(db);
      // A renewal that starts later must not cancel the days the member has already paid for.
      if (startDate <= today) {
        db.prepare(`UPDATE subscriptions SET status='superseded' WHERE member_id=? AND status='active' AND start_date<=?`).run(memberId, today);
      }
      return db.prepare(`
        INSERT INTO subscriptions (member_id,plan_name,price,amount_paid,amount_due,start_date,end_date,status,sessions_total,sessions_remaining)
        VALUES (?,?,?,?,?,?,?,'active',?,?)
      `).run(memberId, planName, price, paid, due, startDate, endDate, sessionsTotal, sessionsRemaining);
    })();
    const dueText = due > 0 ? ` (Paid: ${paid} DZD, Debt: ${due} DZD)` : ` (Paid: ${paid} DZD)`;
    const sessText = sessionsTotal !== null ? ` · ${sessionsTotal} sessions` : '';
    recordAudit('SUBSCRIPTION', `${memberRow?.full_name || memberId} — ${planName}${dueText}${sessText}`);
    return { id: result.lastInsertRowid, end_date: endDate, amount_due: due };
  });

  safeHandle('subs:freeze', (_, subId) => {
    requireAuth();
    const db = getDb();
    const subInfo = db.prepare('SELECT s.plan_name, m.full_name FROM subscriptions s JOIN members m ON s.member_id=m.id WHERE s.id = ?').get(Number(subId));
    const r = db.prepare(`
      UPDATE subscriptions
      SET is_frozen = 1, frozen_start_date = date('now', 'localtime')
      WHERE id = ? AND status = 'active' AND is_frozen = 0
    `).run(Number(subId));
    if (r.changes > 0) recordAudit('FREEZE_RESUME', `Froze subscription: ${subInfo?.full_name || subId} (${subInfo?.plan_name || ''})`);
    return { changes: r.changes };
  });

  safeHandle('subs:unfreeze', (_, subId) => {
    requireAuth();
    const db = getDb();
    const sub = db.prepare('SELECT s.*, m.full_name FROM subscriptions s JOIN members m ON s.member_id=m.id WHERE s.id = ?').get(Number(subId));
    if (!sub || sub.is_frozen !== 1) return { changes: 0 };

    const frozenDaysRow = db.prepare(`
      SELECT MAX(0, CAST(julianday(date('now', 'localtime')) - julianday(COALESCE(?, date('now', 'localtime'))) AS INTEGER)) AS d
    `).get(sub.frozen_start_date);
    const frozenDays = frozenDaysRow?.d || 0;

    const newEnd = db.prepare(`SELECT date(?, '+' || ? || ' days') AS d`).get(sub.end_date, frozenDays).d;
    const r = db.prepare(`
      UPDATE subscriptions
      SET is_frozen = 0, frozen_start_date = NULL,
          total_frozen_days = total_frozen_days + ?,
          end_date = ?
      WHERE id = ?
    `).run(frozenDays, newEnd, sub.id);
    if (r.changes > 0) recordAudit('FREEZE_RESUME', `Resumed subscription: ${sub.full_name} (+${frozenDays}d -> ${newEnd})`);
    return { changes: r.changes, frozen_days: frozenDays, new_end_date: newEnd };
  });

  safeHandle('subs:settle-debt', (_, subId) => {
    requireAdmin();
    const db = getDb();
    const subInfo = db.prepare('SELECT s.amount_due, m.full_name FROM subscriptions s JOIN members m ON s.member_id=m.id WHERE s.id = ?').get(Number(subId));
    const r = db.prepare(`
      UPDATE subscriptions SET amount_paid = price, amount_due = 0 WHERE id = ?
    `).run(Number(subId));
    if (r.changes > 0) recordAudit('DEBT_SETTLED', `Settled debt for ${subInfo?.full_name || subId}: ${subInfo?.amount_due ?? 0} DZD`);
    return { changes: r.changes };
  });

  safeHandle('subs:delete', (_, id) => {
    requireAdmin();
    const db = getDb();
    const sub = db.prepare('SELECT s.plan_name, m.full_name FROM subscriptions s JOIN members m ON m.id=s.member_id WHERE s.id=?').get(Number(id));
    const r = db.prepare('DELETE FROM subscriptions WHERE id=?').run(Number(id));
    if (r.changes) recordAudit('SUBSCRIPTION_DELETE', `Deleted subscription ${sub?.plan_name || id} for ${sub?.full_name || 'unknown member'}`);
    return { changes: r.changes };
  });

  safeHandle('subs:rewardMember', (_, memberId) => {
    requireAdmin();
    const id = Number(memberId);
    if (!id) return { success: false, data: null, error: 'INVALID_MEMBER_ID' };
    const db = getDb();
    const member = db.prepare('SELECT id, full_name FROM members WHERE id = ?').get(id);
    if (!member) return { success: false, data: null, error: 'NOT_FOUND' };

    const sub = db.prepare(`
      SELECT * FROM subscriptions
      WHERE member_id = ? AND status = 'active' AND start_date <= date('now','localtime')
      ORDER BY end_date DESC, id DESC LIMIT 1
    `).get(id);
    if (!sub) return { success: false, data: null, error: 'NO_ACTIVE_SUB' };

    // One bonus per member per calendar month.
    const marked = db.prepare(`
      UPDATE members SET last_reward_month = strftime('%Y-%m','now','localtime')
      WHERE id = ? AND COALESCE(last_reward_month,'') <> strftime('%Y-%m','now','localtime')
    `).run(id);
    if (!marked.changes) return { success: false, data: null, error: 'ALREADY_REWARDED' };

    const sessionOn = db.prepare("SELECT value FROM settings WHERE key = 'enable_session_tracking'").get()?.value === '1';
    if (sessionOn && sub.sessions_total !== null && sub.sessions_total !== undefined) {
      db.prepare('UPDATE subscriptions SET sessions_total = sessions_total + 2, sessions_remaining = COALESCE(sessions_remaining, 0) + 2 WHERE id = ?').run(sub.id);
      recordAudit('SUBSCRIPTION', `Rewarded top member ${member.full_name}: +2 sessions`);
      return { rewarded: true, type: 'sessions', memberName: member.full_name };
    }

    // With a renewal already queued, extending the running one would only overlap it.
    db.prepare(`
      UPDATE subscriptions SET end_date = date(end_date, '+2 days')
      WHERE id = (SELECT id FROM subscriptions WHERE member_id = ? AND status = 'active' ORDER BY end_date DESC, id DESC LIMIT 1)
    `).run(id);
    recordAudit('SUBSCRIPTION', `Rewarded top member ${member.full_name}: +2 days`);
    return { rewarded: true, type: 'days', memberName: member.full_name };
  });
}

module.exports = { registerSubscriptionsIpc };
