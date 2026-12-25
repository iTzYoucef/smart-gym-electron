const path = require('path');
const crypto = require('crypto');
const Database = require('better-sqlite3');

let dbInstance = null;
let lastDbPath = null;

function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(String(password), salt, 64).toString('hex');
  return `${salt}:${derived}`;
}

function verifyPassword(password, storedHash) {
  const parts = String(storedHash || '').split(':');
  if (parts.length !== 2) return false;
  const [salt, keyHex] = parts;
  if (!salt || !keyHex) return false;
  const derived = crypto.scryptSync(String(password), salt, 64);
  const keyBuf = Buffer.from(keyHex, 'hex');
  if (derived.length !== keyBuf.length) return false;
  return crypto.timingSafeEqual(derived, keyBuf);
}

/**
 * Safely adds a column to an existing SQLite table if it does not already exist.
 */
function ensureColumn(db, tableName, columnName, columnDef) {
  const cols = db.prepare(`PRAGMA table_info(${tableName})`).all();
  const exists = cols.some((c) => c.name === columnName);
  if (!exists) {
    db.exec(`ALTER TABLE ${tableName} ADD COLUMN ${columnName} ${columnDef};`);
  }
}

/**
 * Runs non-destructive schema migrations on existing databases.
 */
function runMigrations(db) {
  // 1. Subscriptions: freeze, partial payment / debt tracking & session-based tracking
  ensureColumn(db, 'subscriptions', 'amount_paid',        'REAL NOT NULL DEFAULT 0');
  ensureColumn(db, 'subscriptions', 'amount_due',         'REAL NOT NULL DEFAULT 0');
  ensureColumn(db, 'subscriptions', 'is_frozen',          'INTEGER NOT NULL DEFAULT 0');
  ensureColumn(db, 'subscriptions', 'frozen_start_date',  'TEXT');
  ensureColumn(db, 'subscriptions', 'total_frozen_days',  'INTEGER NOT NULL DEFAULT 0');
  ensureColumn(db, 'subscriptions', 'sessions_total',     'INTEGER DEFAULT NULL');
  ensureColumn(db, 'subscriptions', 'sessions_remaining', 'INTEGER DEFAULT NULL');

  // Backfill amount_paid for legacy rows that had price > 0 and amount_paid = 0 and amount_due = 0
  db.exec(`
    UPDATE subscriptions
    SET amount_paid = price
    WHERE price > 0 AND amount_paid = 0 AND amount_due = 0;
  `);

  // 2. Attendance: 24h anti-passback override flag & audit trail
  ensureColumn(db, 'attendance', 'is_override', 'INTEGER NOT NULL DEFAULT 0');
  ensureColumn(db, 'attendance', 'checked_in_by', 'TEXT');
  // 3. Members: NFC card UID binding
  ensureColumn(db, 'members', 'nfc_uid', 'TEXT');
  ensureColumn(db, 'members', 'last_reward_month', 'TEXT');

  // 3. Day passes: audit trail
  ensureColumn(db, 'day_passes', 'created_by', 'TEXT');
  ensureColumn(db, 'day_passes', 'voided_at', 'TEXT');
  ensureColumn(db, 'day_passes', 'voided_by', 'TEXT');
  // Products are archived instead of deleted so POS sales keep their history.
  ensureColumn(db, 'products', 'is_active', 'INTEGER NOT NULL DEFAULT 1');
  ensureColumn(db, 'users', 'must_change_password', 'INTEGER NOT NULL DEFAULT 0');
}

/**
 * Initializes the local SQLite database and ensures the schema exists.
 * @param {string} [customPath] - Optional override path for the SQLite file.
 * @returns {import('better-sqlite3').Database}
 */
function initDatabase(customPath) {
  if (dbInstance) {
    return dbInstance;
  }

  const dbPath = customPath || lastDbPath || path.join(__dirname, '..', 'gym.db');
  lastDbPath = dbPath;
  const db = new Database(dbPath);

  db.pragma('foreign_keys = ON');
  db.pragma('journal_mode = WAL');

  db.exec(`
    CREATE TABLE IF NOT EXISTS members (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      full_name TEXT NOT NULL,
      phone TEXT,
      barcode TEXT UNIQUE,
      gender TEXT,
      birth_date TEXT,
      weight_kg REAL,
      height_cm REAL,
      goal TEXT,
      join_date TEXT DEFAULT (datetime('now')),
      photo_path TEXT
    );

    CREATE TABLE IF NOT EXISTS subscriptions (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      member_id INTEGER NOT NULL,
      plan_name TEXT NOT NULL,
      price REAL NOT NULL DEFAULT 0,
      amount_paid REAL NOT NULL DEFAULT 0,
      amount_due REAL NOT NULL DEFAULT 0,
      start_date TEXT NOT NULL,
      end_date TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'active',
      is_frozen INTEGER NOT NULL DEFAULT 0,
      frozen_start_date TEXT,
      total_frozen_days INTEGER NOT NULL DEFAULT 0,
      FOREIGN KEY (member_id) REFERENCES members(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS ai_plans (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      member_id INTEGER NOT NULL,
      created_at TEXT DEFAULT (datetime('now')),
      prompt_summary TEXT,
      workout_json TEXT,
      diet_json TEXT,
      FOREIGN KEY (member_id) REFERENCES members(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS attendance (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      member_id INTEGER NOT NULL,
      check_in_time TEXT DEFAULT (datetime('now')),
      is_override INTEGER NOT NULL DEFAULT 0,
      checked_in_by TEXT,
      FOREIGN KEY (member_id) REFERENCES members(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS day_passes (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      guest_name TEXT NOT NULL DEFAULT 'زائر - حصة واحدة',
      price REAL NOT NULL DEFAULT 0,
      pass_date TEXT DEFAULT (datetime('now', 'localtime')),
      created_by TEXT
    );

    CREATE TABLE IF NOT EXISTS users (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      full_name TEXT NOT NULL,
      username TEXT NOT NULL UNIQUE COLLATE NOCASE,
      password_hash TEXT NOT NULL,
      role TEXT NOT NULL CHECK(role IN ('admin', 'coach')) DEFAULT 'coach',
      is_active INTEGER NOT NULL DEFAULT 1,
      created_at TEXT DEFAULT (datetime('now', 'localtime'))
    );

    CREATE TABLE IF NOT EXISTS settings (
      key TEXT PRIMARY KEY,
      value TEXT
    );

    CREATE TABLE IF NOT EXISTS audit_logs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_name TEXT NOT NULL,
      user_role TEXT NOT NULL,
      action_type TEXT NOT NULL,
      details TEXT NOT NULL,
      created_at TEXT DEFAULT (datetime('now', 'localtime'))
    );

    CREATE TABLE IF NOT EXISTS progress_logs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      member_id INTEGER NOT NULL,
      log_date TEXT DEFAULT (date('now')),
      weight_kg REAL NOT NULL,
      body_fat_pct REAL,
      notes TEXT,
      FOREIGN KEY (member_id) REFERENCES members(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS member_followups (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      member_id INTEGER NOT NULL,
      contacted_at TEXT NOT NULL,
      contacted_by TEXT,
      FOREIGN KEY (member_id) REFERENCES members(id) ON DELETE CASCADE
    );
    CREATE INDEX IF NOT EXISTS idx_followups_member_id ON member_followups(member_id);

    CREATE TABLE IF NOT EXISTS products (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL,
      price REAL NOT NULL DEFAULT 0,
      stock_qty INTEGER NOT NULL DEFAULT 0,
      category TEXT NOT NULL DEFAULT 'drinks'
    );

    CREATE TABLE IF NOT EXISTS sales (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      product_id INTEGER NOT NULL,
      qty INTEGER NOT NULL DEFAULT 1,
      total_price REAL NOT NULL DEFAULT 0,
      sale_date TEXT DEFAULT (datetime('now')),
      FOREIGN KEY (product_id) REFERENCES products(id) ON DELETE CASCADE
    );

    CREATE INDEX IF NOT EXISTS idx_members_barcode ON members(barcode);
    CREATE INDEX IF NOT EXISTS idx_subscriptions_member_id ON subscriptions(member_id);
    CREATE INDEX IF NOT EXISTS idx_ai_plans_member_id ON ai_plans(member_id);
    CREATE INDEX IF NOT EXISTS idx_attendance_member_id ON attendance(member_id);
    CREATE INDEX IF NOT EXISTS idx_progress_member_id ON progress_logs(member_id);
    CREATE INDEX IF NOT EXISTS idx_sales_product_id ON sales(product_id);
    CREATE INDEX IF NOT EXISTS idx_sales_date ON sales(sale_date);
    CREATE INDEX IF NOT EXISTS idx_day_passes_date ON day_passes(pass_date);
    CREATE INDEX IF NOT EXISTS idx_audit_created_at ON audit_logs(created_at);
    CREATE INDEX IF NOT EXISTS idx_audit_action_type ON audit_logs(action_type);
  `);

  runMigrations(db);

  // Seed default POS products if empty
  const prodCount = db.prepare('SELECT COUNT(*) AS c FROM products').get().c;
  if (prodCount === 0) {
    const seed = db.prepare('INSERT INTO products (name, price, stock_qty, category) VALUES (?, ?, ?, ?)');
    seed.run('مياه معدنية 0.5L', 50, 48, 'drinks');
    seed.run('مشروب طاقة', 250, 24, 'drinks');
    seed.run('سكوب واي بروتين', 350, 30, 'supplements');
    seed.run('شيكر رياضي', 1200, 10, 'accessories');
  }

  // Seed default Admin account if no admin exists (only ONE admin allowed)
  const existingAdmin = db.prepare("SELECT id FROM users WHERE role = 'admin' LIMIT 1").get();
  if (!existingAdmin) {
    db.prepare(`
      INSERT INTO users (full_name, username, password_hash, role, is_active, must_change_password)
      VALUES (?, ?, ?, 'admin', 1, 0)
    `).run('المدير العام', 'admin', hashPassword('admin123'));
  }

  // Seed default application settings
  const defaultSettings = {
    gym_name: 'Smart Gym',
    gym_phone: '',
    gym_address: '',
    gym_logo: '',
    accent_color: '#10b981',
    glass_intensity: 'medium',
    day_pass_price: '200',
    cooldown_hours: '24',
    voice_enabled: '1',
    sound_fx_enabled: '1',
    session_duration_minutes: '480',
    idle_lock_minutes: '10',
    reopen_behavior: 'direct',
    ai_mode: 'offline',
    ai_provider: 'gemini',
    ai_api_key: '',
    ai_custom_endpoint: '',
    ai_model: '',
    enable_session_tracking: '0',
    default_monthly_sessions: '12',
    session_packages: JSON.stringify([
      { sessions: 12, price: 1500 },
      { sessions: 16, price: 2000 },
      { sessions: 30, price: 2500 },
      { sessions: null, price: 3000 },
    ]),
    gemini_api_key: '',
    arduino_port: '',
    relay_duration_sec: '4',
    auto_backup_enabled: '1',
    auto_backup_interval: '24h',
    auto_backup_folder: '',
    auto_backup_retention: '15',
    last_auto_backup_at: '',
  };
  const insSetting = db.prepare('INSERT OR IGNORE INTO settings (key, value) VALUES (?, ?)');
  for (const [k, v] of Object.entries(defaultSettings)) {
    insSetting.run(k, v);
  }

  dbInstance = db;
  return dbInstance;
}

function getDb() {
  if (!dbInstance) {
    return initDatabase();
  }
  return dbInstance;
}

function closeDatabase() {
  if (dbInstance) {
    dbInstance.close();
    dbInstance = null;
  }
}

function logAudit({ userName, userRole, actionType, details }) {
  try {
    const db = getDb();
    db.prepare(`
      INSERT INTO audit_logs (user_name, user_role, action_type, details, created_at)
      VALUES (?, ?, ?, ?, datetime('now', 'localtime'))
    `).run(
      String(userName || 'System'),
      String(userRole || 'system'),
      String(actionType || 'INFO'),
      String(details || '')
    );
  } catch (err) {
    console.error('[Audit Log Error]:', err?.message || err);
  }
}

module.exports = {
  initDatabase,
  getDb,
  closeDatabase,
  hashPassword,
  verifyPassword,
  logAudit,
};
