// renderer/js/pos.js
// Lightweight Mini POS (Point of Sale) for gym drinks, supplements, and accessories

import { openModal, closeModal, showToast, confirmDialog, unwrapIpc } from './app.js';

const CATEGORIES = {
  drinks:      'مشروبات',
  supplements: 'مكملات',
  accessories: 'إكسسوارات',
};

let _products       = [];
let _cart           = new Map(); // product_id -> { product, qty }
let _activeCategory = 'all';
let _boundEvents    = false;

// ─── Entry point ─────────────────────────────────────────────────────────────
export async function initPos() {
  if (!_boundEvents) {
    bindEvents();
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
    showToast('error', 'خطأ', 'تعذّر تحميل قائمة المنتجات');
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
      : `<div class="pos-empty-sales">لا توجد مبيعات مسجلة اليوم</div>`;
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

  grid.innerHTML = filtered.map((p) => {
    const outOfStock = p.stock_qty <= 0;
    const lowStock   = p.stock_qty > 0 && p.stock_qty <= 5;
    const stockBadge = outOfStock
      ? `<span class="badge badge-expired">نفذ المخزون</span>`
      : lowStock
        ? `<span class="badge badge-warning">متبقي: ${p.stock_qty}</span>`
        : `<span class="badge badge-active">متوفر: ${p.stock_qty}</span>`;

    return `
      <div class="glass-card pos-product-card ${outOfStock ? 'out-of-stock' : ''}" data-id="${p.id}">
        <div class="pos-card-top">
          <span class="plan-chip">${CATEGORIES[p.category] || p.category}</span>
          <div class="pos-card-tools">
            <button type="button" class="glass-btn glass-btn-xs btn-edit-product" data-id="${p.id}" title="تعديل / تزويد المخزون">✎</button>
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
    showToast('error', 'غير متوفر', 'نفذت الكمية من المخزون');
    return;
  }

  const existing = _cart.get(productId);
  const nextQty  = existing ? existing.qty + 1 : 1;
  if (nextQty > prod.stock_qty) {
    showToast('error', 'حد المخزون', `الكمية المتوفرة من ${prod.name} هي ${prod.stock_qty} فقط`);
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
    showToast('error', 'حد المخزون', `المتوفر فقط ${entry.product.stock_qty}`);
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
    listEl.innerHTML = `<div class="pos-cart-empty">اضغط على أي منتج لإضافته إلى السلة</div>`;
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
      const ok = await confirmDialog(`هل تريد حذف المنتج "${delBtn.dataset.name}"؟`);
      if (!ok) return;
      try {
        await window.gymAPI.deletePosProduct(Number(delBtn.dataset.id));
        showToast('success', 'تم الحذف', 'تم حذف المنتج بنجاح');
        await loadProducts();
      } catch {
        showToast('error', 'خطأ', 'تعذّر حذف المنتج');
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
        showToast('success', 'تم البيع ✓', `تم تسجيل عملية بيع بقيمة ${Number(res.total).toLocaleString('en-US')} DZD`);
        await Promise.all([loadProducts(), loadTodaySales()]);
      } else {
        showToast('error', 'فشل البيع', res?.error || 'تعذّر إتمام عملية البيع');
      }
    } catch {
      showToast('error', 'فشل البيع', 'حدث خطأ أثناء إتمام عملية البيع');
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
          <label class="form-label">اسم المنتج <span class="req">*</span></label>
          <input class="glass-field" type="text" name="name" value="${escAttr(product?.name)}" required placeholder="مثال: سكوب واي بروتين" />
        </div>
        <div class="form-group">
          <label class="form-label">التصنيف</label>
          <select class="glass-field" name="category">
            ${Object.entries(CATEGORIES).map(([k, v]) => `
              <option value="${k}" ${product?.category === k ? 'selected' : ''}>${v}</option>
            `).join('')}
          </select>
        </div>
        <div class="form-group">
          <label class="form-label">السعر (DZD) <span class="req">*</span></label>
          <input class="glass-field" type="number" name="price" min="0" step="10" value="${product?.price ?? ''}" required placeholder="350" />
        </div>
        <div class="form-group form-col-2">
          <label class="form-label">الكمية في المخزون <span class="req">*</span></label>
          <input class="glass-field" type="number" name="stock_qty" min="0" step="1" value="${product?.stock_qty ?? 10}" required />
        </div>
      </div>
      <div class="modal-footer">
        <button type="button" class="glass-btn" id="btn-cancel-product">إلغاء</button>
        <button type="submit" class="glass-btn glass-btn-primary">${isEdit ? 'حفظ التغييرات' : 'إضافة المنتج'}</button>
      </div>
    </form>
  `;

  openModal(isEdit ? 'تعديل منتج' : 'إضافة منتج جديد', html);
  document.getElementById('btn-cancel-product')?.addEventListener('click', closeModal);

  document.getElementById('product-form')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const data = Object.fromEntries(new FormData(e.target).entries());
    try {
      if (isEdit) {
        const res = await window.gymAPI.updatePosProduct({ ...data, id: product.id });
        if (res?.success === false) { showToast('error', 'خطأ', 'تعذّر تحديث المنتج'); return; }
        showToast('success', 'تم التحديث', `تم تحديث ${data.name}`);
      } else {
        const res = await window.gymAPI.addPosProduct(data);
        if (res?.success === false) { showToast('error', 'خطأ', 'تعذّر إضافة المنتج'); return; }
        showToast('success', 'تمت الإضافة', `تمت إضافة ${data.name}`);
      }
      closeModal();
      await loadProducts();
    } catch {
      showToast('error', 'خطأ', 'حدث خطأ أثناء حفظ المنتج');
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
