// renderer/js/members.js
// Full CRUD module for Gym Members with Webcam Capture & Photo Upload
import { openModal, closeModal, showToast, confirmDialog, renderAvatarHtml, unwrapIpc, escapeHtml as escHtml, escAttr as esc, localDateStr, openWhatsApp, describeAiError } from './app.js';
import { processCheckin } from './attendance.js';
import { isAdmin } from './auth.js';
import { t, getLang } from './i18n.js';
import { svgIcon } from './icons.js';
import { renderQrToCanvas } from './qr.js';
import { openNfcWriterModal } from './nfc.js';
import { getSavedPageSize, renderPaginationBar } from './pagination.js';

const MEMBERS_PAGE_SIZE_KEY = 'smartgym-page-size-members';
let _membersPage = 1;
let _membersPageSize = getSavedPageSize(MEMBERS_PAGE_SIZE_KEY, 25);
let _membersSearch = '';
let _membersTotal = 0;
let _membersSortBy = 'join_date';
let _membersSortDir = 'desc';
let _membersStatus = 'all';
let _membersRequest = 0;

function getGoalsMap() {
  return {
    weight_loss:     t('goal_weight_loss'),
    muscle_gain:     t('goal_muscle_gain'),
    endurance:       t('goal_endurance'),
    general_fitness: t('goal_general_fitness'),
  };
}
function getGendersMap() {
  return { male: t('gender_male'), female: t('gender_female') };
}

let _searchTimer = null;
let _toolbarBound = false;
let _rowsBound    = false;
let _activeStream = null;

// Entry point
export async function initMembers() {
  if (!_toolbarBound) {
    bindToolbar();
    window.addEventListener('lang-changed', () => {
      syncMembersSortDirBtn();
      if (!document.getElementById('view-members')?.classList.contains('hidden')) {
        loadMembers(document.getElementById('members-search-input')?.value || '');
      }
    });
    _toolbarBound = true;
  }
  if (!_rowsBound) {
    bindRowActions();
    _rowsBound = true;
  }
  await loadMembers();
}

// Load & render
async function loadMembers(query = _membersSearch, resetPage = false) {
  _membersSearch = String(query ?? '');
  if (resetPage) _membersPage = 1;
  setLoading(true);
  const request = ++_membersRequest;
  try {
    const res = unwrapIpc(await window.gymAPI.getMembersPaginated({
      page: _membersPage,
      pageSize: _membersPageSize,
      search: _membersSearch,
      statusFilter: _membersStatus,
      sortBy: _membersSortBy,
      sortDir: _membersSortDir,
    }), { rows: [], total: 0, page: 1, pageSize: _membersPageSize });

    if (request !== _membersRequest) return; // a newer search is on its way
    const rows = Array.isArray(res?.rows) ? res.rows : [];
    _membersTotal = Number(res?.total || 0);
    _membersPage = Number(res?.page || 1);
    if (!rows.length && _membersTotal > 0 && _membersPage > 1) {
      // The last row of the last page was removed: step back to the new last page.
      _membersPage = Math.ceil(_membersTotal / _membersPageSize);
      return await loadMembers(_membersSearch);
    }
    renderMembers(rows);
    renderPaginationBar({
      containerId: 'members-pagination',
      page: _membersPage,
      pageSize: _membersPageSize,
      total: _membersTotal,
      storageKey: MEMBERS_PAGE_SIZE_KEY,
      onPageChange: (nextPage) => {
        _membersPage = nextPage;
        loadMembers(_membersSearch, false);
      },
      onPageSizeChange: (nextSize) => {
        _membersPageSize = nextSize;
        _membersPage = 1;
        loadMembers(_membersSearch, true);
      },
    });
  } catch (e) {
    showToast('error', t('toast_error'), t('toast_error'));
  } finally {
    if (request === _membersRequest) setLoading(false);
  }
}

function renderMembers(members) {
  const tbody = document.getElementById('members-tbody');
  const empty = document.getElementById('members-empty');
  if (!tbody) return;

  tbody.innerHTML = '';
  if (!members.length) {
    const filtered = Boolean(_membersSearch) || _membersStatus !== 'all';
    empty.querySelector('h4').textContent = t(filtered ? 'members_no_match_title' : 'members_empty_title');
    empty.querySelector('p').textContent = t(filtered ? 'members_no_match_sub' : 'members_empty_sub');
    empty.classList.remove('hidden');
    return;
  }
  empty.classList.add('hidden');

  const GOALS = getGoalsMap();
  const GENDERS = getGendersMap();
  const sessionTrackingOn = window.__gymSettings?.enable_session_tracking === '1';
  members.forEach((m) => {
    const statusInfo = subStatusBadge(m.subscription_status, m.days_remaining, m.sub_start_date);
    const debtPill = Number(m.sub_amount_due || 0) > 0
      ? `<div style="margin-top:4px;"><span class="badge badge-debt">${t('lbl_debt')} ${Number(m.sub_amount_due).toLocaleString('en-US')} DZD</span></div>`
      : '';
    const sessionsPill = (sessionTrackingOn && m.sub_sessions_total !== null && m.sub_sessions_total !== undefined && m.subscription_status !== 'none')
      ? `<div style="margin-top:4px;"><span class="badge badge-sessions ${Number(m.sub_sessions_remaining || 0) <= 0 ? 'sessions-zero' : ''}">${t('sessions_remaining_pill', { rem: m.sub_sessions_remaining ?? 0, total: m.sub_sessions_total })}</span></div>`
      : '';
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
      <td>${statusInfo}${sessionsPill}${debtPill}</td>
      <td>
        <div class="row-actions">
          <button class="glass-btn glass-btn-xs btn-manual-checkin-row" data-barcode="${esc(m.barcode)}" title="${t('btn_manual_checkin_row')}">
            ${t('btn_manual_checkin_row')}
          </button>
          <button class="glass-btn glass-btn-xs glass-btn-primary btn-member-details" data-id="${m.id}" title="${t('btn_progress')}">
            ${t('btn_progress')}
          </button>
          <button class="glass-btn glass-btn-xs btn-add-sub" data-id="${m.id}" data-name="${esc(m.full_name)}" title="${t('btn_sub')}">
            ${t('btn_sub')}
          </button>
          <button class="glass-btn glass-btn-xs btn-edit-member" data-id="${m.id}" title="${t('btn_edit')}" aria-label="${t('btn_edit')}">
            <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><path d="M11 4H4a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7"/><path d="M18.5 2.5a2.121 2.121 0 0 1 3 3L12 15l-4 1 1-4 9.5-9.5z"/></svg>
          </button>
          ${isAdmin() ? `
            <button class="glass-btn glass-btn-xs btn-danger btn-delete-member" data-id="${m.id}" data-name="${esc(m.full_name)}" title="${t('btn_delete')}" aria-label="${t('btn_delete')}">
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

// Toolbar
function syncMembersSortDirBtn() {
  const dirBtn = document.getElementById('members-sort-dir');
  if (!dirBtn) return;
  dirBtn.dataset.dir = _membersSortDir;
  const lbl = dirBtn.querySelector('.sort-dir-label');
  if (lbl) lbl.textContent = _membersSortDir === 'asc' ? t('sort_asc') : t('sort_desc');
}

function bindToolbar() {
  const searchInput = document.getElementById('members-search-input');
  const addBtn = document.getElementById('btn-open-add-member');
  const sortSelect = document.getElementById('members-sort-by');
  const sortDirBtn = document.getElementById('members-sort-dir');

  if (searchInput) {
    searchInput.addEventListener('input', () => {
      clearTimeout(_searchTimer);
      _searchTimer = setTimeout(() => loadMembers(searchInput.value.trim(), true), 120);
    });
  }

  document.querySelectorAll('.members-filter-tab').forEach((tab) => {
    tab.addEventListener('click', () => {
      document.querySelectorAll('.members-filter-tab').forEach((b) => b.classList.toggle('active', b === tab));
      _membersStatus = tab.dataset.status || 'all';
      loadMembers(_membersSearch, true);
    });
  });

  if (sortSelect) {
    sortSelect.addEventListener('change', () => {
      _membersSortBy = sortSelect.value || 'join_date';
      if (_membersSortBy === 'name') {
        _membersSortDir = 'asc';
        syncMembersSortDirBtn();
      }
      loadMembers(_membersSearch, true);
    });
  }

  if (sortDirBtn) {
    syncMembersSortDirBtn();
    sortDirBtn.addEventListener('click', () => {
      _membersSortDir = _membersSortDir === 'asc' ? 'desc' : 'asc';
      syncMembersSortDirBtn();
      loadMembers(_membersSearch, true);
    });
  }

  if (addBtn) {
    addBtn.addEventListener('click', () => openMemberModal(null));
  }
}

// Row action delegation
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
      if (!isAdmin()) { showToast('error', t('msg_admin_only_title'), t('msg_admin_only_del')); return; }
      const { id, name } = deleteBtn.dataset;
      const confirmed = await confirmDialog(t('confirm_delete_member', { name }));
      if (!confirmed) return;
      try {
        const res = await window.gymAPI.deleteMember(Number(id));
        if (res?.changes > 0) {
          showToast('success', t('toast_deleted'), t('msg_member_deleted', { name }));
          await loadMembers(document.getElementById('members-search-input')?.value || '');
          window.dispatchEvent(new CustomEvent('dashboard-refresh-needed'));
        }
      } catch {
        showToast('error', t('toast_error'), t('toast_error'));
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

// Camera Helpers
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

// Add / Edit Modal
export function openMemberModal(member = null) {
  const isEdit = !!member;
  const title  = isEdit ? t('modal_edit_member') : t('modal_add_member');

  let pendingPhotoDataUrl = null;
  let currentPhotoPath    = member?.photo_path || null;
  const computedAge = member?.birth_date
    ? Math.floor((Date.now() - new Date(member.birth_date).getTime()) / (365.25 * 24 * 3600 * 1000))
    : '';
  const initialAge = (computedAge >= 10 && computedAge <= 100) ? computedAge : '';

  const html = `
    <form id="member-form" class="modal-form" autocomplete="off" novalidate>
      <div class="photo-picker-card">
        <div class="photo-preview-wrap" id="member-photo-preview">
          ${renderAvatarHtml(member?.full_name || 'M', currentPhotoPath, 'avatar-cyan', 'avatar-lg')}
        </div>
        <div class="photo-picker-actions">
          <div class="photo-picker-title">${t('member_photo')}</div>
          <div class="photo-picker-btns">
            <button type="button" class="glass-btn glass-btn-xs glass-btn-primary" id="btn-open-webcam">
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M23 19a2 2 0 0 1-2 2H3a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h4l2-3h6l2 3h4a2 2 0 0 1 2 2z"/><circle cx="12" cy="13" r="4"/></svg>
              ${t('btn_open_webcam')}
            </button>
            <button type="button" class="glass-btn glass-btn-xs" id="btn-upload-photo">
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="17 8 12 3 7 8"/><line x1="12" y1="3" x2="12" y2="15"/></svg>
              ${t('btn_upload_photo')}
            </button>
            <button type="button" class="glass-btn glass-btn-xs btn-danger ${currentPhotoPath ? '' : 'hidden'}" id="btn-remove-photo">
              ${t('btn_remove_photo')}
            </button>
            <input type="file" id="member-photo-file" accept="image/*" class="hidden" />
          </div>
        </div>
      </div>

      <div id="member-webcam-box" class="webcam-box hidden">
        <video id="member-webcam-video" autoplay playsinline muted></video>
        <div class="webcam-controls">
          <button type="button" class="glass-btn glass-btn-primary" id="btn-capture-frame">${svgIcon('camera', 14)} ${t('btn_capture_frame')}</button>
          <button type="button" class="glass-btn" id="btn-cancel-webcam">${t('btn_cancel_webcam')}</button>
        </div>
      </div>

      <div class="form-grid-2">
        <div class="form-group form-col-2">
          <label class="form-label">${t('lbl_fullname_req')} <span class="req">*</span></label>
          <input class="glass-field" type="text" name="full_name" value="${esc(member?.full_name)}" required placeholder="Ahmed..." />
        </div>
        <div class="form-group">
          <label class="form-label">${t('lbl_phone')}</label>
          <input class="glass-field" type="tel" name="phone" value="${esc(member?.phone)}" placeholder="05xxxxxxxx" />
        </div>
        <div class="form-group">
          <label class="form-label">${t('lbl_barcode_nfc')}</label>
          <input class="glass-field mono" type="text" name="barcode" id="member-barcode-input" value="${esc(member?.barcode)}" placeholder="${t('ph_barcode_nfc')}" />
        </div>
        <div class="form-group">
          <label class="form-label">${t('lbl_gender')}</label>
          <select class="glass-field" name="gender">
            <option value="">${t('opt_choose')}</option>
            <option value="male"   ${member?.gender === 'male'   ? 'selected' : ''}>${t('gender_male')}</option>
            <option value="female" ${member?.gender === 'female' ? 'selected' : ''}>${t('gender_female')}</option>
          </select>
        </div>
        <div class="form-group">
          <label class="form-label">${t('lbl_age')}</label>
          <input class="glass-field" type="number" name="age" step="1" min="10" max="100" value="${initialAge}" placeholder="25" />
        </div>
        <div class="form-group">
          <label class="form-label">${t('lbl_weight_kg')}</label>
          <input class="glass-field" type="number" name="weight_kg" step="0.1" min="30" max="300" value="${member?.weight_kg || ''}" placeholder="75" />
        </div>
        <div class="form-group">
          <label class="form-label">${t('lbl_height_cm')}</label>
          <input class="glass-field" type="number" name="height_cm" step="1" min="100" max="250" value="${member?.height_cm || ''}" placeholder="175" />
        </div>
        <div class="form-group form-col-2">
          <label class="form-label">${t('lbl_goal')}</label>
          <div class="goal-pills">
            ${Object.entries(getGoalsMap()).map(([val, label]) => `
              <label class="pill-label">
                <input type="radio" name="goal" value="${val}" ${member?.goal === val ? 'checked' : ''}/>
                <span>${label}</span>
              </label>
            `).join('')}
          </div>
        </div>
      </div>
      <div class="modal-footer">
        <button type="button" class="glass-btn" id="btn-cancel-modal">${t('btn_cancel')}</button>
        <button type="submit" class="glass-btn glass-btn-primary">
          ${isEdit ? t('btn_save_changes') : t('btn_submit_add_member')}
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
      showToast('error', t('msg_camera_err_title'), t('msg_camera_err'));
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
      showToast('error', t('toast_warning'), t('msg_enter_fullname'));
      return;
    }

    try {
      let finalPhotoPath = currentPhotoPath;
      if (pendingPhotoDataUrl) {
        const photoRes = await window.gymAPI.saveMemberPhoto({
          dataUrl: pendingPhotoDataUrl,
        });
        finalPhotoPath = unwrapIpc(photoRes, {}).photo_path || currentPhotoPath;
        // Saved once: a retry after e.g. a duplicate barcode reuses the same file.
        currentPhotoPath = finalPhotoPath;
        pendingPhotoDataUrl = null;
      }

      const parsedAge = data.age ? parseInt(data.age, 10) : null;
      let birth_date = null;
      if (parsedAge && parsedAge >= 10 && parsedAge <= 100) {
        if (isEdit && initialAge !== '' && parsedAge === Number(initialAge) && member?.birth_date) {
          birth_date = member.birth_date;
        } else {
          birth_date = `${new Date().getFullYear() - parsedAge}-01-01`;
        }
      }

      const payload = { ...data, birth_date, photo_path: finalPhotoPath };
      const result  = isEdit
        ? await window.gymAPI.updateMember({ ...payload, id: member.id })
        : await window.gymAPI.addMember(payload);

      if (result?.error === 'barcode_exists') {
        showToast('error', t('toast_error'), t('msg_barcode_exists'));
        return;
      }
      if (result?.success === false) {
        showToast('error', t('toast_error'), t('toast_error'));
        return;
      }

      closeModal();
      showToast(
        'success',
        isEdit ? t('toast_updated') : t('toast_added'),
        isEdit ? t('msg_member_updated', { name: data.full_name }) : t('msg_member_added', { name: data.full_name, barcode: result.barcode })
      );
      await loadMembers(document.getElementById('members-search-input')?.value || '');
      window.dispatchEvent(new CustomEvent('dashboard-refresh-needed'));
    } catch (err) {
      console.error('Failed to save member:', err);
      showToast('error', t('toast_error'), t('toast_error'));
    }
  });
}

// Helpers
function subStatusBadge(status, days, startDate) {
  if (status === 'scheduled') return `<span class="badge badge-info">${t('status_scheduled', { date: startDate || '' })}</span>`;
  if (status === 'expiring' && Number(days) === 0) return `<span class="badge badge-warning">${t('status_expires_today')}</span>`;
  if (status === 'frozen')   return `<span class="badge badge-frozen">${svgIcon('snowflake', 12)} ${t('status_frozen')}</span>`;
  if (status === 'active')   return `<span class="badge badge-active">${t('status_active_days', { days })}</span>`;
  if (status === 'expiring') return `<span class="badge badge-warning">${t('status_expiring_days', { days })}</span>`;
  if (status === 'expired')  return `<span class="badge badge-expired">${t('status_expired')}</span>`;
  return `<span class="badge badge-none">${t('status_none')}</span>`;
}

const AVATAR_COLORS = ['cyan', 'blue', 'violet', 'emerald'];
function avatarColor(id) { return AVATAR_COLORS[id % AVATAR_COLORS.length]; }

function setLoading(on) {
  document.getElementById('members-loading')?.classList.toggle('hidden', !on);
  document.getElementById('members-table')  ?.classList.toggle('hidden', on);
}

// Member Details: Body Progress Tracker & AI Adjust Plan
let _progressChart = null;

export async function openMemberDetailsModal(member) {
  let logs = [];
  try {
    logs = unwrapIpc(await window.gymAPI.getMemberProgress(member.id), []);
  } catch {
    showToast('error', t('toast_error'), t('toast_error'));
    return;
  }

  const today = localDateStr();

  const html = `
    <div class="member-details-modal">
      <div class="member-details-top">
        <div class="member-details-id">
          ${renderAvatarHtml(member.full_name, member.photo_path, `avatar-${avatarColor(member.id)}`, 'avatar-lg')}
          <div>
            <h4>${escHtml(member.full_name)}</h4>
            <div class="text-muted" style="font-size:0.8rem">
              ${getGoalsMap()[member.goal] || t('goal_general_fitness')} · ${t('ai_weight')}: <strong>${member.weight_kg || '—'}</strong>
            </div>
            <div style="margin-top:6px;">
              ${subStatusBadge(member.subscription_status, member.days_remaining, member.sub_start_date)}
              ${Number(member.sub_amount_due || 0) > 0 ? `<span class="badge badge-debt">${t('lbl_debt')} ${Number(member.sub_amount_due).toLocaleString('en-US')} DZD</span>` : ''}
            </div>
          </div>
        </div>
        <div style="display:flex;gap:8px;flex-wrap:wrap;">
          <button type="button" class="glass-btn glass-btn-sm glass-btn-primary" id="btn-open-qr-pass">
            ${t('btn_digital_qr_pass')}
          </button>
          <button type="button" class="glass-btn glass-btn-sm" id="btn-member-write-nfc">
            ${t('btn_write_nfc')}
          </button>
        </div>
      </div>

      <!-- Weight Progression Chart + AI Adjust -->
      <div class="progress-section">
        <div class="panel-header" style="margin-bottom:8px;">
          <h4 class="panel-title">${t('progress_title')}</h4>
          <button type="button" class="glass-btn glass-btn-xs glass-btn-ai" id="btn-ai-adjust-plan">
            ${svgIcon('sparkles', 13)} ${t('btn_ai_adjust')}
          </button>
        </div>

        <div class="progress-chart-wrap">
          <canvas id="member-progress-chart"></canvas>
          <div id="progress-chart-empty" class="chart-empty ${logs.length ? 'hidden' : ''}">${t('progress_empty')}</div>
        </div>

        <form id="progress-add-form" class="progress-add-form">
          <input class="glass-field" type="date" name="log_date" value="${today}" required />
          <input class="glass-field" type="number" step="0.1" min="25" max="300" name="weight_kg" placeholder="${t('lbl_weight_kg')}" required />
          <input class="glass-field" type="number" step="0.1" min="3" max="60" name="body_fat_pct" placeholder="${t('ph_body_fat')}" />
          <input class="glass-field" type="text" name="notes" placeholder="${t('ph_note')}" />
          <button type="submit" class="glass-btn glass-btn-primary">${t('btn_add_log')}</button>
        </form>

        <div id="progress-logs-list" class="progress-log-list"></div>
      </div>
    </div>
  `;

  openModal(t('member_details_title', { name: member.full_name }), html);
  document.getElementById('btn-open-qr-pass')?.addEventListener('click', () => openDigitalQrPassModal(member));
  document.getElementById('btn-member-write-nfc')?.addEventListener('click', () => openNfcWriterModal(member));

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
          <strong>${r.weight_kg} ${t('unit_kg')}</strong>
          <span class="text-muted">${r.body_fat_pct ? `${r.body_fat_pct}% ${t('lbl_fat_short')}` : '—'}</span>
          <span class="text-muted" style="flex:1">${escHtml(r.notes || '')}</span>
          <button type="button" class="glass-btn glass-btn-xs btn-danger btn-del-progress" data-id="${r.id}">×</button>
        </div>
      `).join('');
    }

    if (canvas && rows.length && typeof window.Chart !== 'undefined') {
      if (_progressChart) { _progressChart.destroy(); _progressChart = null; }
      const css = getComputedStyle(document.documentElement);
      const accent = css.getPropertyValue('--accent-color').trim() || '#4F9A68';
      const accentRgb = css.getPropertyValue('--accent-rgb').trim() || '79, 154, 104';
      _progressChart = new window.Chart(canvas.getContext('2d'), {
        type: 'line',
        data: {
          labels: rows.map((r) => r.log_date),
          datasets: [{
            label: t('ai_weight'),
            data: rows.map((r) => r.weight_kg),
            borderColor: accent,
            backgroundColor: `rgba(${accentRgb}, 0.16)`,
            fill: true,
            tension: 0.35,
            pointRadius: 4,
            pointBackgroundColor: accent,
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
        showToast('error', t('toast_warning'), t('msg_enter_valid_weight'));
        return;
      }
      const fresh = unwrapIpc(await window.gymAPI.getMemberProgress(member.id), []);
      renderLogsAndChart(fresh);
      e.target.weight_kg.value = '';
      e.target.body_fat_pct.value = '';
      e.target.notes.value = '';
      showToast('success', t('toast_saved'), t('msg_log_added'));
      await loadMembers(document.getElementById('members-search-input')?.value || '');
      window.dispatchEvent(new CustomEvent('dashboard-refresh-needed'));
    } catch {
      showToast('error', t('toast_error'), t('toast_error'));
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
      showToast('error', t('toast_error'), t('toast_error'));
    }
  });

  document.getElementById('btn-ai-adjust-plan')?.addEventListener('click', async (e) => {
    if (!navigator.onLine) {
      showToast('error', t('err_offline'), t('msg_offline_ai'));
      return;
    }
    const btn = e.currentTarget;
    btn.disabled = true;
    btn.textContent = t('msg_analyzing_adjust');
    try {
      const res = await window.gymAPI.adjustAiPlan(member.id, getLang());
      if (res?.success) {
        showToast('success', t('toast_updated'), t('msg_ai_adjusted', { cal: res.plan.calories_target }));
      } else {
        const noPlan = res?.error && !/^(AI_|GEMINI_|EMPTY_|\{)/.test(res.error) && /[\u0600-\u06FF]/.test(res.error);
        showToast('error', t('toast_error'), noPlan ? res.error : describeAiError(res?.error));
      }
    } catch {
      showToast('error', t('toast_error'), t('toast_error'));
    } finally {
      btn.disabled = false;
      btn.innerHTML = `${svgIcon('sparkles', 13)} ${t('btn_ai_adjust')}`;
    }
  });
}

// Apple-Wallet-Style Digital QR Pass
function openDigitalQrPassModal(member) {
  const gymName = window.__gymSettings?.gym_name || 'Smart Gym';
  const gymLogo = window.__gymSettings?.gym_logo || '';
  const expiry = member.sub_end_date || '—';

  const html = `
    <div class="qr-pass-modal">
      <div class="digital-pass-card" id="digital-pass-card">
        <div class="digital-pass-header">
          <div class="digital-pass-brand">
            ${gymLogo ? `<img class="digital-pass-logo" src="${gymLogo}" alt="Logo" />` : `<span class="digital-pass-logo-fallback">${escHtml(gymName.slice(0, 2).toUpperCase())}</span>`}
            <strong>${escHtml(gymName)}</strong>
          </div>
          <span class="badge badge-active">${t('qr_pass_badge')}</span>
        </div>
        <div class="digital-pass-member">
          ${renderAvatarHtml(member.full_name, member.photo_path, `avatar-${avatarColor(member.id)}`, 'avatar-lg')}
          <div>
            <div class="digital-pass-name">${escHtml(member.full_name)}</div>
            <div class="digital-pass-meta mono">ID: ${escHtml(member.barcode)}</div>
            <div class="digital-pass-meta">${t('th_end')}: <strong class="num-ltr">${escHtml(expiry)}</strong></div>
          </div>
        </div>
        <div class="digital-pass-qr-wrap">
          <canvas id="member-qr-canvas"></canvas>
          <div class="digital-pass-code mono">${escHtml(member.barcode)}</div>
        </div>
      </div>
      <div class="modal-footer" style="margin-top:16px;">
        <button type="button" class="glass-btn glass-btn-primary" id="btn-download-qr-pass">${t('btn_download_pass')}</button>
        <button type="button" class="glass-btn" id="btn-wa-qr-pass">${t('btn_share_whatsapp')}</button>
      </div>
    </div>
  `;

  openModal(t('btn_digital_qr_pass'), html);
  const qrCanvas = document.getElementById('member-qr-canvas');
  renderQrToCanvas(qrCanvas, member.barcode, { size: 176 });

  document.getElementById('btn-download-qr-pass')?.addEventListener('click', () => {
    const out = document.createElement('canvas');
    out.width = 440;
    out.height = 560;
    const ctx = out.getContext('2d');
    ctx.fillStyle = '#14161B';
    ctx.fillRect(0, 0, out.width, out.height);
    ctx.strokeStyle = 'rgba(255,255,255,0.16)';
    ctx.lineWidth = 2;
    ctx.strokeRect(12, 12, out.width - 24, out.height - 24);

    ctx.fillStyle = '#5BAA72';
    ctx.font = 'bold 20px Cairo, sans-serif';
    ctx.fillText(gymName, 32, 54);

    ctx.fillStyle = '#F4F4F5';
    ctx.font = 'bold 24px Cairo, sans-serif';
    ctx.fillText(String(member.full_name || ''), 32, 110);

    ctx.fillStyle = '#A1A1AA';
    ctx.font = '16px monospace';
    ctx.fillText(`ID: ${member.barcode}`, 32, 144);
    ctx.fillText(`EXP: ${expiry}`, 32, 172);

    if (qrCanvas) {
      ctx.fillStyle = '#FFFFFF';
      ctx.fillRect(110, 210, 220, 220);
      ctx.drawImage(qrCanvas, 122, 222, 196, 196);
    }
    ctx.fillStyle = '#E4E4E7';
    ctx.font = 'bold 16px monospace';
    ctx.textAlign = 'center';
    ctx.fillText(String(member.barcode || ''), out.width / 2, 466);

    const a = document.createElement('a');
    a.href = out.toDataURL('image/png');
    a.download = `${member.barcode}-pass.png`;
    a.click();
    showToast('success', t('toast_saved'), t('msg_qr_downloaded'));
  });

  document.getElementById('btn-wa-qr-pass')?.addEventListener('click', () => {
    openWhatsApp(member.phone, `${gymName}\n${member.full_name}\nID: ${member.barcode}\nEXP: ${expiry}`);
  });
}
