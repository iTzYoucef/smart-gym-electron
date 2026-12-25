const { getDb } = require('../database/db');
const doorService = require('../services/doorService');
const ctx = require('./context');

function registerAttendanceIpc() {
  const { safeHandle, requireAuth, requireAdmin, recordAudit, broadcastToKiosk, getMonthlyLeaderboard, currentSubIdSql } = ctx;

  safeHandle('attendance:check-in', async (_, barcode, options = {}) => {
    const operator = requireAuth();
    if (options?.override && operator.role !== 'admin') {
      const err = new Error('FORBIDDEN_ADMIN_ONLY');
      err.code = 'FORBIDDEN_ADMIN_ONLY';
      throw err;
    }
    const db = getDb();
    const override = Boolean(options?.override);
    const trimmed = String(barcode ?? '').trim();
    const sessionTrackingRow = db.prepare("SELECT value FROM settings WHERE key = 'enable_session_tracking'").get();
    const sessionTrackingOn = sessionTrackingRow?.value === '1';
    const emitKiosk = (payload) => {
      broadcastToKiosk('kiosk:showCheckin', {
        ...payload,
        enable_session_tracking: sessionTrackingOn,
      });
    };

    if (!trimmed) return { success: false, data: null, error: 'empty' };

    const member = db.prepare('SELECT * FROM members WHERE barcode=? OR nfc_uid=?').get(trimmed, trimmed);
    if (!member) {
      emitKiosk({ status: 'denied', error: 'not_found' });
      return { success: false, data: null, error: 'not_found' };
    }

    const sub = db.prepare(`
      SELECT *, CAST(julianday(end_date)-julianday(date('now','localtime')) AS INTEGER) AS days_remaining
      FROM subscriptions WHERE member_id=? AND status='active' AND start_date<=date('now','localtime') AND (is_frozen=1 OR end_date>=date('now','localtime'))
      ORDER BY is_frozen ASC, end_date DESC LIMIT 1`).get(member.id);
    const upcoming = sub ? null : db.prepare(`
      SELECT * FROM subscriptions WHERE member_id=? AND status='active' AND start_date>date('now','localtime')
      ORDER BY start_date ASC LIMIT 1`).get(member.id);
    if (upcoming) {
      emitKiosk({ status: 'denied', error: 'not_started', member, subscription: upcoming });
      return { success: false, data: null, error: 'not_started', member, subscription: upcoming };
    }
    if (!sub) {
      emitKiosk({ status: 'denied', error: 'no_active_sub', member });
      return { success: false, data: null, error: 'no_active_sub', member };
    }
    if (sub.is_frozen === 1) {
      emitKiosk({ status: 'denied', error: 'frozen', member, subscription: sub });
      return { success: false, data: null, error: 'frozen', member, subscription: sub };
    }

    const isSessionTracked = sessionTrackingOn && sub.sessions_total !== null && sub.sessions_total !== undefined;
    const noSessionsLeft = isSessionTracked && Number(sub.sessions_remaining ?? 0) <= 0;

    if (!override && noSessionsLeft) {
      emitKiosk({ status: 'denied', error: 'no_sessions', member, subscription: sub });
      return {
        success: false,
        data: null,
        error: 'no_sessions',
        member,
        subscription: sub,
      };
    }

    const cooldownRow = db.prepare("SELECT value FROM settings WHERE key = 'cooldown_hours'").get();
    const cooldownHours = Math.max(0, parseFloat(cooldownRow?.value ?? '24') || 0);

    if (!override && cooldownHours > 0) {
      const lastAtt = db.prepare(`
        SELECT check_in_time,
               (julianday(datetime('now','localtime')) - julianday(check_in_time)) * 24 AS hours_ago
        FROM attendance
        WHERE member_id = ?
        ORDER BY id DESC LIMIT 1
      `).get(member.id);

      if (lastAtt && lastAtt.hours_ago >= 0 && lastAtt.hours_ago < cooldownHours) {
        emitKiosk({ status: 'denied', error: 'cooldown', member, subscription: sub });
        return {
          success: false,
          data: null,
          error: 'cooldown',
          member,
          subscription: sub,
          last_checkin: lastAtt.check_in_time,
          hours_ago: Math.max(0, Math.floor(lastAtt.hours_ago)),
        };
      }
    }

    const staffName = operator?.full_name || null;
    const consumesSession = isSessionTracked && Number(sub.sessions_remaining ?? 0) > 0;
    db.transaction(() => {
      db.prepare(`INSERT INTO attendance (member_id,check_in_time,is_override,checked_in_by) VALUES (?,datetime('now','localtime'),?,?)`)
        .run(member.id, override ? 1 : 0, staffName);
      if (consumesSession) {
        db.prepare('UPDATE subscriptions SET sessions_remaining = MAX(0, COALESCE(sessions_remaining, 0) - 1) WHERE id = ?').run(sub.id);
      }
    })();
    if (consumesSession) sub.sessions_remaining = Number(sub.sessions_remaining) - 1;

    if (override) {
      const reason = noSessionsLeft ? 'Manual session-limit override (0 remaining)' : 'Manual cooldown override';
      recordAudit('CHECKIN_OVERRIDE', `${reason}: ${member.full_name} (${member.barcode})`);
    }
    const door = await doorService.unlockDoor();
    const leaderboard = getMonthlyLeaderboard(db);
    emitKiosk({
      status: 'granted',
      member,
      subscription: sub,
      days_remaining: sub.days_remaining,
      leaderboard,
    });
    return {
      success: true,
      member,
      subscription: sub,
      days_remaining: sub.days_remaining,
      door,
      is_override: override,
    };
  });

  safeHandle('attendance:get-today', () =>
    getDb().prepare(`
      SELECT a.id,a.member_id,a.check_in_time,a.is_override,a.checked_in_by,m.full_name,m.barcode,m.gender,m.photo_path,
             s.sessions_total, s.sessions_remaining,
             CAST(julianday(s.end_date) - julianday(date('now','localtime')) AS INTEGER) AS days_remaining
      FROM attendance a
      JOIN members m ON a.member_id=m.id
      LEFT JOIN subscriptions s ON s.status = 'active' AND s.id = ${currentSubIdSql('m.id')}
      WHERE date(a.check_in_time)=date('now','localtime') ORDER BY a.check_in_time DESC
    `).all(), []);

  safeHandle('attendance:day-pass', async (_, data) => {
    const operator = requireAuth();
    const db = getDb();
    const guestName = String(data?.guest_name || '').trim() || 'زائر - حصة واحدة';
    const price = Math.max(0, parseFloat(data?.price) || 0);
    const staffName = operator?.full_name || null;
    const res = db.prepare(`
      INSERT INTO day_passes (guest_name, price, pass_date, created_by)
      VALUES (?, ?, datetime('now', 'localtime'), ?)
    `).run(guestName, price, staffName);
    const door = await doorService.unlockDoor();
    recordAudit('DAY_PASS', `Day pass: ${guestName} — ${price} DZD`);
    broadcastToKiosk('kiosk:showCheckin', {
      status: 'granted',
      member: { full_name: guestName },
      subscription: { plan_name: 'Day Pass' },
      days_remaining: 1,
    });
    return {
      id: res.lastInsertRowid,
      guest_name: guestName,
      price,
      door,
    };
  });

  safeHandle('attendance:undo-day-pass', (_, id) => {
    const admin = requireAdmin();
    const db = getDb();
    const pass = db.prepare('SELECT guest_name, price FROM day_passes WHERE id=? AND voided_at IS NULL').get(Number(id));
    const r = db.prepare("UPDATE day_passes SET voided_at=datetime('now','localtime'), voided_by=? WHERE id=? AND voided_at IS NULL").run(admin.full_name, Number(id));
    if (r.changes && pass) recordAudit('DAY_PASS_VOID', `Voided day pass for ${pass.guest_name} (${pass.price} DZD, id ${id})`);
    return { changes: r.changes };
  });
}

module.exports = { registerAttendanceIpc };
