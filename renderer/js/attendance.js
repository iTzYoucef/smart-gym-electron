// renderer/js/attendance.js
// Barcode check-in + Smart Visual & Voice Welcome Screen + Today's log

import { openModal, closeModal, showToast, renderAvatarHtml, unwrapIpc } from './app.js';
import { isAdmin } from './auth.js';

let _logRefreshTimer = null;
let _inputsBound     = false;

// ─── Entry point ─────────────────────────────────────────────────────────────
export function initAttendance() {
  if (!_inputsBound) {
    bindAttendanceInput();
    _inputsBound = true;
  }
  loadTodayLog();
  clearInterval(_logRefreshTimer);
  _logRefreshTimer = setInterval(loadTodayLog, 30_000);
}

export function destroyAttendance() {
  clearInterval(_logRefreshTimer);
}

// ─── Barcode input binding ───────────────────────────────────────────────────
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
}

// ─── Core check-in logic ─────────────────────────────────────────────────────
export async function processCheckin(barcode, options = {}) {
  let result;
  try {
    result = await window.gymAPI.checkIn(barcode, options);
  } catch (err) {
    showToast('error', 'خطأ في الاتصال', 'تعذّر التحقق من الباركود');
    return;
  }

  if (result.success) {
    showCheckinSuccess(result.member, result.days_remaining, result.subscription, result.door, result.is_override);
    refreshHardwareBadge();
    if (!document.getElementById('view-attendance')?.classList.contains('hidden')) {
      await loadTodayLog();
    }
  } else if (result.error === 'cooldown') {
    playAlertBeep();
    showCheckinCooldownWarning(result);
  } else {
    playAlertBeep();
    showCheckinError(result.error, result.member);
  }
}

// ─── Smart Visual & Voice Welcome Card (Active) ──────────────────────────────
function showCheckinSuccess(member, days, sub, door = null, isOverride = false) {
  const overlay = document.getElementById('checkin-overlay');
  if (!overlay) return;

  const timeStr = new Date().toLocaleTimeString('ar-DZ-u-nu-latn', { hour: '2-digit', minute: '2-digit' });
  const greetingText = member.gender === 'male'
    ? `Welcome Mr. ${member.full_name}`
    : `Welcome ${member.full_name}`;

  speakEnglish(greetingText);

  const doorBadgeHtml = door?.simulation
    ? `<span class="door-unlocked-badge door-sim-mode">Door Unlocked 🔓 <small>(محاكاة)</small></span>`
    : `<span class="door-unlocked-badge">Door Unlocked 🔓</span>`;

  const amountDue = Number(sub.amount_due || 0);
  const debtHtml = amountDue > 0
    ? `<div class="checkin-debt-bar" id="checkin-debt-bar">
         <span class="badge badge-debt">رصيد غير مدفوع: ${amountDue.toLocaleString('en-US')} DZD</span>
         ${isAdmin() ? `<button type="button" class="glass-btn glass-btn-xs btn-settle-debt" id="btn-checkin-settle-debt">تسوية الدين</button>` : ''}
       </div>`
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
        <span class="badge badge-active checkin-plan-badge">${escHtml(sub.plan_name)}</span>
        ${doorBadgeHtml}
        ${isOverride ? `<span class="badge badge-warning">تجاوز يدوي</span>` : ''}
      </div>
      ${debtHtml}
      <div class="checkin-meta">
        <span class="checkin-time">${timeStr}</span>
        <span class="checkin-sep">·</span>
        <span class="checkin-days">متبقٍ <strong>${days}</strong> يوم</span>
      </div>
      <p class="checkin-label-success">تم تسجيل الحضور بنجاح ✓</p>
    </div>
  `;

  showOverlay(overlay, amountDue > 0 ? 6000 : 4000);

  document.getElementById('btn-checkin-settle-debt')?.addEventListener('click', async () => {
    if (!isAdmin()) return;
    try {
      const res = await window.gymAPI.settleSubscriptionDebt(sub.id);
      if (res?.changes > 0) {
        const bar = document.getElementById('checkin-debt-bar');
        if (bar) bar.innerHTML = `<span class="badge badge-active">تمت تسوية الدين ✓</span>`;
        showToast('success', 'تمت التسوية', `تم تسديد دين ${member.full_name} بالكامل`);
      }
    } catch {
      showToast('error', 'خطأ', 'تعذّر تسوية الدين');
    }
  });
}

// ─── Amber Liquid Glass Cooldown Warning Card (24h Anti-Passback) ────────────
function showCheckinCooldownWarning(result) {
  const overlay = document.getElementById('checkin-overlay');
  if (!overlay) return;

  const member = result.member || {};
  const hoursAgo = Number(result.hours_ago ?? 0);
  const lastTime = result.last_checkin
    ? new Date(result.last_checkin).toLocaleString('ar-DZ-u-nu-latn', {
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
      <p class="checkin-warning-title">تم تسجيل حضور هذا العضو مسبقاً (منذ ${hoursAgo} ساعة)</p>
      <div class="checkin-meta">
        <span>آخر دخول:</span>
        <strong class="mono">${escHtml(lastTime)}</strong>
      </div>
      <div class="checkin-override-actions">
        <button class="glass-btn glass-btn-warning" id="btn-checkin-override" type="button">
          تجاوز وتسجيل حضور يدوي (Manual Override)
        </button>
        <button class="glass-btn checkin-dismiss" id="checkin-dismiss-btn" type="button">إغلاق</button>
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

// ─── Red Liquid Glass Alert Card (Expired / Invalid / Frozen) ────────────────
function showCheckinError(errorCode, member) {
  const overlay = document.getElementById('checkin-overlay');
  if (!overlay) return;

  const messages = {
    not_found:     { title: 'باركود غير موجود',     body: 'لم يتم العثور على عضو بهذا الباركود في النظام.', voice: 'Access denied' },
    no_active_sub: { title: 'الاشتراك منتهي',       body: `اشتراك ${member?.full_name || ''} غير نشط أو منتهي الصلاحية.`, voice: 'Subscription expired' },
    frozen:        { title: 'الاشتراك مجمّد مؤقتاً', body: `اشتراك ${member?.full_name || ''} مجمّد حالياً. يرجى فك التجميد للدخول.`, voice: 'Subscription frozen' },
    empty:         { title: 'باركود فارغ',           body: 'الرجاء مسح الباركود أو إدخاله يدوياً.', voice: 'Access denied' },
  };
  const msg = messages[errorCode] || { title: 'تم الرفض', body: '', voice: 'Access denied' };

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
      <button class="glass-btn checkin-dismiss" id="checkin-dismiss-btn" type="button">إغلاق</button>
    </div>
  `;

  showOverlay(overlay, 5500);
  document.getElementById('checkin-dismiss-btn')?.addEventListener('click', () => hideOverlay(overlay));
}

// ─── Speech Synthesis (English Voice Greeting) ───────────────────────────────
let _cachedVoices = [];
if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
  _cachedVoices = window.speechSynthesis.getVoices();
  window.speechSynthesis.addEventListener?.('voiceschanged', () => {
    _cachedVoices = window.speechSynthesis.getVoices();
  });
}

function speakEnglish(text) {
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

// ─── Overlay utils ───────────────────────────────────────────────────────────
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

// ─── Today's attendance log ───────────────────────────────────────────────────
async function loadTodayLog() {
  try {
    const log   = unwrapIpc(await window.gymAPI.getTodayAttendance(), []);
    const tbody = document.getElementById('today-tbody');
    const count = document.getElementById('today-count');
    if (!tbody) return;

    if (count) count.textContent = `${log.length} زيارة اليوم`;

    tbody.innerHTML = log.length
      ? log.map((row, i) => {
          const time = new Date(row.check_in_time).toLocaleTimeString('ar-DZ-u-nu-latn', { hour: '2-digit', minute: '2-digit' });
          return `
            <tr>
              <td class="text-muted" style="width:40px">${i + 1}</td>
              <td>
                <div class="member-cell">
                  ${renderAvatarHtml(row.full_name, row.photo_path, 'avatar-emerald')}
                  <span>${escHtml(row.full_name)}</span>
                  ${row.is_override === 1 ? `<span class="badge badge-warning">تجاوز يدوي</span>` : ''}
                </div>
              </td>
              <td class="mono">${escHtml(row.barcode)}</td>
              <td class="mono text-muted">${time}</td>
            </tr>
          `;
        }).join('')
      : `<tr><td colspan="4" class="empty-cell">لا توجد زيارات مسجّلة اليوم</td></tr>`;
  } catch (e) {
    // Silently fail while in background
  }
}

// ─── Web Audio alert beep ─────────────────────────────────────────────────────
function playAlertBeep() {
  try {
    const ctx = new (window.AudioContext || window.webkitAudioContext)();
    const playTone = (freq, start, dur, type = 'sawtooth') => {
      const osc  = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.type = type;
      osc.frequency.setValueAtTime(freq, start);
      gain.gain.setValueAtTime(0.18, start);
      gain.gain.exponentialRampToValueAtTime(0.001, start + dur);
      osc.start(start);
      osc.stop(start + dur + 0.01);
    };
    const t = ctx.currentTime;
    playTone(500, t,        0.18);
    playTone(380, t + 0.22, 0.18);
    playTone(240, t + 0.44, 0.28);
  } catch (e) {
    // AudioContext may be blocked; ignore silently
  }
}

function escHtml(v) {
  return String(v ?? '').replace(/[&<>"']/g, (c) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  }[c]));
}

// ─── Hardware Settings & Door Relay UI ───────────────────────────────────────
export async function refreshHardwareBadge() {
  const badge = document.getElementById('hardware-status-badge');
  if (!badge || !window.gymAPI?.getHardwareStatus) return;
  try {
    const status = await window.gymAPI.getHardwareStatus();
    if (status.connected) {
      badge.textContent = `قفل الباب متصل (${status.port})`;
      badge.className = 'badge badge-active hardware-sim-badge';
    } else {
      badge.textContent = 'Hardware Offline / Simulation Mode';
      badge.className = 'badge badge-warning hardware-sim-badge';
    }
  } catch {}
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
    showToast('error', 'خطأ', 'تعذّر قراءة حالة المنافذ');
    return;
  }

  const buildPortOptions = (list, selected) => {
    const base = `<option value="">— وضع المحاكاة (بدون جهاز) —</option>`;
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
          ${status.connected ? `متصل (${escHtml(status.port)})` : 'Hardware Offline / Simulation Mode'}
        </span>
        <span class="text-muted" style="font-size:0.78rem">Baud Rate: 9600</span>
      </div>

      <div class="form-group">
        <label class="form-label">منفذ USB / COM (Arduino / ESP32)</label>
        <div class="hw-port-row">
          <select class="glass-field" id="hw-port-select">
            ${buildPortOptions(ports, status.port)}
          </select>
          <button type="button" class="glass-btn" id="btn-hw-refresh" title="تحديث المنافذ">تحديث</button>
        </div>
        <small class="form-hint">
          يرسل التطبيق الأمر <code>OPEN\\n</code> عند مسح بطاقة NFC أو باركود فعّال لفتح الباب لمدة 4 ثوانٍ.
        </small>
      </div>

      <div class="modal-footer hw-modal-footer">
        <button type="button" class="glass-btn glass-btn-primary" id="btn-hw-save">حفظ المنفذ</button>
        <button type="button" class="glass-btn glass-btn-ai" id="btn-hw-test">Test Door Unlock 🔓</button>
        <button type="button" class="glass-btn" id="btn-hw-close">إغلاق</button>
      </div>
    </div>
  `;

  openModal('إعدادات قفل الباب والأجهزة (USB Serial)', html);

  document.getElementById('btn-hw-close')?.addEventListener('click', closeModal);

  document.getElementById('btn-hw-refresh')?.addEventListener('click', async () => {
    try {
      const freshPorts = unwrapIpc(await window.gymAPI.listSerialPorts(), []);
      const sel = document.getElementById('hw-port-select');
      if (sel) sel.innerHTML = buildPortOptions(freshPorts, sel.value);
      showToast('success', 'تم التحديث', `تم العثور على ${freshPorts.length} منفذ`);
    } catch {
      showToast('error', 'خطأ', 'تعذّر تحديث قائمة المنافذ');
    }
  });

  document.getElementById('btn-hw-save')?.addEventListener('click', async () => {
    try {
      const portVal = document.getElementById('hw-port-select')?.value || '';
      await window.gymAPI.setHardwarePort(portVal);
      await refreshHardwareBadge();
      showToast('success', 'تم الحفظ', portVal ? `تم حفظ المنفذ ${portVal}` : 'تم تفعيل وضع المحاكاة');
      closeModal();
    } catch {
      showToast('error', 'خطأ', 'تعذّر حفظ المنفذ');
    }
  });

  document.getElementById('btn-hw-test')?.addEventListener('click', async () => {
    try {
      const res = await window.gymAPI.testDoorUnlock();
      await refreshHardwareBadge();
      if (res?.hardware) {
        showToast('success', 'Door Unlocked 🔓', `تم إرسال أمر الفتح إلى ${res.port}`);
      } else {
        showToast('success', 'Door Unlocked (Simulation) 🔓', 'تمت محاكاة فتح الباب (لا يوجد جهاز متصل)');
      }
    } catch {
      showToast('error', 'خطأ', 'تعذّر اختبار فتح الباب');
    }
  });
}

// ─── Single-Session / Day-Pass Gate Unlock Modal ─────────────────────────────
export function openDayPassModal() {
  const html = `
    <form id="day-pass-form" class="modal-form" autocomplete="off">
      <div class="form-group">
        <label class="form-label">اسم الزائر (اختياري)</label>
        <input class="glass-field" type="text" name="guest_name" id="day-pass-guest"
          placeholder="زائر - حصة واحدة" />
      </div>
      <div class="form-group">
        <label class="form-label">سعر الحصة (DZD) <span class="req">*</span></label>
        <input class="glass-field mono" type="number" name="price" id="day-pass-price"
          min="0" step="10" value="200" required />
      </div>
      <div class="modal-footer">
        <button type="button" class="glass-btn" id="btn-cancel-day-pass">إلغاء</button>
        <button type="submit" class="glass-btn glass-btn-primary" id="btn-confirm-day-pass">
          تأكيد الدفع وفتح البوابة 🔓
        </button>
      </div>
    </form>
  `;

  openModal('دفع حصة واحدة وفتح البوابة', html);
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
        showToast('error', 'خطأ', 'تعذّر تسجيل الحصة');
        return;
      }
      closeModal();
      speakEnglish('Welcome');
      await refreshHardwareBadge();
      const simNote = res?.door?.simulation ? ' (وضع المحاكاة)' : '';
      showToast(
        'success',
        `تم فتح البوابة 🔓${simNote}`,
        `تم تسجيل حصة واحدة (${res.guest_name}) بمبلغ ${Number(res.price).toLocaleString('en-US')} DZD`
      );
    } catch {
      showToast('error', 'خطأ', 'حدث خطأ أثناء تسجيل الحصة');
    } finally {
      if (btn) btn.disabled = false;
    }
  });
}
