const path = require('path');
const fs = require('fs');
const { app, BrowserWindow, ipcMain } = require('electron');
const { getDb, logAudit } = require('../database/db');

let mainWindow = null;
let kioskWindow = null;
let currentUser = null;

const PLAN_DAYS = { '1month': 30, '3months': 90, '6months': 180, '1year': 365, 'VIP': 365 };

const PUBLIC_CHANNELS = new Set([
  'app:get-info',
  'settings:getBranding',
  'settings:get-api-key-status',
  'hardware:get-status',
  'auth:login',
  'auth:logout',
  'auth:restoreSession',
  'auth:expireSession',
  'auth:get-current-user',
  'kiosk:getInitData',
]);

function setMainWindow(win) {
  mainWindow = win;
}

function getMainWindow() {
  return mainWindow;
}

function setKioskWindow(win) {
  kioskWindow = win;
}

function getKioskWindow() {
  return kioskWindow;
}

function createKioskWindow() {
  if (kioskWindow && !kioskWindow.isDestroyed()) {
    kioskWindow.focus();
    return kioskWindow;
  }
  kioskWindow = new BrowserWindow({
    width: 960,
    height: 680,
    minWidth: 640,
    minHeight: 480,
    frame: false,
    backgroundColor: '#111215',
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, '..', 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
      allowRunningInsecureContent: false,
    },
  });
  kioskWindow.loadFile(path.join(__dirname, '..', 'renderer', 'kiosk.html'));
  kioskWindow.on('closed', () => { kioskWindow = null; });
  return kioskWindow;
}

function broadcastToKiosk(channel, payload) {
  if (kioskWindow && !kioskWindow.isDestroyed()) {
    kioskWindow.webContents.send(channel, payload);
  }
}

function getCurrentUser() {
  return currentUser;
}

function setCurrentUser(user) {
  currentUser = user;
}

function getActiveDbPath() {
  return app.isPackaged
    ? path.join(app.getPath('userData'), 'gym.db')
    : path.join(__dirname, '..', 'gym.db');
}

function getDefaultBackupFolder() {
  return path.join(app.getPath('userData'), 'backups');
}

function getPhotosDir() {
  const dir = path.join(app.getPath('userData'), 'member_photos');
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

function generateBarcode() {
  const ts = Date.now().toString().slice(-7);
  const rnd = String(Math.floor(Math.random() * 1000)).padStart(3, '0');
  return ts + rnd;
}

function requireAuth() {
  if (!currentUser) {
    const err = new Error('UNAUTHORIZED');
    err.code = 'UNAUTHORIZED';
    throw err;
  }
  return currentUser;
}

function requireAdmin() {
  const user = requireAuth();
  if (user.role !== 'admin') {
    const err = new Error('FORBIDDEN_ADMIN_ONLY');
    err.code = 'FORBIDDEN_ADMIN_ONLY';
    throw err;
  }
  return user;
}

function recordAudit(actionType, details, userOverride = null) {
  const u = userOverride || currentUser;
  logAudit({
    userName: u?.full_name || u?.username || 'System',
    userRole: u?.role || 'system',
    actionType,
    details,
  });
}

function safeHandle(channel, handler, fallbackData = null) {
  ipcMain.handle(channel, async (event, ...args) => {
    try {
      if (!PUBLIC_CHANNELS.has(channel)) requireAuth();
      const res = await handler(event, ...args);
      if (res && typeof res === 'object' && !Array.isArray(res) && 'success' in res) {
        // Always expose `data` so renderer-side unwrapIpc() sees the payload of successful calls.
        return res.success && !('data' in res) ? { ...res, data: { ...res } } : res;
      }
      if (Array.isArray(res)) {
        return { success: true, data: res };
      }
      return { success: true, data: res, ...(res && typeof res === 'object' ? res : {}) };
    } catch (err) {
      console.error(`[IPC Error] ${channel}:`, err);
      return {
        success: false,
        data: fallbackData,
        error: err?.code || err?.message || 'INTERNAL_ERROR',
      };
    }
  });
}

/** Local calendar date (YYYY-MM-DD); toISOString() would give the UTC day. */
function localDateStr(d = new Date()) {
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

/**
 * SQL subquery picking the subscription that represents a member right now:
 * a running one first, then an upcoming one, then the most recently expired one.
 */
const currentSubIdSql = (memberIdExpr) => `(
  SELECT cs.id FROM subscriptions cs
  WHERE cs.member_id = ${memberIdExpr} AND cs.status IN ('active','expired')
  ORDER BY CASE WHEN cs.status = 'active' THEN 0 ELSE 1 END,
           CASE WHEN cs.start_date <= date('now','localtime') THEN 0 ELSE 1 END,
           cs.end_date DESC, cs.id DESC
  LIMIT 1
)`;

/** SQL condition: the member has not renewed past subscription `alias`. */
const notRenewedSql = (alias) => `NOT EXISTS (
  SELECT 1 FROM subscriptions nx
  WHERE nx.member_id = ${alias}.member_id AND nx.id <> ${alias}.id
    AND nx.status IN ('active','expired') AND nx.end_date > ${alias}.end_date
)`;

const SUB_STATUS_CASE = `CASE
        WHEN s.end_date IS NULL THEN 'none'
        WHEN s.is_frozen = 1 THEN 'frozen'
        WHEN s.end_date < date('now', 'localtime') THEN 'expired'
        WHEN s.start_date > date('now', 'localtime') THEN 'scheduled'
        WHEN CAST(julianday(s.end_date) - julianday(date('now', 'localtime')) AS INTEGER) <= 3 THEN 'expiring'
        ELSE 'active'
      END`;

function autoExpire(db) {
  db.prepare(`UPDATE subscriptions SET status='expired' WHERE status='active' AND is_frozen=0 AND end_date < date('now', 'localtime')`).run();
}

function memberSubSelect(whereClause = '', params = []) {
  const db = getDb();
  return db.prepare(`
    SELECT m.*,
      s.plan_name AS sub_plan, s.end_date AS sub_end_date, s.price AS sub_price,
      s.amount_paid AS sub_amount_paid, s.amount_due AS sub_amount_due, s.is_frozen AS sub_is_frozen,
      s.sessions_total AS sub_sessions_total, s.sessions_remaining AS sub_sessions_remaining,
      CAST(julianday(s.end_date) - julianday(date('now', 'localtime')) AS INTEGER) AS days_remaining,
      s.start_date AS sub_start_date,
      ${SUB_STATUS_CASE} AS subscription_status
    FROM members m
    LEFT JOIN subscriptions s ON s.id = ${currentSubIdSql('m.id')}
    ${whereClause}
    ORDER BY m.id DESC
  `).all(...params);
}

function getMonthlyLeaderboard(db) {
  const rows = db.prepare(`
    SELECT m.id, m.full_name, m.barcode, m.photo_path,
           COUNT(a.id) AS visits, MAX(a.check_in_time) AS last_visit
    FROM attendance a
    JOIN members m ON a.member_id = m.id
    WHERE strftime('%Y-%m', a.check_in_time) = strftime('%Y-%m', 'now', 'localtime')
    GROUP BY m.id
    ORDER BY visits DESC, last_visit DESC
    LIMIT 5
  `).all();

  const today = db.prepare("SELECT date('now', 'localtime') AS d").get().d;
  const yesterday = db.prepare("SELECT date('now', 'localtime', '-1 day') AS d").get().d;
  const dateStmt = db.prepare('SELECT DISTINCT date(check_in_time) AS d FROM attendance WHERE member_id = ? ORDER BY d DESC LIMIT 60');

  return rows.map((r) => {
    const dates = dateStmt.all(r.id).map((x) => x.d).filter(Boolean);
    let streak = 0;
    if (dates.length && (dates[0] === today || dates[0] === yesterday)) {
      let expected = dates[0];
      for (const d of dates) {
        if (d === expected) {
          streak++;
          const prev = new Date(`${expected}T12:00:00`);
          prev.setDate(prev.getDate() - 1);
          expected = localDateStr(prev);
        } else {
          break;
        }
      }
    }
    return { ...r, streak };
  });
}

module.exports = {
  localDateStr,
  currentSubIdSql,
  notRenewedSql,
  SUB_STATUS_CASE,
  PLAN_DAYS,
  setMainWindow,
  getMainWindow,
  setKioskWindow,
  getKioskWindow,
  createKioskWindow,
  broadcastToKiosk,
  getCurrentUser,
  setCurrentUser,
  getActiveDbPath,
  getDefaultBackupFolder,
  getPhotosDir,
  generateBarcode,
  requireAuth,
  requireAdmin,
  recordAudit,
  safeHandle,
  autoExpire,
  memberSubSelect,
  getMonthlyLeaderboard,
};
