const fs = require('fs');
const { dialog } = require('electron');
const { getDb } = require('../database/db');
const ctx = require('./context');

function buildAuditWhere(filters = {}) {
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
}

function registerAuditIpc() {
  const { safeHandle, requireAdmin, recordAudit } = ctx;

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
    const mainWindow = ctx.getMainWindow();
    if (!mainWindow) return { success: false, data: null, error: 'no_window' };
    const { whereSql, params } = buildAuditWhere(filters);
    const rows = getDb().prepare(`SELECT * FROM audit_logs ${whereSql} ORDER BY id DESC`).all(...params);

    const res = await dialog.showSaveDialog(mainWindow, {
      title: 'Export Audit Logs (CSV)',
      defaultPath: `audit-logs-${ctx.localDateStr()}.csv`,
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
}

module.exports = { registerAuditIpc };
