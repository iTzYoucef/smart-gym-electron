const { getDb } = require('../database/db');
const { getChurnRisk, getDailyBrief } = require('../services/insightsService');
const ctx = require('./context');

function registerInsightsIpc() {
  const { safeHandle, requireAuth, autoExpire } = ctx;

  // One call for the dashboard: both parts share the same day and the same risk result.
  safeHandle('insights:get-overview', () => {
    const user = requireAuth();
    const db = getDb();
    autoExpire(db);
    return {
      churn: getChurnRisk(db),
      brief: getDailyBrief(db, { admin: user.role === 'admin' }),
    };
  });

  safeHandle('insights:mark-contacted', (_, memberId) => {
    const user = requireAuth();
    const id = Number(memberId);
    const db = getDb();
    if (!db.prepare('SELECT 1 FROM members WHERE id = ?').get(id)) {
      return { success: false, data: null, error: 'NOT_FOUND' };
    }
    db.prepare(`
      INSERT INTO member_followups (member_id, contacted_at, contacted_by) VALUES (?, datetime('now','localtime'), ?)
    `).run(id, user.full_name || user.username);
    return { contacted: true };
  });
}

module.exports = { registerInsightsIpc };
