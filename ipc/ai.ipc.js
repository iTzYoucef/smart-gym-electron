const { getDb } = require('../database/db');
const geminiService = require('../services/geminiService');
const { exportPlanToPdf } = require('../services/pdfService');
const ctx = require('./context');

function registerAiIpc() {
  const { safeHandle } = ctx;

  safeHandle('ai:generate-plan', async (_, payload) => {
    const { plan, prompt_summary } = await geminiService.generateFitnessPlan(payload);
    // The coach screen saves the plan itself (it may be a guest without a member record).
    if (payload?.save === false) return { success: true, plan, prompt_summary };
    const db = getDb();

    const workoutPayload = JSON.stringify({
      calories_target: plan.calories_target,
      macros:          plan.macros,
      workout_plan:    plan.workout_plan,
      coach_notes:     plan.coach_notes,
    });
    const dietPayload = JSON.stringify(plan.diet_plan);

    const res = db.prepare(`
      INSERT INTO ai_plans (member_id, prompt_summary, workout_json, diet_json, created_at)
      VALUES (?, ?, ?, ?, datetime('now','localtime'))
    `).run(Number(payload.member_id), prompt_summary, workoutPayload, dietPayload);

    const saved = db.prepare('SELECT id, created_at FROM ai_plans WHERE id=?').get(res.lastInsertRowid);
    return { success: true, id: saved.id, created_at: saved.created_at, prompt_summary, plan };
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
      INSERT INTO ai_plans (member_id, prompt_summary, workout_json, diet_json, created_at)
      VALUES (?, ?, ?, ?, datetime('now','localtime'))
    `).run(memberId, String(payload.prompt_summary || ''), workoutPayload, dietPayload);
    return {
      id: res.lastInsertRowid,
      created_at: new Date().toISOString(),
    };
  });

  safeHandle('pdf:export-ai-plan', async (_, payload) => {
    const mainWindow = ctx.getMainWindow();
    if (!mainWindow) return { success: false, data: null, error: 'no_window' };
    const rows = getDb().prepare("SELECT key, value FROM settings WHERE key IN ('gym_name','gym_phone','gym_address','gym_logo')").all();
    const gymBrand = {};
    for (const r of rows) gymBrand[r.key] = r.value || '';
    return await exportPlanToPdf(mainWindow, { ...payload, gymBrand });
  });

  safeHandle('progress:get-by-member', (_, memberId) => {
    return getDb().prepare(`
      SELECT * FROM progress_logs WHERE member_id = ? ORDER BY log_date ASC, id ASC
    `).all(Number(memberId));
  }, []);

  safeHandle('progress:add', (_, data) => {
    const memberId = Number(data?.member_id);
    const weight = parseFloat(data?.weight_kg);
    if (!memberId || isNaN(weight) || weight <= 0) {
      return { success: false, data: null, error: 'invalid_progress_data' };
    }

    const db = getDb();
    const logDate = data.log_date || db.prepare(`SELECT date('now','localtime') AS d`).get().d;
    const rawFat = data.body_fat_pct !== undefined && data.body_fat_pct !== '' ? parseFloat(data.body_fat_pct) : null;
    const fat = rawFat !== null && !isNaN(rawFat) ? rawFat : null;
    const res = db.prepare(`
      INSERT INTO progress_logs (member_id, log_date, weight_kg, body_fat_pct, notes)
      VALUES (?, ?, ?, ?, ?)
    `).run(memberId, logDate, weight, fat, data.notes || null);

    db.prepare('UPDATE members SET weight_kg = ? WHERE id = ?').run(weight, memberId);
    return { id: res.lastInsertRowid };
  });

  safeHandle('progress:delete', (_, id) => {
    const r = getDb().prepare('DELETE FROM progress_logs WHERE id = ?').run(Number(id));
    return { changes: r.changes };
  });

  safeHandle('ai:adjust-plan', async (_, memberId, lang = 'ar') => {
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
      INSERT INTO ai_plans (member_id, prompt_summary, workout_json, diet_json, created_at)
      VALUES (?, ?, ?, ?, datetime('now','localtime'))
    `).run(member.id, prompt_summary, workoutPayload, dietPayload);

    const saved = db.prepare('SELECT id, created_at FROM ai_plans WHERE id=?').get(res.lastInsertRowid);
    return { success: true, id: saved.id, created_at: saved.created_at, prompt_summary, plan };
  });
}

module.exports = { registerAiIpc };
