import {
  CHECKOUT_FREE_SHIPPING_THRESHOLD,
  CHECKOUT_MAX_ITEM_QUANTITY,
  CHECKOUT_STANDARD_SHIPPING_FEE,
  CHECKOUT_TAX_RATE_PERCENT,
  CheckoutPricingEstimate,
} from './checkout.model';

const DECIMAL_PRICE_PATTERN = /^\d+(?:\.(\d+))?$/;

/**
 * Parses a decimal monetary value into integer minor units (USD cents) using `HALF_UP` rounding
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
 * Mirrors `OrderService.createOrder` monetary calculation sequence using exact integer cent math:
 * - Line subtotal: `unitPrice * quantity`
 * - Tax: `RoundingMode.HALF_UP` `18%` of items subtotal (shipping excluded from tax)
 * - Shipping: `$0.00` when `itemsSubtotal >= $100.00`, otherwise `$9.99`
 * - Estimated total: `itemsSubtotal + tax + shipping`
 */
export function calculateCheckoutEstimate(
  lines: readonly { readonly unitPrice: number; readonly quantity: number }[],
): CheckoutPricingEstimate | null {
  if (!Array.isArray(lines) || lines.length === 0) {
    return null;
  }

  let totalItems = 0;
  let itemsSubtotalCents = 0;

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
  }

  // Exact BigDecimal.multiply(0.18).setScale(2, RoundingMode.HALF_UP) in integer cents:
  // cents * 18 / 100 rounded half-up -> floor((cents * 18 + 50) / 100).
  const taxCents = Math.floor((itemsSubtotalCents * CHECKOUT_TAX_RATE_PERCENT + 50) / 100);
  const thresholdCents = CHECKOUT_FREE_SHIPPING_THRESHOLD * 100;
  const standardFeeCents = Math.round(CHECKOUT_STANDARD_SHIPPING_FEE * 100);
  const qualifiesFreeShipping = itemsSubtotalCents >= thresholdCents;
  const shippingCents = qualifiesFreeShipping ? 0 : standardFeeCents;
  const estimatedTotalCents = itemsSubtotalCents + taxCents + shippingCents;

  return {
    totalItems,
    itemsSubtotal: itemsSubtotalCents / 100,
    estimatedShipping: shippingCents / 100,
    estimatedTax: taxCents / 100,
    estimatedTotal: estimatedTotalCents / 100,
    qualifiesFreeShipping,
  };
}
