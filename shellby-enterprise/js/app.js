/* ==========================================================================
   SHELLBY ENTERPRISE — Main Storefront, Cart, Auth, Checkout & Admin Controller
   ========================================================================== */

import { api, setAuthToken } from "./api.js";
import { ORDER_STATUSES, PRODUCT_CATEGORIES, SEED_PRODUCTS, SEED_WEB_PACKAGES, DEFAULT_SETTINGS } from "./catalog-data.js";
import { calcCartTotals, calcItemSubtotalCents, dollarsToCents, formatUsd, sanitizeQuantity } from "./money.js";

const CART_STORAGE_KEY = "shellby_enterprise_cart_v2";

const state = {
  products: [...SEED_PRODUCTS],
  webPackages: [...SEED_WEB_PACKAGES],
  settings: structuredClone(DEFAULT_SETTINGS),
  paypalConfig: { enabled: false, clientId: "", mode: "sandbox" },
  user: null,
  cart: [],
  selectedCategory: "All",
  searchQuery: "",
  sortBy: "featured",
  productCardQty: new Map(), // productId -> chosen qty
  activeDetailProductId: null,
  adminData: null,
  activeAdminTab: "orders",
  paypalButtonsRenderedForTotal: null,
};

// ============================================================================
// Helpers & Escaping
// ============================================================================
function esc(str) {
  return String(str ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

function showAlert(el, message, type = "error") {
  if (!el) return;
  el.className = `alert-box ${type}`;
  el.textContent = message;
  el.hidden = false;
}

function hideAlert(el) {
  if (!el) return;
  el.hidden = true;
  el.textContent = "";
}

function openModal(id) {
  const el = document.getElementById(id);
  if (el) el.hidden = false;
}

function closeModal(id) {
  const el = document.getElementById(id);
  if (el) el.hidden = true;
}

function loadCartFromStorage() {
  try {
    const raw = localStorage.getItem(CART_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function saveCartToStorage() {
  try {
    localStorage.setItem(CART_STORAGE_KEY, JSON.stringify(state.cart));
  } catch {
    // ignore quota errors
  }
}

function syncCartWithCatalog() {
  const valid = [];
  for (const item of state.cart) {
    if (item.itemType === "product") {
      const prod = state.products.find((p) => p.id === item.itemId && p.is_active !== false);
      if (!prod || prod.stock_qty <= 0) continue;
      const qty = sanitizeQuantity(item.quantity, prod.stock_qty);
      valid.push({
        ...item,
        name: prod.name,
        unitPriceCents: prod.price_cents,
        imageUrl: prod.image_url,
        maxStock: prod.stock_qty,
        quantity: qty,
      });
    } else if (item.itemType === "web_package") {
      const pkg = state.webPackages.find((w) => w.id === item.itemId && w.is_active !== false);
      if (!pkg) continue;
      valid.push({
        ...item,
        name: pkg.name,
        unitPriceCents: pkg.starting_price_cents,
        quantity: 1,
      });
    }
  }
  state.cart = valid;
  saveCartToStorage();
}

// ============================================================================
// Catalog & Product Card Rendering (with Live Quantity & Subtotal Math)
// ============================================================================
function getStockBadge(stockQty) {
  if (stockQty <= 0) return { cls: "out-stock", text: "Out of Stock" };
  if (stockQty <= 10) return { cls: "low-stock", text: `Low Stock (${stockQty})` };
  return { cls: "in-stock", text: `In Stock (${stockQty})` };
}

function createProductCardElement(product) {
  const stock = Number(product.stock_qty || 0);
  const badge = getStockBadge(stock);
  const currentQty = stock <= 0 ? 0 : sanitizeQuantity(state.productCardQty.get(product.id) || 1, stock);
  if (stock > 0) state.productCardQty.set(product.id, currentQty);
  const subtotalCents = calcItemSubtotalCents(product.price_cents, currentQty);

  const card = document.createElement("article");
  card.className = "product-card";
  card.dataset.productId = product.id;

  card.innerHTML = `
    <div class="product-media" data-action="details">
      <img src="${esc(product.image_url)}" alt="${esc(product.name)}" loading="lazy" />
      <span class="product-cat-badge">${esc(product.category)}</span>
      <span class="stock-badge ${badge.cls}">${esc(badge.text)}</span>
    </div>
    <div class="product-body">
      <span class="product-sku">${esc(product.sku)} · ${esc(product.unit_label)}</span>
      <h3 class="product-title" data-action="details">${esc(product.name)}</h3>
      <p class="product-desc">${esc(product.description)}</p>
      <div class="product-price-block">
        <span class="product-unit-price">${formatUsd(product.price_cents)}</span>
        <span class="product-unit-label">per ${esc(product.unit_label)}</span>
      </div>
      <div class="qty-calc-box">
        <div class="qty-row">
          <span style="font-size:0.8rem; font-weight:600; color:var(--text-secondary);">Quantity</span>
          <div class="qty-stepper">
            <button type="button" data-action="minus" aria-label="Decrease quantity" ${stock <= 0 ? "disabled" : ""}>-</button>
            <input type="number" data-action="qty-input" min="1" max="${stock}" step="1" value="${currentQty}" ${stock <= 0 ? "disabled" : ""} aria-label="Quantity for ${esc(product.name)}" />
            <button type="button" data-action="plus" aria-label="Increase quantity" ${stock <= 0 ? "disabled" : ""}>+</button>
          </div>
        </div>
        <div class="qty-live-subtotal" data-role="live-subtotal">
          ${stock > 0 ? `${formatUsd(product.price_cents)} &times; ${currentQty} = ${formatUsd(subtotalCents)}` : "Currently unavailable"}
        </div>
      </div>
      <div class="product-actions">
        <button type="button" class="btn btn-outline btn-sm" data-action="details">Details</button>
        <button type="button" class="btn btn-primary btn-sm" style="flex:1;" data-action="add" ${stock <= 0 ? "disabled" : ""}>
          ${stock <= 0 ? "Out of Stock" : "Add to Cart"}
        </button>
      </div>
    </div>
  `;

  const qtyInput = card.querySelector('[data-action="qty-input"]');
  const subtotalEl = card.querySelector('[data-role="live-subtotal"]');
  const addBtn = card.querySelector('[data-action="add"]');

  function updateCardQty(nextVal) {
    if (stock <= 0) return;
    const sanitized = sanitizeQuantity(nextVal, stock);
    state.productCardQty.set(product.id, sanitized);
    if (qtyInput) qtyInput.value = String(sanitized);
    if (subtotalEl) {
      const sub = calcItemSubtotalCents(product.price_cents, sanitized);
      subtotalEl.textContent = `${formatUsd(product.price_cents)} × ${sanitized} = ${formatUsd(sub)}`;
    }
  }

  card.querySelector('[data-action="minus"]')?.addEventListener("click", () => {
    const cur = sanitizeQuantity(qtyInput.value, stock);
    updateCardQty(Math.max(1, cur - 1));
  });

  card.querySelector('[data-action="plus"]')?.addEventListener("click", () => {
    const cur = sanitizeQuantity(qtyInput.value, stock);
    if (cur >= stock) {
      subtotalEl.textContent = `Max available stock is ${stock}`;
      return;
    }
    updateCardQty(cur + 1);
  });

  qtyInput?.addEventListener("input", () => {
    const raw = qtyInput.value.trim();
    if (raw === "") return;
    const parsed = Math.floor(Number(raw));
    if (Number.isFinite(parsed) && parsed > stock) {
      updateCardQty(stock);
      subtotalEl.textContent = `Capped at available stock (${stock}) — ${formatUsd(calcItemSubtotalCents(product.price_cents, stock))}`;
    } else if (Number.isFinite(parsed) && parsed >= 1) {
      updateCardQty(parsed);
    }
  });

  qtyInput?.addEventListener("blur", () => {
    updateCardQty(qtyInput.value || 1);
  });

  card.querySelectorAll('[data-action="details"]').forEach((el) => {
    el.addEventListener("click", () => openProductDetailModal(product.id));
  });

  addBtn?.addEventListener("click", () => {
    const chosen = sanitizeQuantity(qtyInput.value, stock);
    const added = addProductToCart(product, chosen);
    if (added) {
      const orig = addBtn.textContent;
      addBtn.textContent = "Added ✓";
      setTimeout(() => {
        addBtn.textContent = orig;
      }, 1200);
    }
  });

  return card;
}

function renderCatalog() {
  const featuredGrid = document.getElementById("featuredProductsGrid");
  const catalogGrid = document.getElementById("catalogProductsGrid");
  if (!featuredGrid || !catalogGrid) return;

  const activeProducts = state.products.filter((p) => p.is_active !== false);

  // Featured Section
  featuredGrid.innerHTML = "";
  const featuredList = activeProducts.filter((p) => p.featured).slice(0, 6);
  for (const prod of featuredList) {
    featuredGrid.appendChild(createProductCardElement(prod));
  }

  // Main Interactive Shop with Search, Category Filter & Sort
  let filtered = activeProducts.filter((p) => {
    const matchesCat = state.selectedCategory === "All" || p.category === state.selectedCategory;
    const q = state.searchQuery.toLowerCase();
    const matchesSearch =
      !q ||
      p.name.toLowerCase().includes(q) ||
      p.description.toLowerCase().includes(q) ||
      p.category.toLowerCase().includes(q) ||
      p.sku.toLowerCase().includes(q);
    return matchesCat && matchesSearch;
  });

  if (state.sortBy === "price-asc") {
    filtered.sort((a, b) => a.price_cents - b.price_cents);
  } else if (state.sortBy === "price-desc") {
    filtered.sort((a, b) => b.price_cents - a.price_cents);
  } else if (state.sortBy === "name-asc") {
    filtered.sort((a, b) => a.name.localeCompare(b.name));
  } else {
    filtered.sort((a, b) => Number(b.featured) - Number(a.featured));
  }

  catalogGrid.innerHTML = "";
  if (filtered.length === 0) {
    catalogGrid.innerHTML = `
      <div class="alert-box info" style="grid-column: 1 / -1;">
        No general supplies matched your search/filter. Try clearing your search query or switching to All Categories.
      </div>
    `;
    return;
  }

  for (const prod of filtered) {
    catalogGrid.appendChild(createProductCardElement(prod));
  }
}

// ============================================================================
// Product Details Popup
// ============================================================================
function openProductDetailModal(productId) {
  const product = state.products.find((p) => p.id === productId);
  if (!product) return;
  state.activeDetailProductId = productId;

  const stock = Number(product.stock_qty || 0);
  const badge = getStockBadge(stock);
  const qty = stock <= 0 ? 0 : sanitizeQuantity(state.productCardQty.get(product.id) || 1, stock);

  document.getElementById("pmCategory").textContent = product.category;
  document.getElementById("productModalTitle").textContent = product.name;
  const img = document.getElementById("pmImage");
  img.src = product.image_url;
  img.alt = product.name;
  document.getElementById("pmSku").textContent = `SKU: ${product.sku} · Unit: ${product.unit_label}`;
  document.getElementById("pmDescription").textContent = product.description;
  document.getElementById("pmPrice").textContent = formatUsd(product.price_cents);
  document.getElementById("pmUnitLabel").textContent = ` / ${product.unit_label}`;

  const stockBadge = document.getElementById("pmStockBadge");
  stockBadge.className = `status-pill ${stock > 10 ? "verified" : stock > 0 ? "pending" : "cancelled"}`;
  stockBadge.textContent = badge.text;

  const qtyInput = document.getElementById("pmQtyInput");
  const minusBtn = document.getElementById("pmQtyMinus");
  const plusBtn = document.getElementById("pmQtyPlus");
  const addBtn = document.getElementById("pmAddToCartBtn");

  qtyInput.max = String(stock);
  qtyInput.value = String(qty);
  qtyInput.disabled = stock <= 0;
  minusBtn.disabled = stock <= 0;
  plusBtn.disabled = stock <= 0;
  addBtn.disabled = stock <= 0;
  addBtn.textContent = stock <= 0 ? "Out of Stock" : "Add to Cart";

  updateDetailSubtotalPreview(product, qty);
  openModal("productModal");
}

function updateDetailSubtotalPreview(product, qty) {
  const el = document.getElementById("pmSubtotalPreview");
  if (!el) return;
  if (product.stock_qty <= 0) {
    el.textContent = "Currently out of stock";
    return;
  }
  const sub = calcItemSubtotalCents(product.price_cents, qty);
  el.textContent = `${formatUsd(product.price_cents)} × ${qty} = ${formatUsd(sub)}`;
}

// ============================================================================
// Website Development Packages
// ============================================================================
function renderWebPackages() {
  const grid = document.getElementById("webPackagesGrid");
  if (!grid) return;

  const activePkgs = state.webPackages
    .filter((p) => p.is_active !== false)
    .sort((a, b) => (a.sort_order || 0) - (b.sort_order || 0));

  grid.innerHTML = "";
  activePkgs.forEach((pkg, idx) => {
    const isPopular = pkg.id === "pkg-business" || idx === 1;
    const featuresHtml = (pkg.features || []).map((f) => `<li>${esc(f)}</li>`).join("");
    const card = document.createElement("article");
    card.className = `package-card ${isPopular ? "is-popular" : ""}`;
    card.innerHTML = `
      <div class="package-badge-row">
        <span class="package-code">${esc(pkg.code)}</span>
        ${isPopular ? '<span class="popular-tag">MOST POPULAR</span>' : ""}
      </div>
      <h3>${esc(pkg.name)}</h3>
      <div class="package-price">From ${formatUsd(pkg.starting_price_cents)} <span>USD</span></div>
      <p style="margin:0; font-size:0.9rem; color:#cbd5e1;">${esc(pkg.summary)}</p>
      <ul class="package-features">${featuresHtml}</ul>
      <div style="font-size:0.8rem; color:var(--gold-400);">Estimated delivery: ${esc(pkg.turnaround)}</div>
      <button type="button" class="btn ${isPopular ? "btn-gold" : "btn-outline-light"} btn-full" data-select-package="${esc(pkg.id)}">
        SELECT PACKAGE
      </button>
    `;

    card.querySelector("[data-select-package]")?.addEventListener("click", () => openPackageConfigModal(pkg.id));
    grid.appendChild(card);
  });
}

function openPackageConfigModal(pkgId) {
  const pkg = state.webPackages.find((p) => p.id === pkgId);
  if (!pkg) return;

  document.getElementById("wpId").value = pkg.id;
  document.getElementById("webPkgModalTitle").textContent = `${pkg.name} (From ${formatUsd(pkg.starting_price_cents)})`;
  document.getElementById("wpPriceBanner").textContent =
    `Starting package fee: ${formatUsd(pkg.starting_price_cents)} USD · Estimated turnaround: ${pkg.turnaround}. Specify your requirements below to add this service to your order.`;
  hideAlert(document.getElementById("wpError"));
  openModal("webPackageModal");
}

// ============================================================================
// Shopping Cart State & Automatic USD Totals
// ============================================================================
function addProductToCart(product, qtyToAdd) {
  const stock = Number(product.stock_qty || 0);
  if (stock <= 0) return false;

  const existing = state.cart.find((i) => i.itemType === "product" && i.itemId === product.id);
  const currentInCart = existing ? existing.quantity : 0;
  const totalDesired = currentInCart + qtyToAdd;

  if (totalDesired > stock) {
    const remaining = Math.max(0, stock - currentInCart);
    alert(`Cannot exceed available stock (${stock}). You already have ${currentInCart} in your cart; you can add up to ${remaining} more.`);
    return false;
  }

  if (existing) {
    existing.quantity = totalDesired;
  } else {
    state.cart.push({
      key: `product:${product.id}`,
      itemType: "product",
      itemId: product.id,
      name: product.name,
      unitPriceCents: product.price_cents,
      imageUrl: product.image_url,
      maxStock: stock,
      quantity: qtyToAdd,
    });
  }
  saveCartToStorage();
  renderCart();
  return true;
}

function addWebPackageToCart(pkg, customRequirements) {
  const key = `web_package:${pkg.id}:${Date.now()}`;
  state.cart.push({
    key,
    itemType: "web_package",
    itemId: pkg.id,
    name: `${pkg.name} (${customRequirements.businessName})`,
    unitPriceCents: pkg.starting_price_cents,
    imageUrl: "assets/web-corporate.jpg",
    quantity: 1,
    customRequirements,
  });
  saveCartToStorage();
  renderCart();
}

function updateCartTotalsSummary() {
  const pricing = state.settings.pricing_config || {};
  const totals = calcCartTotals(state.cart, pricing);

  document.getElementById("headerCartCount").textContent = String(totals.itemCount);
  document.getElementById("headerCartTotal").textContent = formatUsd(totals.grandTotalCents);
  document.getElementById("shopCartCount").textContent = String(totals.itemCount);
  document.getElementById("shopCartTotal").textContent = formatUsd(totals.grandTotalCents);
  document.getElementById("drawerCartItemsCount").textContent = String(totals.itemCount);

  document.getElementById("cartSubtotalDisplay").textContent = formatUsd(totals.subtotalCents);
  document.getElementById("cartDeliveryLabel").textContent =
    totals.deliveryFeeCents > 0 ? "Delivery Fee" : "Delivery Fee (Confirmed on dispatch / Free)";
  document.getElementById("cartDeliveryDisplay").textContent = formatUsd(totals.deliveryFeeCents);
  document.getElementById("cartTaxLabel").textContent = totals.taxLabel;
  document.getElementById("cartTaxDisplay").textContent = formatUsd(totals.taxCents);
  document.getElementById("cartGrandTotalDisplay").textContent = formatUsd(totals.grandTotalCents);

  const checkoutBtn = document.getElementById("proceedToCheckoutBtn");
  const clearBtn = document.getElementById("clearCartBtn");
  checkoutBtn.disabled = state.cart.length === 0;
  clearBtn.disabled = state.cart.length === 0;
}

function renderCart() {
  updateCartTotalsSummary();

  const container = document.getElementById("cartBodyContainer");
  if (state.cart.length === 0) {
    container.innerHTML = `
      <div style="text-align:center; padding:42px 12px; color:var(--text-muted);">
        <p style="font-size:1.05rem; font-weight:600; color:var(--navy-900); margin-bottom:6px;">Your shopping cart is empty.</p>
        <p style="font-size:0.88rem; margin:0;">Select quantities from our General Supplies catalogue or configure a Website Package to begin.</p>
      </div>
    `;
    return;
  }

  const table = document.createElement("table");
  table.className = "cart-table";
  table.innerHTML = `
    <thead>
      <tr>
        <th>Product / Service</th>
        <th>Unit Price</th>
        <th>Quantity</th>
        <th>Subtotal</th>
        <th></th>
      </tr>
    </thead>
    <tbody></tbody>
  `;
  const tbody = table.querySelector("tbody");

  for (const item of state.cart) {
    const lineSubtotal = calcItemSubtotalCents(item.unitPriceCents, item.quantity);
    const tr = document.createElement("tr");
    const isProduct = item.itemType === "product";
    const prod = isProduct ? state.products.find((p) => p.id === item.itemId) : null;
    const maxStock = prod ? prod.stock_qty : 1;

    tr.innerHTML = `
      <td>
        <div class="cart-item-meta">
          <img src="${esc(item.imageUrl)}" alt="${esc(item.name)}" />
          <div>
            <strong style="display:block; line-height:1.25;">${esc(item.name)}</strong>
            ${item.customRequirements ? `<small style="color:var(--text-muted);">Domain: ${esc(item.customRequirements.domain || "TBD")} · Pages: ${esc(item.customRequirements.pages || "Standard")}</small>` : ""}
          </div>
        </div>
      </td>
      <td><strong>${formatUsd(item.unitPriceCents)}</strong></td>
      <td>
        ${
          isProduct
            ? `<div class="qty-stepper">
                <button type="button" data-cart-minus="${esc(item.key)}" aria-label="Decrease quantity">-</button>
                <input type="number" data-cart-input="${esc(item.key)}" min="1" max="${maxStock}" step="1" value="${item.quantity}" aria-label="Cart quantity" />
                <button type="button" data-cart-plus="${esc(item.key)}" aria-label="Increase quantity">+</button>
              </div>`
            : `<span>1</span>`
        }
      </td>
      <td><strong style="color:var(--royal-600);" data-cart-subtotal>${formatUsd(lineSubtotal)}</strong></td>
      <td>
        <button type="button" class="btn btn-danger-outline btn-sm" data-cart-remove="${esc(item.key)}" aria-label="Remove ${esc(item.name)}">&times;</button>
      </td>
    `;

    if (isProduct) {
      const minus = tr.querySelector(`[data-cart-minus="${CSS.escape(item.key)}"]`);
      const plus = tr.querySelector(`[data-cart-plus="${CSS.escape(item.key)}"]`);
      const input = tr.querySelector(`[data-cart-input="${CSS.escape(item.key)}"]`);

      minus?.addEventListener("click", () => {
        if (item.quantity > 1) {
          item.quantity -= 1;
          saveCartToStorage();
          renderCart();
        }
      });
      plus?.addEventListener("click", () => {
        if (item.quantity < maxStock) {
          item.quantity += 1;
          saveCartToStorage();
          renderCart();
        } else {
          alert(`Maximum available stock for ${item.name} is ${maxStock}.`);
        }
      });
      const rowSubEl = tr.querySelector("[data-cart-subtotal]");
      input?.addEventListener("input", () => {
        const raw = input.value.trim();
        if (raw === "") return;
        const parsed = Math.floor(Number(raw));
        if (!Number.isFinite(parsed) || parsed < 1) return;
        const clamped = sanitizeQuantity(parsed, maxStock);
        if (parsed > maxStock) input.value = String(clamped);
        item.quantity = clamped;
        saveCartToStorage();
        if (rowSubEl) rowSubEl.textContent = formatUsd(calcItemSubtotalCents(item.unitPriceCents, clamped));
        updateCartTotalsSummary();
      });
      input?.addEventListener("change", () => {
        const nextQty = sanitizeQuantity(input.value, maxStock);
        item.quantity = nextQty;
        saveCartToStorage();
        renderCart();
      });
    }

    tr.querySelector(`[data-cart-remove="${CSS.escape(item.key)}"]`)?.addEventListener("click", () => {
      state.cart = state.cart.filter((x) => x.key !== item.key);
      saveCartToStorage();
      renderCart();
    });

    tbody.appendChild(tr);
  }

  container.innerHTML = "";
  container.appendChild(table);
}

function openCartDrawer() {
  document.getElementById("cartBackdrop").hidden = false;
  document.getElementById("cartDrawer").hidden = false;
}

function closeCartDrawer() {
  document.getElementById("cartBackdrop").hidden = true;
  document.getElementById("cartDrawer").hidden = true;
}

// ============================================================================
// Customer Accounts & Order History
// ============================================================================
function renderAuthState() {
  const accountLabel = document.getElementById("accountBtnLabel");
  const openAdminBtn = document.getElementById("openAdminBtn");
  const loggedOut = document.getElementById("authLoggedOutSection");
  const loggedIn = document.getElementById("authLoggedInSection");
  const acctOpenAdminBtn = document.getElementById("acctOpenAdminBtn");

  if (!state.user) {
    accountLabel.textContent = "Sign In";
    openAdminBtn.hidden = true;
    loggedOut.hidden = false;
    loggedIn.hidden = true;
    return;
  }

  const firstName = state.user.full_name.split(" ")[0] || "Account";
  accountLabel.textContent = firstName;
  const isAdmin = state.user.role === "admin";
  openAdminBtn.hidden = !isAdmin;
  acctOpenAdminBtn.hidden = !isAdmin;

  loggedOut.hidden = true;
  loggedIn.hidden = false;
  document.getElementById("acctUserName").textContent = state.user.full_name;
  document.getElementById("acctUserMeta").textContent = `${state.user.email} · ${state.user.phone || "No phone saved"} ${isAdmin ? "· Administrator" : ""}`;

  // Populate profile form
  document.getElementById("profName").value = state.user.full_name || "";
  document.getElementById("profPhone").value = state.user.phone || "";
  document.getElementById("profCompany").value = state.user.company || "";
  document.getElementById("profDeliveryLocation").value = state.user.delivery_location || "";
  document.getElementById("profDeliveryAddress").value = state.user.delivery_address || "";
}

async function loadAndRenderCustomerOrders() {
  const container = document.getElementById("customerOrdersContainer");
  if (!state.user || !container) return;
  container.innerHTML = "<p>Loading your order history...</p>";

  try {
    const res = await api.getMyOrders();
    const orders = res.orders || [];
    if (orders.length === 0) {
      container.innerHTML = `<div class="alert-box info">You have not placed any orders yet.</div>`;
      return;
    }

    container.innerHTML = orders
      .map((o) => {
        const statusCls =
          o.order_status === "Completed"
            ? "completed"
            : o.order_status === "Cancelled"
            ? "cancelled"
            : o.order_status === "Processing"
            ? "verified"
            : "pending";
        const itemsHtml = (o.items || [])
          .map(
            (it) =>
              `<li>${esc(it.item_name)} — ${formatUsd(it.unit_price_cents)} &times; ${it.quantity} = <strong>${formatUsd(it.subtotal_cents)}</strong></li>`
          )
          .join("");
        return `
          <div style="border:1px solid var(--border-subtle); border-radius:var(--radius-md); padding:14px; margin-bottom:12px; background:#fff;">
            <div style="display:flex; justify-content:space-between; flex-wrap:wrap; gap:8px; margin-bottom:8px;">
              <div>
                <strong>Order #${esc(o.order_number)}</strong>
                <span style="font-size:0.8rem; color:var(--text-muted); margin-left:8px;">${new Date(o.created_at).toLocaleString()}</span>
              </div>
              <div style="display:flex; gap:6px; flex-wrap:wrap;">
                <span class="status-pill ${statusCls}">${esc(o.order_status)}</span>
                <span class="status-pill">${esc(o.payment_method)}: ${esc(o.payment_status)}</span>
              </div>
            </div>
            <ul style="margin:0 0 8px; padding-left:18px; font-size:0.86rem; color:var(--text-secondary);">${itemsHtml}</ul>
            <div style="display:flex; justify-content:space-between; flex-wrap:wrap; gap:10px; font-size:0.86rem; border-top:1px dashed var(--border-subtle); padding-top:8px;">
              <span>Delivery: ${esc(o.delivery_location || "N/A")} — ${esc(o.delivery_address || "N/A")}</span>
              <strong>Total: ${formatUsd(o.total_cents)} USD</strong>
            </div>
          </div>
        `;
      })
      .join("");
  } catch (err) {
    container.innerHTML = `<div class="alert-box error">${esc(err.message)}</div>`;
  }
}

// ============================================================================
// Checkout & Payment Handling (PayPal SDK, KCB Bank, USDT Crypto)
// ============================================================================
function openCheckoutModal() {
  if (state.cart.length === 0) return;
  closeCartDrawer();

  document.getElementById("checkoutFormWrapper").hidden = false;
  document.getElementById("checkoutConfirmationView").hidden = true;
  hideAlert(document.getElementById("checkoutError"));

  // Pre-fill user profile if signed in
  if (state.user) {
    document.getElementById("chkCustomerName").value = state.user.full_name || "";
    document.getElementById("chkCustomerEmail").value = state.user.email || "";
    document.getElementById("chkCustomerPhone").value = state.user.phone || "";
    document.getElementById("chkDeliveryLocation").value = state.user.delivery_location || "";
    document.getElementById("chkDeliveryAddress").value = state.user.delivery_address || "";
  }

  // Render checkout order summary
  const tbody = document.getElementById("chkOrderItemsBody");
  tbody.innerHTML = state.cart
    .map(
      (item) => `
      <tr>
        <td>${esc(item.name)}</td>
        <td>${formatUsd(item.unitPriceCents)}</td>
        <td>${item.quantity}</td>
        <td><strong>${formatUsd(calcItemSubtotalCents(item.unitPriceCents, item.quantity))}</strong></td>
      </tr>
    `
    )
    .join("");

  const totals = calcCartTotals(state.cart, state.settings.pricing_config);
  document.getElementById("chkSubtotal").textContent = formatUsd(totals.subtotalCents);
  document.getElementById("chkDelivery").textContent = formatUsd(totals.deliveryFeeCents);
  document.getElementById("chkTax").textContent = formatUsd(totals.taxCents);
  document.getElementById("chkTotal").textContent = formatUsd(totals.grandTotalCents);

  updatePaymentOptionUI();
  openModal("checkoutModal");
}

function getSelectedPaymentMethod() {
  const checked = document.querySelector('input[name="chkPaymentMethod"]:checked');
  return checked ? checked.value : "PayPal";
}

function updatePaymentOptionUI() {
  const method = getSelectedPaymentMethod();
  document.querySelectorAll(".pay-option-card").forEach((card) => {
    const input = card.querySelector("input");
    card.classList.toggle("is-selected", input?.value === method);
  });

  document.getElementById("payPanelPayPal").hidden = method !== "PayPal";
  document.getElementById("payPanelBank").hidden = method !== "Bank Transfer";
  document.getElementById("payPanelCrypto").hidden = method !== "Crypto";

  const submitBtn = document.getElementById("placeOrderSubmitBtn");
  const payCfg = state.settings.payment_config || {};

  if (method === "PayPal") {
    submitBtn.hidden = true;
    setupPayPalCheckout();
  } else if (method === "Bank Transfer") {
    submitBtn.hidden = false;
    submitBtn.disabled = false;
    submitBtn.textContent = "Submit Bank Transfer Order for Verification";
  } else if (method === "Crypto") {
    const notice = document.getElementById("chkCryptoNotice");
    const activeBox = document.getElementById("chkCryptoActiveBox");
    if (payCfg.crypto_enabled && payCfg.crypto_network) {
      notice.hidden = true;
      activeBox.hidden = false;
      document.getElementById("chkCryptoNetworkBadge").textContent = payCfg.crypto_network;
      document.getElementById("chkCryptoWalletText").textContent = payCfg.crypto_wallet;
      submitBtn.hidden = false;
      submitBtn.disabled = false;
      submitBtn.textContent = "Submit USDT Transaction for Verification";
    } else {
      notice.hidden = false;
      notice.textContent =
        "Administrator confirmation required: The supported blockchain network for USDT cryptocurrency payments has not been configured and confirmed by an administrator yet. Please select PayPal or KCB Bank Transfer.";
      activeBox.hidden = true;
      submitBtn.hidden = false;
      submitBtn.disabled = true;
      submitBtn.textContent = "Crypto Network Awaiting Admin Confirmation";
    }
  }
}

function validateCheckoutCustomerFields() {
  const name = document.getElementById("chkCustomerName").value.trim();
  const email = document.getElementById("chkCustomerEmail").value.trim();
  const phone = document.getElementById("chkCustomerPhone").value.trim();
  const location = document.getElementById("chkDeliveryLocation").value.trim();
  const address = document.getElementById("chkDeliveryAddress").value.trim();

  if (!name || !email || !email.includes("@") || !phone || !location || !address) {
    throw new Error("Please complete Customer Name, valid Email, Phone Number, Delivery Location, and Delivery Address.");
  }

  return {
    customer_name: name,
    customer_email: email,
    customer_phone: phone,
    delivery_location: location,
    delivery_address: address,
    order_instructions: document.getElementById("chkInstructions").value.trim(),
  };
}

function buildOrderPayloadItems() {
  return state.cart.map((item) => ({
    item_type: item.itemType,
    item_id: item.itemId,
    quantity: item.quantity,
    custom_requirements: item.customRequirements || null,
  }));
}

async function setupPayPalCheckout() {
  const statusBox = document.getElementById("paypalSdkStatusBox");
  const container = document.getElementById("paypalButtonContainer");

  if (!state.paypalConfig?.enabled || !state.paypalConfig?.clientId) {
    statusBox.className = "alert-box warning";
    statusBox.textContent =
      `PayPal Checkout (${state.paypalConfig?.mode || "sandbox"} mode) is awaiting server-side PayPal configuration. Please select KCB Bank Transfer or contact shellbyenterprise@gmail.com.`;
    container.innerHTML = "";
    return;
  }

  statusBox.className = "alert-box info";
  statusBox.textContent = `PayPal ${state.paypalConfig.mode.toUpperCase()} SDK ready. Complete customer/delivery fields on the left, then click PayPal below.`;

  if (!window.paypal) {
    const script = document.createElement("script");
    script.src = `https://www.paypal.com/sdk/js?client-id=${encodeURIComponent(state.paypalConfig.clientId)}&currency=USD&intent=capture`;
    script.onload = () => renderPayPalButtons();
    script.onerror = () => {
      statusBox.className = "alert-box error";
      statusBox.textContent = "Failed to load official PayPal SDK script. Please check network or client ID.";
    };
    document.head.appendChild(script);
  } else {
    renderPayPalButtons();
  }
}

function renderPayPalButtons() {
  const container = document.getElementById("paypalButtonContainer");
  if (!window.paypal || !container) return;
  container.innerHTML = "";

  window.paypal
    .Buttons({
      createOrder: async () => {
        hideAlert(document.getElementById("checkoutError"));
        const customer = validateCheckoutCustomerFields();
        const res = await api.createPayPalOrder({
          ...customer,
          items: buildOrderPayloadItems(),
        });
        return res.paypalOrderId;
      },
      onApprove: async (data) => {
        try {
          const customer = validateCheckoutCustomerFields();
          const res = await api.capturePayPalOrder({
            paypalOrderId: data.orderID,
            ...customer,
            items: buildOrderPayloadItems(),
          });
          await handleOrderSuccess(res.order);
        } catch (err) {
          showAlert(document.getElementById("checkoutError"), err.message, "error");
        }
      },
      onError: (err) => {
        showAlert(
          document.getElementById("checkoutError"),
          err?.message || "PayPal transaction could not be verified.",
          "error"
        );
      },
    })
    .render("#paypalButtonContainer");
}

async function handleOrderSuccess(order) {
  state.cart = [];
  saveCartToStorage();
  renderCart();

  // Refresh catalog stock from server
  await refreshBootstrap();

  document.getElementById("checkoutFormWrapper").hidden = true;
  document.getElementById("checkoutConfirmationView").hidden = false;
  document.getElementById("chkSuccessBanner").textContent =
    `Order #${order.order_number} recorded! Status: ${order.order_status} · Payment: ${order.payment_status}`;

  const itemsHtml = (order.items || [])
    .map(
      (i) =>
        `<tr><td>${esc(i.item_name)}</td><td>${formatUsd(i.unit_price_cents)}</td><td>${i.quantity}</td><td><strong>${formatUsd(i.subtotal_cents)}</strong></td></tr>`
    )
    .join("");

  document.getElementById("chkOrderReceiptDetails").innerHTML = `
    <div style="background:var(--bg-page); padding:16px; border-radius:var(--radius-md); border:1px solid var(--border-subtle);">
      <p style="margin:0 0 8px;"><strong>Customer:</strong> ${esc(order.customer_name)} (${esc(order.customer_email)})</p>
      <p style="margin:0 0 8px;"><strong>Delivery:</strong> ${esc(order.delivery_location)} — ${esc(order.delivery_address)}</p>
      <p style="margin:0 0 12px;"><strong>Payment Method:</strong> ${esc(order.payment_method)} · <strong>Reference:</strong> ${esc(order.payment_reference || "N/A")}</p>
      <div class="data-table-wrap">
        <table class="cart-table">
          <thead><tr><th>Item</th><th>Unit Price</th><th>Qty</th><th>Subtotal</th></tr></thead>
          <tbody>${itemsHtml}</tbody>
        </table>
      </div>
      <div class="totals-summary" style="margin-top:12px;">
        <div class="totals-line"><span>Subtotal</span><strong>${formatUsd(order.subtotal_cents)}</strong></div>
        <div class="totals-line"><span>Delivery Fee</span><strong>${formatUsd(order.delivery_fee_cents)}</strong></div>
        <div class="totals-line"><span>Tax</span><strong>${formatUsd(order.tax_cents)}</strong></div>
        <div class="totals-line grand"><span>Grand Total</span><strong>${formatUsd(order.total_cents)}</strong></div>
      </div>
    </div>
  `;
}

// ============================================================================
// Administrator Dashboard (Authorized Admin Only)
// ============================================================================
async function openAdminDashboard() {
  if (!state.user || state.user.role !== "admin") return;
  openModal("adminModal");
  const content = document.getElementById("adminTabContent");
  content.innerHTML = "<p>Loading administrator workspace...</p>";

  try {
    state.adminData = await api.adminOverview();
    renderAdminKpis();
    renderAdminTab();
  } catch (err) {
    content.innerHTML = `<div class="alert-box error">${esc(err.message)}</div>`;
  }
}

function renderAdminKpis() {
  const kpiGrid = document.getElementById("adminKpiGrid");
  if (!kpiGrid || !state.adminData) return;
  const { orders, products } = state.adminData;

  const verifiedRevCents = orders
    .filter((o) => o.payment_status === "Verified (PayPal)" || o.payment_status === "Verified (Admin)")
    .reduce((sum, o) => sum + Number(o.total_cents || 0), 0);

  const pendingVerifyCount = orders.filter(
    (o) => o.order_status === "Payment verification" || o.payment_status === "Pending Verification"
  ).length;

  kpiGrid.innerHTML = `
    <div class="kpi-card"><span>Total Orders</span><strong>${orders.length}</strong></div>
    <div class="kpi-card"><span>Verified Sales (USD)</span><strong>${formatUsd(verifiedRevCents)}</strong></div>
    <div class="kpi-card"><span>Pending Verification</span><strong>${pendingVerifyCount}</strong></div>
    <div class="kpi-card"><span>Active Products</span><strong>${products.length}</strong></div>
  `;
}

function renderAdminTab() {
  const content = document.getElementById("adminTabContent");
  if (!content || !state.adminData) return;

  const tab = state.activeAdminTab;
  if (tab === "orders") renderAdminOrdersTab(content);
  else if (tab === "products") renderAdminProductsTab(content);
  else if (tab === "packages") renderAdminPackagesTab(content);
  else if (tab === "customers") renderAdminCustomersTab(content);
  else if (tab === "inquiries") renderAdminInquiriesTab(content);
  else if (tab === "settings") renderAdminSettingsTab(content);
}

function renderAdminOrdersTab(container) {
  const orders = state.adminData.orders || [];
  if (orders.length === 0) {
    container.innerHTML = `<div class="alert-box info">No customer orders recorded yet.</div>`;
    return;
  }

  container.innerHTML = `
    <div class="data-table-wrap">
      <table class="data-table">
        <thead>
          <tr>
            <th>Order #</th>
            <th>Customer</th>
            <th>Items &amp; Total (USD)</th>
            <th>Payment &amp; Reference</th>
            <th>Order Status</th>
            <th>Actions</th>
          </tr>
        </thead>
        <tbody>
          ${orders
            .map(
              (o) => `
            <tr>
              <td><strong>#${esc(o.order_number)}</strong><br><small>${new Date(o.created_at).toLocaleDateString()}</small></td>
              <td>
                <strong>${esc(o.customer_name)}</strong><br>
                <small>${esc(o.customer_email)} · ${esc(o.customer_phone)}</small><br>
                <small>${esc(o.delivery_location)}: ${esc(o.delivery_address)}</small>
              </td>
              <td>
                <strong>${formatUsd(o.total_cents)}</strong>
                <ul style="margin:4px 0 0; padding-left:16px; font-size:0.78rem;">
                  ${(o.items || []).map((i) => `<li>${esc(i.item_name)} × ${i.quantity} (${formatUsd(i.subtotal_cents)})</li>`).join("")}
                </ul>
              </td>
              <td>
                <strong>${esc(o.payment_method)}</strong><br>
                <span class="status-pill">${esc(o.payment_status)}</span><br>
                <small>Ref: ${esc(o.payment_reference || "None")}</small>
                ${o.crypto_network ? `<br><small>Net: ${esc(o.crypto_network)}</small>` : ""}
                ${o.payment_proof_url ? `<br><a href="${esc(o.payment_proof_url)}" target="_blank" rel="noopener">View Proof</a>` : ""}
              </td>
              <td>
                <select class="sort-select" data-admin-order-status="${esc(o.id)}">
                  ${ORDER_STATUSES.map((st) => `<option value="${esc(st)}" ${o.order_status === st ? "selected" : ""}>${esc(st)}</option>`).join("")}
                </select>
              </td>
              <td style="display:flex; flex-direction:column; gap:6px;">
                ${
                  o.payment_status !== "Verified (Admin)" && o.payment_status !== "Verified (PayPal)"
                    ? `<button type="button" class="btn btn-gold btn-sm" data-verify-order="${esc(o.id)}">Verify Payment</button>`
                    : `<span class="status-pill verified">Verified</span>`
                }
              </td>
            </tr>
          `
            )
            .join("")}
        </tbody>
      </table>
    </div>
  `;

  container.querySelectorAll("[data-admin-order-status]").forEach((sel) => {
    sel.addEventListener("change", async () => {
      await api.adminUpdateOrder(sel.dataset.adminOrderStatus, { order_status: sel.value });
      state.adminData = await api.adminOverview();
      renderAdminKpis();
      renderAdminTab();
    });
  });

  container.querySelectorAll("[data-verify-order]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      await api.adminUpdateOrder(btn.dataset.verifyOrder, {
        payment_status: "Verified (Admin)",
        order_status: "Processing",
      });
      state.adminData = await api.adminOverview();
      renderAdminKpis();
      renderAdminTab();
    });
  });
}

function renderAdminProductsTab(container) {
  const products = state.adminData.products || [];
  container.innerHTML = `
    <div style="display:flex; justify-content:space-between; align-items:center; margin-bottom:14px; flex-wrap:wrap; gap:10px;">
      <h4 style="margin:0;">Manage General Supplies Products (USD)</h4>
      <button type="button" class="btn btn-primary btn-sm" id="adminNewProductBtn">+ Add New Product</button>
    </div>

    <form id="adminProductForm" hidden style="background:var(--bg-page); border:1px solid var(--border-subtle); padding:16px; border-radius:var(--radius-md); margin-bottom:16px;">
      <h4 id="adminProdFormTitle" style="margin-top:0;">Add / Edit Product</h4>
      <input type="hidden" id="apId" />
      <div class="form-row">
        <div class="field"><label>Product Name *</label><input type="text" id="apName" required /></div>
        <div class="field"><label>SKU *</label><input type="text" id="apSku" required /></div>
      </div>
      <div class="form-row">
        <div class="field">
          <label>Category *</label>
          <select id="apCategory">${PRODUCT_CATEGORIES.map((c) => `<option value="${esc(c)}">${esc(c)}</option>`).join("")}</select>
        </div>
        <div class="field"><label>Unit Label *</label><input type="text" id="apUnitLabel" placeholder="e.g. Ream, Box, Unit" required /></div>
      </div>
      <div class="form-row">
        <div class="field"><label>Unit Price (USD $) *</label><input type="number" id="apPriceDollars" step="0.01" min="0" required /></div>
        <div class="field"><label>Stock Quantity *</label><input type="number" id="apStock" min="0" step="1" required /></div>
      </div>
      <div class="form-row">
        <div class="field"><label>Image URL *</label><input type="text" id="apImageUrl" placeholder="assets/prod-a4-paper.jpg" required /></div>
        <div class="field"><label>Or Upload New Product Photo</label><input type="file" id="apImageFile" accept="image/*" /></div>
      </div>
      <div class="field"><label>Description *</label><textarea id="apDescription" rows="2" required></textarea></div>
      <label style="display:inline-flex; align-items:center; gap:8px; margin-bottom:12px; font-weight:600;">
        <input type="checkbox" id="apFeatured" /> Feature on Homepage
      </label>
      <div style="display:flex; gap:10px;">
        <button type="submit" class="btn btn-primary btn-sm">Save Product</button>
        <button type="button" class="btn btn-outline btn-sm" id="apCancelBtn">Cancel</button>
      </div>
    </form>

    <div class="data-table-wrap">
      <table class="data-table">
        <thead>
          <tr><th>Photo</th><th>Product</th><th>Category</th><th>Price (USD)</th><th>Stock</th><th>Actions</th></tr>
        </thead>
        <tbody>
          ${products
            .map(
              (p) => `
            <tr>
              <td><img src="${esc(p.image_url)}" alt="" style="width:48px; height:48px; object-fit:cover; border-radius:6px;" /></td>
              <td><strong>${esc(p.name)}</strong><br><small>${esc(p.sku)} · ${esc(p.unit_label)}</small></td>
              <td>${esc(p.category)}</td>
              <td><strong>${formatUsd(p.price_cents)}</strong></td>
              <td>${p.stock_qty}</td>
              <td style="white-space:nowrap;">
                <button type="button" class="btn btn-outline btn-sm" data-edit-prod="${esc(p.id)}">Edit</button>
                <button type="button" class="btn btn-danger-outline btn-sm" data-del-prod="${esc(p.id)}">Delete</button>
              </td>
            </tr>
          `
            )
            .join("")}
        </tbody>
      </table>
    </div>
  `;

  const form = document.getElementById("adminProductForm");
  document.getElementById("adminNewProductBtn").addEventListener("click", () => {
    form.hidden = false;
    form.reset();
    document.getElementById("apId").value = "";
    document.getElementById("adminProdFormTitle").textContent = "Add New Product";
  });
  document.getElementById("apCancelBtn").addEventListener("click", () => {
    form.hidden = true;
  });

  document.getElementById("apImageFile").addEventListener("change", async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const uploaded = await api.uploadFile(file, "products");
    document.getElementById("apImageUrl").value = uploaded.url;
  });

  container.querySelectorAll("[data-edit-prod]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const p = products.find((x) => x.id === btn.dataset.editProd);
      if (!p) return;
      form.hidden = false;
      document.getElementById("adminProdFormTitle").textContent = `Edit ${p.name}`;
      document.getElementById("apId").value = p.id;
      document.getElementById("apName").value = p.name;
      document.getElementById("apSku").value = p.sku;
      document.getElementById("apCategory").value = p.category;
      document.getElementById("apUnitLabel").value = p.unit_label;
      document.getElementById("apPriceDollars").value = (p.price_cents / 100).toFixed(2);
      document.getElementById("apStock").value = p.stock_qty;
      document.getElementById("apImageUrl").value = p.image_url;
      document.getElementById("apDescription").value = p.description;
      document.getElementById("apFeatured").checked = Boolean(p.featured);
      form.scrollIntoView({ behavior: "smooth" });
    });
  });

  container.querySelectorAll("[data-del-prod]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      if (!confirm("Delete this product from the catalogue?")) return;
      await api.adminDeleteProduct(btn.dataset.delProd);
      state.adminData = await api.adminOverview();
      await refreshBootstrap();
      renderAdminKpis();
      renderAdminTab();
    });
  });

  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    const payload = {
      id: document.getElementById("apId").value.trim() || undefined,
      name: document.getElementById("apName").value.trim(),
      sku: document.getElementById("apSku").value.trim(),
      category: document.getElementById("apCategory").value,
      unit_label: document.getElementById("apUnitLabel").value.trim(),
      price_cents: dollarsToCents(document.getElementById("apPriceDollars").value),
      stock_qty: Math.max(0, Math.floor(Number(document.getElementById("apStock").value) || 0)),
      image_url: document.getElementById("apImageUrl").value.trim(),
      description: document.getElementById("apDescription").value.trim(),
      featured: document.getElementById("apFeatured").checked,
      is_active: true,
    };
    await api.adminSaveProduct(payload);
    form.hidden = true;
    state.adminData = await api.adminOverview();
    await refreshBootstrap();
    renderAdminKpis();
    renderAdminTab();
  });
}

function renderAdminPackagesTab(container) {
  const pkgs = state.adminData.webPackages || [];
  container.innerHTML = pkgs
    .map(
      (pkg) => `
    <form class="admin-pkg-form" data-pkg-id="${esc(pkg.id)}" style="background:var(--bg-page); border:1px solid var(--border-subtle); padding:16px; border-radius:var(--radius-md); margin-bottom:14px;">
      <div class="form-row">
        <div class="field"><label>Package Name</label><input type="text" name="name" value="${esc(pkg.name)}" required /></div>
        <div class="field"><label>Starting Price (USD $)</label><input type="number" name="priceDollars" step="0.01" min="0" value="${(pkg.starting_price_cents / 100).toFixed(2)}" required /></div>
      </div>
      <div class="form-row">
        <div class="field"><label>Turnaround</label><input type="text" name="turnaround" value="${esc(pkg.turnaround)}" required /></div>
        <div class="field"><label>Features (comma separated)</label><input type="text" name="features" value="${esc((pkg.features || []).join(", "))}" required /></div>
      </div>
      <div class="field"><label>Summary</label><input type="text" name="summary" value="${esc(pkg.summary)}" required /></div>
      <button type="submit" class="btn btn-primary btn-sm">Update Package</button>
    </form>
  `
    )
    .join("");

  container.querySelectorAll(".admin-pkg-form").forEach((form) => {
    form.addEventListener("submit", async (e) => {
      e.preventDefault();
      const fd = new FormData(form);
      await api.adminSavePackage({
        id: form.dataset.pkgId,
        name: String(fd.get("name")).trim(),
        starting_price_cents: dollarsToCents(fd.get("priceDollars")),
        turnaround: String(fd.get("turnaround")).trim(),
        summary: String(fd.get("summary")).trim(),
        features: String(fd.get("features"))
          .split(",")
          .map((s) => s.trim())
          .filter(Boolean),
      });
      state.adminData = await api.adminOverview();
      await refreshBootstrap();
      alert("Website package updated.");
    });
  });
}

function renderAdminCustomersTab(container) {
  const customers = state.adminData.customers || [];
  container.innerHTML = `
    <div class="data-table-wrap">
      <table class="data-table">
        <thead><tr><th>Name</th><th>Email</th><th>Phone</th><th>Company</th><th>Saved Delivery</th><th>Role</th></tr></thead>
        <tbody>
          ${customers
            .map(
              (c) => `
            <tr>
              <td><strong>${esc(c.full_name)}</strong></td>
              <td>${esc(c.email)}</td>
              <td>${esc(c.phone || "—")}</td>
              <td>${esc(c.company || "—")}</td>
              <td>${esc(c.delivery_location || "—")} ${c.delivery_address ? `(${esc(c.delivery_address)})` : ""}</td>
              <td><span class="status-pill">${esc(c.role)}</span></td>
            </tr>
          `
            )
            .join("")}
        </tbody>
      </table>
    </div>
  `;
}

function renderAdminInquiriesTab(container) {
  const inquiries = state.adminData.inquiries || [];
  if (inquiries.length === 0) {
    container.innerHTML = `<div class="alert-box info">No customer inquiries or custom website quotation requests yet.</div>`;
    return;
  }
  container.innerHTML = `
    <div class="data-table-wrap">
      <table class="data-table">
        <thead><tr><th>Type</th><th>Contact</th><th>Subject / Details</th><th>Status</th></tr></thead>
        <tbody>
          ${inquiries
            .map(
              (inq) => `
            <tr>
              <td><span class="status-pill">${esc(inq.inquiry_type)}</span></td>
              <td><strong>${esc(inq.full_name)}</strong><br><small>${esc(inq.email)} ${inq.phone ? `· ${esc(inq.phone)}` : ""}</small></td>
              <td><strong>${esc(inq.subject || "Quotation Request")}</strong><br><small>${esc(inq.message)}</small></td>
              <td>
                <select class="sort-select" data-inq-status="${esc(inq.id)}">
                  ${["New", "Reviewed", "Quoted"].map((s) => `<option value="${s}" ${inq.status === s ? "selected" : ""}>${s}</option>`).join("")}
                </select>
              </td>
            </tr>
          `
            )
            .join("")}
        </tbody>
      </table>
    </div>
  `;
  container.querySelectorAll("[data-inq-status]").forEach((sel) => {
    sel.addEventListener("change", async () => {
      await api.adminUpdateInquiry(sel.dataset.inqStatus, { status: sel.value });
      state.adminData = await api.adminOverview();
    });
  });
}

function renderAdminSettingsTab(container) {
  const pricing = state.settings.pricing_config || {};
  const contact = state.settings.contact_config || {};
  const pay = state.settings.payment_config || {};

  container.innerHTML = `
    <form id="adminSettingsForm" style="background:var(--bg-page); border:1px solid var(--border-subtle); padding:20px; border-radius:var(--radius-md);">
      <h4 style="margin-top:0;">Pricing, WhatsApp &amp; Cryptocurrency Network Configuration</h4>
      <div class="form-row">
        <div class="field">
          <label>Flat Delivery Fee (USD $)</label>
          <input type="number" id="asDeliveryDollars" step="0.01" min="0" value="${((pricing.delivery_fee_cents || 0) / 100).toFixed(2)}" />
        </div>
        <div class="field">
          <label>Tax Rate (%)</label>
          <input type="number" id="asTaxPercent" step="0.01" min="0" max="50" value="${((pricing.tax_rate_bps || 0) / 100).toFixed(2)}" />
        </div>
      </div>
      <div class="form-row">
        <div class="field">
          <label>Configurable WhatsApp Number (Country code + digits, no +)</label>
          <input type="text" id="asWhatsapp" placeholder="e.g. 2547XXXXXXXX (blank hides direct dial)" value="${esc(contact.whatsapp_number || "")}" />
        </div>
        <div class="field">
          <label>Confirmed USDT Blockchain Network (Required before enabling Crypto)</label>
          <select id="asCryptoNetwork">
            <option value="">-- Not Confirmed --</option>
            <option value="TRC20 (Tron)" ${pay.crypto_network === "TRC20 (Tron)" ? "selected" : ""}>TRC20 (Tron)</option>
            <option value="ERC20 (Ethereum)" ${pay.crypto_network === "ERC20 (Ethereum)" ? "selected" : ""}>ERC20 (Ethereum)</option>
            <option value="BEP20 (BNB Smart Chain)" ${pay.crypto_network === "BEP20 (BNB Smart Chain)" ? "selected" : ""}>BEP20 (BNB Smart Chain)</option>
            <option value="Polygon (POS)" ${pay.crypto_network === "Polygon (POS)" ? "selected" : ""}>Polygon (POS)</option>
            <option value="Solana (SPL)" ${pay.crypto_network === "Solana (SPL)" ? "selected" : ""}>Solana (SPL)</option>
          </select>
        </div>
      </div>
      <label style="display:inline-flex; align-items:center; gap:8px; margin-bottom:14px; font-weight:600;">
        <input type="checkbox" id="asCryptoEnabled" ${pay.crypto_enabled ? "checked" : ""} />
        I confirm the selected blockchain network above supports USDT wallet XKO5125cDd36d67e270B69D3969c02ECCB763c9dE61 and enable Crypto Checkout
      </label>
      <div id="asFeedback" class="alert-box" hidden></div>
      <button type="submit" class="btn btn-primary">Save Storefront Settings</button>
    </form>
  `;

  document.getElementById("adminSettingsForm").addEventListener("submit", async (e) => {
    e.preventDefault();
    const network = document.getElementById("asCryptoNetwork").value;
    const enabled = document.getElementById("asCryptoEnabled").checked;
    const fb = document.getElementById("asFeedback");
    if (enabled && !network) {
      showAlert(fb, "Please select and confirm the supported blockchain network before enabling Crypto checkout.", "error");
      return;
    }

    const taxPct = Math.max(0, Number(document.getElementById("asTaxPercent").value) || 0);
    const taxRateBps = Math.round(taxPct * 100);

    await api.adminUpdateSettings({
      pricing_config: {
        delivery_fee_cents: dollarsToCents(document.getElementById("asDeliveryDollars").value),
        tax_rate_bps: taxRateBps,
        tax_label: `Tax (${taxPct.toFixed(taxPct % 1 === 0 ? 0 : 2)}%)`,
      },
      contact_config: {
        ...contact,
        whatsapp_number: document.getElementById("asWhatsapp").value.replace(/[^\d]/g, ""),
      },
      payment_config: {
        ...pay,
        crypto_network: network,
        crypto_enabled: enabled,
      },
    });
    await refreshBootstrap();
    showAlert(fb, "Storefront settings updated successfully.", "success");
  });
}

// ============================================================================
// Dynamic Contact & Payment Overview Sync
// ============================================================================
function renderConfigBindings() {
  const contact = state.settings.contact_config || {};
  const pay = state.settings.payment_config || {};

  const waDisplay = document.getElementById("whatsappStatusDisplay");
  const waBtn = document.getElementById("whatsappContactBtn");
  if (contact.whatsapp_number) {
    waDisplay.innerHTML = `<strong style="color:#fff;">Configured (+${esc(contact.whatsapp_number)})</strong>`;
    waBtn.textContent = "Chat on WhatsApp";
  } else {
    waDisplay.innerHTML = `<span style="color:var(--text-on-dark-muted); font-size:0.88rem;">WhatsApp number configurable in Admin Settings — email us at shellbyenterprise@gmail.com</span>`;
    waBtn.textContent = "WhatsApp (Configure / Email Us)";
  }

  const netEl = document.getElementById("overviewCryptoNetwork");
  if (netEl) {
    netEl.textContent =
      pay.crypto_enabled && pay.crypto_network
        ? `${pay.crypto_network} (Confirmed)`
        : "Pending Admin Network Confirmation";
  }
}

// ============================================================================
// Bootstrap & Event Wiring
// ============================================================================
async function refreshBootstrap() {
  try {
    const data = await api.getBootstrap();
    if (Array.isArray(data.products)) state.products = data.products;
    if (Array.isArray(data.webPackages)) state.webPackages = data.webPackages;
    if (data.settings) state.settings = data.settings;
    if (data.paypal) state.paypalConfig = data.paypal;
  } catch {
    // Fallback to initial seed data if offline preview
  }
  syncCartWithCatalog();
  renderCatalog();
  renderWebPackages();
  renderCart();
  renderConfigBindings();
}

async function refreshSession() {
  try {
    const res = await api.getSession();
    state.user = res.user || null;
  } catch {
    state.user = null;
  }
  renderAuthState();
}

function wireEvents() {
  document.getElementById("currentYear").textContent = String(new Date().getFullYear());

  // Mobile Menu
  const menuToggle = document.getElementById("menuToggle");
  const mobileDrawer = document.getElementById("mobileDrawer");
  menuToggle?.addEventListener("click", () => {
    const open = menuToggle.getAttribute("aria-expanded") === "true";
    menuToggle.setAttribute("aria-expanded", String(!open));
    mobileDrawer.hidden = open;
  });
  mobileDrawer?.querySelectorAll("a, button").forEach((el) => {
    el.addEventListener("click", () => {
      menuToggle.setAttribute("aria-expanded", "false");
      mobileDrawer.hidden = true;
    });
  });

  // Modal Close Buttons & Backdrop Click
  document.querySelectorAll("[data-close-modal]").forEach((btn) => {
    btn.addEventListener("click", () => closeModal(btn.dataset.closeModal));
  });
  document.querySelectorAll(".modal-backdrop").forEach((backdrop) => {
    backdrop.addEventListener("click", (e) => {
      if (e.target === backdrop) backdrop.hidden = true;
    });
  });

  // Category Jump & Filter
  document.querySelectorAll("[data-jump-category], [data-footer-cat]").forEach((el) => {
    el.addEventListener("click", () => {
      const cat = el.dataset.jumpCategory || el.dataset.footerCat;
      state.selectedCategory = cat;
      document.querySelectorAll(".filter-pill").forEach((p) => {
        p.classList.toggle("is-active", p.dataset.category === cat);
      });
      renderCatalog();
      document.getElementById("shop")?.scrollIntoView({ behavior: "smooth" });
    });
  });

  document.querySelectorAll("#categoryFilterBar .filter-pill").forEach((pill) => {
    pill.addEventListener("click", () => {
      state.selectedCategory = pill.dataset.category;
      document.querySelectorAll("#categoryFilterBar .filter-pill").forEach((p) => {
        p.classList.toggle("is-active", p === pill);
      });
      renderCatalog();
    });
  });

  document.getElementById("catalogSearch")?.addEventListener("input", (e) => {
    state.searchQuery = e.target.value.trim();
    renderCatalog();
  });

  document.getElementById("catalogSort")?.addEventListener("change", (e) => {
    state.sortBy = e.target.value;
    renderCatalog();
  });

  // Product Detail Modal Quantity Controls
  const pmQtyInput = document.getElementById("pmQtyInput");
  document.getElementById("pmQtyMinus")?.addEventListener("click", () => {
    const prod = state.products.find((p) => p.id === state.activeDetailProductId);
    if (!prod || prod.stock_qty <= 0) return;
    const next = Math.max(1, sanitizeQuantity(pmQtyInput.value, prod.stock_qty) - 1);
    pmQtyInput.value = String(next);
    updateDetailSubtotalPreview(prod, next);
  });
  document.getElementById("pmQtyPlus")?.addEventListener("click", () => {
    const prod = state.products.find((p) => p.id === state.activeDetailProductId);
    if (!prod || prod.stock_qty <= 0) return;
    const next = Math.min(prod.stock_qty, sanitizeQuantity(pmQtyInput.value, prod.stock_qty) + 1);
    pmQtyInput.value = String(next);
    updateDetailSubtotalPreview(prod, next);
  });
  pmQtyInput?.addEventListener("input", () => {
    const prod = state.products.find((p) => p.id === state.activeDetailProductId);
    if (!prod || prod.stock_qty <= 0) return;
    if (pmQtyInput.value === "") return;
    const next = sanitizeQuantity(pmQtyInput.value, prod.stock_qty);
    pmQtyInput.value = String(next);
    updateDetailSubtotalPreview(prod, next);
  });
  document.getElementById("pmAddToCartBtn")?.addEventListener("click", () => {
    const prod = state.products.find((p) => p.id === state.activeDetailProductId);
    if (!prod) return;
    const qty = sanitizeQuantity(pmQtyInput.value, prod.stock_qty);
    if (addProductToCart(prod, qty)) {
      closeModal("productModal");
      openCartDrawer();
    }
  });

  // Website Package Form & Custom Quote
  document.getElementById("webPackageForm")?.addEventListener("submit", (e) => {
    e.preventDefault();
    const errEl = document.getElementById("wpError");
    const pkgId = document.getElementById("wpId").value;
    const pkg = state.webPackages.find((p) => p.id === pkgId);
    const businessName = document.getElementById("wpBusinessName").value.trim();
    const domain = document.getElementById("wpDomain").value.trim();
    const pages = document.getElementById("wpPages").value.trim();
    const requirements = document.getElementById("wpRequirements").value.trim();

    if (!pkg || !businessName || !requirements) {
      showAlert(errEl, "Please enter your business name and project requirements.", "error");
      return;
    }
    hideAlert(errEl);
    addWebPackageToCart(pkg, { businessName, domain, pages, requirements });
    e.target.reset();
    closeModal("webPackageModal");
    openCartDrawer();
  });

  document.getElementById("openCustomWebQuoteBtn")?.addEventListener("click", () => {
    hideAlert(document.getElementById("cwqFeedback"));
    openModal("customWebQuoteModal");
  });
  document.getElementById("contactRequestQuoteBtn")?.addEventListener("click", () => {
    hideAlert(document.getElementById("cwqFeedback"));
    openModal("customWebQuoteModal");
  });

  document.getElementById("customWebQuoteForm")?.addEventListener("submit", async (e) => {
    e.preventDefault();
    const fb = document.getElementById("cwqFeedback");
    const full_name = document.getElementById("cwqName").value.trim();
    const email = document.getElementById("cwqEmail").value.trim();
    const phone = document.getElementById("cwqPhone").value.trim();
    const budget = document.getElementById("cwqBudget").value;
    const message = document.getElementById("cwqDetails").value.trim();

    if (!full_name || !email || !email.includes("@") || !message) {
      showAlert(fb, "Please enter your name, valid email, and website requirements.", "error");
      return;
    }

    try {
      await api.submitInquiry({
        inquiry_type: "custom_web_quote",
        full_name,
        email,
        phone,
        subject: `Custom Website Quotation (${budget})`,
        message,
        details: { budget },
      });
      showAlert(fb, "Your custom website quotation request has been received. We will contact you shortly.", "success");
      e.target.reset();
    } catch (err) {
      showAlert(fb, err.message, "error");
    }
  });

  // Cart Drawer Triggers
  document.getElementById("openCartBtn")?.addEventListener("click", openCartDrawer);
  document.getElementById("mobileCartBtn")?.addEventListener("click", openCartDrawer);
  document.getElementById("shopViewCartBtn")?.addEventListener("click", openCartDrawer);
  document.getElementById("closeCartBtn")?.addEventListener("click", closeCartDrawer);
  document.getElementById("continueShoppingBtn")?.addEventListener("click", closeCartDrawer);
  document.getElementById("cartBackdrop")?.addEventListener("click", closeCartDrawer);
  document.getElementById("clearCartBtn")?.addEventListener("click", () => {
    state.cart = [];
    saveCartToStorage();
    renderCart();
  });
  document.getElementById("proceedToCheckoutBtn")?.addEventListener("click", openCheckoutModal);

  // Account & Auth Modal
  function openAccount() {
    openModal("accountModal");
    if (state.user) loadAndRenderCustomerOrders();
  }
  document.getElementById("openAccountBtn")?.addEventListener("click", openAccount);
  document.getElementById("mobileAccountBtn")?.addEventListener("click", openAccount);
  document.getElementById("footerAccountLink")?.addEventListener("click", (e) => {
    e.preventDefault();
    openAccount();
  });

  document.querySelectorAll("[data-auth-tab]").forEach((btn) => {
    btn.addEventListener("click", () => {
      document.querySelectorAll("[data-auth-tab]").forEach((b) => b.classList.toggle("is-active", b === btn));
      const mode = btn.dataset.authTab;
      document.getElementById("loginForm").hidden = mode !== "login";
      document.getElementById("registerForm").hidden = mode !== "register";
    });
  });

  document.querySelectorAll("[data-acct-tab]").forEach((btn) => {
    btn.addEventListener("click", () => {
      document.querySelectorAll("[data-acct-tab]").forEach((b) => b.classList.toggle("is-active", b === btn));
      const mode = btn.dataset.acctTab;
      document.getElementById("acctOrdersTab").hidden = mode !== "orders";
      document.getElementById("acctProfileTab").hidden = mode !== "profile";
    });
  });

  document.getElementById("loginForm")?.addEventListener("submit", async (e) => {
    e.preventDefault();
    const errEl = document.getElementById("loginError");
    hideAlert(errEl);
    const email = document.getElementById("loginEmail").value.trim();
    const password = document.getElementById("loginPassword").value;
    if (!email || !password) {
      showAlert(errEl, "Please enter both email and password.", "error");
      return;
    }
    try {
      const res = await api.login({ email, password });
      if (res.accessToken) setAuthToken(res.accessToken);
      state.user = res.user;
      renderAuthState();
      loadAndRenderCustomerOrders();
      e.target.reset();
    } catch (err) {
      showAlert(errEl, err.message, "error");
    }
  });

  document.getElementById("registerForm")?.addEventListener("submit", async (e) => {
    e.preventDefault();
    const errEl = document.getElementById("registerError");
    hideAlert(errEl);

    const full_name = document.getElementById("regFullName").value.trim();
    const phone = document.getElementById("regPhone").value.trim();
    const email = document.getElementById("regEmail").value.trim();
    const password = document.getElementById("regPassword").value;
    const confirmPassword = document.getElementById("regConfirmPassword").value;

    if (!full_name || !phone || !email || !email.includes("@")) {
      showAlert(errEl, "Please fill in your full name, phone number, and valid email address.", "error");
      return;
    }
    if (password.length < 8) {
      showAlert(errEl, "Password must be at least 8 characters long.", "error");
      return;
    }
    if (password !== confirmPassword) {
      showAlert(errEl, "Passwords do not match.", "error");
      return;
    }

    try {
      const res = await api.register({ full_name, phone, email, password });
      if (res.accessToken) setAuthToken(res.accessToken);
      state.user = res.user;
      renderAuthState();
      loadAndRenderCustomerOrders();
      e.target.reset();
    } catch (err) {
      showAlert(errEl, err.message, "error");
    }
  });

  document.getElementById("signOutBtn")?.addEventListener("click", async () => {
    await api.logout().catch(() => {});
    setAuthToken(null);
    state.user = null;
    renderAuthState();
    closeModal("adminModal");
  });

  document.getElementById("profileForm")?.addEventListener("submit", async (e) => {
    e.preventDefault();
    const fb = document.getElementById("profileFeedback");
    try {
      const res = await api.updateProfile({
        full_name: document.getElementById("profName").value.trim(),
        phone: document.getElementById("profPhone").value.trim(),
        company: document.getElementById("profCompany").value.trim(),
        delivery_location: document.getElementById("profDeliveryLocation").value.trim(),
        delivery_address: document.getElementById("profDeliveryAddress").value.trim(),
      });
      state.user = res.user;
      renderAuthState();
      showAlert(fb, "Profile and delivery details saved.", "success");
    } catch (err) {
      showAlert(fb, err.message, "error");
    }
  });

  // Checkout Form & Payment Option Switches
  document.querySelectorAll('input[name="chkPaymentMethod"]').forEach((radio) => {
    radio.addEventListener("change", updatePaymentOptionUI);
  });

  document.getElementById("copyOverviewWalletBtn")?.addEventListener("click", async (e) => {
    const addr = state.settings.payment_config?.crypto_wallet || "XKO5125cDd36d67e270B69D3969c02ECCB763c9dE61";
    await navigator.clipboard.writeText(addr).catch(() => {});
    e.target.textContent = "Wallet Copied!";
    setTimeout(() => {
      e.target.textContent = "Copy Wallet Address";
    }, 1800);
  });

  document.getElementById("copyCheckoutWalletBtn")?.addEventListener("click", async (e) => {
    const addr = state.settings.payment_config?.crypto_wallet || "XKO5125cDd36d67e270B69D3969c02ECCB763c9dE61";
    await navigator.clipboard.writeText(addr).catch(() => {});
    e.target.textContent = "Copied!";
    setTimeout(() => {
      e.target.textContent = "Copy";
    }, 1800);
  });

  document.getElementById("checkoutForm")?.addEventListener("submit", async (e) => {
    e.preventDefault();
    const errEl = document.getElementById("checkoutError");
    hideAlert(errEl);

    try {
      const customer = validateCheckoutCustomerFields();
      const payment_method = getSelectedPaymentMethod();
      let payment_reference = "";
      let payment_proof_url = "";
      let crypto_network = "";

      if (payment_method === "Bank Transfer") {
        payment_reference = document.getElementById("chkBankRef").value.trim();
        if (!payment_reference) {
          throw new Error("Please enter your KCB Bank payment reference or slip number.");
        }
        const proofFile = document.getElementById("chkBankProof").files?.[0];
        if (proofFile) {
          const uploaded = await api.uploadFile(proofFile, "proofs");
          payment_proof_url = uploaded.url;
        }
      } else if (payment_method === "Crypto") {
        const payCfg = state.settings.payment_config || {};
        if (!payCfg.crypto_enabled || !payCfg.crypto_network) {
          throw new Error("Cryptocurrency network is not yet confirmed by the administrator.");
        }
        crypto_network = payCfg.crypto_network;
        payment_reference = document.getElementById("chkCryptoTxHash").value.trim();
        if (!payment_reference || payment_reference.length < 10) {
          throw new Error("Please enter a valid USDT transaction hash.");
        }
      }

      const btn = document.getElementById("placeOrderSubmitBtn");
      btn.disabled = true;
      const res = await api.createOrder({
        ...customer,
        payment_method,
        payment_reference,
        payment_proof_url,
        crypto_network,
        items: buildOrderPayloadItems(),
      });
      btn.disabled = false;
      await handleOrderSuccess(res.order);
    } catch (err) {
      document.getElementById("placeOrderSubmitBtn").disabled = false;
      showAlert(errEl, err.message, "error");
    }
  });

  document.getElementById("viewOrdersAfterCheckoutBtn")?.addEventListener("click", () => {
    closeModal("checkoutModal");
    openAccount();
  });

  // Contact & Business Enquiry Form
  document.querySelectorAll("[data-inquiry-mode]").forEach((btn) => {
    btn.addEventListener("click", () => {
      document.querySelectorAll("[data-inquiry-mode]").forEach((b) => b.classList.toggle("is-active", b === btn));
      document.getElementById("inquiryTypeInput").value = btn.dataset.inquiryMode;
    });
  });

  document.getElementById("contactEnquiryForm")?.addEventListener("submit", async (e) => {
    e.preventDefault();
    const fb = document.getElementById("inquiryFeedback");
    const full_name = document.getElementById("inqName").value.trim();
    const email = document.getElementById("inqEmail").value.trim();
    const phone = document.getElementById("inqPhone").value.trim();
    const company = document.getElementById("inqCompany").value.trim();
    const subject = document.getElementById("inqSubject").value.trim();
    const message = document.getElementById("inqMessage").value.trim();
    const inquiry_type = document.getElementById("inquiryTypeInput").value;

    if (!full_name || !email || !email.includes("@") || !subject || !message) {
      showAlert(fb, "Please complete your name, valid email, subject, and message.", "error");
      return;
    }

    try {
      await api.submitInquiry({ inquiry_type, full_name, email, phone, company, subject, message });
      showAlert(fb, "Thank you! Your message has been sent to Shellby Enterprise.", "success");
      e.target.reset();
    } catch (err) {
      showAlert(fb, err.message, "error");
    }
  });

  document.getElementById("whatsappContactBtn")?.addEventListener("click", () => {
    const wa = state.settings.contact_config?.whatsapp_number;
    if (wa) {
      window.open(`https://wa.me/${wa}?text=${encodeURIComponent("Hello Shellby Enterprise, I would like to enquire about your supplies/website services.")}`, "_blank", "noopener");
    } else {
      alert("WhatsApp business number has not been configured yet by the administrator. Please use the enquiry form or email shellbyenterprise@gmail.com.");
      document.getElementById("contact")?.scrollIntoView({ behavior: "smooth" });
    }
  });

  // Admin Portal Triggers
  document.getElementById("openAdminBtn")?.addEventListener("click", openAdminDashboard);
  document.getElementById("acctOpenAdminBtn")?.addEventListener("click", () => {
    closeModal("accountModal");
    openAdminDashboard();
  });
  document.getElementById("footerAdminLink")?.addEventListener("click", (e) => {
    e.preventDefault();
    if (state.user?.role === "admin") {
      openAdminDashboard();
    } else {
      openAccount();
    }
  });

  document.querySelectorAll("[data-admin-tab]").forEach((btn) => {
    btn.addEventListener("click", () => {
      document.querySelectorAll("[data-admin-tab]").forEach((b) => b.classList.toggle("is-active", b === btn));
      state.activeAdminTab = btn.dataset.adminTab;
      renderAdminTab();
    });
  });
}

async function init() {
  state.cart = loadCartFromStorage();
  wireEvents();
  await Promise.all([refreshBootstrap(), refreshSession()]);
}

init();
