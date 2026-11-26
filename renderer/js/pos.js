// renderer/js/pos.js
// Lightweight Mini POS (Point of Sale) for gym drinks, supplements, and accessories

import { openModal, closeModal, showToast, confirmDialog, unwrapIpc } from './app.js';
import { t } from './i18n.js';
import { svgIcon } from './icons.js';

function getCategories() {
  return {
    drinks:      t('pos_cat_drinks'),
    supplements: t('pos_cat_supplements'),
    accessories: t('pos_cat_accessories'),
  };
}

let _products       = [];
let _cart           = new Map(); // product_id -> { product, qty }
let _activeCategory = 'all';
let _boundEvents    = false;

// ─── Entry point ─────────────────────────────────────────────────────────────
export async function initPos() {
  if (!_boundEvents) {
    bindEvents();
    window.addEventListener('lang-changed', () => {
      if (!document.getElementById('view-pos')?.classList.contains('hidden')) {
        renderProducts();
        renderCart();
        loadTodaySales();
      }
    });
    _boundEvents = true;
  }
  await Promise.all([loadProducts(), loadTodaySales()]);
}

async function loadProducts() {
  try {
    _products = unwrapIpc(await window.gymAPI.getPosProducts(), []);
    renderProducts();
    syncCartWithStock();
    renderCart();
  } catch {
    showToast('error', t('toast_error'), t('toast_error'));
  }
}

async function loadTodaySales() {
  try {
    const { rows, totalToday } = await window.gymAPI.getTodayPosSales();
    const totalEl = document.getElementById('pos-today-total');
    const listEl  = document.getElementById('pos-today-list');
    if (totalEl) totalEl.textContent = `${Number(totalToday || 0).toLocaleString('en-US')} DZD`;

    if (!listEl) return;
    listEl.innerHTML = rows.length
      ? rows.slice(0, 8).map((r) => `
          <div class="pos-sale-row">
            <span>${escHtml(r.product_name)} × ${r.qty}</span>
            <strong class="mono">${Number(r.total_price).toLocaleString('en-US')} DZD</strong>
          </div>
        `).join('')
      : `<div class="pos-empty-sales">${t('pos_empty_sales')}</div>`;
  } catch {}
}

// ─── Render Products Grid ────────────────────────────────────────────────────
function renderProducts() {
  const grid = document.getElementById('pos-products-grid');
  if (!grid) return;

  const filtered = _activeCategory === 'all'
    ? _products
    : _products.filter((p) => p.category === _activeCategory);

  if (!filtered.length) {
    grid.innerHTML = `
      <div class="glass-panel pos-empty-grid">
        <p>لا توجد منتجات في هذا التصنيف. أضف منتجاً جديداً للبدء.</p>
      </div>
    `;
    return;
  }

  const CATEGORIES = getCategories();
  grid.innerHTML = filtered.map((p) => {
    const outOfStock = p.stock_qty <= 0;
    const lowStock   = p.stock_qty > 0 && p.stock_qty <= 5;
    const stockBadge = outOfStock
      ? `<span class="badge badge-expired">${t('pos_out_of_stock')}</span>`
      : lowStock
        ? `<span class="badge badge-warning">${t('pos_low_stock', { n: p.stock_qty })}</span>`
        : `<span class="badge badge-active">${t('pos_in_stock', { n: p.stock_qty })}</span>`;

    return `
      <div class="glass-card pos-product-card ${outOfStock ? 'out-of-stock' : ''}" data-id="${p.id}">
        <div class="pos-card-top">
          <span class="plan-chip">${CATEGORIES[p.category] || p.category}</span>
          <div class="pos-card-tools">
            <button type="button" class="glass-btn glass-btn-xs btn-edit-product" data-id="${p.id}" title="تعديل / تزويد المخزون">${svgIcon('edit', 13)}</button>
            <button type="button" class="glass-btn glass-btn-xs btn-danger btn-del-product" data-id="${p.id}" data-name="${escAttr(p.name)}" title="حذف">×</button>
          </div>
        </div>
        <div class="pos-product-name">${escHtml(p.name)}</div>
        <div class="pos-card-bottom">
          <strong class="pos-product-price mono">${Number(p.price).toLocaleString('en-US')} DZD</strong>
          ${stockBadge}
        </div>
      </div>
    `;
  }).join('');
}

// ─── Cart Logic ──────────────────────────────────────────────────────────────
function addToCart(productId) {
  const prod = _products.find((p) => p.id === productId);
  if (!prod || prod.stock_qty <= 0) {
    showToast('error', t('pos_out_of_stock'), t('msg_stock_out'));
    return;
  }

  const existing = _cart.get(productId);
  const nextQty  = existing ? existing.qty + 1 : 1;
  if (nextQty > prod.stock_qty) {
    showToast('error', t('toast_warning'), t('msg_stock_limit', { name: prod.name, n: prod.stock_qty }));
    return;
  }

  _cart.set(productId, { product: prod, qty: nextQty });
  renderCart();
}

function updateCartQty(productId, delta) {
  const entry = _cart.get(productId);
  if (!entry) return;
  const nextQty = entry.qty + delta;
  if (nextQty <= 0) {
    _cart.delete(productId);
  } else if (nextQty <= entry.product.stock_qty) {
    entry.qty = nextQty;
  } else {
    showToast('error', t('toast_warning'), t('msg_stock_limit', { name: entry.product.name, n: entry.product.stock_qty }));
  }
  renderCart();
}

function syncCartWithStock() {
  for (const [id, entry] of _cart.entries()) {
    const fresh = _products.find((p) => p.id === id);
    if (!fresh || fresh.stock_qty <= 0) {
      _cart.delete(id);
    } else {
      entry.product = fresh;
      if (entry.qty > fresh.stock_qty) entry.qty = fresh.stock_qty;
    }
  }
}

function renderCart() {
  const listEl     = document.getElementById('pos-cart-items');
  const totalEl    = document.getElementById('pos-cart-total');
  const checkoutEl = document.getElementById('btn-pos-checkout');
  if (!listEl || !totalEl) return;

  if (_cart.size === 0) {
    listEl.innerHTML = `<div class="pos-cart-empty">${t('pos_cart_empty')}</div>`;
    totalEl.textContent = '0 DZD';
    if (checkoutEl) checkoutEl.disabled = true;
    return;
  }

  let grandTotal = 0;
  listEl.innerHTML = Array.from(_cart.values()).map(({ product, qty }) => {
    const lineTotal = product.price * qty;
    grandTotal += lineTotal;
    return `
      <div class="pos-cart-item" data-id="${product.id}">
        <div class="pos-cart-info">
          <div class="pos-cart-name">${escHtml(product.name)}</div>
          <div class="pos-cart-sub mono">${Number(lineTotal).toLocaleString('en-US')} DZD</div>
        </div>
        <div class="pos-qty-ctrl">
          <button type="button" class="glass-btn glass-btn-xs btn-qty-dec" data-id="${product.id}">-</button>
          <span class="mono">${qty}</span>
          <button type="button" class="glass-btn glass-btn-xs btn-qty-inc" data-id="${product.id}">+</button>
        </div>
      </div>
    `;
  }).join('');

  totalEl.textContent = `${Number(grandTotal).toLocaleString('en-US')} DZD`;
  if (checkoutEl) checkoutEl.disabled = false;
}

// ─── Events ──────────────────────────────────────────────────────────────────
function bindEvents() {
  // Category tabs
  document.querySelectorAll('.pos-cat-tab').forEach((tab) => {
    tab.addEventListener('click', () => {
      document.querySelectorAll('.pos-cat-tab').forEach((t) => t.classList.remove('active'));
      tab.classList.add('active');
      _activeCategory = tab.dataset.cat;
      renderProducts();
    });
  });

  // Add product modal
  document.getElementById('btn-open-add-product')?.addEventListener('click', () => openProductModal(null));

  // Product grid click delegation
  document.getElementById('pos-products-grid')?.addEventListener('click', async (e) => {
    const editBtn = e.target.closest('.btn-edit-product');
    const delBtn  = e.target.closest('.btn-del-product');
    if (editBtn) {
      e.stopPropagation();
      const prod = _products.find((p) => p.id === Number(editBtn.dataset.id));
      if (prod) openProductModal(prod);
      return;
    }
    if (delBtn) {
      e.stopPropagation();
      const ok = await confirmDialog(t('confirm_delete_prod', { name: delBtn.dataset.name }));
      if (!ok) return;
      try {
        await window.gymAPI.deletePosProduct(Number(delBtn.dataset.id));
        showToast('success', t('toast_deleted'), t('msg_prod_deleted'));
        await loadProducts();
      } catch {
        showToast('error', t('toast_error'), t('toast_error'));
      }
      return;
    }

    const card = e.target.closest('.pos-product-card');
    if (card) addToCart(Number(card.dataset.id));
  });

  // Cart qty buttons
  document.getElementById('pos-cart-items')?.addEventListener('click', (e) => {
    const inc = e.target.closest('.btn-qty-inc');
    const dec = e.target.closest('.btn-qty-dec');
    if (inc) updateCartQty(Number(inc.dataset.id), 1);
    if (dec) updateCartQty(Number(dec.dataset.id), -1);
  });

  // Clear cart
  document.getElementById('btn-pos-clear')?.addEventListener('click', () => {
    _cart.clear();
    renderCart();
  });

  // Checkout
  document.getElementById('btn-pos-checkout')?.addEventListener('click', async (e) => {
    if (_cart.size === 0) return;
    const btn = e.currentTarget;
    btn.disabled = true;
    const items = Array.from(_cart.values()).map(({ product, qty }) => ({
      product_id: product.id,
      qty,
    }));

    try {
      const res = await window.gymAPI.checkoutPosCart(items);
      if (res?.success) {
        _cart.clear();
        showToast('success', t('msg_sale_title'), t('msg_sale_done', { val: Number(res.total).toLocaleString('en-US') }));
        await Promise.all([loadProducts(), loadTodaySales()]);
      } else {
        showToast('error', t('msg_sale_fail'), res?.error || t('msg_sale_fail'));
      }
    } catch {
      showToast('error', t('msg_sale_fail'), t('msg_sale_fail'));
    } finally {
      btn.disabled = _cart.size === 0;
    }
  });
}

// ─── Add / Edit Product Modal ────────────────────────────────────────────────
function openProductModal(product = null) {
  const isEdit = !!product;
  const html = `
    <form id="product-form" class="modal-form" autocomplete="off">
      <div class="form-grid-2">
        <div class="form-group form-col-2">
          <label class="form-label">${t('lbl_prod_name')} <span class="req">*</span></label>
          <input class="glass-field" type="text" name="name" value="${escAttr(product?.name)}" required placeholder="${t('ph_prod_name')}" />
        </div>
        <div class="form-group">
          <label class="form-label">${t('lbl_category')}</label>
          <select class="glass-field" name="category">
            ${Object.entries(getCategories()).map(([k, v]) => `
              <option value="${k}" ${product?.category === k ? 'selected' : ''}>${v}</option>
            `).join('')}
          </select>
        </div>
        <div class="form-group">
          <label class="form-label">${t('lbl_price_dzd')} <span class="req">*</span></label>
          <input class="glass-field" type="number" name="price" min="0" step="10" value="${product?.price ?? ''}" required placeholder="350" />
        </div>
        <div class="form-group form-col-2">
          <label class="form-label">${t('lbl_stock_qty')} <span class="req">*</span></label>
          <input class="glass-field" type="number" name="stock_qty" min="0" step="1" value="${product?.stock_qty ?? 10}" required />
        </div>
      </div>
      <div class="modal-footer">
        <button type="button" class="glass-btn" id="btn-cancel-product">${t('btn_cancel')}</button>
        <button type="submit" class="glass-btn glass-btn-primary">${isEdit ? t('btn_save_changes') : t('btn_add_prod_submit')}</button>
      </div>
    </form>
  `;

  openModal(isEdit ? t('modal_edit_prod') : t('modal_add_prod'), html);
  document.getElementById('btn-cancel-product')?.addEventListener('click', closeModal);

  document.getElementById('product-form')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const data = Object.fromEntries(new FormData(e.target).entries());
    try {
      if (isEdit) {
        const res = await window.gymAPI.updatePosProduct({ ...data, id: product.id });
        if (res?.success === false) { showToast('error', t('toast_error'), t('toast_error')); return; }
        showToast('success', t('toast_updated'), t('msg_prod_updated', { name: data.name }));
      } else {
        const res = await window.gymAPI.addPosProduct(data);
        if (res?.success === false) { showToast('error', t('toast_error'), t('toast_error')); return; }
        showToast('success', t('toast_added'), t('msg_prod_added', { name: data.name }));
      }
      closeModal();
      await loadProducts();
    } catch {
      showToast('error', t('toast_error'), t('toast_error'));
    }
  });
}

function escHtml(v) {
  return String(v ?? '').replace(/[&<>"']/g, (c) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  }[c]));
}

function escAttr(v) {
  return String(v ?? '').replace(/"/g, '&quot;');
}
