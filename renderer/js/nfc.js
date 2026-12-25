// renderer/js/nfc.js
// NFC Card Programmer & UID Binder Modal (PC/SC + Instant HID/UID Mode)

import { openModal, closeModal, showToast, renderAvatarHtml, unwrapIpc, escapeHtml as escHtml } from './app.js';
import { t } from './i18n.js';
import { SoundFX } from './sounds.js';

export async function openNfcWriterModal(preselectedMember = null) {
  let readerStatus = { connected: false, readerName: '' };
  let members = [];
  try {
    const [stRes, memRes] = await Promise.all([
      window.gymAPI.getNfcReaderStatus(),
      preselectedMember ? Promise.resolve({ success: true, data: [preselectedMember] }) : window.gymAPI.getMembers(),
    ]);
    readerStatus = unwrapIpc(stRes, { connected: false, readerName: '' });
    members = unwrapIpc(memRes, []);
  } catch {
    showToast('error', t('toast_error'), t('toast_error'));
    return;
  }

  let activeMember = preselectedMember || members[0] || null;
  const isPcsc = Boolean(readerStatus?.connected);

  const memberSelectHtml = preselectedMember
    ? ''
    : `
      <div class="form-group" style="margin-bottom:12px;">
        <label class="form-label">${t('lbl_member')}</label>
        <input type="search" class="glass-field" id="nfc-member-search" placeholder="${t('members_search_ph')}" style="margin-bottom:6px;" />
        <select class="glass-field" id="nfc-member-select">
          ${members.map((m) => `<option value="${m.id}">${escHtml(m.full_name)} — ${escHtml(m.barcode)}</option>`).join('')}
        </select>
      </div>
    `;

  const statusBadgeHtml = isPcsc
    ? `<span class="badge badge-active nfc-status-pill"><span class="nfc-dot ok"></span>${escHtml(readerStatus.readerName || 'ACR122U')} — ${t('nfc_reader_ready')}</span>`
    : `<span class="badge badge-warning nfc-status-pill"><span class="nfc-dot hid"></span>${t('nfc_hid_mode')}</span>`;

  const html = `
    <div class="nfc-writer-modal">
      <div class="nfc-status-row">${statusBadgeHtml}</div>
      ${memberSelectHtml}
      <div class="nfc-member-preview" id="nfc-member-preview"></div>

      <div class="nfc-tap-zone" id="nfc-tap-zone">
        <div class="nfc-pulse-ring"></div>
        <div class="nfc-pulse-ring delay"></div>
        <div class="nfc-tap-core">
          <svg width="34" height="34" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6 8.32a7.43 7.43 0 0 1 0 7.36"/><path d="M9.46 6.21a11.76 11.76 0 0 1 0 11.58"/><path d="M12.91 4.1a15.91 15.91 0 0 1 .01 15.8"/><path d="M16.37 2a20.16 20.16 0 0 1 0 20"/></svg>
        </div>
      </div>

      <p class="nfc-tap-prompt" id="nfc-tap-prompt">${t('nfc_tap_prompt')}</p>

      ${!isPcsc ? `
        <div class="form-group" style="width:100%;">
          <input type="text" class="glass-field mono" id="nfc-hid-uid-input"
            placeholder="${t('nfc_hid_input_ph')}" autocomplete="off" style="text-align:center;" />
        </div>
      ` : ''}

      <label class="setting-toggle-row nfc-lock-toggle" for="nfc-lock-card">
        <input type="checkbox" id="nfc-lock-card" />
        <span>${t('nfc_lock_readonly')}</span>
      </label>

      <div id="nfc-result-banner" class="nfc-result-banner hidden"></div>

      <div class="modal-footer" style="margin-top:10px;">
        ${isPcsc ? `<button type="button" class="glass-btn glass-btn-primary" id="btn-nfc-start-write">${t('nfc_btn_start_write')}</button>` : ''}
        <button type="button" class="glass-btn" id="btn-nfc-close">${t('btn_close')}</button>
      </div>
    </div>
  `;

  openModal(t('nfc_modal_title'), html);

  const previewEl = document.getElementById('nfc-member-preview');
  const promptEl = document.getElementById('nfc-tap-prompt');
  const bannerEl = document.getElementById('nfc-result-banner');
  const hidInput = document.getElementById('nfc-hid-uid-input');
  const searchInp = document.getElementById('nfc-member-search');
  const selEl = document.getElementById('nfc-member-select');

  const renderPreview = () => {
    if (!previewEl) return;
    if (!activeMember) {
      previewEl.innerHTML = `<div class="text-muted">${t('msg_choose_member')}</div>`;
      return;
    }
    previewEl.innerHTML = `
      ${renderAvatarHtml(activeMember.full_name, activeMember.photo_path, 'avatar-emerald')}
      <div class="nfc-preview-info">
        <strong>${escHtml(activeMember.full_name)}</strong>
        <span class="mono text-muted">ID: ${escHtml(activeMember.barcode)}${activeMember.nfc_uid ? ` · UID: ${escHtml(activeMember.nfc_uid)}` : ''}</span>
      </div>
    `;
  };
  renderPreview();

  searchInp?.addEventListener('input', () => {
    const q = searchInp.value.trim().toLowerCase();
    const filtered = members.filter((m) =>
      String(m.full_name || '').toLowerCase().includes(q) || String(m.barcode || '').toLowerCase().includes(q)
    );
    if (selEl) {
      selEl.innerHTML = filtered.map((m) => `<option value="${m.id}">${escHtml(m.full_name)} — ${escHtml(m.barcode)}</option>`).join('');
      activeMember = filtered[0] || null;
      renderPreview();
    }
  });

  selEl?.addEventListener('change', () => {
    activeMember = members.find((m) => m.id === Number(selEl.value)) || null;
    renderPreview();
    hidInput?.focus();
  });

  const showResult = (ok, msg) => {
    if (!bannerEl) return;
    bannerEl.classList.remove('hidden', 'ok', 'err');
    bannerEl.classList.add(ok ? 'ok' : 'err');
    bannerEl.textContent = msg;
  };

  let unsubDetect = window.gymAPI?.onNfcCardDetected?.((info) => {
    if (promptEl && info?.uid) {
      promptEl.textContent = `${t('nfc_card_detected')}: ${info.uid}`;
    }
  });

  // PC/SC Write Handler
  const startPcscWrite = async () => {
    if (!activeMember) { showToast('error', t('toast_error'), t('msg_choose_member')); return; }
    const lockCard = Boolean(document.getElementById('nfc-lock-card')?.checked);
    const btn = document.getElementById('btn-nfc-start-write');
    if (btn) btn.disabled = true;
    if (promptEl) promptEl.textContent = t('nfc_waiting_tap');
    try {
      // Not unwrapped: a failed write carries the reason (canceled, timeout, …).
      const target = activeMember;
      const res = await window.gymAPI.writeNfcMemberCard({
        memberId: target.id,
        barcode: target.barcode,
        memberName: target.full_name,
        lockCard,
      });
      if (res?.success) {
        SoundFX.playSuccess();
        target.nfc_uid = res.uid;
        renderPreview();
        showResult(true, `${t('nfc_write_ok')} (UID: ${res.uid})`);
        showToast('success', t('toast_saved'), t('nfc_write_ok'));
      } else if (!res?.canceled) {
        SoundFX.playError();
        showResult(false, res?.message || t('nfc_write_err'));
      }
    } catch {
      SoundFX.playError();
      showResult(false, t('nfc_write_err'));
    } finally {
      if (btn) btn.disabled = false;
    }
  };

  document.getElementById('btn-nfc-start-write')?.addEventListener('click', startPcscWrite);

  // HID / UID Keyboard-Emulating Reader Handler
  if (!isPcsc && hidInput) {
    setTimeout(() => hidInput.focus(), 80);
    hidInput.addEventListener('keydown', async (e) => {
      if (e.key !== 'Enter') return;
      e.preventDefault();
      const uid = hidInput.value.trim();
      hidInput.value = '';
      if (!uid || !activeMember) return;
      try {
        const res = await window.gymAPI.bindNfcUid({ memberId: activeMember.id, uid });
        if (res?.success) {
          SoundFX.playSuccess();
          activeMember.nfc_uid = res.uid;
          activeMember.barcode = res.barcode;
          renderPreview();
          showResult(true, `${t('nfc_write_ok')} (UID: ${res.uid})`);
          showToast('success', t('toast_saved'), t('nfc_write_ok'));
          window.dispatchEvent(new CustomEvent('dashboard-refresh-needed'));
        } else {
          SoundFX.playError();
          showResult(false, res?.error === 'uid_exists' ? t('msg_barcode_exists') : t('nfc_write_err'));
        }
      } catch {
        SoundFX.playError();
        showResult(false, t('nfc_write_err'));
      }
    });
  }

  // However the modal is closed, a later tap must not program a card for this member.
  window.addEventListener('modal-closed', () => {
    if (typeof unsubDetect === 'function') { unsubDetect(); unsubDetect = null; }
    window.gymAPI?.cancelNfcWrite?.();
  }, { once: true });
  document.getElementById('btn-nfc-close')?.addEventListener('click', closeModal);
}
