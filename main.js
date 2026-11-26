require('dotenv').config();

const path = require('path');
const fs   = require('fs');
const { pathToFileURL } = require('url');
const { app, BrowserWindow, ipcMain, dialog, protocol, net } = require('electron');
const { initDatabase, getDb, closeDatabase } = require('./database/db');
const geminiService = require('./services/geminiService');
const { exportPlanToPdf } = require('./services/pdfService');
const doorService = require('./services/doorService');

let mainWindow = null;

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
    width: 1280, height: 820, minWidth: 1024, minHeight: 700,
    backgroundColor: '#07090f', autoHideMenuBar: true, show: false,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true, nodeIntegration: false,
      sandbox: true, webSecurity: true, allowRunningInsecureContent: false,
    },
  });
  mainWindow.loadFile(path.join(__dirname, 'renderer', 'index.html'));
  mainWindow.once('ready-to-show', () => mainWindow.show());
  mainWindow.on('closed', () => { mainWindow = null; });
}

// ─── Helper: member with active subscription join ─────────────────────────────
function memberSubSelect(whereClause = '', params = []) {
  const db = getDb();
  return db.prepare(`
    SELECT m.*,
      s.plan_name AS sub_plan, s.end_date AS sub_end_date, s.price AS sub_price,
      s.amount_paid AS sub_amount_paid, s.amount_due AS sub_amount_due, s.is_frozen AS sub_is_frozen,
      CAST(julianday(s.end_date) - julianday('now') AS INTEGER) AS days_remaining,
      CASE
        WHEN s.end_date IS NULL THEN 'none'
        WHEN s.is_frozen = 1 THEN 'frozen'
        WHEN s.end_date < date('now') THEN 'expired'
        WHEN CAST(julianday(s.end_date) - julianday('now') AS INTEGER) <= 3 THEN 'expiring'
        ELSE 'active'
      END AS subscription_status
    FROM members m
    LEFT JOIN (
      SELECT member_id, plan_name, end_date, price, amount_paid, amount_due, is_frozen
      FROM   subscriptions WHERE status = 'active'
      GROUP  BY member_id HAVING MAX(end_date)
    ) s ON m.id = s.member_id
    ${whereClause}
    ORDER BY m.id DESC
  `).all(...params);
}

function autoExpire(db) {
  db.prepare(`UPDATE subscriptions SET status='expired' WHERE status='active' AND is_frozen=0 AND end_date < date('now')`).run();
}

function registerIpcHandlers() {

  // ═══════════════════════════════════════════════
  // APP INFO & SETTINGS
  // ═══════════════════════════════════════════════
  ipcMain.handle('app:get-info', () => ({
    name: app.getName(), version: app.getVersion(),
    electron: process.versions.electron, node: process.versions.node,
  }));

  ipcMain.handle('settings:get-api-key-status', () => geminiService.getApiKeyStatus());

  ipcMain.handle('settings:save-api-key', (_, apiKey) => geminiService.setApiKey(apiKey));

  // ═══════════════════════════════════════════════
  // DASHBOARD KPIs & CHARTS
  // ═══════════════════════════════════════════════
  ipcMain.handle('dashboard:get-stats', () => {
    const db = getDb();
    autoExpire(db);
    const monthlySubRevenue = db.prepare(`SELECT COALESCE(SUM(price),0) AS r FROM subscriptions WHERE strftime('%Y-%m',start_date)=strftime('%Y-%m','now')`).get().r;
    const monthlyPosRevenue = db.prepare(`SELECT COALESCE(SUM(total_price),0) AS r FROM sales WHERE strftime('%Y-%m',sale_date)=strftime('%Y-%m','now')`).get().r;
    return {
      activeMembers:     db.prepare(`SELECT COUNT(DISTINCT member_id) AS c FROM subscriptions WHERE status='active'`).get().c,
      monthlySubRevenue,
      monthlyPosRevenue,
      monthlyRevenue:    monthlySubRevenue + monthlyPosRevenue,
      todayCheckins:     db.prepare(`SELECT COUNT(*) AS c FROM attendance WHERE date(check_in_time)=date('now')`).get().c,
      expiringSoon:      db.prepare(`SELECT COUNT(*) AS c FROM subscriptions WHERE status='active' AND julianday(end_date)-julianday('now') BETWEEN 0 AND 3`).get().c,
      todayPosRevenue:   db.prepare(`SELECT COALESCE(SUM(total_price),0) AS r FROM sales WHERE date(sale_date)=date('now')`).get().r,
    };
  });

  ipcMain.handle('dashboard:get-revenue-chart', () => {
    const db = getDb();
    const subs = db.prepare(`
      SELECT strftime('%Y-%m', start_date) AS month, COALESCE(SUM(price), 0) AS revenue
      FROM   subscriptions
      WHERE  start_date >= date('now', '-6 months')
      GROUP  BY month
    `).all();

    const pos = db.prepare(`
      SELECT strftime('%Y-%m', sale_date) AS month, COALESCE(SUM(total_price), 0) AS revenue
      FROM   sales
      WHERE  sale_date >= date('now', '-6 months')
      GROUP  BY month
    `).all();

    const map = new Map();
    for (const r of subs) {
      map.set(r.month, { month: r.month, sub_revenue: Number(r.revenue || 0), pos_revenue: 0 });
    }
    for (const r of pos) {
      const entry = map.get(r.month) || { month: r.month, sub_revenue: 0, pos_revenue: 0 };
      entry.pos_revenue = Number(r.revenue || 0);
      map.set(r.month, entry);
    }

    return Array.from(map.values()).sort((a, b) => a.month.localeCompare(b.month));
  });

  ipcMain.handle('dashboard:get-goal-distribution', () => {
    return getDb().prepare(`
      SELECT COALESCE(goal,'other') AS goal, COUNT(*) AS count
      FROM   members
      GROUP  BY goal ORDER BY count DESC
    `).all();
  });

  ipcMain.handle('dashboard:get-expiring-alerts', () => {
    const db = getDb();
    autoExpire(db);
    return db.prepare(`
      SELECT
        m.id, m.full_name, m.phone, m.barcode, m.photo_path,
        s.id AS sub_id, s.plan_name, s.end_date, s.status,
        CAST(julianday(s.end_date) - julianday('now') AS INTEGER) AS days_remaining
      FROM subscriptions s
      JOIN members m ON s.member_id = m.id
      WHERE (s.status = 'active'  AND julianday(s.end_date)-julianday('now') <= 3)
         OR (s.status = 'expired' AND julianday('now')-julianday(s.end_date) <= 7)
      ORDER BY s.end_date ASC
    `).all();
  });

  // ═══════════════════════════════════════════════
  // MEMBERS CRUD
  // ═══════════════════════════════════════════════
  ipcMain.handle('members:get-all', () => memberSubSelect());

  ipcMain.handle('members:search', (_, query) => {
    const q = `%${query}%`;
    return memberSubSelect(`WHERE m.full_name LIKE ? OR m.phone LIKE ? OR m.barcode LIKE ?`, [q, q, q]);
  });

  ipcMain.handle('members:add', (_, data) => {
    const db = getDb();
    let barcode = (data.barcode || '').trim();
    if (!barcode) {
      let attempt = generateBarcode();
      while (db.prepare('SELECT id FROM members WHERE barcode=?').get(attempt)) attempt = generateBarcode();
      barcode = attempt;
    } else {
      if (db.prepare('SELECT id FROM members WHERE barcode=?').get(barcode)) return { error: 'barcode_exists' };
    }
    const result = db.prepare(`
      INSERT INTO members (full_name,phone,barcode,gender,birth_date,weight_kg,height_cm,goal,join_date,photo_path)
      VALUES (?,?,?,?,?,?,?,?,date('now'),?)
    `).run(data.full_name, data.phone||null, barcode, data.gender||null, data.birth_date||null,
           data.weight_kg ? parseFloat(data.weight_kg) : null, data.height_cm ? parseFloat(data.height_cm) : null,
           data.goal||null, data.photo_path||null);
    return { id: result.lastInsertRowid, barcode };
  });

  ipcMain.handle('members:update', (_, data) => {
    const db = getDb();
    if (db.prepare('SELECT id FROM members WHERE barcode=? AND id!=?').get(data.barcode, data.id))
      return { error: 'barcode_exists' };
    const result = db.prepare(`
      UPDATE members SET full_name=?,phone=?,barcode=?,gender=?,birth_date=?,weight_kg=?,height_cm=?,goal=?,photo_path=? WHERE id=?
    `).run(data.full_name, data.phone||null, data.barcode, data.gender||null, data.birth_date||null,
           data.weight_kg ? parseFloat(data.weight_kg) : null, data.height_cm ? parseFloat(data.height_cm) : null,
           data.goal||null, data.photo_path||null, data.id);
    return { changes: result.changes };
  });

  ipcMain.handle('members:delete', (_, id) => {
    const db = getDb();
    const member = db.prepare('SELECT photo_path FROM members WHERE id=?').get(id);
    const r = db.prepare('DELETE FROM members WHERE id=?').run(id);
    if (r.changes > 0 && member?.photo_path) {
      try {
        const filePath = path.join(getPhotosDir(), path.basename(member.photo_path));
        if (fs.existsSync(filePath)) fs.unlinkSync(filePath);
      } catch {}
    }
    return { changes: r.changes };
  });

  // ═══════════════════════════════════════════════
  // MEDIA / MEMBER PHOTOS
  // ═══════════════════════════════════════════════
  ipcMain.handle('media:save-member-photo', (_, { dataUrl, oldPhotoPath }) => {
    const match = String(dataUrl || '').match(/^data:image\/(jpeg|jpg|png|webp);base64,(.+)$/i);
    if (!match) return { error: 'invalid_image' };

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
  ipcMain.handle('members:get-all-simple', ()      => getDb().prepare('SELECT id,full_name,barcode FROM members ORDER BY full_name ASC').all());

  // ═══════════════════════════════════════════════
  // SUBSCRIPTIONS
  // ═══════════════════════════════════════════════
  ipcMain.handle('subs:get-all', (_, filter = 'all') => {
    const db = getDb();
    autoExpire(db);
    const filters = {
      active:   `WHERE s.status='active' AND CAST(julianday(s.end_date)-julianday('now') AS INTEGER) > 3`,
      expiring: `WHERE s.status='active' AND CAST(julianday(s.end_date)-julianday('now') AS INTEGER) <= 3`,
      expired:  `WHERE s.status='expired'`,
    };
    return db.prepare(`
      SELECT s.*, m.full_name, m.barcode AS member_barcode, m.photo_path,
        CAST(julianday(s.end_date)-julianday('now') AS INTEGER) AS days_remaining
      FROM subscriptions s JOIN members m ON s.member_id=m.id
      ${filters[filter] || ''}
      ORDER BY s.id DESC
    `).all();
  });

  ipcMain.handle('subs:get-by-member', (_, member_id) =>
    getDb().prepare(`SELECT *,CAST(julianday(end_date)-julianday('now') AS INTEGER) AS days_remaining FROM subscriptions WHERE member_id=? ORDER BY id DESC`).all(member_id));

  ipcMain.handle('subs:add', (_, data) => {
    const db = getDb();
    const days      = data.plan_key === 'custom' ? Math.max(1, parseInt(data.custom_days)||30) : (PLAN_DAYS[data.plan_key]||30);
    const startDate = data.start_date || new Date().toISOString().split('T')[0];
    const endDate   = db.prepare(`SELECT date(?,'+' || ? || ' days') AS d`).get(startDate, days).d;
    const price     = Math.max(0, parseFloat(data.price) || 0);
    const rawPaid   = data.amount_paid !== undefined && data.amount_paid !== '' ? parseFloat(data.amount_paid) : price;
    const paid      = Math.min(price, Math.max(0, isNaN(rawPaid) ? price : rawPaid));
    const due       = Math.max(0, price - paid);

    db.prepare(`UPDATE subscriptions SET status='superseded' WHERE member_id=? AND status='active'`).run(data.member_id);
    const result = db.prepare(`
      INSERT INTO subscriptions (member_id,plan_name,price,amount_paid,amount_due,start_date,end_date,status)
      VALUES (?,?,?,?,?,?,?,'active')
    `).run(data.member_id, data.plan_name, price, paid, due, startDate, endDate);
    return { id: result.lastInsertRowid, end_date: endDate, amount_due: due };
  });

  ipcMain.handle('subs:freeze', (_, subId) => {
    const db = getDb();
    const r = db.prepare(`
      UPDATE subscriptions
      SET is_frozen = 1, frozen_start_date = date('now')
      WHERE id = ? AND status = 'active' AND is_frozen = 0
    `).run(Number(subId));
    return { changes: r.changes };
  });

  ipcMain.handle('subs:unfreeze', (_, subId) => {
    const db = getDb();
    const sub = db.prepare('SELECT * FROM subscriptions WHERE id = ?').get(Number(subId));
    if (!sub || sub.is_frozen !== 1) return { changes: 0 };

    const frozenDaysRow = db.prepare(`
      SELECT MAX(0, CAST(julianday('now') - julianday(COALESCE(?, date('now'))) AS INTEGER)) AS d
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
    return { changes: r.changes, frozen_days: frozenDays, new_end_date: newEnd };
  });

  ipcMain.handle('subs:settle-debt', (_, subId) => {
    const db = getDb();
    const r = db.prepare(`
      UPDATE subscriptions SET amount_paid = price, amount_due = 0 WHERE id = ?
    `).run(Number(subId));
    return { changes: r.changes };
  });

  ipcMain.handle('subs:delete', (_, id) => { const r = getDb().prepare('DELETE FROM subscriptions WHERE id=?').run(id); return { changes: r.changes }; });

  // ═══════════════════════════════════════════════
  // ATTENDANCE
  // ═══════════════════════════════════════════════
  ipcMain.handle('attendance:check-in', async (_, barcode) => {
    const db      = getDb();
    const trimmed = barcode.trim();
    if (!trimmed) return { success: false, error: 'empty' };
    const member  = db.prepare('SELECT * FROM members WHERE barcode=?').get(trimmed);
    if (!member)  return { success: false, error: 'not_found' };
    const sub     = db.prepare(`
      SELECT *, CAST(julianday(end_date)-julianday('now') AS INTEGER) AS days_remaining
      FROM subscriptions WHERE member_id=? AND status='active' AND (is_frozen=1 OR end_date>=date('now'))
      ORDER BY end_date DESC LIMIT 1`).get(member.id);
    if (!sub) return { success: false, error: 'no_active_sub', member };
    if (sub.is_frozen === 1) return { success: false, error: 'frozen', member, subscription: sub };
    db.prepare(`INSERT INTO attendance (member_id,check_in_time) VALUES (?,datetime('now'))`).run(member.id);
    const door = await doorService.unlockDoor();
    return { success: true, member, subscription: sub, days_remaining: sub.days_remaining, door };
  });

  ipcMain.handle('attendance:get-today', () =>
    getDb().prepare(`
      SELECT a.id,a.check_in_time,m.full_name,m.barcode,m.gender,m.photo_path
      FROM attendance a JOIN members m ON a.member_id=m.id
      WHERE date(a.check_in_time)=date('now') ORDER BY a.check_in_time DESC
    `).all());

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
        error: err.code || err.message || 'AI_GENERATION_FAILED',
      };
    }
  });

  ipcMain.handle('ai:get-member-plans', (_, memberId) => {
    return getDb().prepare(`
      SELECT id, member_id, created_at, prompt_summary, workout_json, diet_json
      FROM   ai_plans
      WHERE  member_id = ?
      ORDER  BY id DESC
    `).all(Number(memberId));
  });

  ipcMain.handle('ai:delete-plan', (_, planId) => {
    const r = getDb().prepare('DELETE FROM ai_plans WHERE id=?').run(Number(planId));
    return { changes: r.changes };
  });

  ipcMain.handle('pdf:export-ai-plan', async (_, payload) => {
    if (!mainWindow) return { error: 'no_window' };
    try {
      return await exportPlanToPdf(mainWindow, payload);
    } catch (err) {
      return { success: false, error: err.message || 'PDF_EXPORT_FAILED' };
    }
  });

  // ═══════════════════════════════════════════════
  // BODY PROGRESS TRACKER & AI ADJUSTMENT
  // ═══════════════════════════════════════════════
  ipcMain.handle('progress:get-by-member', (_, memberId) => {
    return getDb().prepare(`
      SELECT * FROM progress_logs WHERE member_id = ? ORDER BY log_date ASC, id ASC
    `).all(Number(memberId));
  });

  ipcMain.handle('progress:add', (_, data) => {
    const db = getDb();
    const logDate = data.log_date || new Date().toISOString().split('T')[0];
    const weight  = parseFloat(data.weight_kg);
    const fat     = data.body_fat_pct !== undefined && data.body_fat_pct !== '' ? parseFloat(data.body_fat_pct) : null;
    const res = db.prepare(`
      INSERT INTO progress_logs (member_id, log_date, weight_kg, body_fat_pct, notes)
      VALUES (?, ?, ?, ?, ?)
    `).run(Number(data.member_id), logDate, weight, fat, data.notes || null);

    // Keep member's current weight synced
    if (!isNaN(weight)) {
      db.prepare('UPDATE members SET weight_kg = ? WHERE id = ?').run(weight, Number(data.member_id));
    }
    return { id: res.lastInsertRowid };
  });

  ipcMain.handle('progress:delete', (_, id) => {
    const r = getDb().prepare('DELETE FROM progress_logs WHERE id = ?').run(Number(id));
    return { changes: r.changes };
  });

  ipcMain.handle('ai:adjust-plan', async (_, memberId) => {
    try {
      const db = getDb();
      const member = db.prepare('SELECT * FROM members WHERE id = ?').get(Number(memberId));
      if (!member) return { success: false, error: 'MEMBER_NOT_FOUND' };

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
      return { success: false, error: err.code || err.message || 'AI_ADJUST_FAILED' };
    }
  });

  // ═══════════════════════════════════════════════
  // BACKUP & CLIPBOARD
  // ═══════════════════════════════════════════════
  ipcMain.handle('backup:export', async () => {
    if (!mainWindow) return { error: 'no_window' };
    const result = await dialog.showSaveDialog(mainWindow, {
      title:       'حفظ نسخة احتياطية من قاعدة البيانات',
      defaultPath: `gym-backup-${new Date().toISOString().split('T')[0]}.db`,
      filters:     [{ name: 'SQLite Database', extensions: ['db'] },
                    { name: 'All Files',       extensions: ['*']  }],
    });
    if (result.canceled || !result.filePath) return { canceled: true };

    try { getDb().pragma('wal_checkpoint(TRUNCATE)'); } catch {}

    const dbPath = getActiveDbPath();
    fs.copyFileSync(dbPath, result.filePath);
    return { success: true, filePath: result.filePath };
  });

  ipcMain.handle('clipboard:write', (_, text) => {
    const { clipboard } = require('electron');
    clipboard.writeText(String(text));
    return true;
  });

  // ═══════════════════════════════════════════════
  // MINI POS (PRODUCTS & SALES)
  // ═══════════════════════════════════════════════
  ipcMain.handle('pos:get-products', () => {
    return getDb().prepare('SELECT * FROM products ORDER BY category ASC, name ASC').all();
  });

  ipcMain.handle('pos:add-product', (_, data) => {
    const res = getDb().prepare(`
      INSERT INTO products (name, price, stock_qty, category) VALUES (?, ?, ?, ?)
    `).run(data.name, parseFloat(data.price) || 0, parseInt(data.stock_qty, 10) || 0, data.category || 'drinks');
    return { id: res.lastInsertRowid };
  });

  ipcMain.handle('pos:update-product', (_, data) => {
    const res = getDb().prepare(`
      UPDATE products SET name = ?, price = ?, stock_qty = ?, category = ? WHERE id = ?
    `).run(data.name, parseFloat(data.price) || 0, parseInt(data.stock_qty, 10) || 0, data.category || 'drinks', Number(data.id));
    return { changes: res.changes };
  });

  ipcMain.handle('pos:delete-product', (_, id) => {
    const res = getDb().prepare('DELETE FROM products WHERE id = ?').run(Number(id));
    return { changes: res.changes };
  });

  ipcMain.handle('pos:checkout', (_, items) => {
    if (!Array.isArray(items) || items.length === 0) {
      return { success: false, error: 'السلة فارغة' };
    }
    const db = getDb();
    const getProd = db.prepare('SELECT * FROM products WHERE id = ?');
    const decStock = db.prepare('UPDATE products SET stock_qty = stock_qty - ? WHERE id = ?');
    const insSale = db.prepare('INSERT INTO sales (product_id, qty, total_price, sale_date) VALUES (?, ?, ?, datetime(\'now\'))');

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
      return { success: true, total };
    } catch (err) {
      return { success: false, error: err.message };
    }
  });

  ipcMain.handle('pos:get-today-sales', () => {
    const db = getDb();
    const rows = db.prepare(`
      SELECT s.id, s.qty, s.total_price, s.sale_date, p.name AS product_name
      FROM sales s
      JOIN products p ON s.product_id = p.id
      WHERE date(s.sale_date) = date('now')
      ORDER BY s.sale_date DESC, s.id DESC
    `).all();
    const totalToday = rows.reduce((sum, r) => sum + Number(r.total_price || 0), 0);
    return { rows, totalToday };
  });

  // ═══════════════════════════════════════════════
  // HARDWARE / DOOR RELAY (USB SERIAL)
  // ═══════════════════════════════════════════════
  ipcMain.handle('hardware:list-ports',  ()         => doorService.listPorts());
  ipcMain.handle('hardware:get-status',  ()         => doorService.getStatus());
  ipcMain.handle('hardware:set-port',    (_, port)  => doorService.setSavedPort(port));
  ipcMain.handle('hardware:test-unlock', ()         => doorService.unlockDoor());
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
  initDatabase(getActiveDbPath());
  registerIpcHandlers();
  createMainWindow();
  app.on('activate', () => { if (BrowserWindow.getAllWindows().length === 0) createMainWindow(); });
});
app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit(); });
app.on('before-quit', () => {
  doorService.closeDoorPort();
  closeDatabase();
});
