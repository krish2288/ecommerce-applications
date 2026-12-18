import { provideZonelessChangeDetection } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { FrozenPaymentAttempt } from './payment-submission.model';
import { PaymentSubmissionStorage } from './payment-submission.storage';

function makeAttempt(overrides: Partial<FrozenPaymentAttempt> = {}): FrozenPaymentAttempt {
  return {
    version: 1,
    customerId: 10,
    orderId: 91,
    orderNumber: 'ORD-091',
    method: 'CARD',
    request: {
      orderId: 91,
      amount: 159.29,
      currency: 'INR',
      paymentMethod: 'CARD',
    },
    idempotencyKey: '11111111-2222-4333-8444-555555555555',
    attemptState: 'submitting',
    createdAt: 1700000000000,
    updatedAt: 1700000000000,
    lastErrorCode: null,
    lastStatusMessage: null,
    ...overrides,
  };
}

describe('PaymentSubmissionStorage', () => {
  let storage: PaymentSubmissionStorage;

  beforeEach(() => {
    sessionStorage.clear();
    TestBed.configureTestingModule({
      providers: [provideZonelessChangeDetection(), PaymentSubmissionStorage],
    });
    storage = TestBed.inject(PaymentSubmissionStorage);
  });

  afterEach(() => {
    sessionStorage.clear();
  });

  it('persists and restores frozen attempts strictly scoped by customerId and orderId', () => {
    const attempt = makeAttempt();
    expect(storage.saveAttempt(attempt)).toBe(true);

    expect(storage.loadAttempt(10, 91)?.idempotencyKey).toBe(attempt.idempotencyKey);
    expect(storage.loadAttempt(99, 91)).toBeNull();
    expect(storage.loadAttempt(10, 92)).toBeNull();
  });

  it('creates a non-sensitive unresolved marker when stored JSON is corrupted', () => {
    sessionStorage.setItem('brevik.payment.submission.v1', '{broken-json');
    expect(storage.loadAttempt(10, 91)).toBeNull();

    const marker = storage.loadUnresolvedMarker(10, 91);
    expect(marker).toEqual(
      expect.objectContaining({ version: 1, customerId: 10, orderId: 91 }),
    );
    expect(storage.loadUnresolvedMarker(20, 91)).toBeNull();
  });

  it('rejects malformed attempt payloads and clears everything on session reset', () => {
    const badAttempt = makeAttempt({ idempotencyKey: 'short' });
    expect(storage.saveAttempt(badAttempt)).toBe(false);

    expect(storage.saveAttempt(makeAttempt())).toBe(true);
    storage.saveUnresolvedMarker({ version: 1, customerId: 10, orderId: 91, recordedAt: Date.now() });
    storage.clearForCustomerSession();

    expect(storage.loadAttempt(10, 91)).toBeNull();
    expect(storage.loadUnresolvedMarker(10, 91)).toBeNull();
  });

  it('converts expired frozen attempts and non-object corrupted JSON into unresolved markers instead of clearing protection', () => {
    const expired = makeAttempt({ expiresAt: Date.now() - 5000 });
    expect(storage.saveAttempt(expired)).toBe(true);
    expect(storage.loadAttempt(10, 91)).toBeNull();
    expect(storage.loadUnresolvedMarker(10, 91)).toEqual(
      expect.objectContaining({ version: 1, customerId: 10, orderId: 91 }),
    );

    sessionStorage.clear();
    sessionStorage.setItem('brevik.payment.submission.v1', '"just-a-string"');
    expect(storage.loadAttempt(10, 91)).toBeNull();
    expect(storage.loadUnresolvedMarker(10, 91)).toEqual(
      expect.objectContaining({ version: 1, customerId: 10, orderId: 91 }),
    );
  });
});
