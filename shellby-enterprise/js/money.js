/* ==========================================================================
   SHELLBY ENTERPRISE — Integer-Cents USD Monetary Math & Quantity Helpers
   All monetary calculations use integer cents to prevent floating-point drift.
   ========================================================================== */

const usdFormatter = new Intl.NumberFormat("en-US", {
  style: "currency",
  currency: "USD",
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
});

/**
 * Format integer cents as USD string (e.g., 2500 -> "$25.00", 150000 -> "$1,500.00").
 */
export function formatUsd(cents) {
  const safeCents = Number.isFinite(Number(cents)) ? Math.round(Number(cents)) : 0;
  return usdFormatter.format(safeCents / 100);
}

/**
 * Convert decimal dollars string/number (e.g. "12.50") safely into integer cents (1250).
 */
export function dollarsToCents(dollars) {
  const num = Number(dollars);
  if (!Number.isFinite(num) || num < 0) return 0;
  return Math.round(num * 100);
}

/**
 * Clamp and normalize a quantity to a positive whole integer bounded by available stock.
 */
export function sanitizeQuantity(rawValue, maxStock = null) {
  const parsed = Math.floor(Number(rawValue));
  let qty = Number.isFinite(parsed) && parsed >= 1 ? parsed : 1;
  if (Number.isFinite(maxStock) && maxStock !== null) {
    if (maxStock <= 0) return 0;
    if (qty > maxStock) qty = maxStock;
  }
  return qty;
}

/**
 * Exact integer multiplication for line item subtotal in cents.
 */
export function calcItemSubtotalCents(unitPriceCents, quantity) {
  const price = Math.max(0, Math.round(Number(unitPriceCents) || 0));
  const qty = Math.max(0, Math.floor(Number(quantity) || 0));
  return price * qty;
}

/**
 * Calculate cart totals strictly in integer cents.
 * @param {Array} items - Cart items with unitPriceCents and quantity
 * @param {Object} pricingConfig - { delivery_fee_cents, tax_rate_bps, tax_label }
 */
export function calcCartTotals(items, pricingConfig = {}) {
  let itemCount = 0;
  let subtotalCents = 0;

  for (const item of items) {
    const qty = Math.max(0, Math.floor(Number(item.quantity) || 0));
    const unitCents = Math.max(0, Math.round(Number(item.unitPriceCents) || 0));
    itemCount += qty;
    subtotalCents += unitCents * qty;
  }

  const hasPhysicalItems = items.some((i) => i.itemType === "product");
  const deliveryFeeCents =
    items.length > 0 && hasPhysicalItems
      ? Math.max(0, Math.round(Number(pricingConfig.delivery_fee_cents) || 0))
      : 0;

  const taxRateBps = Math.max(0, Math.round(Number(pricingConfig.tax_rate_bps) || 0));
  const taxCents = items.length > 0 ? Math.round((subtotalCents * taxRateBps) / 10000) : 0;
  const grandTotalCents = subtotalCents + deliveryFeeCents + taxCents;

  return {
    itemCount,
    subtotalCents,
    deliveryFeeCents,
    taxRateBps,
    taxLabel: pricingConfig.tax_label || `Tax (${(taxRateBps / 100).toFixed(taxRateBps % 100 === 0 ? 0 : 2)}%)`,
    taxCents,
    grandTotalCents,
  };
}
