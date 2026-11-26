const path = require('path');
const crypto = require('crypto');
const Database = require('better-sqlite3');

let dbInstance = null;

function generatePortalToken() {
  return crypto.randomBytes(12).toString('hex');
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
  // 1. Subscriptions: freeze & partial payment / debt tracking
  ensureColumn(db, 'subscriptions', 'amount_paid',       'REAL NOT NULL DEFAULT 0');
  ensureColumn(db, 'subscriptions', 'amount_due',        'REAL NOT NULL DEFAULT 0');
  ensureColumn(db, 'subscriptions', 'is_frozen',         'INTEGER NOT NULL DEFAULT 0');
  ensureColumn(db, 'subscriptions', 'frozen_start_date', 'TEXT');
  ensureColumn(db, 'subscriptions', 'total_frozen_days', 'INTEGER NOT NULL DEFAULT 0');

  // Backfill amount_paid for legacy rows that had price > 0 and amount_paid = 0 and amount_due = 0
  db.exec(`
    UPDATE subscriptions
    SET amount_paid = price
    WHERE price > 0 AND amount_paid = 0 AND amount_due = 0;
  `);

  // 2. Members: unique portal_token for Wi-Fi Mobile Portal QR code
  ensureColumn(db, 'members', 'portal_token', 'TEXT');
  const membersWithoutToken = db.prepare("SELECT id FROM members WHERE portal_token IS NULL OR portal_token = ''").all();
  const updateTokenStmt = db.prepare('UPDATE members SET portal_token = ? WHERE id = ?');
  for (const row of membersWithoutToken) {
    updateTokenStmt.run(generatePortalToken(), row.id);
  }
  db.exec('CREATE UNIQUE INDEX IF NOT EXISTS idx_members_portal_token ON members(portal_token);');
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

  const dbPath = customPath || path.join(__dirname, '..', 'gym.db');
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
      photo_path TEXT,
      portal_token TEXT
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
      FOREIGN KEY (member_id) REFERENCES members(id) ON DELETE CASCADE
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

module.exports = {
  initDatabase,
  getDb,
  closeDatabase,
  generatePortalToken,
};
