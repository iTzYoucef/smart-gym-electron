const fs = require('fs');
const path = require('path');
const { app, dialog, shell } = require('electron');
const SQLiteDatabase = require('better-sqlite3');
const { initDatabase, getDb, closeDatabase } = require('../database/db');
const geminiService = require('../services/geminiService');
const doorService = require('../services/doorService');
const ctx = require('./context');

function validateBackupDatabase(filePath) {
  const stat = fs.statSync(filePath);
  if (!stat.isFile() || stat.size < 100) throw new Error('INVALID_BACKUP_FILE');
  const backupDb = new SQLiteDatabase(filePath, { readonly: true, fileMustExist: true });
  try {
    const integrity = backupDb.pragma('quick_check');
    if (!integrity.length || integrity.some((row) => Object.values(row)[0] !== 'ok')) {
      throw new Error('BACKUP_INTEGRITY_CHECK_FAILED');
    }
    const required = new Set(['users', 'settings', 'members', 'subscriptions']);
    const tables = new Set(backupDb.prepare("SELECT name FROM sqlite_master WHERE type='table'").all().map((row) => row.name));
    for (const name of required) if (!tables.has(name)) throw new Error('BACKUP_SCHEMA_INVALID');
  } finally {
    backupDb.close();
  }
}

/** Settings the UI may write. Session state and backup bookkeeping stay internal. */
const WRITABLE_SETTINGS = new Set([
  'gym_name', 'gym_phone', 'gym_address', 'gym_logo', 'accent_color', 'glass_intensity',
  'day_pass_price', 'cooldown_hours', 'voice_enabled', 'sound_fx_enabled',
  'session_duration_minutes', 'idle_lock_minutes', 'reopen_behavior',
  'ai_mode', 'ai_provider', 'ai_api_key', 'ai_custom_endpoint', 'ai_model', 'gemini_api_key',
  'enable_session_tracking', 'default_monthly_sessions', 'session_packages',
  'arduino_port', 'relay_duration_sec',
  'auto_backup_enabled', 'auto_backup_interval', 'auto_backup_folder', 'auto_backup_retention',
]);

function removeWithSidecars(filePath) {
  for (const suffix of ['', '-wal', '-shm']) {
    try { fs.rmSync(filePath + suffix, { force: true }); } catch {}
  }
}

/** Asks for a destination and writes a consistent copy of the live database there. */
async function exportDatabase(mainWindow) {
  const result = await dialog.showSaveDialog(mainWindow, {
    title: 'حفظ نسخة احتياطية من قاعدة البيانات',
    defaultPath: `gym-backup-${ctx.localDateStr()}.db`,
    filters: [{ name: 'SQLite Database', extensions: ['db'] }, { name: 'All Files', extensions: ['*'] }],
  });
  if (result.canceled || !result.filePath) return { success: true, canceled: true };

  const dest = path.resolve(result.filePath);
  if (dest.toLowerCase() === path.resolve(ctx.getActiveDbPath()).toLowerCase()) {
    return { success: false, data: null, error: 'BACKUP_IS_CURRENT_DATABASE' };
  }
  const tmpPath = `${dest}.${process.pid}.tmp`;
  try {
    await getDb().backup(tmpPath);
    fs.renameSync(tmpPath, dest);
  } catch (err) {
    removeWithSidecars(tmpPath);
    throw err;
  }
  ctx.recordAudit('SETTINGS', `Database backup exported (${path.basename(dest)})`);
  return { success: true, filePath: dest };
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
  const folder = String(destFolder || '').trim() || ctx.getDefaultBackupFolder();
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
    fs.copyFileSync(ctx.getActiveDbPath(), destPath);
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

  const currentUser = ctx.getCurrentUser();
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
    return await runHotBackup(cfg.auto_backup_folder || ctx.getDefaultBackupFolder(), cfg.auto_backup_retention || 15, true);
  }
  return { skipped: true };
}

function registerSettingsIpc() {
  const { safeHandle, requireAuth, requireAdmin, recordAudit } = ctx;

  safeHandle('app:get-info', () => ({
    name: app.getName(),
    version: app.getVersion(),
    electron: process.versions.electron,
    node: process.versions.node,
  }));

  safeHandle('settings:get-api-key-status', () => ({
    configured: geminiService.getApiKeyStatus().configured,
  }));

  safeHandle('settings:save-api-key', (_, apiKey) => {
    requireAdmin();
    const res = geminiService.setApiKey(apiKey);
    getDb().prepare('INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)').run('gemini_api_key', String(apiKey || '').trim());
    recordAudit('SETTINGS', 'Updated Gemini API key');
    return res;
  });

  safeHandle('settings:getBranding', () => {
    const rows = getDb().prepare("SELECT key, value FROM settings WHERE key IN ('gym_name','gym_phone','gym_address','gym_logo')").all();
    const map = {};
    for (const r of rows) map[r.key] = r.value ?? '';
    return map;
  });

  safeHandle('settings:getAll', () => {
    const user = requireAuth();
    const rows = getDb().prepare('SELECT key, value FROM settings').all();
    const map = {};
    for (const r of rows) map[r.key] = r.value ?? '';
    delete map.active_session;
    map.arduino_port = doorService.getSavedPort();
    // Show a key saved by an older version, so it can be seen, replaced or cleared here.
    if (!map.ai_api_key && (map.ai_provider || 'gemini') === 'gemini') {
      map.ai_api_key = geminiService.getLegacyApiKey();
    }
    if (!map.auto_backup_folder) {
      map.auto_backup_folder = ctx.getDefaultBackupFolder();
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
    return geminiService.testConnection(cfg || {});
  });

  safeHandle('settings:saveBatch', (_, patch) => {
    const user = requireAuth();
    if (!patch || typeof patch !== 'object') {
      return { success: false, data: null, error: 'INVALID_SETTINGS_PATCH' };
    }
    const entriesToSave = Object.entries(patch).filter(([k]) => WRITABLE_SETTINGS.has(k));
    if (!entriesToSave.length) return { success: false, data: null, error: 'INVALID_SETTINGS_PATCH' };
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
      }
    });
    tx(entriesToSave);

    // Side effects run only after the transaction has been committed.
    const saved = Object.fromEntries(entriesToSave.map(([k, v]) => [k, String(v ?? '').trim()]));
    if ('gemini_api_key' in saved) geminiService.setApiKey(saved.gemini_api_key);
    if ('ai_api_key' in saved && (saved.ai_provider || 'gemini') === 'gemini') {
      // ai_api_key replaces the old gemini_api_key field; keep one source of truth.
      upsert.run('gemini_api_key', '');
      geminiService.setApiKey('');
    }
    if ('arduino_port' in saved && saved.arduino_port !== doorService.getSavedPort()) {
      doorService.setSavedPort(saved.arduino_port);
    }
    if ('relay_duration_sec' in saved) doorService.setRelayDurationSec(saved.relay_duration_sec);

    if ('gym_name' in saved || 'gym_logo' in saved) {
      const value = (key) => db.prepare('SELECT value FROM settings WHERE key = ?').get(key)?.value || '';
      ctx.broadcastToKiosk('kiosk:brandingUpdated', { gym_name: value('gym_name'), gym_logo: value('gym_logo') });
    }

    const keys = Object.keys(saved).filter((k) => k !== 'gemini_api_key' && k !== 'ai_api_key').join(', ');
    recordAudit('SETTINGS', `Updated settings: ${keys || 'ai_credentials'}`);
    return { saved: true };
  });

  safeHandle('settings:backupDb', async () => {
    requireAdmin();
    const mainWindow = ctx.getMainWindow();
    if (!mainWindow) return { success: false, data: null, error: 'no_window' };
    return exportDatabase(mainWindow);
  });

  safeHandle('backup:chooseFolder', async () => {
    requireAdmin();
    const mainWindow = ctx.getMainWindow();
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
    const folder = (row?.value || '').trim() || ctx.getDefaultBackupFolder();
    fs.mkdirSync(folder, { recursive: true });
    shell.openPath(folder);
    return { ok: true, folderPath: folder };
  });

  safeHandle('backup:runNow', async () => {
    requireAdmin();
    const db = getDb();
    const folderRow = db.prepare("SELECT value FROM settings WHERE key = 'auto_backup_folder'").get();
    const retRow = db.prepare("SELECT value FROM settings WHERE key = 'auto_backup_retention'").get();
    const folder = (folderRow?.value || '').trim() || ctx.getDefaultBackupFolder();
    const retention = retRow?.value || 15;
    return await runHotBackup(folder, retention, false);
  });

  safeHandle('settings:restoreDb', async () => {
    requireAdmin();
    const mainWindow = ctx.getMainWindow();
    if (!mainWindow) return { success: false, data: null, error: 'no_window' };
    const result = await dialog.showOpenDialog(mainWindow, {
      title: 'استعادة نسخة احتياطية لقاعدة البيانات',
      properties: ['openFile'],
      filters: [{ name: 'SQLite Database', extensions: ['db', 'sqlite', 'sqlite3'] }, { name: 'All Files', extensions: ['*'] }],
    });
    if (result.canceled || !result.filePaths?.length) return { success: true, canceled: true };

    const srcPath = result.filePaths[0];
    const destPath = ctx.getActiveDbPath();
    const resolvedSource = path.resolve(srcPath);
    const resolvedDestination = path.resolve(destPath);
    validateBackupDatabase(resolvedSource);
    if (resolvedSource.toLowerCase() === resolvedDestination.toLowerCase()) {
      return { success: false, data: null, error: 'BACKUP_IS_CURRENT_DATABASE' };
    }

    const restoreTempPath = `${destPath}.restore-${process.pid}-${Date.now()}.tmp`;
    const safetyPath = `${destPath}.pre-restore-${new Date().toISOString().replace(/[:.]/g, '-')}.db`;
    try {
      fs.copyFileSync(resolvedSource, restoreTempPath);
      validateBackupDatabase(restoreTempPath);
      getDb().pragma('wal_checkpoint(TRUNCATE)');
      fs.copyFileSync(destPath, safetyPath);
    } catch (err) {
      removeWithSidecars(restoreTempPath);
      throw err;
    }

    const prevAdmin = ctx.getCurrentUser();
    closeDatabase();
    for (const suffix of ['-wal', '-shm']) {
      try { if (fs.existsSync(destPath + suffix)) fs.unlinkSync(destPath + suffix); } catch {}
    }
    try {
      fs.unlinkSync(destPath);
      fs.renameSync(restoreTempPath, destPath);
      removeWithSidecars(restoreTempPath);
      initDatabase(destPath);
    } catch (err) {
      // Whatever failed, put the pre-restore copy back so no data is lost.
      closeDatabase();
      removeWithSidecars(restoreTempPath);
      removeWithSidecars(destPath);
      fs.copyFileSync(safetyPath, destPath);
      initDatabase(destPath);
      throw err;
    }

    recordAudit('SETTINGS', `Database restored from backup (${path.basename(srcPath)})`, prevAdmin);
    // Accounts may differ in the restored data: never inherit a session from it.
    const restoredDb = getDb();
    restoredDb.prepare("DELETE FROM settings WHERE key = 'active_session'").run();
    ctx.setCurrentUser(null);
    doorService.setRelayDurationSec(restoredDb.prepare("SELECT value FROM settings WHERE key='relay_duration_sec'").get()?.value || 4);
    return { success: true, restored: true };
  });

  safeHandle('backup:export', async () => {
    requireAdmin();
    const mainWindow = ctx.getMainWindow();
    if (!mainWindow) return { success: false, data: null, error: 'no_window' };
    return exportDatabase(mainWindow);
  });
}

module.exports = {
  registerSettingsIpc,
  checkAndRunScheduledBackup,
  runHotBackup,
};
