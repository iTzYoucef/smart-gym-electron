// renderer/js/aiCoach.js
// 100% Offline Expert Personal Trainer & Nutritionist Engine

import { openModal, closeModal, showToast, confirmDialog, unwrapIpc, renderAvatarHtml } from './app.js';
import { t, getLang, getDateLocale } from './i18n.js';
import { svgIcon } from './icons.js';
import { generateHybridPlan } from './coach-engine.js';
import { SoundFX } from './sounds.js';

let _membersCache = [];
let _selectedMember = null;
let _memberSearchTimer = null;
let _boundEvents  = false;
let activeAiMode  = 'offline'; // 'offline' | 'cloud'

function resolveModeFromSettings() {
  const raw = window.__gymSettings?.ai_mode;
  return (raw === 'hybrid_cloud' || raw === 'cloud') ? 'cloud' : 'offline';
}

// ─── Entry point ─────────────────────────────────────────────────────────────
export async function initAiCoach() {
  activeAiMode = resolveModeFromSettings();
  if (!_boundEvents) {
    bindEvents();
    window.addEventListener('lang-changed', () => {
      syncAiModePill();
      const sel = document.getElementById('ai-member-select');
      if (sel?.value) loadMemberHistory(Number(sel.value));
      loadChurnRadar();
    });
    window.addEventListener('ai-settings-updated', () => {
      activeAiMode = resolveModeFromSettings();
      syncAiModePill();
    });
    _boundEvents = true;
  }
  syncAiModePill();
  await Promise.all([loadMembersDropdown(), refreshApiKeyBadge(), loadChurnRadar()]);
}

function syncAiModePill() {
  const pill = document.getElementById('ai-mode-pill');
  if (!pill) return;
  const isCloud = activeAiMode === 'cloud';
  pill.textContent = isCloud ? t('ai_mode_hybrid_pill') : t('ai_mode_offline_pill');
  pill.className = `badge ${isCloud ? 'badge-frozen' : 'badge-active'}`;
}

async function loadMembersDropdown(query = '') {
  const resultsEl = document.getElementById('ai-member-results');
  const hiddenInput = document.getElementById('ai-member-select');
  if (!hiddenInput) return;

  try {
    const res = unwrapIpc(await window.gymAPI.getMembersPaginated({
      page: 1,
      pageSize: 20,
      search: String(query || '').trim(),
      statusFilter: 'all',
      sortBy: 'join_date',
      sortDir: 'desc',
    }), { rows: [] });
    _membersCache = Array.isArray(res?.rows) ? res.rows : [];

    if (resultsEl) {
      if (!_membersCache.length) {
        resultsEl.innerHTML = `<div class="ai-member-empty">${t('ai_member_no_results')}</div>`;
      } else {
        resultsEl.innerHTML = _membersCache.map((m) => `
          <button type="button" class="ai-member-option" data-member-id="${m.id}">
            ${renderAvatarHtml(m.full_name, m.photo_path, 'avatar-cyan')}
            <div class="ai-member-option-info">
              <div class="ai-member-option-name">${escHtml(m.full_name)}</div>
              <div class="ai-member-option-meta num-ltr">#${m.id} · ${escHtml(m.barcode || '—')}${m.phone ? ` · ${escHtml(m.phone)}` : ''}</div>
            </div>
          </button>
        `).join('');
      }
    }

    if (hiddenInput.value) {
      await loadMemberHistory(Number(hiddenInput.value));
    }
  } catch (err) {
    console.error('Failed to search members for AI Coach:', err);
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

function renderMissingKeyPrompt() {
  const container = document.getElementById('ai-plan-output');
  if (!container) return;
  container.innerHTML = `
    <div class="glass-panel placeholder-view ai-missing-key-card">
      <div class="placeholder-icon text-warning">${svgIcon('alert', 42)}</div>
      <h3>${t('ai_missing_key_prompt')}</h3>
      <p class="text-muted">${t('ai_missing_key_sub')}</p>
      <button class="glass-btn glass-btn-primary" id="btn-jump-ai-settings" type="button">
        ${svgIcon('settings', 15)}
        <span>${t('btn_open_ai_settings')}</span>
      </button>
    </div>
  `;
  document.getElementById('btn-jump-ai-settings')?.addEventListener('click', () => {
    document.querySelector('.nav-item[data-view="settings"]')?.click();
    setTimeout(() => {
      const card = document.getElementById('settings-ai-form');
      card?.scrollIntoView({ behavior: 'smooth', block: 'center' });
      document.getElementById('set-ai-key')?.focus();
    }, 120);
  });
}

// ─── Event Wiring ────────────────────────────────────────────────────────────
function bindEvents() {
  const picker      = document.getElementById('ai-member-picker');
  const searchInput = document.getElementById('ai-member-search');
  const hiddenSel   = document.getElementById('ai-member-select');
  const clearBtn    = document.getElementById('btn-ai-member-clear');
  const resultsEl   = document.getElementById('ai-member-results');
  const form        = document.getElementById('ai-coach-form');

  const selectMember = async (member) => {
    _selectedMember = member || null;
    if (hiddenSel) hiddenSel.value = member ? String(member.id) : '';
    if (searchInput) searchInput.value = member ? `${member.full_name} (#${member.id})` : '';
    clearBtn?.classList.toggle('hidden', !member);
    resultsEl?.classList.add('hidden');
    autoFillMemberFields(member || null);
    if (member?.id) {
      await loadMemberHistory(member.id);
    } else {
      renderHistoryEmpty();
    }
  };

  searchInput?.addEventListener('focus', async () => {
    await loadMembersDropdown(searchInput.value.trim());
    resultsEl?.classList.remove('hidden');
  });

  searchInput?.addEventListener('input', () => {
    clearTimeout(_memberSearchTimer);
    const q = searchInput.value.trim();
    if (!q && hiddenSel?.value) {
      _selectedMember = null;
      hiddenSel.value = '';
      clearBtn?.classList.add('hidden');
      autoFillMemberFields(null);
      renderHistoryEmpty();
    }
    _memberSearchTimer = setTimeout(async () => {
      await loadMembersDropdown(q);
      resultsEl?.classList.remove('hidden');
    }, 150);
  });

  resultsEl?.addEventListener('click', async (e) => {
    const btn = e.target.closest('.ai-member-option');
    if (!btn) return;
    const id = Number(btn.dataset.memberId);
    const member = _membersCache.find((m) => m.id === id) || null;
    await selectMember(member);
  });

  clearBtn?.addEventListener('click', async () => {
    await selectMember(null);
    searchInput?.focus();
  });

  document.addEventListener('click', (e) => {
    if (picker && !picker.contains(e.target)) {
      resultsEl?.classList.add('hidden');
    }
  });

  document.getElementById('btn-toggle-ai-mode')?.addEventListener('click', async () => {
    activeAiMode = activeAiMode === 'cloud' ? 'offline' : 'cloud';
    const storedMode = activeAiMode === 'cloud' ? 'hybrid_cloud' : 'offline';
    if (!window.__gymSettings) window.__gymSettings = {};
    window.__gymSettings.ai_mode = storedMode;
    const setModeEl = document.getElementById('set-ai-mode');
    if (setModeEl) setModeEl.value = storedMode;
    syncAiModePill();
    try {
      await window.gymAPI.saveSettingsBatch({ ai_mode: storedMode });
    } catch {}
  });

  form?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const fd = new FormData(form);
    const data = Object.fromEntries(fd.entries());
    const memberId = Number(data.member_id || 0);
    const member = memberId
      ? ((_selectedMember && _selectedMember.id === memberId) ? _selectedMember : _membersCache.find((m) => m.id === memberId))
      : null;
    const injuryFlags = {
      knee: Boolean(document.getElementById('inj-knee')?.checked),
      back: Boolean(document.getElementById('inj-back')?.checked),
      shoulder: Boolean(document.getElementById('inj-shoulder')?.checked),
    };

    let freshSettings = window.__gymSettings || {};
    if (activeAiMode === 'cloud') {
      try {
        const loaded = unwrapIpc(await window.gymAPI.getAllSettings(), null);
        if (loaded && typeof loaded === 'object') {
          freshSettings = loaded;
          window.__gymSettings = { ...window.__gymSettings, ...loaded, ai_mode: 'hybrid_cloud' };
        }
      } catch {}

      const savedKey = String(freshSettings.ai_api_key || '').trim();
      if (!savedKey) {
        SoundFX.playError();
        renderMissingKeyPrompt();
        showToast('warning', t('toast_warning'), t('ai_missing_key_prompt'));
        return;
      }
    }

    const cloudCfg = {
      mode: activeAiMode,
      provider: freshSettings.ai_provider || 'gemini',
      apiKey: String(freshSettings.ai_api_key || '').trim(),
      customEndpoint: String(freshSettings.ai_custom_endpoint || '').trim(),
    };

    setGenerating(true, activeAiMode);
    let result;
    try {
      result = await generateHybridPlan({
        ...data,
        injuryFlags,
        member_name: member?.full_name || '',
        lang: getLang(),
      }, cloudCfg);
    } finally {
      setGenerating(false);
    }

    if (result?.source === 'missing_key') {
      SoundFX.playError();
      renderMissingKeyPrompt();
      showToast('warning', t('toast_warning'), t('ai_missing_key_prompt'));
      return;
    }

    const { plan, prompt_summary, source } = result;
    if (memberId) {
      try {
        await window.gymAPI.saveCoachPlan({
          member_id: memberId,
          plan,
          prompt_summary,
        });
        await loadMemberHistory(memberId);
      } catch {}
    }

    let sourceBadge = t('ai_offline_source_badge');
    let sourceBadgeClass = 'badge-active';
    if (source === 'cloud') {
      sourceBadge = t('ai_cloud_badge');
      sourceBadgeClass = 'badge-frozen';
    } else if (source === 'fallback') {
      sourceBadge = t('ai_fallback_badge');
      sourceBadgeClass = 'badge-warning';
    }

    renderGeneratedPlan(plan, {
      member: member || { full_name: t('lbl_custom_athlete') },
      memberName: member?.full_name || t('lbl_custom_athlete'),
      createdAt: new Date().toISOString(),
      summary: prompt_summary,
      sourceBadge,
      sourceBadgeClass,
    });

    if (source === 'fallback') {
      SoundFX.playWarning?.() ?? SoundFX.playSuccess();
      showToast('warning', t('toast_warning'), t('ai_fallback_badge'));
    } else {
      SoundFX.playSuccess();
      showToast('success', t('toast_success'), t('msg_plan_generated'));
    }
  });
}

function autoFillMemberFields(member) {
  const weightEl = document.getElementById('ai-weight');
  const heightEl = document.getElementById('ai-height');
  const ageEl    = document.getElementById('ai-age');
  const genderEl = document.getElementById('ai-gender');
  const goalEl   = document.getElementById('ai-goal');

  if (!member) {
    if (weightEl) weightEl.value = '75';
    if (heightEl) heightEl.value = '175';
    if (ageEl)    ageEl.value    = '25';
    if (genderEl) genderEl.value = 'male';
    if (goalEl)   goalEl.value   = 'general_fitness';
    return;
  }

  if (weightEl) weightEl.value = member.weight_kg ?? '75';
  if (heightEl) heightEl.value = member.height_cm ?? '175';
  if (ageEl) {
    if (member.birth_date) {
      const years = Math.floor((Date.now() - new Date(member.birth_date).getTime()) / (365.25 * 24 * 3600 * 1000));
      ageEl.value = years >= 14 && years <= 85 ? String(years) : '25';
    } else {
      ageEl.value = '25';
    }
  }
  if (genderEl) genderEl.value = member.gender || 'male';
  if (goalEl)   goalEl.value   = member.goal || 'general_fitness';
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
        ${meta.sourceBadge ? `<span class="badge ${escHtml(meta.sourceBadgeClass || 'badge-active')}" style="margin-top:6px;display:inline-flex;">${escHtml(meta.sourceBadge)}</span>` : ''}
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
          ${macros.water_liters ? `
            <div class="macro-pill">
              <span>${t('ai_water')}</span>
              <strong>${macros.water_liters}L</strong>
            </div>
          ` : ''}
        </div>
        <button class="glass-btn glass-btn-primary" id="btn-export-ai-pdf" type="button">
          <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><polyline points="14 2 14 8 20 8"/><line x1="16" y1="13" x2="8" y2="13"/><line x1="16" y1="17" x2="8" y2="17"/></svg>
          ${t('btn_export_pdf')}
        </button>
        <button class="glass-btn" id="btn-share-plan-wa" type="button">
          ${t('btn_share_plan_wa')}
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

  document.getElementById('btn-share-plan-wa')?.addEventListener('click', async () => {
    const gymName = window.__gymSettings?.gym_name || 'Smart Gym';
    const lines = [
      `*${gymName}* — ${meta.memberName || ''}`,
      `${plan.calories_target} kcal (P: ${macros.protein_g}g | C: ${macros.carbs_g}g | F: ${macros.fats_g}g)`,
      '',
      ...workoutDays.map((d) => `*${d.day_name} (${d.focus}):*\n` + (d.exercises || []).map((ex) => `- ${ex.name} (${ex.sets}x${ex.reps})`).join('\n')),
      '',
      ...dietMeals.map((m) => `*${m.meal_name} (${m.calories} kcal):*\n` + (m.foods || []).map((f) => `- ${f}`).join('\n')),
    ];
    const msg = lines.join('\n');
    try { await window.gymAPI.copyToClipboard(msg); } catch {}
    const cleanPhone = String(meta.member?.phone || '').replace(/[^\d+]/g, '');
    const url = cleanPhone ? `https://wa.me/${cleanPhone}?text=${encodeURIComponent(msg)}` : `https://wa.me/?text=${encodeURIComponent(msg)}`;
    window.open(url, '_blank');
    showToast('success', t('toast_saved'), t('msg_plan_copied'));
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
          const member = (_selectedMember && _selectedMember.id === row.member_id)
            ? _selectedMember
            : _membersCache.find((m) => m.id === row.member_id);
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

function setGenerating(on, mode = 'offline') {
  const loader = document.getElementById('ai-loading-overlay');
  const btn    = document.getElementById('btn-generate-ai');
  if (on && loader) {
    const titleEl = loader.querySelector('h4');
    const subEl   = loader.querySelector('p');
    const isCloud = mode === 'cloud';
    if (titleEl) titleEl.textContent = isCloud ? t('ai_loading_cloud_title') : t('ai_loading_title');
    if (subEl)   subEl.textContent   = isCloud ? t('ai_loading_cloud_sub')   : t('ai_loading_sub');
  }
  loader?.classList.toggle('hidden', !on);
  if (btn) btn.disabled = on;
}

function escHtml(v) {
  return String(v ?? '').replace(/[&<>"']/g, (c) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  }[c]));
}

// ─── Smart Member Retention / Churn Risk Radar ───────────────────────────────
async function loadChurnRadar() {
  const listEl = document.getElementById('churn-radar-list');
  const countEl = document.getElementById('churn-radar-count');
  if (!listEl) return;

  try {
    const rows = unwrapIpc(await window.gymAPI.getChurnRadar(), []);
    if (countEl) countEl.textContent = String(rows.length);
    if (!rows.length) {
      listEl.innerHTML = `<div class="ai-history-empty">${t('churn_empty')}</div>`;
      return;
    }

    listEl.innerHTML = rows.map((r) => `
      <div class="churn-row">
        <div class="churn-left">
          ${renderAvatarHtml(r.full_name, r.photo_path, 'avatar-amber')}
          <div class="churn-info">
            <strong class="churn-name">${escHtml(r.full_name)}</strong>
            <span class="churn-meta num-ltr">${t('churn_absent_days', { d: r.days_absent || 10 })}</span>
          </div>
        </div>
        <button type="button" class="glass-btn glass-btn-xs glass-btn-primary btn-churn-wa" data-phone="${escHtml(r.phone || '')}" data-name="${escHtml(r.full_name)}">
          ${t('btn_wa_remind')}
        </button>
      </div>
    `).join('');

    listEl.querySelectorAll('.btn-churn-wa').forEach((btn) => {
      btn.addEventListener('click', () => {
        const gymName = window.__gymSettings?.gym_name || 'Smart Gym';
        const name = btn.dataset.name || '';
        const phone = String(btn.dataset.phone || '').replace(/[^\d+]/g, '');
        const text = getLang() === 'en'
          ? `Hi ${name}, we missed you at ${gymName}! Your membership is active — come back and keep your streak going!`
          : `السلام عليكم ${name}، اشتقنا لتواجدك في ${gymName}! اشتراكك لا يزال سارياً، ننتظرك اليوم لمواصلة تمرينك.`;
        const url = phone ? `https://wa.me/${phone}?text=${encodeURIComponent(text)}` : `https://wa.me/?text=${encodeURIComponent(text)}`;
        window.open(url, '_blank');
      });
    });
  } catch {}
}
