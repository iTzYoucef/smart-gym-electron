const { getDb, hashPassword, verifyPassword } = require('../database/db');
const ctx = require('./context');

function getSessionConfig(db) {
  const rows = db.prepare("SELECT key, value FROM settings WHERE key IN ('session_duration_minutes', 'idle_lock_minutes', 'reopen_behavior')").all();
  const cfg = { session_duration_minutes: 480, idle_lock_minutes: 10, reopen_behavior: 'direct' };
  for (const r of rows) {
    if (r.key === 'session_duration_minutes') cfg.session_duration_minutes = Math.max(0, parseInt(r.value, 10) || 0);
    else if (r.key === 'idle_lock_minutes') cfg.idle_lock_minutes = Math.max(0, parseInt(r.value, 10) || 0);
    else if (r.key === 'reopen_behavior') cfg.reopen_behavior = r.value === 'password_only' ? 'password_only' : 'direct';
  }
  return cfg;
}

/** True while the admin account still uses the password shipped with the app. */
function usesDefaultPassword(user) {
  return user.role === 'admin' && verifyPassword('admin123', user.password_hash);
}

function registerAuthIpc() {
  const { safeHandle, requireAuth, requireAdmin, recordAudit } = ctx;

  safeHandle('auth:login', (_, creds) => {
    const username = String(creds?.username || '').trim();
    const password = String(creds?.password || '');
    if (!username || !password) {
      return { success: false, data: null, error: 'MISSING_CREDENTIALS' };
    }

    const db = getDb();
    const user = db.prepare('SELECT * FROM users WHERE LOWER(username) = LOWER(?)').get(username);
    if (!user || !verifyPassword(password, user.password_hash)) {
      return { success: false, data: null, error: 'INVALID_CREDENTIALS' };
    }
    if (user.is_active !== 1) {
      return { success: false, data: null, error: 'ACCOUNT_DISABLED' };
    }

    const currentUser = {
      id: user.id,
      full_name: user.full_name,
      username: user.username,
      role: user.role,
    };
    ctx.setCurrentUser(currentUser);

    const cfg = getSessionConfig(db);
    let expiresAt = null;
    if (cfg.session_duration_minutes > 0) {
      expiresAt = Date.now() + cfg.session_duration_minutes * 60 * 1000;
      const payload = JSON.stringify({
        userId: user.id,
        username: user.username,
        role: user.role,
        fullName: user.full_name,
        loginTimestamp: Date.now(),
        expiresAt,
      });
      db.prepare('INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)').run('active_session', payload);
    } else {
      db.prepare("DELETE FROM settings WHERE key = 'active_session'").run();
    }

    recordAudit('SESSION_START', `Session started: ${user.username}`);
    return {
      success: true,
      user: currentUser,
      session: {
        expiresAt,
        idleLockMinutes: cfg.idle_lock_minutes,
        reopenBehavior: cfg.reopen_behavior,
        defaultPassword: user.role === 'admin' && password === 'admin123',
      },
    };
  });

  safeHandle('auth:logout', () => {
    const db = getDb();
    const currentUser = ctx.getCurrentUser();
    if (currentUser) recordAudit('AUTH', `Logout: ${currentUser.username}`);
    ctx.setCurrentUser(null);
    db.prepare("DELETE FROM settings WHERE key = 'active_session'").run();
    return { loggedOut: true };
  });

  safeHandle('auth:restoreSession', () => {
    const db = getDb();
    const row = db.prepare("SELECT value FROM settings WHERE key = 'active_session'").get();
    if (!row?.value) return { restored: false };
    let sess = null;
    try { sess = JSON.parse(row.value); } catch { sess = null; }
    if (!sess || !sess.userId || !sess.expiresAt || Date.now() >= Number(sess.expiresAt)) {
      db.prepare("DELETE FROM settings WHERE key = 'active_session'").run();
      return { restored: false };
    }

    const user = db.prepare('SELECT id, full_name, username, role, is_active, password_hash FROM users WHERE id = ?').get(Number(sess.userId));
    if (!user || user.is_active !== 1) {
      db.prepare("DELETE FROM settings WHERE key = 'active_session'").run();
      return { restored: false };
    }

    const cfg = getSessionConfig(db);
    const currentUser = {
      id: user.id,
      full_name: user.full_name,
      username: user.username,
      role: user.role,
    };
    ctx.setCurrentUser(currentUser);
    return {
      restored: true,
      user: currentUser,
      expiresAt: Number(sess.expiresAt),
      idleLockMinutes: cfg.idle_lock_minutes,
      reopenBehavior: cfg.reopen_behavior,
      defaultPassword: usesDefaultPassword(user),
    };
  });

  safeHandle('auth:expireSession', () => {
    const db = getDb();
    const currentUser = ctx.getCurrentUser();
    if (currentUser) recordAudit('SESSION_EXPIRED', `Session expired: ${currentUser.username}`);
    ctx.setCurrentUser(null);
    db.prepare("DELETE FROM settings WHERE key = 'active_session'").run();
    return { expired: true };
  });

  safeHandle('auth:get-current-user', () => ({ user: ctx.getCurrentUser() }));

  safeHandle('auth:verifyCurrentPassword', (_, password) => {
    const user = requireAuth();
    const row = getDb().prepare('SELECT password_hash FROM users WHERE id = ?').get(user.id);
    if (!row || !verifyPassword(String(password || ''), row.password_hash)) {
      return { valid: false };
    }
    return { valid: true };
  });

  safeHandle('users:get-all', () => {
    requireAdmin();
    return getDb().prepare(`
      SELECT id, full_name, username, role, is_active, created_at
      FROM users
      ORDER BY CASE WHEN role = 'admin' THEN 0 ELSE 1 END, id DESC
    `).all();
  }, []);

  safeHandle('users:create-coach', (_, data) => {
    requireAdmin();
    const fullName = String(data?.full_name || '').trim();
    const username = String(data?.username || '').trim();
    const password = String(data?.password || '');

    if (!fullName || !username || password.length < 4) {
      return { success: false, data: null, error: 'INVALID_USER_DATA' };
    }
    if (data?.role && data.role !== 'coach') {
      return { success: false, data: null, error: 'ONLY_ONE_ADMIN_ALLOWED' };
    }

    const db = getDb();
    const exists = db.prepare('SELECT id FROM users WHERE LOWER(username) = LOWER(?)').get(username);
    if (exists) {
      return { success: false, data: null, error: 'USERNAME_EXISTS' };
    }

    const res = db.prepare(`
      INSERT INTO users (full_name, username, password_hash, role, is_active)
      VALUES (?, ?, ?, 'coach', 1)
    `).run(fullName, username, hashPassword(password));
    recordAudit('AUTH', `Created coach: ${fullName} (${username})`);
    return { id: res.lastInsertRowid };
  });

  safeHandle('users:toggle-active', (_, userId) => {
    requireAdmin();
    const db = getDb();
    const target = db.prepare('SELECT id, full_name, role, is_active FROM users WHERE id = ?').get(Number(userId));
    if (!target) return { success: false, data: null, error: 'USER_NOT_FOUND' };
    if (target.role === 'admin') return { success: false, data: null, error: 'CANNOT_DISABLE_ADMIN' };

    const nextActive = target.is_active === 1 ? 0 : 1;
    db.prepare('UPDATE users SET is_active = ? WHERE id = ?').run(nextActive, target.id);
    recordAudit('AUTH', `${nextActive ? 'Activated' : 'Deactivated'} coach: ${target.full_name}`);
    return { is_active: nextActive };
  });

  safeHandle('users:reset-password', (_, data) => {
    requireAdmin();
    const id = Number(data?.id);
    const newPassword = String(data?.newPassword || '');
    if (!id || newPassword.length < 4) {
      return { success: false, data: null, error: 'INVALID_PASSWORD' };
    }
    const db = getDb();
    const target = db.prepare('SELECT id, full_name, role FROM users WHERE id = ?').get(id);
    if (!target || target.role !== 'coach') {
      return { success: false, data: null, error: 'COACH_NOT_FOUND' };
    }
    db.prepare('UPDATE users SET password_hash = ? WHERE id = ?').run(hashPassword(newPassword), id);
    recordAudit('AUTH', `Reset password for coach: ${target.full_name}`);
    return { updated: true };
  });

  safeHandle('users:delete-coach', (_, userId) => {
    requireAdmin();
    const db = getDb();
    const target = db.prepare('SELECT id, full_name, role FROM users WHERE id = ?').get(Number(userId));
    if (!target) return { success: false, data: null, error: 'USER_NOT_FOUND' };
    if (target.role === 'admin') return { success: false, data: null, error: 'CANNOT_DELETE_ADMIN' };
    const r = db.prepare("DELETE FROM users WHERE id = ? AND role = 'coach'").run(target.id);
    if (r.changes > 0) recordAudit('AUTH', `Deleted coach: ${target.full_name}`);
    return { changes: r.changes };
  });

  safeHandle('users:change-admin-password', (_, data) => {
    const admin = requireAdmin();
    const currentPassword = String(data?.currentPassword || '');
    const newPassword = String(data?.newPassword || '');
    if (newPassword.length < 4) {
      return { success: false, data: null, error: 'INVALID_PASSWORD' };
    }
    const db = getDb();
    const row = db.prepare('SELECT * FROM users WHERE id = ? AND role = ?').get(admin.id, 'admin');
    if (!row || !verifyPassword(currentPassword, row.password_hash)) {
      return { success: false, data: null, error: 'INVALID_CURRENT_PASSWORD' };
    }
    db.prepare('UPDATE users SET password_hash = ? WHERE id = ?').run(hashPassword(newPassword), row.id);
    recordAudit('AUTH', 'Admin password changed');
    return { updated: true };
  });
}

module.exports = { registerAuthIpc };
