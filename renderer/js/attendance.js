// renderer/js/attendance.js
// Barcode check-in + Smart Visual & Voice Welcome Screen + Today's log

import { openModal, closeModal, showToast, renderAvatarHtml, unwrapIpc, escapeHtml as escHtml } from './app.js';
import { isAdmin } from './auth.js';
import { t, getDateLocale, translatePlanName } from './i18n.js';
import { svgIcon } from './icons.js';
import { SoundFX } from './sounds.js';
import { openNfcWriterModal } from './nfc.js';

let _logRefreshTimer = null;
let _inputsBound     = false;

// Entry point
export function initAttendance() {
  if (!_inputsBound) {
    bindAttendanceInput();
    window.addEventListener('lang-changed', () => {
      refreshHardwareBadge();
      if (!document.getElementById('view-attendance')?.classList.contains('hidden')) {
        loadTodayLog();
      }
    });
    _inputsBound = true;
  }
  loadTodayLog();
  clearInterval(_logRefreshTimer);
  _logRefreshTimer = setInterval(loadTodayLog, 30_000);
}

export function destroyAttendance() {
  clearInterval(_logRefreshTimer);
}

// Barcode input binding
export function bindTopbarBarcode() {
  const input = document.getElementById('barcode-quick-scan');
  if (!input) return;
  input.addEventListener('keydown', async (e) => {
    if (e.key !== 'Enter') return;
    const val = input.value.trim();
    if (!val) return;
    input.value = '';
    await processCheckin(val);
  });
}

function bindAttendanceInput() {
  const input = document.getElementById('attendance-barcode-input');
  const btn   = document.getElementById('btn-manual-checkin');
  if (!input) return;

  const doCheckin = async () => {
    const val = input.value.trim();
    if (!val) return;
    input.value = '';
    input.focus();
    await processCheckin(val);
  };

  input.addEventListener('keydown', (e) => { if (e.key === 'Enter') doCheckin(); });
  btn?.addEventListener('click', doCheckin);
  document.getElementById('btn-open-nfc-writer')?.addEventListener('click', () => openNfcWriterModal(null));
}

// Core check-in logic
export async function processCheckin(barcode, options = {}) {
  let result;
  try {
    result = await window.gymAPI.checkIn(barcode, options);
  } catch (err) {
    showToast('error', t('toast_error'), t('msg_checkin_conn_err'));
    return;
  }

  if (result.success) {
    const sub = result.subscription || {};
    const hasDebt = Number(sub.amount_due || 0) > 0;
    const sessOn = window.__gymSettings?.enable_session_tracking === '1';
    const lowSessions = sessOn && sub.sessions_total !== null && sub.sessions_total !== undefined && Number(sub.sessions_remaining ?? 99) <= 2;
    const expiringSoon = Number(result.days_remaining ?? 99) <= 3;

    if (hasDebt || lowSessions || expiringSoon) {
      SoundFX.playWarning();
    } else {
      SoundFX.playSuccess();
    }
    showCheckinSuccess(result.member, result.days_remaining, result.subscription, result.door, result.is_override);
    refreshHardwareBadge();
    if (!document.getElementById('view-attendance')?.classList.contains('hidden')) {
      await loadTodayLog();
    }
  } else if (result.error === 'cooldown') {
    SoundFX.playError();
    showCheckinCooldownWarning(result);
  } else if (result.error === 'no_sessions') {
    SoundFX.playError();
    showCheckinNoSessionsWarning(result);
  } else {
    SoundFX.playError();
    showCheckinError(result.error, result.member, result.subscription);
  }
}

// Smart Visual & Voice Welcome Card (Active)
function showCheckinSuccess(member, days, sub, door = null, isOverride = false) {
  const overlay = document.getElementById('checkin-overlay');
  if (!overlay) return;

  const timeStr = new Date().toLocaleTimeString(getDateLocale(), { hour: '2-digit', minute: '2-digit' });
  const greetingText = member.gender === 'male'
    ? `Welcome Mr. ${member.full_name}`
    : `Welcome ${member.full_name}`;

  speakEnglish(greetingText);

  const doorBadgeHtml = door?.unlocked === false
    ? `<span class="badge badge-expired">${svgIcon('alert-triangle', 13)} ${t('door_failed')}</span>`
    : `<span class="door-unlocked-badge ${door?.simulation ? 'door-sim-mode' : ''}">${t('door_unlocked')} ${svgIcon('unlock', 13)}${door?.simulation ? ` <small>${t('checkin_sim_label')}</small>` : ''}</span>`;

  const amountDue = Number(sub.amount_due || 0);
  const debtHtml = amountDue > 0
    ? `<div class="checkin-debt-bar" id="checkin-debt-bar">
         <span class="badge badge-debt">${t('checkin_unpaid', { val: amountDue.toLocaleString('en-US') })}</span>
         ${isAdmin() ? `<button type="button" class="glass-btn glass-btn-xs btn-settle-debt" id="btn-checkin-settle-debt">${t('btn_settle_debt')}</button>` : ''}
       </div>`
    : '';

  const sessionTrackingOn = window.__gymSettings?.enable_session_tracking === '1';
  const hasSessionLimit = sessionTrackingOn && sub.sessions_total !== null && sub.sessions_total !== undefined;
  const remSessions = Number(sub.sessions_remaining ?? 0);
  const sessionsPillHtml = hasSessionLimit
    ? `<span class="badge badge-sessions ${remSessions <= 0 ? 'sessions-zero' : ''}">${t('sessions_remaining_pill', { rem: remSessions, total: sub.sessions_total })}</span>`
    : '';
  const exhaustedAlertHtml = hasSessionLimit && remSessions === 0
    ? `<div class="checkin-debt-bar"><span class="badge badge-warning">${t('checkin_last_session_used')}</span></div>`
    : '';

  overlay.innerHTML = `
    <div class="checkin-card checkin-success" role="alert">
      <div class="checkin-glow-bg"></div>
      <div class="checkin-welcome-avatar">
        ${renderAvatarHtml(member.full_name, member.photo_path, 'avatar-emerald', 'avatar-xl')}
      </div>
      <div class="checkin-greeting">${escHtml(greetingText)}</div>
      <h2 class="checkin-name">${escHtml(member.full_name)}</h2>
      <div class="checkin-badges-row">
        <span class="badge badge-active checkin-plan-badge">${escHtml(translatePlanName(sub.plan_name))}</span>
        ${sessionsPillHtml}
        ${doorBadgeHtml}
        ${isOverride ? `<span class="badge badge-warning">${t('badge_override')}</span>` : ''}
      </div>
      ${debtHtml}
      ${exhaustedAlertHtml}
      <div class="checkin-meta">
        <span class="checkin-time">${timeStr}</span>
        <span class="checkin-sep">·</span>
        <span class="checkin-days">${t('checkin_days_left', { days })}</span>
      </div>
      <p class="checkin-label-success">${svgIcon('check', 14)} ${t('checkin_success_label')}</p>
    </div>
  `;

  showOverlay(overlay, amountDue > 0 ? 6000 : 4000);

  document.getElementById('btn-checkin-settle-debt')?.addEventListener('click', async () => {
    if (!isAdmin()) return;
    try {
      const res = await window.gymAPI.settleSubscriptionDebt(sub.id);
      if (res?.changes > 0) {
        SoundFX.playSuccess();
        const bar = document.getElementById('checkin-debt-bar');
        if (bar) bar.innerHTML = `<span class="badge badge-active">${svgIcon('check', 12)} ${t('checkin_debt_cleared')}</span>`;
        showToast('success', t('toast_success'), t('msg_debt_settled'));
      }
    } catch {
      showToast('error', t('toast_error'), t('toast_error'));
    }
  });
}

// Amber Liquid Glass Cooldown Warning Card (24h Anti-Passback)
function showCheckinCooldownWarning(result) {
  const overlay = document.getElementById('checkin-overlay');
  if (!overlay) return;

  const member = result.member || {};
  const hoursAgo = Number(result.hours_ago ?? 0);
  const lastTime = result.last_checkin
    ? new Date(result.last_checkin).toLocaleString(getDateLocale(), {
        hour: '2-digit', minute: '2-digit', day: 'numeric', month: 'short',
      })
    : '—';

  speakEnglish('Already checked in');

  overlay.innerHTML = `
    <div class="checkin-card checkin-warning" role="alert">
      <div class="checkin-glow-bg warning-glow"></div>
      <div class="checkin-welcome-avatar">
        ${renderAvatarHtml(member.full_name, member.photo_path, 'avatar-amber', 'avatar-xl')}
      </div>
      <h2 class="checkin-name">${escHtml(member.full_name)}</h2>
      <p class="checkin-warning-title">${t('checkin_cooldown_msg', { h: hoursAgo })}</p>
      <div class="checkin-meta">
        <span>${t('checkin_last_entry')}</span>
        <strong class="mono">${escHtml(lastTime)}</strong>
      </div>
      <div class="checkin-override-actions">
        ${isAdmin() ? `<button class="glass-btn glass-btn-warning" id="btn-checkin-override" type="button">
          ${t('btn_manual_override')}
        </button>` : ''}
        <button class="glass-btn checkin-dismiss" id="checkin-dismiss-btn" type="button">${t('btn_close')}</button>
      </div>
    </div>
  `;

  showOverlay(overlay, 10000);
  document.getElementById('checkin-dismiss-btn')?.addEventListener('click', () => hideOverlay(overlay));
  document.getElementById('btn-checkin-override')?.addEventListener('click', async (e) => {
    const btn = e.currentTarget;
    btn.disabled = true;
    await processCheckin(member.barcode, { override: true });
  });
}

// Amber/Red Warning Card (0 Sessions Remaining)
function showCheckinNoSessionsWarning(result) {
  const overlay = document.getElementById('checkin-overlay');
  if (!overlay) return;

  const member = result.member || {};
  const sub    = result.subscription || {};
  speakEnglish('No sessions remaining');

  overlay.innerHTML = `
    <div class="checkin-card checkin-warning" role="alert">
      <div class="checkin-glow-bg warning-glow"></div>
      <div class="checkin-welcome-avatar">
        ${renderAvatarHtml(member.full_name, member.photo_path, 'avatar-amber', 'avatar-xl')}
      </div>
      <h2 class="checkin-name">${escHtml(member.full_name)}</h2>
      <p class="checkin-warning-title">${t('err_no_sessions_body')}</p>
      <div class="checkin-badges-row">
        <span class="badge badge-active checkin-plan-badge">${escHtml(translatePlanName(sub.plan_name))}</span>
        <span class="badge badge-sessions sessions-zero">${t('sessions_remaining_pill', { rem: 0, total: sub.sessions_total ?? 0 })}</span>
      </div>
      <div class="checkin-override-actions">
        ${isAdmin() ? `<button class="glass-btn glass-btn-warning" id="btn-checkin-override-sessions" type="button">
          ${t('btn_override_sessions')}
        </button>` : ''}
        <button class="glass-btn checkin-dismiss" id="checkin-dismiss-btn" type="button">${t('btn_close')}</button>
      </div>
    </div>
  `;

  showOverlay(overlay, 10000);
  document.getElementById('checkin-dismiss-btn')?.addEventListener('click', () => hideOverlay(overlay));
  document.getElementById('btn-checkin-override-sessions')?.addEventListener('click', async (e) => {
    const btn = e.currentTarget;
    btn.disabled = true;
    await processCheckin(member.barcode, { override: true });
  });
}

// Red Liquid Glass Alert Card (Expired / Invalid / Frozen)
function showCheckinError(errorCode, member, sub = null) {
  const overlay = document.getElementById('checkin-overlay');
  if (!overlay) return;

  const messages = {
    not_found:     { title: t('err_not_found_title'), body: t('err_not_found_body'), voice: 'Access denied' },
    no_active_sub: { title: t('err_no_sub_title'),    body: t('err_no_sub_body', { name: member?.full_name || '' }), voice: 'Subscription expired' },
    frozen:        { title: t('err_frozen_title'),    body: t('err_frozen_body', { name: member?.full_name || '' }), voice: 'Subscription frozen' },
    not_started:   { title: t('err_not_started_title'), body: t('err_not_started_body', { name: member?.full_name || '', date: sub?.start_date || '' }), voice: 'Subscription not started' },
    empty:         { title: t('err_empty_title'),     body: t('err_empty_body'), voice: 'Access denied' },
  };
  const msg = messages[errorCode] || { title: t('err_denied_title'), body: '', voice: 'Access denied' };

  speakEnglish(msg.voice);

  overlay.innerHTML = `
    <div class="checkin-card checkin-error" role="alert">
      <div class="checkin-glow-bg error-glow"></div>
      ${member
        ? `<div class="checkin-welcome-avatar error-ring-wrap">
             ${renderAvatarHtml(member.full_name, member.photo_path, 'avatar-violet', 'avatar-xl')}
           </div>`
        : `<div class="checkin-icon-ring error-ring">
             <svg width="36" height="36" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>
           </div>`
      }
      <h2 class="checkin-name">${msg.title}</h2>
      <p class="checkin-error-body">${escHtml(msg.body)}</p>
      <button class="glass-btn checkin-dismiss" id="checkin-dismiss-btn" type="button">${t('btn_close')}</button>
    </div>
  `;

  showOverlay(overlay, 5500);
  document.getElementById('checkin-dismiss-btn')?.addEventListener('click', () => hideOverlay(overlay));
}

// Speech Synthesis (English Voice Greeting)
let _cachedVoices = [];
if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
  _cachedVoices = window.speechSynthesis.getVoices();
  window.speechSynthesis.addEventListener?.('voiceschanged', () => {
    _cachedVoices = window.speechSynthesis.getVoices();
  });
}

function speakEnglish(text) {
  if (window.__gymSettings?.voice_enabled === '0') return;
  if (!('speechSynthesis' in window) || !text) return;
  try {
    window.speechSynthesis.cancel();
    const utterance = new SpeechSynthesisUtterance(text);
    const voices = _cachedVoices.length ? _cachedVoices : window.speechSynthesis.getVoices();
    const enVoice = voices.find((v) => v.lang && v.lang.toLowerCase().startsWith('en'));
    if (enVoice) utterance.voice = enVoice;
    utterance.lang  = 'en-US';
    utterance.rate  = 0.95;
    utterance.pitch = 1.0;
    window.speechSynthesis.speak(utterance);
  } catch {
    // Ignore speech synthesis errors if unavailable
  }
}

// Overlay utils
function showOverlay(overlay, duration) {
  if (overlay._hideCompleteTimer) {
    clearTimeout(overlay._hideCompleteTimer);
    overlay._hideCompleteTimer = null;
  }
  overlay.classList.remove('hidden');
  requestAnimationFrame(() => overlay.classList.add('visible'));
  if (overlay._autoHideTimer) clearTimeout(overlay._autoHideTimer);
  overlay._autoHideTimer = setTimeout(() => hideOverlay(overlay), duration);
}

function hideOverlay(overlay) {
  if (overlay._autoHideTimer) {
    clearTimeout(overlay._autoHideTimer);
    overlay._autoHideTimer = null;
  }
  overlay.classList.remove('visible');
  if (overlay._hideCompleteTimer) clearTimeout(overlay._hideCompleteTimer);
  overlay._hideCompleteTimer = setTimeout(() => {
    overlay._hideCompleteTimer = null;
    overlay.classList.add('hidden');
    overlay.innerHTML = '';
  }, 400);
}

// Today's attendance log
async function loadTodayLog() {
  try {
    const log   = unwrapIpc(await window.gymAPI.getTodayAttendance(), []);
    const tbody = document.getElementById('today-tbody');
    const count = document.getElementById('today-count');
    if (!tbody) return;

    if (count) count.textContent = t('today_count', { n: log.length });

    tbody.innerHTML = log.length
      ? log.map((row, i) => {
          const time = new Date(row.check_in_time).toLocaleTimeString(getDateLocale(), { hour: '2-digit', minute: '2-digit' });
          return `
            <tr>
              <td class="text-muted" style="width:40px">${i + 1}</td>
              <td>
                <div class="member-cell">
                  ${renderAvatarHtml(row.full_name, row.photo_path, 'avatar-emerald')}
                  <span>${escHtml(row.full_name)}</span>
                  ${row.is_override === 1 ? `<span class="badge badge-warning">${t('badge_override')}</span>` : ''}
                </div>
              </td>
              <td class="mono">${escHtml(row.barcode)}</td>
              <td class="mono text-muted">${time}</td>
            </tr>
          `;
        }).join('')
      : `<tr><td colspan="4" class="empty-cell">${t('today_empty')}</td></tr>`;
  } catch (e) {
    // Silently fail while in background
  }
}

// Hardware Settings & Door Relay UI
export async function refreshHardwareBadge() {
  const badge = document.getElementById('hardware-status-badge');
  if (!badge || !window.gymAPI?.getHardwareStatus) return;
  try {
    const status = await window.gymAPI.getHardwareStatus();
    if (status.connected) {
      badge.textContent = t('hw_connected', { port: status.port });
      badge.className = 'badge badge-active hardware-sim-badge';
    } else {
      badge.textContent = status.port ? t('hw_port_fault', { port: status.port }) : t('hw_offline');
      badge.className = 'badge badge-warning hardware-sim-badge';
    }
  } catch {}
}

/** Runs a door test and reports what really happened. */
export async function testDoorAndNotify() {
  try {
    const res = unwrapIpc(await window.gymAPI.testDoorUnlock(), {});
    await refreshHardwareBadge();
    if (res.unlocked === false) {
      showToast('error', t('door_failed'), t('msg_door_failed', { port: res.port || '—' }), 7000);
    } else if (res.hardware) {
      showToast('success', t('door_unlocked'), t('msg_hw_door_sent', { port: res.port }));
    } else {
      showToast('success', `${t('door_unlocked')} ${t('checkin_sim_label')}`, t('msg_hw_door_sim'));
    }
  } catch {
    showToast('error', t('toast_error'), t('door_failed'));
  }
}

export async function openHardwareSettingsModal() {
  let ports = [];
  let status = { connected: false, port: '' };
  try {
    const [portsRes, statusRes] = await Promise.all([
      window.gymAPI.listSerialPorts(),
      window.gymAPI.getHardwareStatus(),
    ]);
    ports = unwrapIpc(portsRes, []);
    status = statusRes || status;
  } catch {
    showToast('error', t('toast_error'), t('toast_error'));
    return;
  }

  const buildPortOptions = (list, selected) => {
    const base = `<option value="">${t('hw_sim_opt')}</option>`;
    // Keep an unplugged controller selected, otherwise saving would silently drop it.
    if (selected && !list.some((p) => p.path === selected)) list = [{ path: selected }, ...list];
    return base + list.map((p) => `
      <option value="${escHtml(p.path)}" ${p.path === selected ? 'selected' : ''}>
        ${escHtml(p.friendlyName || p.path)}
      </option>
    `).join('');
  };

  const html = `
    <div class="modal-form">
      <div class="hardware-status-banner">
        <span class="badge ${status.connected ? 'badge-active' : 'badge-warning'}" id="hw-modal-badge">
          ${status.connected
            ? t('hw_connected_short', { port: escHtml(status.port) })
            : status.port ? t('hw_port_fault', { port: escHtml(status.port) }) : t('hw_offline')}
        </span>
        <span class="text-muted" style="font-size:0.78rem">Baud Rate: 9600</span>
      </div>

      <div class="form-group">
        <label class="form-label">${t('hw_port_label')}</label>
        <div class="hw-port-row">
          <select class="glass-field" id="hw-port-select">
            ${buildPortOptions(ports, status.port)}
          </select>
          <button type="button" class="glass-btn" id="btn-hw-refresh">${t('hw_refresh')}</button>
        </div>
        <small class="form-hint">${t('hw_hint')}</small>
      </div>

      <div class="modal-footer hw-modal-footer">
        ${isAdmin() ? `<button type="button" class="glass-btn glass-btn-primary" id="btn-hw-save">${t('hw_save_port')}</button>` : ''}
        <button type="button" class="glass-btn glass-btn-ai ${isAdmin() ? '' : 'hidden'}" id="btn-hw-test">${svgIcon('unlock', 14)} ${t('set_test_gate')}</button>
        <button type="button" class="glass-btn" id="btn-hw-close">${t('btn_close')}</button>
      </div>
    </div>
  `;

  openModal(t('hw_modal_title'), html);

  document.getElementById('btn-hw-close')?.addEventListener('click', closeModal);

  document.getElementById('btn-hw-refresh')?.addEventListener('click', async () => {
    try {
      const freshPorts = unwrapIpc(await window.gymAPI.listSerialPorts(), []);
      const sel = document.getElementById('hw-port-select');
      if (sel) sel.innerHTML = buildPortOptions(freshPorts, sel.value);
      showToast('success', t('toast_updated'), t('hw_ports_found', { n: freshPorts.length }));
    } catch {
      showToast('error', t('toast_error'), t('toast_error'));
    }
  });

  document.getElementById('btn-hw-save')?.addEventListener('click', async () => {
    try {
      const portVal = document.getElementById('hw-port-select')?.value || '';
      unwrapIpc(await window.gymAPI.setHardwarePort(portVal), {});
      await refreshHardwareBadge();
      showToast('success', t('toast_saved'), portVal ? t('hw_port_saved', { port: portVal }) : t('hw_sim_enabled'));
      closeModal();
    } catch {
      showToast('error', t('toast_error'), t('toast_error'));
    }
  });

  document.getElementById('btn-hw-test')?.addEventListener('click', testDoorAndNotify);
}

// Single-Session / Day-Pass Gate Unlock Modal
export function openDayPassModal() {
  const defaultPrice = Math.max(0, Number(window.__gymSettings?.day_pass_price ?? 200) || 0);
  const html = `
    <form id="day-pass-form" class="modal-form" autocomplete="off">
      <div class="form-group">
        <label class="form-label">${t('daypass_guest_lbl')}</label>
        <input class="glass-field" type="text" name="guest_name" id="day-pass-guest"
          placeholder="${t('daypass_guest_ph')}" />
      </div>
      <div class="form-group">
        <label class="form-label">${t('daypass_price_lbl')} <span class="req">*</span></label>
        <input class="glass-field mono" type="number" name="price" id="day-pass-price"
          min="0" step="any" value="${defaultPrice}" required />
      </div>
      <div class="modal-footer">
        <button type="button" class="glass-btn" id="btn-cancel-day-pass">${t('btn_cancel')}</button>
        <button type="submit" class="glass-btn glass-btn-primary" id="btn-confirm-day-pass">
          ${svgIcon('unlock', 14)} ${t('daypass_confirm_btn')}
        </button>
      </div>
    </form>
  `;

  openModal(t('daypass_modal_title'), html);
  document.getElementById('btn-cancel-day-pass')?.addEventListener('click', closeModal);

  document.getElementById('day-pass-form')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const btn = document.getElementById('btn-confirm-day-pass');
    if (btn) btn.disabled = true;

    const fd = new FormData(e.target);
    const data = Object.fromEntries(fd.entries());

    try {
      const res = await window.gymAPI.recordDayPass(data);
      if (res?.success === false) {
        SoundFX.playError();
        showToast('error', t('toast_error'), t('toast_error'));
        return;
      }
      SoundFX.playSuccess();
      closeModal();
      speakEnglish('Welcome');
      await refreshHardwareBadge();
      const simNote = res?.door?.simulation ? ` ${t('checkin_sim_label')}` : '';
      if (res?.door?.unlocked === false) {
        showToast('error', t('door_failed'), t('msg_door_failed', { port: res.door.port || '—' }), 7000);
      }
      showToast(
        'success',
        res?.door?.unlocked === false ? t('toast_saved') : `${t('daypass_success_title')}${simNote}`,
        t('daypass_success_msg', { name: res.guest_name, val: Number(res.price).toLocaleString('en-US') }),
        8000,
        isAdmin() ? {
          label: t('btn_undo'),
          onClick: async () => {
            try {
              const undoRes = await window.gymAPI.undoDayPass(res.id);
              if (undoRes?.changes > 0) {
                showToast('success', t('toast_deleted'), t('msg_daypass_undone'));
              }
            } catch {
              showToast('error', t('toast_error'), t('toast_error'));
            }
          },
        } : null
      );
    } catch {
      showToast('error', t('toast_error'), t('toast_error'));
    } finally {
      if (btn) btn.disabled = false;
    }
  });
}
