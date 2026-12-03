// renderer/js/pagination.js
// Reusable Carbon Liquid Glass Pagination Footer Helper

import { t } from './i18n.js';

export function getSavedPageSize(storageKey, fallback = 25) {
  try {
    const val = Number(localStorage.getItem(storageKey));
    if ([10, 25, 50, 100].includes(val)) return val;
  } catch {}
  return fallback;
}

export function savePageSize(storageKey, size) {
  try { localStorage.setItem(storageKey, String(size)); } catch {}
}

export function renderPaginationBar({
  containerId,
  page = 1,
  pageSize = 25,
  total = 0,
  storageKey,
  onPageChange,
  onPageSizeChange,
}) {
  const el = document.getElementById(containerId);
  if (!el) return;

  const totalPages = Math.max(1, Math.ceil(total / pageSize));
  const safePage = Math.min(Math.max(1, page), totalPages);
  const from = total === 0 ? 0 : (safePage - 1) * pageSize + 1;
  const to = Math.min(total, safePage * pageSize);

  const pageNums = [];
  for (let p = 1; p <= totalPages; p++) {
    if (p === 1 || p === totalPages || Math.abs(p - safePage) <= 1) {
      pageNums.push(p);
    } else if (pageNums[pageNums.length - 1] !== '...') {
      pageNums.push('...');
    }
  }

  el.innerHTML = `
    <div class="pg-size-wrap">
      <label class="pg-label">${t('pg_show')}</label>
      <select class="glass-field pg-size-select" aria-label="${t('pg_show')}">
        ${[10, 25, 50, 100].map((n) => `<option value="${n}" ${n === pageSize ? 'selected' : ''}>${n}</option>`).join('')}
      </select>
    </div>
    <div class="pg-range num-ltr">${t('pg_showing_range', { from, to, total })}</div>
    <div class="pg-controls">
      <button type="button" class="glass-btn glass-btn-xs pg-btn pg-prev" ${safePage <= 1 ? 'disabled' : ''}>${t('pg_prev')}</button>
      ${pageNums.map((p) => (
        p === '...'
          ? `<span class="pg-ellipsis">…</span>`
          : `<button type="button" class="glass-btn glass-btn-xs pg-btn pg-num ${p === safePage ? 'active' : ''}" data-page="${p}">${p}</button>`
      )).join('')}
      <button type="button" class="glass-btn glass-btn-xs pg-btn pg-next" ${safePage >= totalPages ? 'disabled' : ''}>${t('pg_next')}</button>
    </div>
  `;

  el.querySelector('.pg-size-select')?.addEventListener('change', (e) => {
    const nextSize = Number(e.target.value) || 25;
    if (storageKey) savePageSize(storageKey, nextSize);
    onPageSizeChange?.(nextSize);
  });
  el.querySelector('.pg-prev')?.addEventListener('click', () => {
    if (safePage > 1) onPageChange?.(safePage - 1);
  });
  el.querySelector('.pg-next')?.addEventListener('click', () => {
    if (safePage < totalPages) onPageChange?.(safePage + 1);
  });
  el.querySelectorAll('.pg-num').forEach((btn) => {
    btn.addEventListener('click', () => {
      const target = Number(btn.dataset.page);
      if (target && target !== safePage) onPageChange?.(target);
    });
  });
}
