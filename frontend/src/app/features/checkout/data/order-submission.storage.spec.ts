import { provideZonelessChangeDetection } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { SafeStorage } from '../../../core/utils/safe-storage';
import { FrozenOrderSubmissionAttempt } from './order-submission.model';
import { OrderSubmissionStorage } from './order-submission.storage';

function makeAttempt(overrides: Partial<FrozenOrderSubmissionAttempt> = {}): FrozenOrderSubmissionAttempt {
  const now = 1_700_000_000_000;
  return {
    version: 1,
    customerId: 10,
    sourceMode: 'cart',
    idempotencyKey: '550e8400-e29b-41d4-a716-446655440000',
    requestPayload: { shippingAddress: '420 Mercer Street, NY 10013' },
    reviewedLines: [
      { productId: 1, sku: 'ELEC-001', name: 'Headphones', quantity: 1, unitPriceCents: 13499 },
    ],
    reviewedEstimateCents: {
      totalItems: 1,
      itemsSubtotalCents: 13499,
      shippingCents: 0,
      taxCents: 2430,
      finalAmountCents: 15929,
    },
    createdAt: now,
    expiresAt: now + 30 * 60 * 1000,
    attemptState: 'outcome-unknown',
    orderId: null,
    orderNumber: null,
    failureMessage: 'Connection dropped',
    ...overrides,
  };
}

describe('OrderSubmissionStorage', () => {
  beforeEach(() => {
    sessionStorage.clear();
  });

  afterEach(() => {
    sessionStorage.clear();
  });

  it('persists frozen attempts scoped by customerId, TTL, and schema validation', () => {
    TestBed.configureTestingModule({
      providers: [provideZonelessChangeDetection(), OrderSubmissionStorage],
    });
    const storage = TestBed.inject(OrderSubmissionStorage);
    const attempt = makeAttempt();

    expect(storage.saveAttempt(attempt, attempt.createdAt)).toBe(true);
    expect(storage.loadValidAttempt(10, attempt.createdAt + 1000)?.idempotencyKey).toBe(
      attempt.idempotencyKey,
    );

    // Wrong customer clears storage and rejects recovery
    expect(storage.loadValidAttempt(99, attempt.createdAt + 1000)).toBeNull();
    expect(sessionStorage.getItem('brevik.order.submission.v1')).toBeNull();

    // Expired TTL on unresolved attempt wipes PII submission record but leaves scrubbed non-PII notice
    storage.saveAttempt(attempt, attempt.createdAt);
    expect(storage.loadValidAttempt(10, attempt.expiresAt + 1)).toBeNull();
    expect(sessionStorage.getItem('brevik.order.submission.v1')).toBeNull();
    const expiredMarker = storage.loadUnresolvedOutcomeMarker(10);
    expect(expiredMarker).not.toBeNull();
    expect(expiredMarker?.itemCount).toBe(1);
    expect(expiredMarker?.finalAmountCents).toBe(15929);
    // Scoped strictly to customerId
    expect(storage.loadUnresolvedOutcomeMarker(99)).toBeNull();
    storage.clearAll();

    // Unsupported version / corrupted JSON rejected safely
    sessionStorage.setItem(
      'brevik.order.submission.v1',
      JSON.stringify({ ...attempt, version: 99 }),
    );
    expect(storage.loadValidAttempt(10, attempt.createdAt + 1000)).toBeNull();
    expect(sessionStorage.getItem('brevik.order.submission.v1')).toBeNull();
  });

  it('handles unavailable SafeStorage without throwing', () => {
    TestBed.configureTestingModule({
      providers: [
        provideZonelessChangeDetection(),
        OrderSubmissionStorage,
        {
          provide: SafeStorage,
          useValue: {
            getItem: () => null,
            setItem: () => false,
            removeItem: () => {},
          },
        },
      ],
    });
    const storage = TestBed.inject(OrderSubmissionStorage);
    const attempt = makeAttempt();
    expect(storage.saveAttempt(attempt, attempt.createdAt)).toBe(false);
    expect(storage.loadValidAttempt(10, attempt.createdAt)).toBeNull();
  });
});
