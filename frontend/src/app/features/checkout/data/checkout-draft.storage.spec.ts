import { provideZonelessChangeDetection } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { CheckoutDraftStorage } from './checkout-draft.storage';

describe('CheckoutDraftStorage', () => {
  beforeEach(() => {
    sessionStorage.clear();
    TestBed.configureTestingModule({
      providers: [provideZonelessChangeDetection()],
    });
  });

  afterEach(() => {
    sessionStorage.clear();
  });

  it('saves non-sensitive Buy Now metadata scoped by customerId and rejects cross-customer or expired reads', () => {
    const storage = TestBed.inject(CheckoutDraftStorage);
    const baseTime = 1_000_000;

    expect(
      storage.saveIntent(10, { mode: 'buyNow', productId: 5, quantity: 2 }, baseTime),
    ).toBe(true);

    // Should contain no address/phone/token fields
    const serialized = sessionStorage.getItem('brevik.checkout.prep.v1') ?? '';
    expect(serialized).not.toContain('address');
    expect(serialized).not.toContain('phone');

    expect(storage.loadValidDraft(10, baseTime + 5_000)).toEqual({
      version: 1,
      customerId: 10,
      mode: 'buyNow',
      productId: 5,
      quantity: 2,
      expiresAt: baseTime + 30 * 60 * 1000,
    });

    // Different customer rejects and clears
    expect(storage.loadValidDraft(99, baseTime + 5_000)).toBeNull();
    expect(sessionStorage.getItem('brevik.checkout.prep.v1')).toBeNull();

    // Expired draft rejects and clears
    storage.saveIntent(10, { mode: 'cart' }, baseTime);
    expect(storage.loadValidDraft(10, baseTime + 31 * 60 * 1000)).toBeNull();
  });

  it('discards malformed JSON payloads safely', () => {
    sessionStorage.setItem('brevik.checkout.prep.v1', '{invalid-json');
    const storage = TestBed.inject(CheckoutDraftStorage);
    expect(storage.loadValidDraft(10)).toBeNull();
    expect(sessionStorage.getItem('brevik.checkout.prep.v1')).toBeNull();
  });
});
