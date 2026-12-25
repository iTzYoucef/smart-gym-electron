const { getDb } = require('../database/db');
const ctx = require('./context');

function registerPosIpc() {
  const { safeHandle, requireAuth, requireAdmin, recordAudit } = ctx;

  safeHandle('pos:get-products', () => {
    requireAuth();
    return getDb().prepare('SELECT * FROM products WHERE is_active=1 ORDER BY category ASC, name ASC').all();
  }, []);

  safeHandle('pos:add-product', (_, data) => {
    requireAdmin();
    const name = String(data?.name || '').trim();
    if (!name) return { success: false, data: null, error: 'product_name_required' };
    const res = getDb().prepare(`
      INSERT INTO products (name, price, stock_qty, category) VALUES (?, ?, ?, ?)
    `).run(name, Math.max(0, parseFloat(data.price) || 0), Math.max(0, parseInt(data.stock_qty, 10) || 0), data.category || 'drinks');
    recordAudit('POS_PRODUCT_ADD', `Added product ${name} (${data.price || 0} DZD)`);
    return { id: res.lastInsertRowid };
  });

  safeHandle('pos:update-product', (_, data) => {
    requireAdmin();
    const name = String(data?.name || '').trim();
    const id = Number(data?.id);
    if (!id || !name) return { success: false, data: null, error: 'invalid_product_data' };
    const db = getDb();
    const before = db.prepare('SELECT name FROM products WHERE id=? AND is_active=1').get(id);
    const res = db.prepare(`
      UPDATE products SET name = ?, price = ?, stock_qty = ?, category = ? WHERE id = ?
    `).run(name, Math.max(0, parseFloat(data.price) || 0), Math.max(0, parseInt(data.stock_qty, 10) || 0), data.category || 'drinks', id);
    if (res.changes) recordAudit('POS_PRODUCT_UPDATE', `Updated product ${before?.name || id} -> ${name} (${data.price || 0} DZD)`);
    return { changes: res.changes };
  });

  safeHandle('pos:delete-product', (_, id) => {
    requireAdmin();
    const db = getDb();
    const product = db.prepare('SELECT name FROM products WHERE id=? AND is_active=1').get(Number(id));
    const res = db.prepare('UPDATE products SET is_active=0 WHERE id=? AND is_active=1').run(Number(id));
    if (res.changes) recordAudit('POS_PRODUCT_ARCHIVE', `Archived product ${product?.name || id}; sales retained`);
    return { changes: res.changes };
  });

  safeHandle('pos:checkout', (_, items) => {
    requireAuth();
    if (!Array.isArray(items) || items.length === 0) {
      return { success: false, data: null, error: 'السلة فارغة' };
    }
    const db = getDb();
    const getProd = db.prepare('SELECT * FROM products WHERE id = ? AND is_active=1');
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

    const total = runTx(items);
    recordAudit('POS_SALE', `POS sale (${items.length} item(s)) — ${total} DZD`);
    return { success: true, data: { total }, total };
  });

  safeHandle('pos:get-today-sales', () => {
    requireAuth();
    const db = getDb();
    const rows = db.prepare(`
      SELECT s.id, s.qty, s.total_price, s.sale_date, COALESCE(p.name, 'POS') AS product_name
      FROM sales s
      LEFT JOIN products p ON s.product_id = p.id
      WHERE date(s.sale_date) = date('now', 'localtime')
      ORDER BY s.sale_date DESC, s.id DESC
    `).all();
    const totalToday = rows.reduce((sum, r) => sum + Number(r.total_price || 0), 0);
    return { rows, totalToday };
  });
}

module.exports = { registerPosIpc };
