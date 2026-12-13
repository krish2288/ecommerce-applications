import { ParamMap } from '@angular/router';
import {
  CHECKOUT_MAX_ITEM_QUANTITY,
  CheckoutRouteIntent,
  ShippingAddressFormValue,
} from './checkout.model';

const POSITIVE_INTEGER_PATTERN = /^[1-9]\d*$/;
const ALLOWED_QUERY_KEYS = new Set(['mode', 'productId', 'qty']);

function parsePositiveInteger(raw: string | null | undefined, max: number): number | null {
  const trimmed = raw?.trim() ?? '';
  if (!POSITIVE_INTEGER_PATTERN.test(trimmed)) {
    return null;
  }
  const parsed = Number(trimmed);
  if (!Number.isSafeInteger(parsed) || parsed < 1 || parsed > max) {
    return null;
  }
  return parsed;
}

function collapseWhitespace(value: string): string {
  return value.trim().replace(/\s+/g, ' ');
}

/**
 * Parses and strictly validates `/checkout` query parameters before issuing any backend reads.
 * Never coerces malformed or ambiguous Buy Now intent into cart-based checkout.
 */
export function parseCheckoutRouteIntent(params: ParamMap): CheckoutRouteIntent {
  for (const key of params.keys) {
    if (!ALLOWED_QUERY_KEYS.has(key)) {
      return {
        mode: 'invalid',
        reason: `Unsupported checkout parameter "${key}". Return to your bag or product page to restart checkout.`,
      };
    }
    if (params.getAll(key).length > 1) {
      return {
        mode: 'invalid',
        reason: 'Repeated checkout parameters detected. Open checkout again from your bag or product page.',
      };
    }
  }

  const rawMode = params.get('mode')?.trim() ?? null;
  const rawProductId = params.get('productId');
  const rawQty = params.get('qty');

  if (rawMode === null) {
    if (rawProductId !== null || rawQty !== null) {
      return {
        mode: 'invalid',
        reason: 'Checkout mode is missing for the selected product parameters.',
      };
    }
    return { mode: 'cart' };
  }

  if (rawMode === 'cart') {
    if (rawProductId !== null || rawQty !== null) {
      return {
        mode: 'invalid',
        reason: 'Cart checkout cannot include direct Buy Now product parameters.',
      };
    }
    return { mode: 'cart' };
  }

  if (rawMode !== 'buyNow') {
    return {
      mode: 'invalid',
      reason: `Unsupported checkout mode "${rawMode}".`,
    };
  }

  const productId = parsePositiveInteger(rawProductId, Number.MAX_SAFE_INTEGER);
  if (productId === null) {
    return {
      mode: 'invalid',
      reason: 'A valid positive product identifier is required for Buy Now checkout.',
    };
  }

  const quantity = parsePositiveInteger(rawQty, CHECKOUT_MAX_ITEM_QUANTITY);
  if (quantity === null) {
    return {
      mode: 'invalid',
      reason: `Buy Now quantity must be a whole number between 1 and ${CHECKOUT_MAX_ITEM_QUANTITY}.`,
    };
  }

  return {
    mode: 'buyNow',
    productId,
    quantity,
  };
}

/**
 * Serializes structured address fields into a deterministic, human-readable string
 * compatible with `OrderDTO.CreateOrderRequest.shippingAddress` (`<= 500` chars).
 */
export function serializeShippingAddress(value: ShippingAddressFormValue): string {
  const fullName = collapseWhitespace(value.fullName);
  const phone = collapseWhitespace(value.phone);
  const line1 = collapseWhitespace(value.addressLine1);
  const line2 = collapseWhitespace(value.addressLine2);
  const city = collapseWhitespace(value.city);
  const stateRegion = collapseWhitespace(value.stateRegion);
  const postalCode = collapseWhitespace(value.postalCode);
  const country = collapseWhitespace(value.country);

  const contactPart = phone ? `${fullName} (${phone})` : fullName;
  const streetPart = line2 ? `${line1}, ${line2}` : line1;
  const regionPart = [city, stateRegion, postalCode].filter(Boolean).join(', ');

  return [contactPart, streetPart, regionPart, country]
    .filter((segment) => segment !== '')
    .join(', ');
}
