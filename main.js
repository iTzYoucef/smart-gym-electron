require('dotenv').config();

const path = require('path');
const fs   = require('fs');
const { pathToFileURL } = require('url');
const { app, BrowserWindow, ipcMain, dialog, protocol, net } = require('electron');
const { initDatabase, getDb, closeDatabase, hashPassword, verifyPassword, logAudit } = require('./database/db');
const geminiService = require('./services/geminiService');
const { exportPlanToPdf } = require('./services/pdfService');
const doorService = require('./services/doorService');
const nfcService = require('./services/nfcService');

let mainWindow = null;
let kioskWindow = null;
let currentUser = null;

// Register custom scheme for serving local member photos securely
protocol.registerSchemesAsPrivileged([
  {
    scheme: 'gym-photo',
    privileges: { standard: true, secure: true, supportFetchAPI: true },
  },
]);

function getActiveDbPath() {
  return app.isPackaged
    ? path.join(app.getPath('userData'), 'gym.db')
    : path.join(__dirname, 'gym.db');
}

function getDefaultBackupFolder() {
  return path.join(app.getPath('userData'), 'backups');
}

function getIntervalMs(intervalKey) {
  switch (String(intervalKey || '24h')) {
    case '6h':     return 6 * 3600 * 1000;
    case '12h':    return 12 * 3600 * 1000;
    case 'weekly': return 7 * 24 * 3600 * 1000;
    case '24h':
    default:       return 24 * 3600 * 1000;
  }
}

function formatBackupTimestamp(d = new Date()) {
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}_${pad(d.getHours())}-${pad(d.getMinutes())}`;
}

async function runHotBackup(destFolder, retentionCount = 15, isAuto = true) {
  const db = getDb();
  const folder = String(destFolder || '').trim() || getDefaultBackupFolder();
  fs.mkdirSync(folder, { recursive: true });

  const now = new Date();
  let fileName = `youcef-gym-backup-${formatBackupTimestamp(now)}.sqlite`;
  let destPath = path.join(folder, fileName);
  if (fs.existsSync(destPath)) {
    const ss = String(now.getSeconds()).padStart(2, '0');
    fileName = `youcef-gym-backup-${formatBackupTimestamp(now)}-${ss}.sqlite`;
    destPath = path.join(folder, fileName);
  }

  if (typeof db.backup === 'function') {
    await db.backup(destPath);
  } else {
    try { db.pragma('wal_checkpoint(TRUNCATE)'); } catch {}
    fs.copyFileSync(getActiveDbPath(), destPath);
  }

  const keep = Math.max(1, parseInt(retentionCount, 10) || 15);
  let pruned = 0;
  try {
    const entries = fs.readdirSync(folder)
      .filter((name) => /^youcef-gym-backup-.*\.sqlite$/i.test(name))
      .map((name) => {
        const full = path.join(folder, name);
        return { name, full, mtime: fs.statSync(full).mtimeMs };
      })
      .sort((a, b) => b.mtime - a.mtime);

    for (let i = keep; i < entries.length; i++) {
      try {
        fs.unlinkSync(entries[i].full);
        pruned++;
      } catch {}
    }
  } catch {}

  const nowIso = now.toISOString();
  db.prepare('INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)').run('last_auto_backup_at', nowIso);

  try {
    db.prepare(`
      INSERT INTO audit_logs (user_name, user_role, action_type, details)
      VALUES (?, ?, 'AUTO_BACKUP_COMPLETED', ?)
    `).run(
      isAuto ? 'System Scheduler' : (currentUser?.full_name || 'Admin'),
      isAuto ? 'system' : (currentUser?.role || 'admin'),
      `Hot backup saved: ${fileName} (pruned: ${pruned})`
    );
  } catch {}

  return { success: true, filePath: destPath, fileName, timestamp: nowIso, pruned };
}

async function checkAndRunScheduledBackup() {
  const db = getDb();
  const rows = db.prepare(`
    SELECT key, value FROM settings
    WHERE key IN ('auto_backup_enabled','auto_backup_interval','auto_backup_folder','auto_backup_retention','last_auto_backup_at')
  `).all();
  const cfg = {};
  for (const r of rows) cfg[r.key] = r.value ?? '';
  if (cfg.auto_backup_enabled !== '1') return { skipped: true };

  const intervalMs = getIntervalMs(cfg.auto_backup_interval);
  const lastMs = cfg.last_auto_backup_at ? Date.parse(cfg.last_auto_backup_at) : 0;
  if (!lastMs || Number.isNaN(lastMs) || (Date.now() - lastMs) >= intervalMs) {
    return await runHotBackup(cfg.auto_backup_folder || getDefaultBackupFolder(), cfg.auto_backup_retention || 15, true);
  }
  return { skipped: true };
}

function getPhotosDir() {
  const dir = path.join(app.getPath('userData'), 'member_photos');
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

// ─── Plan duration map (days) ────────────────────────────────────────────────
const PLAN_DAYS = { '1month': 30, '3months': 90, '6months': 180, '1year': 365, 'VIP': 365 };

function generateBarcode() {
  const ts  = Date.now().toString().slice(-7);
  const rnd = String(Math.floor(Math.random() * 1000)).padStart(3, '0');
  return ts + rnd;
}

function createMainWindow() {
  mainWindow = new BrowserWindow({
    width: 1280, height: 820, minWidth: 1280, minHeight: 720,
    resizable: true, maximizable: true,
    backgroundColor: '#07090f', autoHideMenuBar: true, show: false,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true, nodeIntegration: false,
      sandbox: true, webSecurity: true, allowRunningInsecureContent: false,
    },
  });
  mainWindow.loadFile(path.join(__dirname, 'renderer', 'index.html'));
  mainWindow.once('ready-to-show', () => mainWindow.show());
  mainWindow.on('closed', () => {
    mainWindow = null;
    if (kioskWindow && !kioskWindow.isDestroyed()) kioskWindow.close();
  });
}

function createKioskWindow() {
  if (kioskWindow && !kioskWindow.isDestroyed()) {
    kioskWindow.focus();
    return kioskWindow;
  }
  kioskWindow = new BrowserWindow({
    width: 960, height: 680, minWidth: 640, minHeight: 480,
    frame: false, backgroundColor: '#111215', autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true, nodeIntegration: false,
      sandbox: true, webSecurity: true, allowRunningInsecureContent: false,
    },
  });
  kioskWindow.loadFile(path.join(__dirname, 'renderer', 'kiosk.html'));
  kioskWindow.on('closed', () => { kioskWindow = null; });
  return kioskWindow;
}

function broadcastToKiosk(channel, payload) {
  if (kioskWindow && !kioskWindow.isDestroyed()) {
    kioskWindow.webContents.send(channel, payload);
  }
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
          expected = prev.toISOString().split('T')[0];
        } else {
          break;
        }
      }
    }
    return { ...r, streak };
  });
}

// ─── Helper: member with active subscription join ─────────────────────────────
function memberSubSelect(whereClause = '', params = []) {
  const db = getDb();
  return db.prepare(`
    SELECT m.*,
      s.plan_name AS sub_plan, s.end_date AS sub_end_date, s.price AS sub_price,
      s.amount_paid AS sub_amount_paid, s.amount_due AS sub_amount_due, s.is_frozen AS sub_is_frozen,
      s.sessions_total AS sub_sessions_total, s.sessions_remaining AS sub_sessions_remaining,
      CAST(julianday(s.end_date) - julianday(date('now', 'localtime')) AS INTEGER) AS days_remaining,
      CASE
        WHEN s.end_date IS NULL THEN 'none'
        WHEN s.is_frozen = 1 THEN 'frozen'
        WHEN s.end_date < date('now', 'localtime') THEN 'expired'
        WHEN CAST(julianday(s.end_date) - julianday(date('now', 'localtime')) AS INTEGER) <= 3 THEN 'expiring'
        ELSE 'active'
      END AS subscription_status
    FROM members m
    LEFT JOIN (
      SELECT s1.member_id, s1.plan_name, s1.end_date, s1.price, s1.amount_paid, s1.amount_due, s1.is_frozen, s1.sessions_total, s1.sessions_remaining
      FROM subscriptions s1
      WHERE s1.id = (
        SELECT s2.id FROM subscriptions s2
        WHERE s2.member_id = s1.member_id AND s2.status = 'active'
        ORDER BY s2.end_date DESC, s2.id DESC
        LIMIT 1
      )
    ) s ON m.id = s.member_id
    ${whereClause}
    ORDER BY m.id DESC
  `).all(...params);
}

function autoExpire(db) {
  db.prepare(`UPDATE subscriptions SET status='expired' WHERE status='active' AND is_frozen=0 AND end_date < date('now', 'localtime')`).run();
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
      const res = await handler(event, ...args);
      if (res && typeof res === 'object' && !Array.isArray(res) && 'success' in res) {
        return res;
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

function registerIpcHandlers() {

  // ═══════════════════════════════════════════════
  // APP INFO & SETTINGS
  // ═══════════════════════════════════════════════
  safeHandle('app:get-info', () => ({
    name: app.getName(), version: app.getVersion(),
    electron: process.versions.electron, node: process.versions.node,
  }));

  safeHandle('settings:get-api-key-status', () => geminiService.getApiKeyStatus());

  safeHandle('settings:save-api-key', (_, apiKey) => {
    requireAdmin();
    const res = geminiService.setApiKey(apiKey);
    getDb().prepare('INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)').run('gemini_api_key', String(apiKey || '').trim());
    recordAudit('SETTINGS', 'Updated Gemini API Key');
    return res;
  });

  safeHandle('settings:getBranding', () => {
    const rows = getDb().prepare("SELECT key, value FROM settings WHERE key IN ('gym_name', 'gym_logo')").all();
    const map = { gym_name: 'Smart Gym', gym_logo: '' };
    for (const r of rows) {
      if (r.value) map[r.key] = r.value;
    }
    return map;
  });

  safeHandle('settings:getAll', () => {
    const user = requireAuth();
    const rows = getDb().prepare('SELECT key, value FROM settings').all();
    const map = {};
    for (const r of rows) map[r.key] = r.value ?? '';
    if (!map.auto_backup_folder) {
      map.auto_backup_folder = getDefaultBackupFolder();
    }
    if (user.role !== 'admin') {
      delete map.gemini_api_key;
      delete map.ai_api_key;
      delete map.arduino_port;
    }
    return map;
  });

  safeHandle('settings:testAiConnection', async (_, cfg = {}) => {
    requireAdmin();
    const provider = String(cfg?.provider || 'gemini');
    const apiKey = String(cfg?.apiKey || '').trim();
    const customEndpoint = String(cfg?.customEndpoint || '').trim();
    if (!apiKey) return { ok: false, error: 'API_KEY_EMPTY' };

    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 10000);
    try {
      if (provider === 'gemini') {
        const res = await fetch(
          `https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent?key=${encodeURIComponent(apiKey)}`,
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ contents: [{ parts: [{ text: 'Reply with OK' }] }] }),
            signal: ctrl.signal,
          }
        );
        if (!res.ok) return { ok: false, error: `HTTP_${res.status}` };
        return { ok: true };
      }
      const url = provider === 'custom_compatible' && customEndpoint
        ? customEndpoint
        : 'https://api.openai.com/v1/chat/completions';
      const res = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${apiKey}` },
        body: JSON.stringify({ model: 'gpt-4o-mini', messages: [{ role: 'user', content: 'Reply OK' }], max_tokens: 5 }),
        signal: ctrl.signal,
      });
      if (!res.ok) return { ok: false, error: `HTTP_${res.status}` };
      return { ok: true };
    } catch (err) {
      return { ok: false, error: err?.name === 'AbortError' ? 'TIMEOUT' : (err?.message || 'NETWORK_ERROR') };
    } finally {
      clearTimeout(timer);
    }
  });

  safeHandle('settings:saveBatch', (_, patch) => {
    const user = requireAuth();
    if (!patch || typeof patch !== 'object') {
      return { success: false, data: null, error: 'INVALID_SETTINGS_PATCH' };
    }
    const coachAllowed = new Set(['accent_color', 'glass_intensity']);
    const db = getDb();
    const upsert = db.prepare('INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)');

    const tx = db.transaction((entries) => {
      for (const [k, rawVal] of entries) {
        if (user.role !== 'admin' && !coachAllowed.has(k)) {
          const err = new Error('FORBIDDEN_ADMIN_ONLY');
          err.code = 'FORBIDDEN_ADMIN_ONLY';
          throw err;
        }
        const val = String(rawVal ?? '');
        upsert.run(k, val);
        if (k === 'gemini_api_key' && val.trim()) {
          geminiService.setApiKey(val.trim());
        }
        if (k === 'arduino_port') {
          doorService.setSavedPort(val.trim());
        }
      }
    });
    tx(Object.entries(patch));
    const keys = Object.keys(patch).filter((k) => k !== 'gemini_api_key').join(', ');
    recordAudit('SETTINGS', `Updated settings: ${keys || 'gemini_api_key'}`);
    return { saved: true };
  });

  safeHandle('settings:backupDb', async () => {
    requireAdmin();
    if (!mainWindow) return { success: false, data: null, error: 'no_window' };
    const result = await dialog.showSaveDialog(mainWindow, {
      title: 'حفظ نسخة احتياطية من قاعدة البيانات',
      defaultPath: `gym-backup-${new Date().toISOString().split('T')[0]}.db`,
      filters: [{ name: 'SQLite Database', extensions: ['db'] }, { name: 'All Files', extensions: ['*'] }],
    });
    if (result.canceled || !result.filePath) return { success: true, canceled: true };
    try { getDb().pragma('wal_checkpoint(TRUNCATE)'); } catch {}
    fs.copyFileSync(getActiveDbPath(), result.filePath);
    recordAudit('SETTINGS', `Database backup exported (${path.basename(result.filePath)})`);
    return { success: true, filePath: result.filePath };
  });

  safeHandle('backup:chooseFolder', async () => {
    requireAdmin();
    if (!mainWindow) return { canceled: true };
    const result = await dialog.showOpenDialog(mainWindow, {
      title: 'اختر مجلد النسخ الاحتياطي التلقائي',
      properties: ['openDirectory', 'createDirectory'],
    });
    if (result.canceled || !result.filePaths?.length) return { canceled: true };
    return { canceled: false, folderPath: result.filePaths[0] };
  });

  safeHandle('backup:openFolder', () => {
    requireAdmin();
    const db = getDb();
    const row = db.prepare("SELECT value FROM settings WHERE key = 'auto_backup_folder'").get();
    const folder = (row?.value || '').trim() || getDefaultBackupFolder();
    fs.mkdirSync(folder, { recursive: true });
    shell.openPath(folder);
    return { ok: true, folderPath: folder };
  });

  safeHandle('backup:runNow', async () => {
    requireAdmin();
    const db = getDb();
    const folderRow = db.prepare("SELECT value FROM settings WHERE key = 'auto_backup_folder'").get();
    const retRow = db.prepare("SELECT value FROM settings WHERE key = 'auto_backup_retention'").get();
    const folder = (folderRow?.value || '').trim() || getDefaultBackupFolder();
    const retention = retRow?.value || 15;
    return await runHotBackup(folder, retention, false);
  });

  safeHandle('settings:restoreDb', async () => {
    requireAdmin();
    if (!mainWindow) return { success: false, data: null, error: 'no_window' };
    const result = await dialog.showOpenDialog(mainWindow, {
      title: 'استعادة نسخة احتياطية لقاعدة البيانات',
      properties: ['openFile'],
      filters: [{ name: 'SQLite Database', extensions: ['db'] }, { name: 'All Files', extensions: ['*'] }],
    });
    if (result.canceled || !result.filePaths?.length) return { success: true, canceled: true };

    const srcPath = result.filePaths[0];
    const destPath = getActiveDbPath();
    const prevAdmin = currentUser;
    closeDatabase();
    for (const suffix of ['-wal', '-shm']) {
      try { if (fs.existsSync(destPath + suffix)) fs.unlinkSync(destPath + suffix); } catch {}
    }
    fs.copyFileSync(srcPath, destPath);
    initDatabase(destPath);
    recordAudit('SETTINGS', `Database restored from ${path.basename(srcPath)}`, prevAdmin);
    currentUser = null;
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.reload();
    }
    return { success: true, restored: true };
  });

  // ═══════════════════════════════════════════════
  // AUTHENTICATION & TEAM MANAGEMENT (RBAC)
  // ═══════════════════════════════════════════════
  const getSessionConfig = (db) => {
    const rows = db.prepare("SELECT key, value FROM settings WHERE key IN ('session_duration_minutes','idle_lock_minutes','reopen_behavior')").all();
    const cfg = { session_duration_minutes: 480, idle_lock_minutes: 10, reopen_behavior: 'direct' };
    for (const r of rows) {
      if (r.key === 'session_duration_minutes') cfg.session_duration_minutes = Math.max(0, parseInt(r.value, 10) || 0);
      else if (r.key === 'idle_lock_minutes') cfg.idle_lock_minutes = Math.max(0, parseInt(r.value, 10) || 0);
      else if (r.key === 'reopen_behavior') cfg.reopen_behavior = r.value === 'password_only' ? 'password_only' : 'direct';
    }
    return cfg;
  };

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

    currentUser = {
      id: user.id,
      full_name: user.full_name,
      username: user.username,
      role: user.role,
    };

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
      },
    };
  });

  safeHandle('auth:logout', () => {
    const db = getDb();
    if (currentUser) recordAudit('AUTH', `Logout: ${currentUser.username}`);
    currentUser = null;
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

    const user = db.prepare('SELECT id, full_name, username, role, is_active FROM users WHERE id = ?').get(Number(sess.userId));
    if (!user || user.is_active !== 1) {
      db.prepare("DELETE FROM settings WHERE key = 'active_session'").run();
      return { restored: false };
    }

    const cfg = getSessionConfig(db);
    currentUser = {
      id: user.id,
      full_name: user.full_name,
      username: user.username,
      role: user.role,
    };
    return {
      restored: true,
      user: currentUser,
      expiresAt: Number(sess.expiresAt),
      idleLockMinutes: cfg.idle_lock_minutes,
      reopenBehavior: cfg.reopen_behavior,
    };
  });

  safeHandle('auth:expireSession', () => {
    const db = getDb();
    if (currentUser) recordAudit('SESSION_EXPIRED', `Session expired: ${currentUser.username}`);
    currentUser = null;
    db.prepare("DELETE FROM settings WHERE key = 'active_session'").run();
    return { expired: true };
  });

  safeHandle('auth:get-current-user', () => ({ user: currentUser }));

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

    // Strictly enforce role = 'coach'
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

  // ═══════════════════════════════════════════════
  // DASHBOARD KPIs & CHARTS
  // ═══════════════════════════════════════════════
  safeHandle('dashboard:get-stats', () => {
    const user = requireAuth();
    const db = getDb();
    autoExpire(db);
    const activeMembers = db.prepare(`SELECT COUNT(DISTINCT member_id) AS c FROM subscriptions WHERE status='active'`).get().c;
    const todayCheckins = db.prepare(`SELECT COUNT(*) AS c FROM attendance WHERE date(check_in_time)=date('now','localtime')`).get().c;
    const yesterdayCheckins = db.prepare(`SELECT COUNT(*) AS c FROM attendance WHERE date(check_in_time)=date('now','localtime','-1 day')`).get().c;
    const expiringSoon  = db.prepare(`SELECT COUNT(*) AS c FROM subscriptions WHERE status='active' AND julianday(end_date)-julianday(date('now','localtime')) BETWEEN 0 AND 3`).get().c;

    const build7DaySparklines = (includeRev) => {
      const days = [];
      for (let i = 6; i >= 0; i--) {
        days.push(db.prepare(`SELECT date('now','localtime','-${i} days') AS d`).get().d);
      }
      const checkins = days.map((d) =>
        db.prepare(`SELECT COUNT(*) AS c FROM attendance WHERE date(check_in_time)=?`).get(d).c
      );
      const members = days.map((d) =>
        db.prepare(`SELECT COUNT(DISTINCT member_id) AS c FROM subscriptions WHERE date(start_date)<=? AND date(end_date)>=?`).get(d, d).c
      );
      const expiring = days.map((d) =>
        db.prepare(`SELECT COUNT(*) AS c FROM subscriptions WHERE status='active' AND julianday(end_date)-julianday(?) BETWEEN 0 AND 3`).get(d).c
      );
      let revenue = null;
      if (includeRev) {
        revenue = days.map((d) => {
          const s = db.prepare(`SELECT COALESCE(SUM(amount_paid),0) AS r FROM subscriptions WHERE date(start_date)=?`).get(d).r;
          const dp = db.prepare(`SELECT COALESCE(SUM(price),0) AS r FROM day_passes WHERE date(pass_date)=?`).get(d).r;
          const pos = db.prepare(`SELECT COALESCE(SUM(total_price),0) AS r FROM sales WHERE date(sale_date)=?`).get(d).r;
          return s + dp + pos;
        });
      }
      return { checkins, members, expiring, revenue };
    };

    if (user.role !== 'admin') {
      return {
        activeMembers,
        todayCheckins,
        yesterdayCheckins,
        expiringSoon,
        monthlySubRevenue: null,
        monthlyPosRevenue: null,
        monthlyDayPassRevenue: null,
        monthlyRevenue: null,
        todayPosRevenue: null,
        todayDayPassRevenue: null,
        sparklines: build7DaySparklines(false),
      };
    }

    const monthlySubRevenue     = db.prepare(`SELECT COALESCE(SUM(price),0) AS r FROM subscriptions WHERE strftime('%Y-%m',start_date)=strftime('%Y-%m','now','localtime')`).get().r;
    const monthlyDayPassRevenue = db.prepare(`SELECT COALESCE(SUM(price),0) AS r FROM day_passes WHERE strftime('%Y-%m',pass_date)=strftime('%Y-%m','now','localtime')`).get().r;
    const monthlyPosRevenue     = db.prepare(`SELECT COALESCE(SUM(total_price),0) AS r FROM sales WHERE strftime('%Y-%m',sale_date)=strftime('%Y-%m','now','localtime')`).get().r;
    const todayPosRevenue       = db.prepare(`SELECT COALESCE(SUM(total_price),0) AS r FROM sales WHERE date(sale_date)=date('now','localtime')`).get().r;
    const todayDayPassRevenue   = db.prepare(`SELECT COALESCE(SUM(price),0) AS r FROM day_passes WHERE date(pass_date)=date('now','localtime')`).get().r;
    return {
      activeMembers,
      monthlySubRevenue: monthlySubRevenue + monthlyDayPassRevenue,
      monthlyPosRevenue,
      monthlyDayPassRevenue,
      monthlyRevenue:    monthlySubRevenue + monthlyDayPassRevenue + monthlyPosRevenue,
      todayCheckins,
      yesterdayCheckins,
      expiringSoon,
      todayPosRevenue:   todayPosRevenue + todayDayPassRevenue,
      todayDayPassRevenue,
      sparklines: build7DaySparklines(true),
    };
  });

  safeHandle('dashboard:get-revenue-chart', () => {
    requireAdmin();
    const db = getDb();
    const subs = db.prepare(`
      SELECT strftime('%Y-%m', start_date) AS month, COALESCE(SUM(price), 0) AS revenue
      FROM   subscriptions
      WHERE  start_date >= date('now', 'localtime', '-6 months')
      GROUP  BY month
    `).all();

    const dayPasses = db.prepare(`
      SELECT strftime('%Y-%m', pass_date) AS month, COALESCE(SUM(price), 0) AS revenue
      FROM   day_passes
      WHERE  pass_date >= date('now', 'localtime', '-6 months')
      GROUP  BY month
    `).all();

    const pos = db.prepare(`
      SELECT strftime('%Y-%m', sale_date) AS month, COALESCE(SUM(total_price), 0) AS revenue
      FROM   sales
      WHERE  sale_date >= date('now', 'localtime', '-6 months')
      GROUP  BY month
    `).all();

    const map = new Map();
    for (const r of subs) {
      map.set(r.month, { month: r.month, sub_revenue: Number(r.revenue || 0), pos_revenue: 0 });
    }
    for (const r of dayPasses) {
      const entry = map.get(r.month) || { month: r.month, sub_revenue: 0, pos_revenue: 0 };
      entry.sub_revenue += Number(r.revenue || 0);
      map.set(r.month, entry);
    }
    for (const r of pos) {
      const entry = map.get(r.month) || { month: r.month, sub_revenue: 0, pos_revenue: 0 };
      entry.pos_revenue = Number(r.revenue || 0);
      map.set(r.month, entry);
    }

    return Array.from(map.values()).sort((a, b) => a.month.localeCompare(b.month));
  }, []);

  safeHandle('dashboard:get-goal-distribution', () => {
    return getDb().prepare(`
      SELECT COALESCE(goal,'other') AS goal, COUNT(*) AS count
      FROM   members
      GROUP  BY goal ORDER BY count DESC
    `).all();
  }, []);

  safeHandle('dashboard:get-expiring-alerts', () => {
    const db = getDb();
    autoExpire(db);
    return db.prepare(`
      SELECT
        m.id, m.full_name, m.phone, m.barcode, m.photo_path,
        s.id AS sub_id, s.plan_name, s.end_date, s.status,
        CAST(julianday(s.end_date) - julianday(date('now', 'localtime')) AS INTEGER) AS days_remaining
      FROM subscriptions s
      JOIN members m ON s.member_id = m.id
      WHERE (s.status = 'active'  AND julianday(s.end_date)-julianday(date('now','localtime')) <= 3)
         OR (s.status = 'expired' AND julianday(date('now','localtime'))-julianday(s.end_date) <= 7)
      ORDER BY s.end_date ASC
    `).all();
  }, []);

  safeHandle('dashboard:get-peak-hours', () => {
    const db = getDb();
    const rows = db.prepare(`
      SELECT CAST(strftime('%H', check_in_time) AS INTEGER) AS hour, COUNT(*) AS count
      FROM attendance
      GROUP BY hour
      ORDER BY hour ASC
    `).all();
    const byHour = new Map(rows.map((r) => [Number(r.hour), Number(r.count)]));
    const result = [];
    for (let h = 6; h <= 23; h++) {
      result.push({ hour: h, count: byHour.get(h) || 0 });
    }
    return result;
  }, []);

  safeHandle('dashboard:get-overview-widgets', () => {
    const user = requireAuth();
    const db = getDb();

    const weeklyAttendance = db.prepare(`
      SELECT date(check_in_time) AS day, COUNT(*) AS count
      FROM attendance
      WHERE date(check_in_time) >= date('now', 'localtime', '-6 days')
      GROUP BY day
      ORDER BY day ASC
    `).all();

    const recentlyExpired = db.prepare(`
      SELECT m.id, m.full_name, s.plan_name, s.end_date
      FROM subscriptions s
      JOIN members m ON s.member_id = m.id
      WHERE s.status = 'expired'
      ORDER BY s.end_date DESC
      LIMIT 4
    `).all();

    const absentMembers = db.prepare(`
      SELECT m.id, m.full_name, MAX(a.check_in_time) AS last_visit
      FROM members m
      JOIN subscriptions s ON s.member_id = m.id AND s.status = 'active'
      LEFT JOIN attendance a ON a.member_id = m.id
      GROUP BY m.id
      HAVING last_visit IS NULL OR date(last_visit) < date('now', 'localtime', '-7 days')
      ORDER BY last_visit ASC
      LIMIT 4
    `).all();

    let recentTransactions = [];
    if (user.role === 'admin') {
      recentTransactions = db.prepare(`
        SELECT 'POS' AS kind, p.name AS title, s.total_price AS amount, s.sale_date AS tx_date
        FROM sales s JOIN products p ON s.product_id = p.id
        UNION ALL
        SELECT 'Pass' AS kind, d.guest_name AS title, d.price AS amount, d.pass_date AS tx_date
        FROM day_passes d
        ORDER BY tx_date DESC
        LIMIT 4
      `).all();
    }

    return { weeklyAttendance, recentlyExpired, absentMembers, recentTransactions };
  });

  safeHandle('dashboard:get-ai-insights', async (_, lang = 'ar') => {
    requireAdmin();
    const db = getDb();
    autoExpire(db);

    const activeMembers = db.prepare(`SELECT COUNT(DISTINCT member_id) AS c FROM subscriptions WHERE status='active'`).get().c;
    const expiredMembers = db.prepare(`
      SELECT COUNT(*) AS c FROM members m
      WHERE NOT EXISTS (SELECT 1 FROM subscriptions s WHERE s.member_id = m.id AND s.status = 'active')
    `).get().c;

    const monthlySubRevenue = db.prepare(`SELECT COALESCE(SUM(price),0) AS r FROM subscriptions WHERE strftime('%Y-%m',start_date)=strftime('%Y-%m','now','localtime')`).get().r
      + db.prepare(`SELECT COALESCE(SUM(price),0) AS r FROM day_passes WHERE strftime('%Y-%m',pass_date)=strftime('%Y-%m','now','localtime')`).get().r;
    const monthlyPosRevenue = db.prepare(`SELECT COALESCE(SUM(total_price),0) AS r FROM sales WHERE strftime('%Y-%m',sale_date)=strftime('%Y-%m','now','localtime')`).get().r;

    const lastMonthRevenue =
      db.prepare(`SELECT COALESCE(SUM(price),0) AS r FROM subscriptions WHERE strftime('%Y-%m',start_date)=strftime('%Y-%m','now','localtime','-1 month')`).get().r +
      db.prepare(`SELECT COALESCE(SUM(price),0) AS r FROM day_passes WHERE strftime('%Y-%m',pass_date)=strftime('%Y-%m','now','localtime','-1 month')`).get().r +
      db.prepare(`SELECT COALESCE(SUM(total_price),0) AS r FROM sales WHERE strftime('%Y-%m',sale_date)=strftime('%Y-%m','now','localtime','-1 month')`).get().r;

    const busiestHours = db.prepare(`
      SELECT CAST(strftime('%H', check_in_time) AS INTEGER) AS hour, COUNT(*) AS count
      FROM attendance
      GROUP BY hour
      ORDER BY count DESC
      LIMIT 3
    `).all();

    const topGoalRow = db.prepare(`
      SELECT COALESCE(goal, 'general_fitness') AS goal, COUNT(*) AS c
      FROM members
      GROUP BY goal
      ORDER BY c DESC
      LIMIT 1
    `).get();

    return await geminiService.generateBusinessInsights({
      activeMembers,
      expiredMembers,
      monthlySubRevenue,
      monthlyPosRevenue,
      lastMonthRevenue,
      busiestHours,
      topGoal: topGoalRow?.goal || 'general_fitness',
    }, lang);
  });

  // ═══════════════════════════════════════════════
  // MEMBERS CRUD
  // ═══════════════════════════════════════════════
  safeHandle('members:get-all', () => memberSubSelect(), []);

  safeHandle('members:getPaginated', (_, params = {}) => {
    const db = getDb();
    const page = Math.max(1, parseInt(params?.page, 10) || 1);
    const pageSize = [10, 25, 50, 100].includes(Number(params?.pageSize)) ? Number(params.pageSize) : 25;
    const offset = (page - 1) * pageSize;
    const rawSearch = String(params?.search || '').trim();
    const statusFilter = String(params?.statusFilter || 'all').trim();

    const whereParts = [];
    const whereParams = [];
    if (rawSearch) {
      const q = `%${rawSearch}%`;
      whereParts.push(`(LOWER(m.full_name) LIKE LOWER(?) OR LOWER(COALESCE(m.phone,'')) LIKE LOWER(?) OR LOWER(COALESCE(m.barcode,'')) LIKE LOWER(?) OR LOWER(COALESCE(m.nfc_uid,'')) LIKE LOWER(?) OR CAST(m.id AS TEXT) = ?)`);
      whereParams.push(q, q, q, q, rawSearch);
    }

    const baseCte = `
      WITH member_subs AS (
        SELECT m.*,
          s.plan_name AS sub_plan, s.end_date AS sub_end_date, s.price AS sub_price,
          s.amount_paid AS sub_amount_paid, s.amount_due AS sub_amount_due, s.is_frozen AS sub_is_frozen,
          s.sessions_total AS sub_sessions_total, s.sessions_remaining AS sub_sessions_remaining,
          CAST(julianday(s.end_date) - julianday(date('now', 'localtime')) AS INTEGER) AS days_remaining,
          CASE
            WHEN s.end_date IS NULL THEN 'none'
            WHEN s.is_frozen = 1 THEN 'frozen'
            WHEN s.end_date < date('now', 'localtime') THEN 'expired'
            WHEN CAST(julianday(s.end_date) - julianday(date('now', 'localtime')) AS INTEGER) <= 3 THEN 'expiring'
            ELSE 'active'
          END AS subscription_status
        FROM members m
        LEFT JOIN (
          SELECT s1.member_id, s1.plan_name, s1.end_date, s1.price, s1.amount_paid, s1.amount_due, s1.is_frozen, s1.sessions_total, s1.sessions_remaining
          FROM subscriptions s1
          WHERE s1.id = (
            SELECT s2.id FROM subscriptions s2
            WHERE s2.member_id = s1.member_id AND s2.status = 'active'
            ORDER BY s2.end_date DESC, s2.id DESC
            LIMIT 1
          )
        ) s ON m.id = s.member_id
        ${whereParts.length ? 'WHERE ' + whereParts.join(' AND ') : ''}
      )
    `;

    const statusWhere = statusFilter && statusFilter !== 'all' ? 'WHERE subscription_status = ?' : '';
    const statusParams = statusFilter && statusFilter !== 'all' ? [statusFilter] : [];

    const total = db.prepare(`${baseCte} SELECT COUNT(*) AS total FROM member_subs ${statusWhere}`).get(...whereParams, ...statusParams).total;

    const sortDir = params?.sortDir === 'asc' ? 'ASC' : 'DESC';
    const sortBy = String(params?.sortBy || 'join_date');
    let orderBySql = `ORDER BY COALESCE(join_date, '') ${sortDir}, id ${sortDir}`;
    if (sortBy === 'name') {
      orderBySql = `ORDER BY LOWER(full_name) ${sortDir}, id ${sortDir}`;
    } else if (sortBy === 'subscription') {
      orderBySql = `ORDER BY CASE WHEN sub_end_date IS NULL THEN 1 ELSE 0 END ASC, COALESCE(sub_end_date, '') ${sortDir}, id ${sortDir}`;
    }

    const rows = db.prepare(`${baseCte} SELECT * FROM member_subs ${statusWhere} ${orderBySql} LIMIT ? OFFSET ?`).all(...whereParams, ...statusParams, pageSize, offset);
    return { rows, total, page, pageSize };
  });

  safeHandle('members:search', (_, query) => {
    const raw = String(query || '').trim();
    if (!raw) return memberSubSelect();
    const q = `%${raw}%`;
    return memberSubSelect(
      `WHERE LOWER(m.full_name) LIKE LOWER(?) OR LOWER(COALESCE(m.phone,'')) LIKE LOWER(?) OR LOWER(COALESCE(m.barcode,'')) LIKE LOWER(?)`,
      [q, q, q]
    );
  }, []);

  safeHandle('members:add', (_, data) => {
    const fullName = String(data?.full_name || '').trim();
    if (!fullName) return { success: false, data: null, error: 'full_name_required' };

    const db = getDb();
    let barcode = String(data.barcode || '').trim();
    if (!barcode) {
      let attempt = generateBarcode();
      while (db.prepare('SELECT id FROM members WHERE barcode=?').get(attempt)) attempt = generateBarcode();
      barcode = attempt;
    } else {
      if (db.prepare('SELECT id FROM members WHERE barcode=?').get(barcode)) {
        return { success: false, data: null, error: 'barcode_exists' };
      }
    }
    const result = db.prepare(`
      INSERT INTO members (full_name,phone,barcode,gender,birth_date,weight_kg,height_cm,goal,join_date,photo_path)
      VALUES (?,?,?,?,?,?,?,?,date('now','localtime'),?)
    `).run(fullName, data.phone||null, barcode, data.gender||null, data.birth_date||null,
           data.weight_kg ? parseFloat(data.weight_kg) : null, data.height_cm ? parseFloat(data.height_cm) : null,
           data.goal||null, data.photo_path||null);
    return { id: result.lastInsertRowid, barcode };
  });

  safeHandle('members:update', (_, data) => {
    const fullName = String(data?.full_name || '').trim();
    const id = Number(data?.id);
    if (!id || !fullName) return { success: false, data: null, error: 'invalid_member_data' };

    const db = getDb();
    let barcode = String(data.barcode || '').trim();
    if (!barcode) {
      const existing = db.prepare('SELECT barcode FROM members WHERE id=?').get(id);
      barcode = existing?.barcode || generateBarcode();
    }
    if (db.prepare('SELECT id FROM members WHERE barcode=? AND id!=?').get(barcode, id)) {
      return { success: false, data: null, error: 'barcode_exists' };
    }
    const result = db.prepare(`
      UPDATE members SET full_name=?,phone=?,barcode=?,gender=?,birth_date=?,weight_kg=?,height_cm=?,goal=?,photo_path=? WHERE id=?
    `).run(fullName, data.phone||null, barcode, data.gender||null, data.birth_date||null,
           data.weight_kg ? parseFloat(data.weight_kg) : null, data.height_cm ? parseFloat(data.height_cm) : null,
           data.goal||null, data.photo_path||null, id);
    return { changes: result.changes };
  });

  safeHandle('members:delete', (_, id) => {
    requireAdmin();
    const db = getDb();
    const member = db.prepare('SELECT full_name, barcode, photo_path FROM members WHERE id=?').get(Number(id));
    const r = db.prepare('DELETE FROM members WHERE id=?').run(Number(id));
    if (r.changes > 0) {
      recordAudit('MEMBER_DELETE', `Deleted member: ${member?.full_name || id} (${member?.barcode || '—'})`);
      if (member?.photo_path) {
        try {
          const filePath = path.join(getPhotosDir(), path.basename(member.photo_path));
          if (fs.existsSync(filePath)) fs.unlinkSync(filePath);
        } catch {}
      }
    }
    return { changes: r.changes };
  });

  // ═══════════════════════════════════════════════
  // MEDIA / MEMBER PHOTOS
  // ═══════════════════════════════════════════════
  safeHandle('media:save-member-photo', (_, payload) => {
    const { dataUrl, oldPhotoPath } = payload || {};
    const match = String(dataUrl || '').match(/^data:image\/(jpeg|jpg|png|webp);base64,(.+)$/i);
    if (!match) return { success: false, data: null, error: 'invalid_image' };

    const ext = match[1].toLowerCase() === 'png' ? 'png' : 'jpg';
    const filename = `member_${Date.now()}_${Math.floor(Math.random() * 1000)}.${ext}`;
    const destPath = path.join(getPhotosDir(), filename);
    fs.writeFileSync(destPath, Buffer.from(match[2], 'base64'));

    if (oldPhotoPath) {
      try {
        const oldPath = path.join(getPhotosDir(), path.basename(oldPhotoPath));
        if (fs.existsSync(oldPath)) fs.unlinkSync(oldPath);
      } catch {}
    }

    return { photo_path: filename };
  });
  safeHandle('members:get-all-simple', () => getDb().prepare('SELECT id,full_name,barcode FROM members ORDER BY full_name ASC').all(), []);

  // ═══════════════════════════════════════════════
  // SUBSCRIPTIONS
  // ═══════════════════════════════════════════════
  safeHandle('subs:get-all', (_, filter = 'all') => {
    const db = getDb();
    autoExpire(db);
    const filters = {
      active:   `WHERE s.status='active' AND CAST(julianday(s.end_date)-julianday(date('now','localtime')) AS INTEGER) > 3`,
      expiring: `WHERE s.status='active' AND CAST(julianday(s.end_date)-julianday(date('now','localtime')) AS INTEGER) <= 3`,
      expired:  `WHERE s.status='expired'`,
    };
    return db.prepare(`
      SELECT s.*, m.full_name, m.barcode AS member_barcode, m.photo_path,
        CAST(julianday(s.end_date)-julianday(date('now','localtime')) AS INTEGER) AS days_remaining
      FROM subscriptions s JOIN members m ON s.member_id=m.id
      ${filters[filter] || ''}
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
    if (statusFilter === 'active') {
      conds.push(`s.status='active' AND CAST(julianday(s.end_date)-julianday(date('now','localtime')) AS INTEGER) > 3`);
    } else if (statusFilter === 'expiring') {
      conds.push(`s.status='active' AND CAST(julianday(s.end_date)-julianday(date('now','localtime')) AS INTEGER) <= 3`);
    } else if (statusFilter === 'expired') {
      conds.push(`s.status='expired'`);
    }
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
    const memberId = Number(data?.member_id);
    if (!memberId) return { success: false, data: null, error: 'member_required' };

    const db = getDb();
    const days      = data.plan_key === 'custom' ? Math.max(1, parseInt(data.custom_days, 10) || 30) : (PLAN_DAYS[data.plan_key] || 30);
    const startDate = data.start_date || db.prepare(`SELECT date('now','localtime') AS d`).get().d;
    const endDate   = db.prepare(`SELECT date(?,'+' || ? || ' days') AS d`).get(startDate, days).d;
    const price     = Math.max(0, parseFloat(data.price) || 0);
    const rawPaid   = data.amount_paid !== undefined && data.amount_paid !== '' ? parseFloat(data.amount_paid) : price;
    const paid      = Math.min(price, Math.max(0, isNaN(rawPaid) ? price : rawPaid));
    const due       = Math.max(0, price - paid);
    const planName  = String(data.plan_name || '').trim() || 'اشتراك';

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

    db.prepare(`UPDATE subscriptions SET status='superseded' WHERE member_id=? AND status='active'`).run(memberId);
    const result = db.prepare(`
      INSERT INTO subscriptions (member_id,plan_name,price,amount_paid,amount_due,start_date,end_date,status,sessions_total,sessions_remaining)
      VALUES (?,?,?,?,?,?,?,'active',?,?)
    `).run(memberId, planName, price, paid, due, startDate, endDate, sessionsTotal, sessionsRemaining);
    const memberRow = db.prepare('SELECT full_name FROM members WHERE id = ?').get(memberId);
    const dueText = due > 0 ? ` (Paid: ${paid} DZD, Debt: ${due} DZD)` : ` (Paid: ${paid} DZD)`;
    const sessText = sessionsTotal !== null ? ` · ${sessionsTotal} sessions` : '';
    recordAudit('SUBSCRIPTION', `${memberRow?.full_name || memberId} — ${planName}${dueText}${sessText}`);
    return { id: result.lastInsertRowid, end_date: endDate, amount_due: due };
  });

  safeHandle('subs:freeze', (_, subId) => {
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
    const r = getDb().prepare('DELETE FROM subscriptions WHERE id=?').run(Number(id));
    return { changes: r.changes };
  });

  // ═══════════════════════════════════════════════
  // ATTENDANCE
  // ═══════════════════════════════════════════════
  safeHandle('attendance:check-in', async (_, barcode, options = {}) => {
    const db       = getDb();
    const override = Boolean(options?.override);
    const trimmed  = String(barcode ?? '').trim();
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
      FROM subscriptions WHERE member_id=? AND status='active' AND (is_frozen=1 OR end_date>=date('now','localtime'))
      ORDER BY end_date DESC LIMIT 1`).get(member.id);
    if (!sub) {
      emitKiosk({ status: 'denied', error: 'no_active_sub', member });
      return { success: false, data: null, error: 'no_active_sub', member };
    }
    if (sub.is_frozen === 1) {
      emitKiosk({ status: 'denied', error: 'frozen', member, subscription: sub });
      return { success: false, data: null, error: 'frozen', member, subscription: sub };
    }

    // Session-Based Tracking Check (only when enable_session_tracking === '1' and subscription is session-limited)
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

    // Configurable Anti-Passback Check (unless Admin Override is explicitly set)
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

    const staffName = currentUser?.full_name || null;
    db.prepare(`INSERT INTO attendance (member_id,check_in_time,is_override,checked_in_by) VALUES (?,datetime('now','localtime'),?,?)`)
      .run(member.id, override ? 1 : 0, staffName);

    if (isSessionTracked && Number(sub.sessions_remaining ?? 0) > 0) {
      db.prepare('UPDATE subscriptions SET sessions_remaining = MAX(0, COALESCE(sessions_remaining, 0) - 1) WHERE id = ?').run(sub.id);
      sub.sessions_remaining = Math.max(0, Number(sub.sessions_remaining ?? 0) - 1);
    }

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
      LEFT JOIN subscriptions s ON s.id = (
        SELECT s2.id FROM subscriptions s2
        WHERE s2.member_id = m.id AND s2.status = 'active'
        ORDER BY s2.end_date DESC, s2.id DESC LIMIT 1
      )
      WHERE date(a.check_in_time)=date('now','localtime') ORDER BY a.check_in_time DESC
    `).all(), []);

  safeHandle('attendance:day-pass', async (_, data) => {
    const db = getDb();
    const guestName = String(data?.guest_name || '').trim() || 'زائر - حصة واحدة';
    const price = Math.max(0, parseFloat(data?.price) || 0);
    const staffName = currentUser?.full_name || null;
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
    requireAuth();
    const r = getDb().prepare('DELETE FROM day_passes WHERE id = ?').run(Number(id));
    return { changes: r.changes };
  });

  // ═══════════════════════════════════════════════
  // AI COACH (GEMINI)
  // ═══════════════════════════════════════════════
  ipcMain.handle('ai:generate-plan', async (_, payload) => {
    try {
      const { plan, prompt_summary } = await geminiService.generateFitnessPlan(payload);
      const db = getDb();

      const workoutPayload = JSON.stringify({
        calories_target: plan.calories_target,
        macros:          plan.macros,
        workout_plan:    plan.workout_plan,
        coach_notes:     plan.coach_notes,
      });
      const dietPayload = JSON.stringify(plan.diet_plan);

      const res = db.prepare(`
        INSERT INTO ai_plans (member_id, prompt_summary, workout_json, diet_json)
        VALUES (?, ?, ?, ?)
      `).run(Number(payload.member_id), prompt_summary, workoutPayload, dietPayload);

      const saved = db.prepare('SELECT id, created_at FROM ai_plans WHERE id=?').get(res.lastInsertRowid);
      return { success: true, id: saved.id, created_at: saved.created_at, prompt_summary, plan };
    } catch (err) {
      return {
        success: false,
        data: null,
        error: err.code || err.message || 'AI_GENERATION_FAILED',
      };
    }
  });

  safeHandle('ai:get-member-plans', (_, memberId) => {
    return getDb().prepare(`
      SELECT id, member_id, created_at, prompt_summary, workout_json, diet_json
      FROM   ai_plans
      WHERE  member_id = ?
      ORDER  BY id DESC
    `).all(Number(memberId));
  }, []);

  safeHandle('ai:delete-plan', (_, planId) => {
    const r = getDb().prepare('DELETE FROM ai_plans WHERE id=?').run(Number(planId));
    return { changes: r.changes };
  });

  safeHandle('ai:savePlan', (_, payload = {}) => {
    const memberId = Number(payload?.member_id);
    if (!memberId || !payload?.plan) return { success: false, error: 'INVALID_PAYLOAD' };
    const db = getDb();
    const plan = payload.plan;
    const workoutPayload = JSON.stringify({
      calories_target: plan.calories_target,
      macros: plan.macros,
      workout_plan: plan.workout_plan,
      coach_notes: plan.coach_notes,
    });
    const dietPayload = JSON.stringify(plan.diet_plan || []);
    const res = db.prepare(`
      INSERT INTO ai_plans (member_id, prompt_summary, workout_json, diet_json)
      VALUES (?, ?, ?, ?)
    `).run(memberId, String(payload.prompt_summary || ''), workoutPayload, dietPayload);
    return {
      id: res.lastInsertRowid,
      created_at: new Date().toISOString(),
    };
  });

  safeHandle('coach:getChurnRadar', () => {
    const db = getDb();
    // Active members who attended >= 4 times in the 10-40 day window prior, but 0 times in last 10 days
    return db.prepare(`
      SELECT m.id, m.full_name, m.phone, m.barcode, m.photo_path,
             MAX(date(a.check_in_time)) AS last_visit,
             CAST(julianday(date('now', 'localtime')) - julianday(MAX(date(a.check_in_time))) AS INTEGER) AS days_absent,
             SUM(CASE WHEN date(a.check_in_time) BETWEEN date('now','localtime','-40 days') AND date('now','localtime','-10 days') THEN 1 ELSE 0 END) AS prev_visits
      FROM members m
      JOIN subscriptions s ON s.member_id = m.id AND s.status = 'active' AND s.is_frozen = 0 AND s.end_date >= date('now', 'localtime')
      JOIN attendance a ON a.member_id = m.id
      GROUP BY m.id
      HAVING prev_visits >= 4
         AND MAX(date(a.check_in_time)) <= date('now', 'localtime', '-10 days')
      ORDER BY days_absent DESC
      LIMIT 12
    `).all();
  }, []);

  ipcMain.handle('pdf:export-ai-plan', async (_, payload) => {
    if (!mainWindow) return { success: false, data: null, error: 'no_window' };
    try {
      const rows = getDb().prepare("SELECT key, value FROM settings WHERE key IN ('gym_name','gym_phone','gym_address','gym_logo')").all();
      const gymBrand = {};
      for (const r of rows) gymBrand[r.key] = r.value || '';
      return await exportPlanToPdf(mainWindow, { ...payload, gymBrand });
    } catch (err) {
      return { success: false, data: null, error: err.message || 'PDF_EXPORT_FAILED' };
    }
  });

  // ═══════════════════════════════════════════════
  // BODY PROGRESS TRACKER & AI ADJUSTMENT
  // ═══════════════════════════════════════════════
  safeHandle('progress:get-by-member', (_, memberId) => {
    return getDb().prepare(`
      SELECT * FROM progress_logs WHERE member_id = ? ORDER BY log_date ASC, id ASC
    `).all(Number(memberId));
  }, []);

  safeHandle('progress:add', (_, data) => {
    const memberId = Number(data?.member_id);
    const weight   = parseFloat(data?.weight_kg);
    if (!memberId || isNaN(weight) || weight <= 0) {
      return { success: false, data: null, error: 'invalid_progress_data' };
    }

    const db = getDb();
    const logDate = data.log_date || db.prepare(`SELECT date('now','localtime') AS d`).get().d;
    const rawFat  = data.body_fat_pct !== undefined && data.body_fat_pct !== '' ? parseFloat(data.body_fat_pct) : null;
    const fat     = rawFat !== null && !isNaN(rawFat) ? rawFat : null;
    const res = db.prepare(`
      INSERT INTO progress_logs (member_id, log_date, weight_kg, body_fat_pct, notes)
      VALUES (?, ?, ?, ?, ?)
    `).run(memberId, logDate, weight, fat, data.notes || null);

    // Keep member's current weight synced
    db.prepare('UPDATE members SET weight_kg = ? WHERE id = ?').run(weight, memberId);
    return { id: res.lastInsertRowid };
  });

  safeHandle('progress:delete', (_, id) => {
    const r = getDb().prepare('DELETE FROM progress_logs WHERE id = ?').run(Number(id));
    return { changes: r.changes };
  });

  ipcMain.handle('ai:adjust-plan', async (_, memberId, lang = 'ar') => {
    try {
      const db = getDb();
      const member = db.prepare('SELECT * FROM members WHERE id = ?').get(Number(memberId));
      if (!member) return { success: false, data: null, error: 'MEMBER_NOT_FOUND' };

      const progressLogs = db.prepare(`
        SELECT * FROM progress_logs WHERE member_id = ? ORDER BY log_date DESC, id DESC LIMIT 12
      `).all(member.id);

      const lastPlanRow = db.prepare(`
        SELECT * FROM ai_plans WHERE member_id = ? ORDER BY id DESC LIMIT 1
      `).get(member.id);

      let previousPlan = null;
      if (lastPlanRow?.workout_json) {
        try { previousPlan = JSON.parse(lastPlanRow.workout_json); } catch {}
      }

      const { plan, prompt_summary } = await geminiService.adjustFitnessPlan({
        member,
        progressLogs,
        previousPlan,
        lang,
      });

      const workoutPayload = JSON.stringify({
        calories_target: plan.calories_target,
        macros:          plan.macros,
        workout_plan:    plan.workout_plan,
        coach_notes:     plan.coach_notes,
      });
      const dietPayload = JSON.stringify(plan.diet_plan);

      const res = db.prepare(`
        INSERT INTO ai_plans (member_id, prompt_summary, workout_json, diet_json)
        VALUES (?, ?, ?, ?)
      `).run(member.id, prompt_summary, workoutPayload, dietPayload);

      const saved = db.prepare('SELECT id, created_at FROM ai_plans WHERE id=?').get(res.lastInsertRowid);
      return { success: true, id: saved.id, created_at: saved.created_at, prompt_summary, plan };
    } catch (err) {
      return { success: false, data: null, error: err.code || err.message || 'AI_ADJUST_FAILED' };
    }
  });

  // ═══════════════════════════════════════════════
  // BACKUP & CLIPBOARD
  // ═══════════════════════════════════════════════
  safeHandle('backup:export', async () => {
    requireAdmin();
    if (!mainWindow) return { success: false, data: null, error: 'no_window' };
    const result = await dialog.showSaveDialog(mainWindow, {
      title:       'حفظ نسخة احتياطية من قاعدة البيانات',
      defaultPath: `gym-backup-${new Date().toISOString().split('T')[0]}.db`,
      filters:     [{ name: 'SQLite Database', extensions: ['db'] },
                    { name: 'All Files',       extensions: ['*']  }],
    });
    if (result.canceled || !result.filePath) return { success: true, canceled: true };

    try { getDb().pragma('wal_checkpoint(TRUNCATE)'); } catch {}

    const dbPath = getActiveDbPath();
    fs.copyFileSync(dbPath, result.filePath);
    return { success: true, filePath: result.filePath };
  });

  safeHandle('clipboard:write', (_, text) => {
    const { clipboard } = require('electron');
    clipboard.writeText(String(text ?? ''));
    return { copied: true };
  });

  // ═══════════════════════════════════════════════
  // MINI POS (PRODUCTS & SALES)
  // ═══════════════════════════════════════════════
  safeHandle('pos:get-products', () => {
    return getDb().prepare('SELECT * FROM products ORDER BY category ASC, name ASC').all();
  }, []);

  safeHandle('pos:add-product', (_, data) => {
    const name = String(data?.name || '').trim();
    if (!name) return { success: false, data: null, error: 'product_name_required' };
    const res = getDb().prepare(`
      INSERT INTO products (name, price, stock_qty, category) VALUES (?, ?, ?, ?)
    `).run(name, Math.max(0, parseFloat(data.price) || 0), Math.max(0, parseInt(data.stock_qty, 10) || 0), data.category || 'drinks');
    return { id: res.lastInsertRowid };
  });

  safeHandle('pos:update-product', (_, data) => {
    const name = String(data?.name || '').trim();
    const id   = Number(data?.id);
    if (!id || !name) return { success: false, data: null, error: 'invalid_product_data' };
    const res = getDb().prepare(`
      UPDATE products SET name = ?, price = ?, stock_qty = ?, category = ? WHERE id = ?
    `).run(name, Math.max(0, parseFloat(data.price) || 0), Math.max(0, parseInt(data.stock_qty, 10) || 0), data.category || 'drinks', id);
    return { changes: res.changes };
  });

  safeHandle('pos:delete-product', (_, id) => {
    const res = getDb().prepare('DELETE FROM products WHERE id = ?').run(Number(id));
    return { changes: res.changes };
  });

  ipcMain.handle('pos:checkout', (_, items) => {
    if (!Array.isArray(items) || items.length === 0) {
      return { success: false, data: null, error: 'السلة فارغة' };
    }
    const db = getDb();
    const getProd = db.prepare('SELECT * FROM products WHERE id = ?');
    const decStock = db.prepare('UPDATE products SET stock_qty = stock_qty - ? WHERE id = ?');
    const insSale = db.prepare(`INSERT INTO sales (product_id, qty, total_price, sale_date) VALUES (?, ?, ?, datetime('now', 'localtime'))`);

    const runTx = db.transaction((cartItems) => {
      let grandTotal = 0;
      for (const item of cartItems) {
        const qty = Math.max(1, parseInt(item.qty, 10) || 1);
        const prod = getProd.get(Number(item.product_id));
        if (!prod) throw new Error('المنتج غير موجود');
        if (prod.stock_qty < qty) throw new Error(`المخزون غير كافٍ للمنتج: ${prod.name}`);
        const lineTotal = prod.price * qty;
        decStock.run(qty, prod.id);
        insSale.run(prod.id, qty, lineTotal);
        grandTotal += lineTotal;
      }
      return grandTotal;
    });

    try {
      const total = runTx(items);
      recordAudit('POS_SALE', `POS sale (${items.length} item(s)) — ${total} DZD`);
      return { success: true, data: { total }, total };
    } catch (err) {
      return { success: false, data: null, error: err.message };
    }
  });

  safeHandle('pos:get-today-sales', () => {
    const db = getDb();
    const rows = db.prepare(`
      SELECT s.id, s.qty, s.total_price, s.sale_date, p.name AS product_name
      FROM sales s
      JOIN products p ON s.product_id = p.id
      WHERE date(s.sale_date) = date('now', 'localtime')
      ORDER BY s.sale_date DESC, s.id DESC
    `).all();
    const totalToday = rows.reduce((sum, r) => sum + Number(r.total_price || 0), 0);
    return { rows, totalToday };
  });

  // ═══════════════════════════════════════════════
  // ADMIN AUDIT LOGS
  // ═══════════════════════════════════════════════
  const buildAuditWhere = (filters = {}) => {
    const clauses = [];
    const params = [];
    if (filters.userName) {
      clauses.push('user_name = ?');
      params.push(String(filters.userName));
    }
    if (filters.actionType) {
      clauses.push('action_type = ?');
      params.push(String(filters.actionType));
    }
    if (filters.date) {
      clauses.push('date(created_at) = ?');
      params.push(String(filters.date));
    }
    if (filters.query && String(filters.query).trim()) {
      const q = `%${String(filters.query).trim()}%`;
      clauses.push('(LOWER(details) LIKE LOWER(?) OR LOWER(user_name) LIKE LOWER(?))');
      params.push(q, q);
    }
    return {
      whereSql: clauses.length ? `WHERE ${clauses.join(' AND ')}` : '',
      params,
    };
  };

  safeHandle('audit:getAll', (_, filters = {}) => {
    requireAdmin();
    const db = getDb();
    const { whereSql, params } = buildAuditWhere(filters);
    const logs = db.prepare(`
      SELECT * FROM audit_logs ${whereSql} ORDER BY id DESC LIMIT 300
    `).all(...params);
    const users = db.prepare('SELECT DISTINCT user_name FROM audit_logs ORDER BY user_name ASC').all().map((r) => r.user_name);
    return { logs, users };
  });

  safeHandle('audit:exportCsv', async (_, filters = {}) => {
    requireAdmin();
    if (!mainWindow) return { success: false, data: null, error: 'no_window' };
    const { whereSql, params } = buildAuditWhere(filters);
    const rows = getDb().prepare(`SELECT * FROM audit_logs ${whereSql} ORDER BY id DESC`).all(...params);

    const res = await dialog.showSaveDialog(mainWindow, {
      title: 'Export Audit Logs (CSV)',
      defaultPath: `audit-logs-${new Date().toISOString().split('T')[0]}.csv`,
      filters: [{ name: 'CSV', extensions: ['csv'] }],
    });
    if (res.canceled || !res.filePath) return { success: true, canceled: true };

    const csvCell = (v) => `"${String(v ?? '').replace(/"/g, '""')}"`;
    const lines = [
      ['ID', 'Timestamp', 'User', 'Role', 'Action Type', 'Details'].map(csvCell).join(','),
      ...rows.map((r) => [r.id, r.created_at, r.user_name, r.user_role, r.action_type, r.details].map(csvCell).join(',')),
    ];
    fs.writeFileSync(res.filePath, '\uFEFF' + lines.join('\r\n'), 'utf8');
    return { success: true, filePath: res.filePath };
  });

  safeHandle('audit:clearOld', () => {
    requireAdmin();
    const r = getDb().prepare("DELETE FROM audit_logs WHERE created_at < datetime('now', 'localtime', '-30 days')").run();
    recordAudit('SETTINGS', `Cleared ${r.changes} old audit log(s) (> 30 days)`);
    return { changes: r.changes };
  });

  // ═══════════════════════════════════════════════
  // ANALYTICS: ADMIN FINANCIAL REPORT EXPORT (CSV)
  // ═══════════════════════════════════════════════
  safeHandle('analytics:exportFinancialReport', async (_, params = {}) => {
    if (currentUser?.role !== 'admin') throw new Error('Unauthorized');
    if (!mainWindow) return { success: false, data: null, error: 'no_window' };

    const db = getDb();
    const isEn = params?.lang === 'en';
    const periodType = ['month', 'all', 'custom'].includes(params?.periodType) ? params.periodType : 'month';

    const now = new Date();
    const pad2 = (n) => String(n).padStart(2, '0');
    const todayStr = `${now.getFullYear()}-${pad2(now.getMonth() + 1)}-${pad2(now.getDate())}`;
    const monthStart = `${now.getFullYear()}-${pad2(now.getMonth() + 1)}-01`;
    const monthEnd = `${now.getFullYear()}-${pad2(now.getMonth() + 1)}-${pad2(new Date(now.getFullYear(), now.getMonth() + 1, 0).getDate())}`;

    let fromDate = monthStart;
    let toDate = monthEnd;
    let periodLabel = isEn ? `This Month (${monthStart} to ${monthEnd})` : `هذا الشهر (${monthStart} إلى ${monthEnd})`;
    let fileSuffix = `${now.getFullYear()}-${pad2(now.getMonth() + 1)}`;

    if (periodType === 'custom') {
      const s = String(params?.startDate || '').trim() || monthStart;
      const e = String(params?.endDate || '').trim() || todayStr;
      fromDate = s <= e ? s : e;
      toDate = s <= e ? e : s;
      periodLabel = `${fromDate} -> ${toDate}`;
      fileSuffix = `${fromDate}_to_${toDate}`;
    } else if (periodType === 'all') {
      fromDate = null;
      toDate = null;
      periodLabel = isEn ? 'All Time' : 'كل الفترات';
      fileSuffix = 'All_Time';
    }

    const tableExists = (name) => Boolean(
      db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name=?").get(name)
    );
    const dateFilter = (col) => (fromDate && toDate ? `WHERE date(${col}) BETWEEN ? AND ?` : '');
    const dateParams = fromDate && toDate ? [fromDate, toDate] : [];

    // 1. Subscriptions
    const subRows = db.prepare(`
      SELECT date(s.start_date) AS tx_date, m.full_name AS party, s.plan_name,
             COALESCE(s.amount_paid, 0) AS amount_paid, COALESCE(s.amount_due, 0) AS amount_due
      FROM subscriptions s
      JOIN members m ON s.member_id = m.id
      ${dateFilter('s.start_date')}
      ORDER BY s.start_date DESC, s.id DESC
    `).all(...dateParams);
    const subsTotal = subRows.reduce((sum, r) => sum + Number(r.amount_paid || 0), 0);
    const totalDebt = subRows.reduce((sum, r) => sum + Number(r.amount_due || 0), 0);

    // 2. Day Passes
    const dayPassRows = db.prepare(`
      SELECT date(pass_date) AS tx_date, guest_name AS party,
             COALESCE(price, 0) AS amount_paid, COALESCE(created_by, '') AS recorded_by
      FROM day_passes
      ${dateFilter('pass_date')}
      ORDER BY pass_date DESC, id DESC
    `).all(...dateParams);
    const dayPassTotal = dayPassRows.reduce((sum, r) => sum + Number(r.amount_paid || 0), 0);

    // 3. POS Sales
    let posRows = [];
    if (tableExists('sales')) {
      posRows = db.prepare(`
        SELECT date(s.sale_date) AS tx_date,
               COALESCE(p.name, 'POS') || ' (x' || COALESCE(s.qty, 1) || ')' AS party,
               COALESCE(s.total_price, 0) AS amount_paid
        FROM sales s
        LEFT JOIN products p ON s.product_id = p.id
        ${dateFilter('s.sale_date')}
        ORDER BY s.sale_date DESC, s.id DESC
      `).all(...dateParams);
    }
    const posTotal = posRows.reduce((sum, r) => sum + Number(r.amount_paid || 0), 0);

    // 4. Expenses (safe if table not yet created)
    let expenseRows = [];
    if (tableExists('expenses')) {
      expenseRows = db.prepare(`
        SELECT date(expense_date) AS exp_date, title, category,
               COALESCE(amount, 0) AS amount, COALESCE(notes, '') AS notes,
               COALESCE(created_by, '') AS recorded_by
        FROM expenses
        ${dateFilter('expense_date')}
        ORDER BY expense_date DESC, id DESC
      `).all(...dateParams);
    }
    const totalExpenses = expenseRows.reduce((sum, r) => sum + Number(r.amount || 0), 0);
    const grossRevenue = subsTotal + dayPassTotal + posTotal;
    const netProfit = grossRevenue - totalExpenses;

    const gymName = db.prepare("SELECT value FROM settings WHERE key = 'gym_name'").get()?.value || 'Smart Gym';
    const exportedBy = currentUser?.full_name || currentUser?.username || 'Admin';
    const exportDate = `${todayStr} ${pad2(now.getHours())}:${pad2(now.getMinutes())}`;

    const saveRes = await dialog.showSaveDialog(mainWindow, {
      title: isEn ? 'Export Financial Accounting Report (CSV)' : 'تصدير الكشف المحاسبي (CSV)',
      defaultPath: `SmartGym_Financial_Report_${fileSuffix}.csv`,
      filters: [{ name: 'CSV', extensions: ['csv'] }],
    });
    if (saveRes.canceled || !saveRes.filePath) return { canceled: true };

    const csvCell = (v) => `"${String(v ?? '').replace(/"/g, '""')}"`;
    const rowCsv = (cols) => cols.map(csvCell).join(',');

    const incomeRows = [
      ...subRows.map((r) => ({
        date: r.tx_date || '',
        type: isEn ? `Subscription (${r.plan_name})` : `اشتراك (${r.plan_name})`,
        party: r.party || '',
        paid: Number(r.amount_paid || 0),
        debt: Number(r.amount_due || 0),
        by: '',
      })),
      ...dayPassRows.map((r) => ({
        date: r.tx_date || '',
        type: isEn ? 'Day Pass' : 'حصة واحدة',
        party: r.party || '',
        paid: Number(r.amount_paid || 0),
        debt: 0,
        by: r.recorded_by || '',
      })),
      ...posRows.map((r) => ({
        date: r.tx_date || '',
        type: isEn ? 'POS Sale' : 'مبيعات POS',
        party: r.party || '',
        paid: Number(r.amount_paid || 0),
        debt: 0,
        by: '',
      })),
    ].sort((a, b) => String(b.date).localeCompare(String(a.date)));

    const lines = [
      // Section 1: Executive Financial Summary
      rowCsv([isEn ? 'Section 1: Executive Financial Summary' : 'القسم 1: ملخص الأداء المالي']),
      rowCsv([isEn ? 'Gym Name' : 'اسم الصالة', gymName]),
      rowCsv([isEn ? 'Report Period' : 'فترة التقرير', periodLabel]),
      rowCsv([isEn ? 'Exported By' : 'تم التصدير بواسطة', exportedBy]),
      rowCsv([isEn ? 'Export Date' : 'تاريخ التصدير', exportDate]),
      rowCsv([isEn ? 'Subscriptions Revenue (DZD)' : 'مداخيل الاشتراكات (DZD)', subsTotal]),
      rowCsv([isEn ? 'Day-Passes Revenue (DZD)' : 'مداخيل الحصص الفردية (DZD)', dayPassTotal]),
      rowCsv([isEn ? 'POS / Store Sales (DZD)' : 'مبيعات المتجر POS (DZD)', posTotal]),
      rowCsv([isEn ? 'Gross Revenue (DZD)' : 'إجمالي المداخيل (DZD)', grossRevenue]),
      rowCsv([isEn ? 'Total Expenses (DZD)' : 'إجمالي المصاريف (DZD)', totalExpenses]),
      rowCsv([isEn ? 'Net Profit (DZD)' : 'صافي الربح (DZD)', netProfit]),
      rowCsv([isEn ? 'Total Unpaid Member Debts (DZD)' : 'إجمالي ديون الأعضاء المتبقية (DZD)', totalDebt]),
      '',
      // Section 2: Detailed Income Transactions
      rowCsv([isEn ? 'Section 2: Detailed Income Transactions' : 'القسم 2: تفاصيل المداخيل']),
      rowCsv(isEn
        ? ['Date', 'Type', 'Member / Guest', 'Amount Paid (DZD)', 'Remaining Debt (DZD)', 'Recorded By']
        : ['التاريخ', 'النوع', 'العضو / الزائر', 'المبلغ المدفوع (DZD)', 'الدين المتبقي (DZD)', 'سجل بواسطة']),
      ...incomeRows.map((r) => rowCsv([r.date, r.type, r.party, r.paid, r.debt, r.by])),
      '',
      // Section 3: Detailed Expenses Breakdown
      rowCsv([isEn ? 'Section 3: Detailed Expenses Breakdown' : 'القسم 3: تفاصيل المصاريف']),
      rowCsv(isEn
        ? ['Date', 'Title', 'Category', 'Amount (DZD)', 'Notes', 'Recorded By']
        : ['التاريخ', 'العنوان', 'الفئة', 'المبلغ (DZD)', 'ملاحظات', 'سجل بواسطة']),
      ...expenseRows.map((e) => rowCsv([e.exp_date, e.title, e.category, e.amount, e.notes, e.recorded_by])),
    ];

    fs.writeFileSync(saveRes.filePath, '\uFEFF' + lines.join('\r\n'), 'utf8');
    recordAudit('EXPORT', `Exported financial report CSV (${periodLabel}) -> ${path.basename(saveRes.filePath)}`);
    return { exported: true, filePath: saveRes.filePath };
  });

  // ═══════════════════════════════════════════════
  // LOCK SCREEN, LEADERBOARD & KIOSK SECOND SCREEN
  // ═══════════════════════════════════════════════
  safeHandle('auth:verifyCurrentPassword', (_, password) => {
    const user = requireAuth();
    const row = getDb().prepare('SELECT password_hash FROM users WHERE id = ?').get(user.id);
    if (!row || !verifyPassword(String(password || ''), row.password_hash)) {
      return { valid: false };
    }
    return { valid: true };
  });

  safeHandle('dashboard:getLeaderboard', () => getMonthlyLeaderboard(getDb()), []);

  safeHandle('subs:rewardMember', (_, memberId) => {
    requireAdmin();
    const id = Number(memberId);
    if (!id) return { success: false, data: null, error: 'INVALID_MEMBER_ID' };
    const db = getDb();
    const member = db.prepare('SELECT id, full_name FROM members WHERE id = ?').get(id);
    if (!member) return { success: false, data: null, error: 'NOT_FOUND' };

    const sub = db.prepare(`
      SELECT * FROM subscriptions
      WHERE member_id = ? AND status = 'active'
      ORDER BY end_date DESC, id DESC LIMIT 1
    `).get(id);
    if (!sub) return { success: false, data: null, error: 'NO_ACTIVE_SUB' };

    const sessionOn = db.prepare("SELECT value FROM settings WHERE key = 'enable_session_tracking'").get()?.value === '1';
    if (sessionOn && sub.sessions_total !== null && sub.sessions_total !== undefined) {
      db.prepare('UPDATE subscriptions SET sessions_total = sessions_total + 2, sessions_remaining = COALESCE(sessions_remaining, 0) + 2 WHERE id = ?').run(sub.id);
      recordAudit('SUBSCRIPTION', `Rewarded top member ${member.full_name}: +2 sessions`);
      return { rewarded: true, type: 'sessions', memberName: member.full_name };
    }

    db.prepare("UPDATE subscriptions SET end_date = date(end_date, '+2 days') WHERE id = ?").run(sub.id);
    recordAudit('SUBSCRIPTION', `Rewarded top member ${member.full_name}: +2 days`);
    return { rewarded: true, type: 'days', memberName: member.full_name };
  });

  safeHandle('kiosk:open', () => {
    createKioskWindow();
    return { open: true };
  });

  safeHandle('kiosk:getInitData', () => {
    const db = getDb();
    const rows = db.prepare("SELECT key, value FROM settings WHERE key IN ('gym_name', 'gym_logo', 'enable_session_tracking')").all();
    const branding = { gym_name: 'Smart Gym', gym_logo: '' };
    let sessOn = false;
    for (const r of rows) {
      if (r.key === 'enable_session_tracking') sessOn = r.value === '1';
      else if (r.value) branding[r.key] = r.value;
    }
    return {
      branding,
      enable_session_tracking: sessOn,
      leaderboard: getMonthlyLeaderboard(db),
    };
  });

  // ═══════════════════════════════════════════════
  // NFC CARD WRITER & UID BINDER
  // ═══════════════════════════════════════════════
  nfcService.initNfcService((channel, payload) => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send(channel, payload);
    }
  });

  safeHandle('nfc:getReaderStatus', () => nfcService.getReaderStatus());

  safeHandle('nfc:writeMemberCard', async (_, params = {}) => {
    requireAuth();
    const memberId = Number(params?.memberId);
    const barcode = String(params?.barcode || '').trim();
    const memberName = String(params?.memberName || '').trim();
    const lockCard = Boolean(params?.lockCard);
    if (!memberId || !barcode) {
      return { success: false, uid: '', message: 'INVALID_PARAMS' };
    }
    const res = await nfcService.writeMemberCard({ memberId, barcode, memberName, lockCard });
    if (res?.success && res?.uid) {
      getDb().prepare('UPDATE members SET nfc_uid = ? WHERE id = ?').run(res.uid, memberId);
      recordAudit('NFC_CARD_WRITTEN', `NDEF NFC card written for ${memberName || memberId} (UID: ${res.uid}${lockCard ? ', Locked' : ''})`);
    }
    return res;
  });

  safeHandle('nfc:bindUid', (_, params = {}) => {
    requireAuth();
    const memberId = Number(params?.memberId);
    const uid = String(params?.uid || '').trim();
    if (!memberId || !uid) return { success: false, error: 'INVALID_PARAMS' };

    const db = getDb();
    const dup = db.prepare('SELECT id FROM members WHERE (barcode = ? OR nfc_uid = ?) AND id != ?').get(uid, uid, memberId);
    if (dup) return { success: false, error: 'uid_exists' };

    const member = db.prepare('SELECT full_name FROM members WHERE id = ?').get(memberId);
    if (!member) return { success: false, error: 'NOT_FOUND' };

    db.prepare('UPDATE members SET nfc_uid = ?, barcode = ? WHERE id = ?').run(uid, uid, memberId);
    recordAudit('NFC_CARD_WRITTEN', `Bound NFC UID ${uid} to ${member.full_name}`);
    return { success: true, uid, barcode: uid };
  });

  safeHandle('nfc:cancelWrite', () => {
    nfcService.cancelPendingWrite();
    return { canceled: true };
  });

  // ═══════════════════════════════════════════════
  // HARDWARE / DOOR RELAY (USB SERIAL)
  // ═══════════════════════════════════════════════
  safeHandle('hardware:list-ports',  ()         => doorService.listPorts(), []);
  safeHandle('hardware:get-status',  ()         => doorService.getStatus());
  safeHandle('hardware:set-port',    (_, port)  => doorService.setSavedPort(port));
  safeHandle('hardware:test-unlock', ()         => doorService.unlockDoor());
}

// ─── Lifecycle ───────────────────────────────────────────────────────────────
app.whenReady().then(() => {
  protocol.handle('gym-photo', (request) => {
    const rawName  = request.url.replace(/^gym-photo:\/\/+/i, '').split('?')[0];
    const filename = path.basename(decodeURIComponent(rawName));
    const filePath = path.join(getPhotosDir(), filename);
    if (!fs.existsSync(filePath)) {
      return new Response('Not Found', { status: 404 });
    }
    return net.fetch(pathToFileURL(filePath).toString());
  });

  if (app.isPackaged) {
    geminiService.setSettingsDir(app.getPath('userData'));
    doorService.setSettingsDir(app.getPath('userData'));
  }
  const db = initDatabase(getActiveDbPath());
  try {
    const keyRow = db.prepare("SELECT value FROM settings WHERE key = 'gemini_api_key'").get();
    if (keyRow?.value?.trim()) {
      process.env.GEMINI_API_KEY = keyRow.value.trim();
    }
  } catch {}
  setTimeout(() => {
    checkAndRunScheduledBackup().catch(() => {});
  }, 10000);
  setInterval(() => {
    checkAndRunScheduledBackup().catch(() => {});
  }, 30 * 60 * 1000);

  registerIpcHandlers();
  createMainWindow();
  app.on('activate', () => { if (BrowserWindow.getAllWindows().length === 0) createMainWindow(); });
});
app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit(); });
app.on('before-quit', () => {
  doorService.closeDoorPort();
  closeDatabase();
});
