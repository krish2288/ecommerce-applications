import { convertToParamMap } from '@angular/router';
import { parseCheckoutRouteIntent, serializeShippingAddress } from './checkout-query.utils';

describe('checkout-query.utils', () => {
  it('resolves cart mode cleanly when no query parameters exist', () => {
    expect(parseCheckoutRouteIntent(convertToParamMap({}))).toEqual({ mode: 'cart' });
    expect(parseCheckoutRouteIntent(convertToParamMap({ mode: 'cart' }))).toEqual({
      mode: 'cart',
    });
  });

  it('resolves valid Buy Now mode parameters cleanly', () => {
    expect(
      parseCheckoutRouteIntent(convertToParamMap({ mode: 'buyNow', productId: '5', qty: '2' })),
    ).toEqual({
      mode: 'buyNow',
      productId: 5,
      quantity: 2,
    });
  });

  it('rejects unsupported, missing, non-positive, fractional, out-of-range, repeated, and ambiguous parameters', () => {
    expect(parseCheckoutRouteIntent(convertToParamMap({ mode: 'express' })).mode).toBe('invalid');
    expect(parseCheckoutRouteIntent(convertToParamMap({ mode: 'buyNow', qty: '1' })).mode).toBe(
      'invalid',
    );
    expect(
      parseCheckoutRouteIntent(convertToParamMap({ mode: 'buyNow', productId: '0', qty: '1' }))
        .mode,
    ).toBe('invalid');
    expect(
      parseCheckoutRouteIntent(convertToParamMap({ mode: 'buyNow', productId: '1', qty: '1.5' }))
        .mode,
    ).toBe('invalid');
    expect(
      parseCheckoutRouteIntent(convertToParamMap({ mode: 'buyNow', productId: '1', qty: '1001' }))
        .mode,
    ).toBe('invalid');
    expect(
      parseCheckoutRouteIntent(convertToParamMap({ mode: 'cart', productId: '1' })).mode,
    ).toBe('invalid');
    expect(
      parseCheckoutRouteIntent(convertToParamMap({ productId: '1', qty: '1' })).mode,
    ).toBe('invalid');
    expect(
      parseCheckoutRouteIntent(
        convertToParamMap({ mode: 'buyNow', productId: ['1', '2'], qty: '1' }),
      ).mode,
    ).toBe('invalid');
  });

  it('serializes structured shipping address fields deterministically', () => {
    const formatted = serializeShippingAddress({
      fullName: '  Aria   Kerr ',
      phone: '+1 555-0199',
      addressLine1: '420   Mercer Street',
      addressLine2: 'Apt 6B',
      city: 'New York',
      stateRegion: 'NY',
      postalCode: '10013',
      country: 'United States',
    });

    expect(formatted).toBe(
      'Aria Kerr (+1 555-0199), 420 Mercer Street, Apt 6B, New York, NY, 10013, United States',
    );
  });
});
