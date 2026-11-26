// renderer/js/members.js
// Full CRUD module for Gym Members with Webcam Capture & Photo Upload
import { openModal, closeModal, showToast, confirmDialog, renderAvatarHtml, unwrapIpc } from './app.js';
import { processCheckin } from './attendance.js';
import { isAdmin } from './auth.js';

const GOALS = {
  weight_loss:     'خسارة الوزن',
  muscle_gain:     'بناء العضلات',
  endurance:       'تحمّل ولياقة',
  general_fitness: 'لياقة عامة',
};

const GENDERS = { male: 'ذكر', female: 'أنثى' };

let _searchTimer = null;
let _toolbarBound = false;
let _rowsBound    = false;
let _activeStream = null;

// ─── Entry point ─────────────────────────────────────────────────────────────
export async function initMembers() {
  if (!_toolbarBound) {
    bindToolbar();
    _toolbarBound = true;
  }
  if (!_rowsBound) {
    bindRowActions();
    _rowsBound = true;
  }
  await loadMembers();
}

// ─── Load & render ───────────────────────────────────────────────────────────
async function loadMembers(query = '') {
  setLoading(true);
  try {
    const res = query
      ? await window.gymAPI.searchMembers(query)
      : await window.gymAPI.getMembers();
    renderMembers(unwrapIpc(res, []));
  } catch (e) {
    showToast('error', 'خطأ', 'تعذّر تحميل بيانات الأعضاء');
  } finally {
    setLoading(false);
  }
}

function renderMembers(members) {
  const tbody = document.getElementById('members-tbody');
  const empty = document.getElementById('members-empty');
  if (!tbody) return;

  tbody.innerHTML = '';
  if (!members.length) {
    empty.classList.remove('hidden');
    return;
  }
  empty.classList.add('hidden');

  members.forEach((m) => {
    const statusInfo = subStatusBadge(m.subscription_status, m.days_remaining);
    const tr = document.createElement('tr');
    tr.innerHTML = `
      <td>
        <div class="member-cell">
          ${renderAvatarHtml(m.full_name, m.photo_path, `avatar-${avatarColor(m.id)}`)}
          <div>
            <div class="member-name">${escHtml(m.full_name)}</div>
            <div class="member-id">ID: ${m.id}</div>
          </div>
        </div>
      </td>
      <td class="mono">${escHtml(m.barcode)}</td>
      <td>${m.phone ? escHtml(m.phone) : '<span class="text-muted">—</span>'}</td>
      <td>${GENDERS[m.gender] || '<span class="text-muted">—</span>'}</td>
      <td>${GOALS[m.goal] || '<span class="text-muted">—</span>'}</td>
      <td>${statusInfo}</td>
      <td>
        <div class="row-actions">
          <button class="glass-btn glass-btn-xs btn-manual-checkin-row" data-barcode="${esc(m.barcode)}" title="تسجيل حضور يدوي">
            حضور يدوي
          </button>
          <button class="glass-btn glass-btn-xs glass-btn-primary btn-member-details" data-id="${m.id}" title="التطور والقياسات">
            التطور
          </button>
          <button class="glass-btn glass-btn-xs btn-add-sub" data-id="${m.id}" data-name="${esc(m.full_name)}" title="إضافة اشتراك">
            اشتراك
          </button>
          <button class="glass-btn glass-btn-xs btn-edit-member" data-id="${m.id}" title="تعديل">
            <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><path d="M11 4H4a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7"/><path d="M18.5 2.5a2.121 2.121 0 0 1 3 3L12 15l-4 1 1-4 9.5-9.5z"/></svg>
          </button>
          ${isAdmin() ? `
            <button class="glass-btn glass-btn-xs btn-danger btn-delete-member" data-id="${m.id}" data-name="${esc(m.full_name)}" title="حذف">
              <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><polyline points="3 6 5 6 21 6"/><path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"/><path d="M10 11v6"/><path d="M14 11v6"/><path d="M9 6V4a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v2"/></svg>
            </button>
          ` : ''}
        </div>
      </td>
    `;
    tr.querySelector('.btn-edit-member').dataset.member    = JSON.stringify(m);
    tr.querySelector('.btn-member-details').dataset.member = JSON.stringify(m);
    tbody.appendChild(tr);
  });
}

// ─── Toolbar ─────────────────────────────────────────────────────────────────
function bindToolbar() {
  const searchInput = document.getElementById('members-search-input');
  const addBtn = document.getElementById('btn-open-add-member');

  if (searchInput) {
    searchInput.addEventListener('input', () => {
      clearTimeout(_searchTimer);
      _searchTimer = setTimeout(() => loadMembers(searchInput.value.trim()), 120);
    });
  }

  if (addBtn) {
    addBtn.addEventListener('click', () => openMemberModal(null));
  }
}

// ─── Row action delegation ───────────────────────────────────────────────────
function bindRowActions() {
  const tbody = document.getElementById('members-tbody');
  if (!tbody) return;

  tbody.addEventListener('click', async (e) => {
    const checkinBtn = e.target.closest('.btn-manual-checkin-row');
    const detailsBtn = e.target.closest('.btn-member-details');
    const editBtn    = e.target.closest('.btn-edit-member');
    const deleteBtn  = e.target.closest('.btn-delete-member');
    const addSubBtn  = e.target.closest('.btn-add-sub');

    if (checkinBtn) {
      await processCheckin(checkinBtn.dataset.barcode);
      return;
    }

    if (detailsBtn) {
      const member = JSON.parse(detailsBtn.dataset.member);
      await openMemberDetailsModal(member);
      return;
    }

    if (editBtn) {
      const member = JSON.parse(editBtn.dataset.member);
      openMemberModal(member);
    }

    if (deleteBtn) {
      if (!isAdmin()) { showToast('error', 'غير مصرح', 'حذف الأعضاء متاح للمدير العام فقط'); return; }
      const { id, name } = deleteBtn.dataset;
      const confirmed = await confirmDialog(`هل تريد حذف العضو "${name}" وجميع بياناته؟`);
      if (!confirmed) return;
      try {
        const res = await window.gymAPI.deleteMember(Number(id));
        if (res?.changes > 0) {
          showToast('success', 'تم الحذف', `تم حذف العضو ${name} بنجاح`);
          await loadMembers(document.getElementById('members-search-input')?.value || '');
        }
      } catch {
        showToast('error', 'خطأ', 'تعذّر حذف العضو');
      }
    }

    if (addSubBtn) {
      const { id, name } = addSubBtn.dataset;
      document.dispatchEvent(new CustomEvent('open-add-sub', {
        detail: { member_id: Number(id), member_name: name },
      }));
    }
  });
}

// ─── Camera Helpers ──────────────────────────────────────────────────────────
function stopCameraStream() {
  if (_activeStream) {
    _activeStream.getTracks().forEach((track) => track.stop());
    _activeStream = null;
  }
  const video = document.getElementById('member-webcam-video');
  if (video) video.srcObject = null;
  document.getElementById('member-webcam-box')?.classList.add('hidden');
}

function cropSourceTo300Jpeg(source, srcWidth, srcHeight) {
  const size = 300;
  const canvas = document.createElement('canvas');
  canvas.width  = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');

  const minSide = Math.min(srcWidth, srcHeight);
  const sx = (srcWidth - minSide) / 2;
  const sy = (srcHeight - minSide) / 2;

  ctx.drawImage(source, sx, sy, minSide, minSide, 0, 0, size, size);
  return canvas.toDataURL('image/jpeg', 0.85);
}

// ─── Add / Edit Modal ────────────────────────────────────────────────────────
export function openMemberModal(member = null) {
  const isEdit = !!member;
  const title  = isEdit ? 'تعديل بيانات العضو' : 'إضافة عضو جديد';

  let pendingPhotoDataUrl = null;
  let currentPhotoPath    = member?.photo_path || null;

  const html = `
    <form id="member-form" class="modal-form" autocomplete="off" novalidate>
      <div class="photo-picker-card">
        <div class="photo-preview-wrap" id="member-photo-preview">
          ${renderAvatarHtml(member?.full_name || 'عضو', currentPhotoPath, 'avatar-cyan', 'avatar-lg')}
        </div>
        <div class="photo-picker-actions">
          <div class="photo-picker-title">صورة العضو</div>
          <div class="photo-picker-btns">
            <button type="button" class="glass-btn glass-btn-xs glass-btn-primary" id="btn-open-webcam">
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M23 19a2 2 0 0 1-2 2H3a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h4l2-3h6l2 3h4a2 2 0 0 1 2 2z"/><circle cx="12" cy="13" r="4"/></svg>
              التقاط بالكاميرا
            </button>
            <button type="button" class="glass-btn glass-btn-xs" id="btn-upload-photo">
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="17 8 12 3 7 8"/><line x1="12" y1="3" x2="12" y2="15"/></svg>
              رفع صورة
            </button>
            <button type="button" class="glass-btn glass-btn-xs btn-danger ${currentPhotoPath ? '' : 'hidden'}" id="btn-remove-photo">
              إزالة
            </button>
            <input type="file" id="member-photo-file" accept="image/*" class="hidden" />
          </div>
        </div>
      </div>

      <div id="member-webcam-box" class="webcam-box hidden">
        <video id="member-webcam-video" autoplay playsinline muted></video>
        <div class="webcam-controls">
          <button type="button" class="glass-btn glass-btn-primary" id="btn-capture-frame">📸 التقاط الصورة</button>
          <button type="button" class="glass-btn" id="btn-cancel-webcam">إلغاء الكاميرا</button>
        </div>
      </div>

      <div class="form-grid-2">
        <div class="form-group form-col-2">
          <label class="form-label">الاسم الكامل <span class="req">*</span></label>
          <input class="glass-field" type="text" name="full_name" value="${esc(member?.full_name)}" required placeholder="أحمد محمد الزهراني" />
        </div>
        <div class="form-group">
          <label class="form-label">رقم الجوال</label>
          <input class="glass-field" type="tel" name="phone" value="${esc(member?.phone)}" placeholder="05xxxxxxxx" />
        </div>
        <div class="form-group">
          <label class="form-label">الباركود / NFC Card UID</label>
          <input class="glass-field mono" type="text" name="barcode" id="member-barcode-input" value="${esc(member?.barcode)}" placeholder="مرّر بطاقة NFC أو اتركه تلقائياً" />
        </div>
        <div class="form-group">
          <label class="form-label">الجنس</label>
          <select class="glass-field" name="gender">
            <option value="">— اختر —</option>
            <option value="male"   ${member?.gender === 'male'   ? 'selected' : ''}>ذكر</option>
            <option value="female" ${member?.gender === 'female' ? 'selected' : ''}>أنثى</option>
          </select>
        </div>
        <div class="form-group">
          <label class="form-label">الوزن (كغ)</label>
          <input class="glass-field" type="number" name="weight_kg" step="0.1" min="30" max="300" value="${member?.weight_kg || ''}" placeholder="75" />
        </div>
        <div class="form-group">
          <label class="form-label">الطول (سم)</label>
          <input class="glass-field" type="number" name="height_cm" step="1" min="100" max="250" value="${member?.height_cm || ''}" placeholder="175" />
        </div>
        <div class="form-group form-col-2">
          <label class="form-label">الهدف التدريبي</label>
          <div class="goal-pills">
            ${Object.entries(GOALS).map(([val, label]) => `
              <label class="pill-label">
                <input type="radio" name="goal" value="${val}" ${member?.goal === val ? 'checked' : ''}/>
                <span>${label}</span>
              </label>
            `).join('')}
          </div>
        </div>
      </div>
      <div class="modal-footer">
        <button type="button" class="glass-btn" id="btn-cancel-modal">إلغاء</button>
        <button type="submit" class="glass-btn glass-btn-primary">
          ${isEdit ? 'حفظ التغييرات' : 'إضافة العضو'}
        </button>
      </div>
    </form>
  `;

  openModal(title, html);

  const previewWrap = document.getElementById('member-photo-preview');
  const removeBtn   = document.getElementById('btn-remove-photo');
  const webcamBox   = document.getElementById('member-webcam-box');
  const videoEl     = document.getElementById('member-webcam-video');
  const fileInput   = document.getElementById('member-photo-file');

  const setPreviewDataUrl = (dataUrl) => {
    pendingPhotoDataUrl = dataUrl;
    previewWrap.innerHTML = `
      <span class="avatar avatar-circle avatar-cyan avatar-lg">
        <img class="avatar-img" src="${dataUrl}" alt="معاينة الصورة" />
      </span>
    `;
    removeBtn?.classList.remove('hidden');
  };

  let isModalOpen = true;

  // Ensure camera always turns off when modal closes
  const onModalClosed = () => {
    isModalOpen = false;
    stopCameraStream();
    window.removeEventListener('modal-closed', onModalClosed);
  };
  window.addEventListener('modal-closed', onModalClosed);

  document.getElementById('btn-cancel-modal')?.addEventListener('click', closeModal);
  document.getElementById('btn-cancel-webcam')?.addEventListener('click', stopCameraStream);

  // Prevent USB NFC/RFID reader Enter suffix from submitting the form prematurely
  document.getElementById('member-barcode-input')?.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') e.preventDefault();
  });

  // Option A: Webcam Capture
  document.getElementById('btn-open-webcam')?.addEventListener('click', async () => {
    stopCameraStream();
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: { width: { ideal: 640 }, height: { ideal: 480 }, facingMode: 'user' },
        audio: false,
      });
      if (!isModalOpen) {
        stream.getTracks().forEach((t) => t.stop());
        return;
      }
      _activeStream = stream;
      videoEl.srcObject = _activeStream;
      webcamBox.classList.remove('hidden');
    } catch (err) {
      showToast('error', 'تعذّر فتح الكاميرا', 'تأكد من توصيل الكاميرا ومنح الإذن للتطبيق');
    }
  });

  document.getElementById('btn-capture-frame')?.addEventListener('click', () => {
    if (!videoEl.videoWidth || !videoEl.videoHeight) return;
    const dataUrl = cropSourceTo300Jpeg(videoEl, videoEl.videoWidth, videoEl.videoHeight);
    setPreviewDataUrl(dataUrl);
    stopCameraStream();
  });

  // Option B: File Upload
  document.getElementById('btn-upload-photo')?.addEventListener('click', () => fileInput?.click());

  fileInput?.addEventListener('change', () => {
    const file = fileInput.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      const img = new Image();
      img.onload = () => {
        const dataUrl = cropSourceTo300Jpeg(img, img.width, img.height);
        setPreviewDataUrl(dataUrl);
      };
      img.src = reader.result;
    };
    reader.readAsDataURL(file);
  });

  // Remove photo
  removeBtn?.addEventListener('click', () => {
    pendingPhotoDataUrl = null;
    currentPhotoPath    = null;
    previewWrap.innerHTML = renderAvatarHtml(member?.full_name || 'عضو', null, 'avatar-cyan', 'avatar-lg');
    removeBtn.classList.add('hidden');
  });

  // Form submit
  document.getElementById('member-form')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    stopCameraStream();

    const fd   = new FormData(e.target);
    const data = Object.fromEntries(fd.entries());

    if (!data.full_name?.trim()) {
      showToast('error', 'تنبيه', 'يرجى إدخال الاسم الكامل للعضو');
      return;
    }

    try {
      let finalPhotoPath = currentPhotoPath;
      if (pendingPhotoDataUrl) {
        const photoRes = await window.gymAPI.saveMemberPhoto({
          dataUrl: pendingPhotoDataUrl,
          oldPhotoPath: member?.photo_path || null,
        });
        if (photoRes?.photo_path) {
          finalPhotoPath = photoRes.photo_path;
        }
      }

      const payload = { ...data, photo_path: finalPhotoPath };
      const result  = isEdit
        ? await window.gymAPI.updateMember({ ...payload, id: member.id })
        : await window.gymAPI.addMember(payload);

      if (result?.error === 'barcode_exists') {
        showToast('error', 'خطأ', 'الباركود مستخدم بالفعل، اختر باركود آخر');
        return;
      }
      if (result?.success === false) {
        showToast('error', 'خطأ', 'تعذّر حفظ بيانات العضو');
        return;
      }

      closeModal();
      showToast(
        'success',
        isEdit ? 'تم التعديل' : 'تمت الإضافة',
        isEdit ? `تم تحديث بيانات ${data.full_name}` : `تمت إضافة ${data.full_name} (باركود: ${result.barcode})`
      );
      await loadMembers(document.getElementById('members-search-input')?.value || '');
    } catch (err) {
      console.error('Failed to save member:', err);
      showToast('error', 'خطأ', 'تعذّر حفظ بيانات العضو');
    }
  });
}

// ─── Helpers ─────────────────────────────────────────────────────────────────
function subStatusBadge(status, days) {
  if (status === 'frozen')   return `<span class="badge badge-frozen">مجمّد ❄️</span>`;
  if (status === 'active')   return `<span class="badge badge-active">نشط · ${days} يوم</span>`;
  if (status === 'expiring') return `<span class="badge badge-warning">ينتهي · ${days} يوم</span>`;
  if (status === 'expired')  return `<span class="badge badge-expired">منتهي</span>`;
  return `<span class="badge badge-none">بدون اشتراك</span>`;
}

const AVATAR_COLORS = ['cyan', 'blue', 'violet', 'emerald'];
function avatarColor(id) { return AVATAR_COLORS[id % AVATAR_COLORS.length]; }

function esc(val) { return val ? String(val).replace(/"/g, '&quot;') : ''; }
function escHtml(v) {
  return String(v ?? '').replace(/[&<>"']/g, (c) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  }[c]));
}

function setLoading(on) {
  document.getElementById('members-loading')?.classList.toggle('hidden', !on);
  document.getElementById('members-table')  ?.classList.toggle('hidden', on);
}

// ─── Member Details: Body Progress Tracker & AI Adjust Plan ──────────────────
let _progressChart = null;

export async function openMemberDetailsModal(member) {
  let logs = [];
  try {
    logs = unwrapIpc(await window.gymAPI.getMemberProgress(member.id), []);
  } catch {
    showToast('error', 'خطأ', 'تعذّر تحميل سجل القياسات');
    return;
  }

  const today = new Date().toISOString().split('T')[0];

  const html = `
    <div class="member-details-modal">
      <div class="member-details-top">
        <div class="member-details-id">
          ${renderAvatarHtml(member.full_name, member.photo_path, `avatar-${avatarColor(member.id)}`, 'avatar-lg')}
          <div>
            <h4>${escHtml(member.full_name)}</h4>
            <div class="text-muted" style="font-size:0.8rem">
              ${GOALS[member.goal] || 'لياقة عامة'} · الوزن الحالي: <strong>${member.weight_kg || '—'}</strong> كغ
            </div>
            <div style="margin-top:6px;">
              ${subStatusBadge(member.subscription_status, member.days_remaining)}
              ${Number(member.sub_amount_due || 0) > 0 ? `<span class="badge badge-debt">دين: ${Number(member.sub_amount_due).toLocaleString('en-US')} DZD</span>` : ''}
            </div>
          </div>
        </div>
      </div>

      <!-- Weight Progression Chart + AI Adjust -->
      <div class="progress-section">
        <div class="panel-header" style="margin-bottom:8px;">
          <h4 class="panel-title">تطور الوزن والقياسات</h4>
          <button type="button" class="glass-btn glass-btn-xs glass-btn-ai" id="btn-ai-adjust-plan">
            ✨ AI Adjust Plan
          </button>
        </div>

        <div class="progress-chart-wrap">
          <canvas id="member-progress-chart"></canvas>
          <div id="progress-chart-empty" class="chart-empty ${logs.length ? 'hidden' : ''}">سجّل أول قياس وزن لعرض منحنى التطور</div>
        </div>

        <form id="progress-add-form" class="progress-add-form">
          <input class="glass-field" type="date" name="log_date" value="${today}" required />
          <input class="glass-field" type="number" step="0.1" min="25" max="300" name="weight_kg" placeholder="الوزن (كغ)" required />
          <input class="glass-field" type="number" step="0.1" min="3" max="60" name="body_fat_pct" placeholder="الدهون %" />
          <input class="glass-field" type="text" name="notes" placeholder="ملاحظة..." />
          <button type="submit" class="glass-btn glass-btn-primary">إضافة قياس</button>
        </form>

        <div id="progress-logs-list" class="progress-log-list"></div>
      </div>
    </div>
  `;

  openModal(`ملف العضو — ${member.full_name}`, html);

  const onDetailsClosed = () => {
    if (_progressChart) {
      _progressChart.destroy();
      _progressChart = null;
    }
    window.removeEventListener('modal-closed', onDetailsClosed);
  };
  window.addEventListener('modal-closed', onDetailsClosed);

  const renderLogsAndChart = (rows) => {
    const listEl  = document.getElementById('progress-logs-list');
    const emptyEl = document.getElementById('progress-chart-empty');
    const canvas  = document.getElementById('member-progress-chart');

    if (emptyEl) emptyEl.classList.toggle('hidden', rows.length > 0);
    if (canvas)  canvas.classList.toggle('hidden', rows.length === 0);

    if (listEl) {
      listEl.innerHTML = rows.slice().reverse().map((r) => `
        <div class="progress-log-row">
          <span class="mono text-muted">${escHtml(r.log_date)}</span>
          <strong>${r.weight_kg} كغ</strong>
          <span class="text-muted">${r.body_fat_pct ? `${r.body_fat_pct}% دهون` : '—'}</span>
          <span class="text-muted" style="flex:1">${escHtml(r.notes || '')}</span>
          <button type="button" class="glass-btn glass-btn-xs btn-danger btn-del-progress" data-id="${r.id}">×</button>
        </div>
      `).join('');
    }

    if (canvas && rows.length && typeof window.Chart !== 'undefined') {
      if (_progressChart) { _progressChart.destroy(); _progressChart = null; }
      _progressChart = new window.Chart(canvas.getContext('2d'), {
        type: 'line',
        data: {
          labels: rows.map((r) => r.log_date),
          datasets: [{
            label: 'الوزن (كغ)',
            data: rows.map((r) => r.weight_kg),
            borderColor: '#22d3ee',
            backgroundColor: 'rgba(34, 211, 238, 0.16)',
            fill: true,
            tension: 0.35,
            pointRadius: 4,
            pointBackgroundColor: '#22d3ee',
          }],
        },
        options: {
          responsive: true,
          maintainAspectRatio: false,
          plugins: { legend: { display: false } },
          scales: {
            x: {
              ticks: {
                color: document.documentElement.getAttribute('data-theme') === 'light' ? '#475569' : '#8b9ab5',
                font: { size: 10 },
              },
              grid: { display: false },
            },
            y: {
              ticks: {
                color: document.documentElement.getAttribute('data-theme') === 'light' ? '#475569' : '#8b9ab5',
                font: { size: 10 },
              },
              grid: {
                color: document.documentElement.getAttribute('data-theme') === 'light' ? 'rgba(15,23,42,0.08)' : 'rgba(255,255,255,0.06)',
              },
            },
          },
        },
      });
    }
  };

  renderLogsAndChart(logs);

  document.getElementById('progress-add-form')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const fd = new FormData(e.target);
    const data = Object.fromEntries(fd.entries());
    try {
      const addRes = await window.gymAPI.addMemberProgress({ ...data, member_id: member.id });
      if (addRes?.success === false) {
        showToast('error', 'تنبيه', 'يرجى إدخال وزن صحيح');
        return;
      }
      const fresh = unwrapIpc(await window.gymAPI.getMemberProgress(member.id), []);
      renderLogsAndChart(fresh);
      e.target.weight_kg.value = '';
      e.target.body_fat_pct.value = '';
      e.target.notes.value = '';
      showToast('success', 'تم التسجيل', 'تم تسجيل القياس الجديد بنجاح');
      await loadMembers(document.getElementById('members-search-input')?.value || '');
    } catch {
      showToast('error', 'خطأ', 'تعذّر تسجيل القياس');
    }
  });

  document.getElementById('progress-logs-list')?.addEventListener('click', async (e) => {
    const del = e.target.closest('.btn-del-progress');
    if (!del) return;
    try {
      await window.gymAPI.deleteProgressLog(Number(del.dataset.id));
      const fresh = unwrapIpc(await window.gymAPI.getMemberProgress(member.id), []);
      renderLogsAndChart(fresh);
    } catch {
      showToast('error', 'خطأ', 'تعذّر حذف القياس');
    }
  });

  document.getElementById('btn-ai-adjust-plan')?.addEventListener('click', async (e) => {
    if (!navigator.onLine) {
      showToast('error', 'وضع عدم الاتصال', 'يتطلب تعديل الخطة اتصالاً بالإنترنت');
      return;
    }
    const btn = e.currentTarget;
    btn.disabled = true;
    btn.textContent = 'جاري التحليل والتعديل...';
    try {
      const res = await window.gymAPI.adjustAiPlan(member.id);
      if (res?.success) {
        showToast('success', 'تم تحديث الخطة ✨', `تم تعديل السعرات (${res.plan.calories_target} kcal) وحفظ الخطة في سجل العضو`);
      } else if (res?.error === 'GEMINI_API_KEY_MISSING') {
        showToast('error', 'مفتاح API مفقود', 'أضف مفتاح Gemini API من إعدادات المدرب الذكي');
      } else {
        showToast('error', 'فشل التعديل', res?.error || 'تعذّر تعديل الخطة');
      }
    } finally {
      btn.disabled = false;
      btn.textContent = '✨ AI Adjust Plan';
    }
  });
}
