const fs = require('fs');
const path = require('path');
const { getDb } = require('../database/db');
const ctx = require('./context');

function registerMembersIpc() {
  const { safeHandle, requireAdmin, recordAudit, memberSubSelect, generateBarcode, getPhotosDir, autoExpire, currentSubIdSql, SUB_STATUS_CASE } = ctx;

  const photoFile = (name) => path.join(getPhotosDir(), path.basename(String(name)));
  const removePhoto = (name) => {
    if (!name) return;
    try { fs.rmSync(photoFile(name), { force: true }); } catch {}
  };
  // A scanned code matches either column, so it must be unique across both.
  const barcodeTaken = (db, code, exceptId = 0) => Boolean(
    db.prepare('SELECT id FROM members WHERE (barcode=? OR nfc_uid=?) AND id!=?').get(code, code, exceptId)
  );

  safeHandle('members:get-all', () => memberSubSelect(), []);

  safeHandle('members:getPaginated', (_, params = {}) => {
    const db = getDb();
    autoExpire(db);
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
          s.start_date AS sub_start_date,
          ${SUB_STATUS_CASE} AS subscription_status
        FROM members m
        LEFT JOIN subscriptions s ON s.id = ${currentSubIdSql('m.id')}
        ${whereParts.length ? 'WHERE ' + whereParts.join(' AND ') : ''}
      )
    `;

    let statusWhere = '';
    let statusParams = [];
    if (statusFilter === 'debt') {
      statusWhere = 'WHERE COALESCE(sub_amount_due, 0) > 0';
    } else if (statusFilter && statusFilter !== 'all') {
      statusWhere = 'WHERE subscription_status = ?';
      statusParams = [statusFilter];
    }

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
      `WHERE LOWER(m.full_name) LIKE LOWER(?) OR LOWER(COALESCE(m.phone,'')) LIKE LOWER(?) OR LOWER(COALESCE(m.barcode,'')) LIKE LOWER(?) OR LOWER(COALESCE(m.nfc_uid,'')) LIKE LOWER(?)`,
      [q, q, q, q]
    );
  }, []);

  safeHandle('members:add', (_, data) => {
    const fullName = String(data?.full_name || '').trim();
    if (!fullName) return { success: false, data: null, error: 'full_name_required' };

    const db = getDb();
    let barcode = String(data.barcode || '').trim();
    if (!barcode) {
      let attempt = generateBarcode();
      while (barcodeTaken(db, attempt)) attempt = generateBarcode();
      barcode = attempt;
    } else if (barcodeTaken(db, barcode)) {
      return { success: false, data: null, error: 'barcode_exists' };
    }
    const result = db.prepare(`
      INSERT INTO members (full_name,phone,barcode,gender,birth_date,weight_kg,height_cm,goal,join_date,photo_path)
      VALUES (?,?,?,?,?,?,?,?,date('now','localtime'),?)
    `).run(
      fullName,
      data.phone || null,
      barcode,
      data.gender || null,
      data.birth_date || null,
      data.weight_kg ? parseFloat(data.weight_kg) : null,
      data.height_cm ? parseFloat(data.height_cm) : null,
      data.goal || null,
      data.photo_path || null
    );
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
    if (barcodeTaken(db, barcode, id)) {
      return { success: false, data: null, error: 'barcode_exists' };
    }
    const previousPhoto = db.prepare('SELECT photo_path FROM members WHERE id=?').get(id)?.photo_path;
    const result = db.prepare(`
      UPDATE members SET full_name=?,phone=?,barcode=?,gender=?,birth_date=?,weight_kg=?,height_cm=?,goal=?,photo_path=? WHERE id=?
    `).run(
      fullName,
      data.phone || null,
      barcode,
      data.gender || null,
      data.birth_date || null,
      data.weight_kg ? parseFloat(data.weight_kg) : null,
      data.height_cm ? parseFloat(data.height_cm) : null,
      data.goal || null,
      data.photo_path || null,
      id
    );
    if (result.changes && previousPhoto && previousPhoto !== (data.photo_path || null)) removePhoto(previousPhoto);
    return { changes: result.changes };
  });

  safeHandle('members:delete', (_, id) => {
    requireAdmin();
    const db = getDb();
    const member = db.prepare('SELECT full_name, barcode, photo_path FROM members WHERE id=?').get(Number(id));
    const r = db.prepare('DELETE FROM members WHERE id=?').run(Number(id));
    if (r.changes > 0) {
      recordAudit('MEMBER_DELETE', `Deleted member: ${member?.full_name || id} (${member?.barcode || '—'})`);
      removePhoto(member?.photo_path);
    }
    return { changes: r.changes };
  });

  safeHandle('media:save-member-photo', (_, payload) => {
    // The previous photo is removed by members:update, once the member row is really saved.
    const { dataUrl } = payload || {};
    const match = String(dataUrl || '').match(/^data:image\/(jpeg|jpg|png|webp);base64,(.+)$/i);
    if (!match) return { success: false, data: null, error: 'invalid_image' };

    const ext = { png: 'png', webp: 'webp' }[match[1].toLowerCase()] || 'jpg';
    const filename = `member_${Date.now()}_${Math.floor(Math.random() * 1000)}.${ext}`;
    const destPath = path.join(getPhotosDir(), filename);
    fs.writeFileSync(destPath, Buffer.from(match[2], 'base64'));

    return { photo_path: filename };
  });

  safeHandle('members:get-all-simple', () => getDb().prepare('SELECT id,full_name,barcode FROM members ORDER BY full_name ASC').all(), []);
}

module.exports = { registerMembersIpc };
