import {
  CHECKOUT_FREE_SHIPPING_THRESHOLD,
  CHECKOUT_MAX_ITEM_QUANTITY,
  CHECKOUT_STANDARD_SHIPPING_FEE,
  CheckoutPricingEstimate,
} from './checkout.model';

const DECIMAL_PRICE_PATTERN = /^\d+(?:\.(\d+))?$/;
const APPAREL_5_PCT_INCLUSIVE_CEILING_CENTS = 262_500;
const GST_RATE_BUCKETS = [0, 5, 18] as const;

export interface CheckoutPricingInputLine {
  readonly unitPrice: number;
  readonly quantity: number;
  readonly sku?: string | null;
  readonly categoryId?: number | null;
  readonly categoryName?: string | null;
}

/**
 * Resolves the authoritative Indian GST rate (0%, 5%, or 18%) per CBIC Notification No. 09/2025-Central Tax (Rate),
 * defaulting unverified custom items conservatively to 18%.
 */
export function resolveItemGstRatePercent(input: {
  readonly sku?: string | null;
  readonly categoryId?: number | null;
  readonly categoryName?: string | null;
  readonly unitPriceCents: number;
}): 0 | 5 | 18 {
  const normalizedSku = (input.sku ?? '').trim().toUpperCase();
  if (normalizedSku.startsWith('BK-')) {
    return 0;
  }
  if (normalizedSku === 'HK-001' || normalizedSku === 'TOY-001' || normalizedSku === 'TOY-003') {
    return 5;
  }
  if (
    normalizedSku === 'TOY-002' ||
    normalizedSku.startsWith('ELEC-') ||
    normalizedSku.startsWith('SPT-') ||
    normalizedSku.startsWith('BEA-') ||
    normalizedSku.startsWith('HK-')
  ) {
    return 18;
  }
  const normalizedCat = (input.categoryName ?? '').trim().toUpperCase();
  if (input.categoryId === 4 || normalizedCat === 'BOOKS') {
    return 0;
  }
  if (normalizedSku.startsWith('CLO-') || input.categoryId === 2 || normalizedCat === 'CLOTHING') {
    return input.unitPriceCents <= APPAREL_5_PCT_INCLUSIVE_CEILING_CENTS ? 5 : 18;
  }
  return 18;
}

/**
 * Parses a decimal monetary value into integer minor units (paise/cents) using `HALF_UP` rounding
 * without floating-point accumulation drift.
 */
export function toCentsHalfUp(rawValue: number): number | null {
  if (!Number.isFinite(rawValue) || rawValue <= 0) {
    return null;
  }

  const normalized = rawValue.toString();
  if (/e/i.test(normalized)) {
    const fixed = rawValue.toFixed(6);
    return parseDecimalStringToCents(fixed);
  }
  return parseDecimalStringToCents(normalized);
}

function parseDecimalStringToCents(decimalStr: string): number | null {
  const trimmed = decimalStr.trim();
  const match = DECIMAL_PRICE_PATTERN.exec(trimmed);
  if (!match) {
    return null;
  }

  const [wholePart, fracPart = ''] = trimmed.split('.');
  const paddedFrac = `${fracPart}000`;
  const centDigits = paddedFrac.slice(0, 2);
  const nextDigit = Number(paddedFrac.charAt(2));

  let totalCents = Number(wholePart) * 100 + Number(centDigits);
  if (nextDigit >= 5) {
    totalCents += 1;
  }

  if (!Number.isSafeInteger(totalCents) || totalCents <= 0) {
    return null;
  }
  return totalCents;
}

/**
 * Mirrors `OrderService.createOrder` Indian GST-inclusive pricing calculation using exact integer paise:
 * - Line subtotal: GST-inclusive `unitPrice * quantity` (Legal Metrology MRP compliance; zero double GST)
 * - Shipping: `₹0.00` when `itemsSubtotal >= ₹1,999.00`, otherwise `₹99.00` flat GST-inclusive fee
 * - Included GST: extracted per product GST slab (0%, 5%, 18%) + proportional composite shipping share (Sec 8 CGST Act)
 * - Estimated total: `itemsSubtotal + shipping`
 */
export function calculateCheckoutEstimate(
  lines: readonly CheckoutPricingInputLine[],
): CheckoutPricingEstimate | null {
  if (!Array.isArray(lines) || lines.length === 0) {
    return null;
  }

  let totalItems = 0;
  let itemsSubtotalCents = 0;
  const paiseByRate = new Map<number, number>();

  for (const line of lines) {
    if (
      !Number.isSafeInteger(line.quantity) ||
      line.quantity < 1 ||
      line.quantity > CHECKOUT_MAX_ITEM_QUANTITY
    ) {
      return null;
    }

    const unitCents = toCentsHalfUp(line.unitPrice);
    if (unitCents === null) {
      return null;
    }

    const lineCents = unitCents * line.quantity;
    if (!Number.isSafeInteger(lineCents)) {
      return null;
    }

    totalItems += line.quantity;
    itemsSubtotalCents += lineCents;
    if (!Number.isSafeInteger(itemsSubtotalCents)) {
      return null;
    }

    const rate = resolveItemGstRatePercent({
      sku: line.sku,
      categoryId: line.categoryId,
      categoryName: line.categoryName,
      unitPriceCents: unitCents,
    });
    paiseByRate.set(rate, (paiseByRate.get(rate) ?? 0) + lineCents);
  }

  const thresholdCents = CHECKOUT_FREE_SHIPPING_THRESHOLD * 100;
  const standardFeeCents = Math.round(CHECKOUT_STANDARD_SHIPPING_FEE * 100);
  const qualifiesFreeShipping = itemsSubtotalCents >= thresholdCents;
  const shippingCents = qualifiesFreeShipping ? 0 : standardFeeCents;

  const activeBuckets = GST_RATE_BUCKETS.filter((r) => (paiseByRate.get(r) ?? 0) > 0);
  let remainingShippingCents = shippingCents;
  let taxCents = 0;

  for (let i = 0; i < activeBuckets.length; i += 1) {
    const rate = activeBuckets[i];
    const bucketCents = paiseByRate.get(rate) ?? 0;
    let bucketShippingCents = 0;
    if (shippingCents > 0) {
      if (i === activeBuckets.length - 1) {
        bucketShippingCents = remainingShippingCents;
      } else {
        bucketShippingCents = Math.floor(
          (2 * shippingCents * bucketCents + itemsSubtotalCents) / (2 * itemsSubtotalCents),
        );
        remainingShippingCents -= bucketShippingCents;
      }
    }
    if (rate > 0) {
      const inclusiveBucket = bucketCents + bucketShippingCents;
      const denom = 100 + rate;
      taxCents += Math.floor((2 * inclusiveBucket * rate + denom) / (2 * denom));
    }
  }

  const estimatedTotalCents = itemsSubtotalCents + shippingCents;
  if (!Number.isSafeInteger(estimatedTotalCents)) {
    return null;
  }

  return {
    totalItems,
    itemsSubtotal: itemsSubtotalCents / 100,
    estimatedShipping: shippingCents / 100,
    estimatedTax: taxCents / 100,
    estimatedTotal: estimatedTotalCents / 100,
    qualifiesFreeShipping,
  };
}
