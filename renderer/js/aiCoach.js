// renderer/js/aiCoach.js
// AI Personal Trainer & Nutritionist powered by Gemini 2.5 Flash

import { openModal, closeModal, showToast, confirmDialog, unwrapIpc } from './app.js';
import { t, getLang, getDateLocale } from './i18n.js';
import { svgIcon } from './icons.js';

let _membersCache = [];
let _boundEvents  = false;

// ─── Entry point ─────────────────────────────────────────────────────────────
export async function initAiCoach() {
  if (!_boundEvents) {
    bindEvents();
    window.addEventListener('lang-changed', () => {
      refreshApiKeyBadge();
      const sel = document.getElementById('ai-member-select');
      if (sel?.value) loadMemberHistory(Number(sel.value));
    });
    _boundEvents = true;
  }
  await Promise.all([loadMembersDropdown(), refreshApiKeyBadge()]);
}

async function loadMembersDropdown() {
  const select = document.getElementById('ai-member-select');
  if (!select) return;

  try {
    _membersCache = unwrapIpc(await window.gymAPI.getMembers(), []);
    const current = select.value;

    select.innerHTML = `<option value="">${t('ai_select_member_opt')}</option>` + _membersCache.map((m) =>
      `<option value="${m.id}">${escHtml(m.full_name)} (${escHtml(m.barcode)})</option>`
    ).join('');

    if (current && _membersCache.some((m) => String(m.id) === current)) {
      select.value = current;
      await loadMemberHistory(Number(current));
    }
  } catch (err) {
    console.error('Failed to load members for AI Coach:', err);
  }
}

export async function refreshApiKeyBadge() {
  const badge = document.getElementById('ai-key-status-badge');
  const dashStatus = document.getElementById('dash-ai-status');
  const dashDot    = document.getElementById('dash-ai-dot');
  try {
    const status = await window.gymAPI.getApiKeyStatus();
    if (badge) {
      badge.innerHTML = status.configured
        ? `${svgIcon('check', 12)} ${t('ai_key_connected')}`
        : t('ai_key_missing');
      badge.className = `badge ${status.configured ? 'badge-active' : 'badge-warning'}`;
    }
    if (dashStatus && dashDot) {
      dashStatus.textContent = status.configured ? t('sys_enabled') : t('sys_disabled');
      dashStatus.className   = `status-item-value ${status.configured ? 'text-success' : 'text-warning'}`;
      dashDot.className      = `status-item-dot ${status.configured ? 'dot-green' : 'dot-amber'}`;
    }
    return status;
  } catch {
    return { configured: false, masked: '' };
  }
}

// ─── Event Wiring ────────────────────────────────────────────────────────────
function bindEvents() {
  const memberSel = document.getElementById('ai-member-select');
  const form      = document.getElementById('ai-coach-form');
  const settingsBtn = document.getElementById('btn-ai-settings');

  memberSel?.addEventListener('change', async () => {
    const id = Number(memberSel.value);
    const member = _membersCache.find((m) => m.id === id);
    autoFillMemberFields(member);
    if (id) {
      await loadMemberHistory(id);
    } else {
      renderHistoryEmpty();
    }
  });

  settingsBtn?.addEventListener('click', openApiSettingsModal);

  form?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const fd = new FormData(form);
    const data = Object.fromEntries(fd.entries());

    if (!data.member_id) {
      showToast('error', t('toast_warning'), t('msg_select_member_first'));
      return;
    }

    if (!navigator.onLine) {
      showToast('error', t('err_offline'), t('msg_offline_ai'));
      return;
    }

    const member = _membersCache.find((m) => m.id === Number(data.member_id));
    setGenerating(true);

    try {
      const res = await window.gymAPI.generateAiPlan({
        ...data,
        member_name: member?.full_name || '',
        lang: getLang(),
      });

      if (!res.success) {
        if (res.error === 'GEMINI_API_KEY_MISSING') {
          showToast('error', t('msg_api_key_missing_title'), t('msg_api_key_missing'));
          openApiSettingsModal();
        } else {
          showToast('error', t('toast_error'), `${t('msg_ai_gen_fail')}: ${res.error}`);
        }
        return;
      }

      renderGeneratedPlan(res.plan, {
        member:     member || { full_name: '' },
        memberName: member?.full_name || '',
        createdAt:  res.created_at,
        summary:    res.prompt_summary,
      });

      showToast('success', t('toast_success'), t('msg_plan_generated'));
      await loadMemberHistory(Number(data.member_id));
    } catch (err) {
      showToast('error', t('toast_error'), t('msg_ai_gen_fail'));
    } finally {
      setGenerating(false);
    }
  });
}

function autoFillMemberFields(member) {
  const weightEl = document.getElementById('ai-weight');
  const heightEl = document.getElementById('ai-height');
  const genderEl = document.getElementById('ai-gender');
  const goalEl   = document.getElementById('ai-goal');

  if (!member) {
    if (weightEl) weightEl.value = '';
    if (heightEl) heightEl.value = '';
    if (genderEl) genderEl.value = '';
    if (goalEl)   goalEl.value   = 'general_fitness';
    return;
  }

  if (weightEl) weightEl.value = member.weight_kg ?? '';
  if (heightEl) heightEl.value = member.height_cm ?? '';
  if (genderEl) genderEl.value = member.gender || '';
  if (goalEl)   goalEl.value   = member.goal || 'general_fitness';
}

// ─── Settings Modal ──────────────────────────────────────────────────────────
export async function openApiSettingsModal() {
  const status = await refreshApiKeyBadge();
  const html = `
    <form id="api-settings-form" class="modal-form" autocomplete="off">
      <div class="form-group">
        <label class="form-label">${t('lbl_gemini_key')}</label>
        <input
          class="glass-field mono"
          type="password"
          name="api_key"
          id="settings-api-key-input"
          placeholder="${status.configured ? t('ph_current_key', { masked: status.masked }) : 'AIzaSy...'}"
        />
        <small class="form-hint">${t('hint_gemini_key')}</small>
      </div>
      <div class="modal-footer">
        <button type="button" class="glass-btn" id="btn-cancel-settings">${t('btn_cancel')}</button>
        <button type="submit" class="glass-btn glass-btn-primary">${t('btn_save_key')}</button>
      </div>
    </form>
  `;

  openModal(t('modal_api_settings'), html);
  document.getElementById('btn-cancel-settings')?.addEventListener('click', closeModal);

  document.getElementById('api-settings-form')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const val = document.getElementById('settings-api-key-input')?.value.trim();
    if (!val) {
      showToast('error', t('toast_warning'), t('msg_ai_key_invalid'));
      return;
    }
    try {
      await window.gymAPI.saveApiKey(val);
      await refreshApiKeyBadge();
      closeModal();
      showToast('success', t('toast_saved'), t('msg_ai_key_saved'));
    } catch {
      showToast('error', t('toast_error'), t('toast_error'));
    }
  });
}

// ─── Render Plan Result ──────────────────────────────────────────────────────
function renderGeneratedPlan(plan, meta = {}) {
  const container = document.getElementById('ai-plan-output');
  if (!container) return;

  const macros = plan.macros || { protein_g: 0, carbs_g: 0, fats_g: 0 };
  const workoutDays = Array.isArray(plan.workout_plan) ? plan.workout_plan : [];
  const dietMeals   = Array.isArray(plan.diet_plan) ? plan.diet_plan : [];
  const notes       = Array.isArray(plan.coach_notes) ? plan.coach_notes : [];

  container.innerHTML = `
    <div class="ai-result-header glass-panel">
      <div>
        <h3>${t('ai_plan_for', { name: escHtml(meta.memberName || t('lbl_member')) })}</h3>
        <p class="text-muted">${escHtml(meta.summary || '')}</p>
      </div>
      <div class="ai-header-actions">
        <div class="ai-macros-strip">
          <div class="macro-pill macro-cal">
            <span>${t('ai_calories')}</span>
            <strong>${Number(plan.calories_target || 0).toLocaleString('en-US')} kcal</strong>
          </div>
          <div class="macro-pill macro-pro">
            <span>${t('ai_protein')}</span>
            <strong>${macros.protein_g}g</strong>
          </div>
          <div class="macro-pill macro-carb">
            <span>${t('ai_carbs')}</span>
            <strong>${macros.carbs_g}g</strong>
          </div>
          <div class="macro-pill macro-fat">
            <span>${t('ai_fats')}</span>
            <strong>${macros.fats_g}g</strong>
          </div>
        </div>
        <button class="glass-btn glass-btn-primary" id="btn-export-ai-pdf" type="button">
          <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><polyline points="14 2 14 8 20 8"/><line x1="16" y1="13" x2="8" y2="13"/><line x1="16" y1="17" x2="8" y2="17"/></svg>
          ${t('btn_export_pdf')}
        </button>
      </div>
    </div>

    <div class="ai-section-block">
      <h4 class="ai-block-title">${t('ai_workout_title')}</h4>
      <div class="ai-workout-grid">
        ${workoutDays.map((day) => `
          <div class="glass-panel ai-day-card">
            <div class="ai-day-head">
              <strong>${escHtml(day.day_name)}</strong>
              <span class="plan-chip">${escHtml(day.focus)}</span>
            </div>
            <table class="glass-table ai-ex-table">
              <thead>
                <tr>
                  <th>${t('th_exercise')}</th>
                  <th>${t('th_sets')}</th>
                  <th>${t('th_reps')}</th>
                  <th>${t('th_rest')}</th>
                </tr>
              </thead>
              <tbody>
                ${(day.exercises || []).map((ex) => `
                  <tr>
                    <td class="member-name">${escHtml(ex.name)}</td>
                    <td class="mono">${ex.sets}</td>
                    <td class="mono">${escHtml(ex.reps)}</td>
                    <td class="mono text-muted">${ex.rest_seconds}${t('unit_sec')}</td>
                  </tr>
                `).join('')}
              </tbody>
            </table>
          </div>
        `).join('')}
      </div>
    </div>

    <div class="ai-section-block">
      <h4 class="ai-block-title">${t('ai_diet_title')}</h4>
      <div class="ai-diet-grid">
        ${dietMeals.map((meal) => `
          <div class="glass-card ai-meal-card">
            <div class="ai-meal-head">
              <strong>${escHtml(meal.meal_name)}</strong>
              <span class="badge badge-active">${meal.calories} kcal</span>
            </div>
            <ul class="ai-food-list">
              ${(meal.foods || []).map((f) => `<li>${escHtml(f)}</li>`).join('')}
            </ul>
          </div>
        `).join('')}
      </div>
    </div>

    ${notes.length ? `
      <div class="glass-panel ai-notes-card">
        <h4 class="ai-block-title">${t('ai_notes_title')}</h4>
        <ul class="ai-notes-list">
          ${notes.map((n) => `<li>${escHtml(n)}</li>`).join('')}
        </ul>
      </div>
    ` : ''}
  `;

  document.getElementById('btn-export-ai-pdf')?.addEventListener('click', async () => {
    try {
      const res = await window.gymAPI.exportPlanToPdf({
        member: meta.member || { full_name: meta.memberName || 'Member' },
        plan,
        summary: meta.summary || '',
        lang: getLang(),
      });
      if (res?.canceled) return;
      if (res?.success) {
        showToast('success', t('toast_success'), t('msg_pdf_exported'));
      } else {
        showToast('error', t('toast_error'), t('msg_pdf_fail'));
      }
    } catch {
      showToast('error', t('toast_error'), t('msg_pdf_fail'));
    }
  });
}

// ─── Member Plan History ─────────────────────────────────────────────────────
async function loadMemberHistory(memberId) {
  const listEl = document.getElementById('ai-history-list');
  if (!listEl) return;

  try {
    const rows = unwrapIpc(await window.gymAPI.getMemberAiPlans(memberId), []);
    if (!rows.length) {
      renderHistoryEmpty();
      return;
    }

    listEl.innerHTML = rows.map((row) => {
      const dateStr = new Date(row.created_at).toLocaleDateString(getDateLocale(), {
        year: 'numeric', month: 'short', day: 'numeric',
      });
      return `
        <div class="ai-history-item" data-plan-id="${row.id}">
          <div class="ai-history-info">
            <div class="ai-history-summary">${escHtml(row.prompt_summary || 'خطة تدريبية')}</div>
            <div class="ai-history-date">${dateStr}</div>
          </div>
          <div class="row-actions">
            <button class="glass-btn glass-btn-xs btn-view-ai-plan" data-id="${row.id}" type="button">${t('btn_view')}</button>
            <button class="glass-btn glass-btn-xs btn-danger btn-del-ai-plan" data-id="${row.id}" type="button">${t('btn_delete')}</button>
          </div>
        </div>
      `;
    }).join('');

    listEl.querySelectorAll('.btn-view-ai-plan').forEach((btn) => {
      btn.addEventListener('click', () => {
        const row = rows.find((r) => r.id === Number(btn.dataset.id));
        if (!row) return;
        try {
          const w = JSON.parse(row.workout_json || '{}');
          const d = JSON.parse(row.diet_json || '[]');
          const member = _membersCache.find((m) => m.id === row.member_id);
          renderGeneratedPlan(
            { ...w, diet_plan: d },
            { member: member || { full_name: '' }, memberName: member?.full_name || '', createdAt: row.created_at, summary: row.prompt_summary }
          );
        } catch {
          showToast('error', t('toast_error'), t('msg_plan_corrupt'));
        }
      });
    });

    listEl.querySelectorAll('.btn-del-ai-plan').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const ok = await confirmDialog(t('confirm_delete_plan'));
        if (!ok) return;
        try {
          await window.gymAPI.deleteAiPlan(Number(btn.dataset.id));
          showToast('success', t('toast_deleted'), t('msg_plan_deleted'));
          await loadMemberHistory(memberId);
        } catch {
          showToast('error', t('toast_error'), t('toast_error'));
        }
      });
    });
  } catch (err) {
    console.error('Failed to load AI plan history:', err);
  }
}

function renderHistoryEmpty() {
  const listEl = document.getElementById('ai-history-list');
  if (listEl) {
    listEl.innerHTML = `<div class="ai-history-empty">${t('ai_history_none')}</div>`;
  }
}

function setGenerating(on) {
  const loader = document.getElementById('ai-loading-overlay');
  const btn    = document.getElementById('btn-generate-ai');
  loader?.classList.toggle('hidden', !on);
  if (btn) btn.disabled = on;
}

function escHtml(v) {
  return String(v ?? '').replace(/[&<>"']/g, (c) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  }[c]));
}
