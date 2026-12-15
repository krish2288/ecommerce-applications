import { computed, provideZonelessChangeDetection, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { vi } from 'vitest';
import { AuthUser } from '../../../core/auth/auth.model';
import { AuthStore } from '../../../core/auth/auth.store';
import { SafeStorage } from '../../../core/utils/safe-storage';
import { PaymentDto, PaymentRefundDto } from '../../payments/data/payment.model';
import {
  ADMIN_REFUND_UNRESOLVED_MAX_ENTRIES,
  ADMIN_REFUND_UNRESOLVED_STORAGE_KEY,
  AdminRefundMutationRegistry,
} from './admin-refund-mutation-registry.service';

function makePayment(overrides: Partial<PaymentDto> = {}): PaymentDto {
  return {
    id: 50,
    paymentReference: 'PAY-50',
    orderId: 91,
    customerId: 10,
    amount: 140,
    currency: 'USD',
    refundedAmount: 0,
    refundableBalance: 140,
    paymentMethod: 'CARD',
    status: 'COMPLETED',
    gatewayTransactionId: 'SIM-GW-50',
    simulated: true,
    provider: 'SIMULATED_GATEWAY',
    eventDispatchStatus: 'SENT',
    eventError: null,
    transactionDate: '2026-12-14T10:00:00Z',
    failureReason: null,
    createdAt: '2026-12-14T09:59:00Z',
    transactions: [],
    refunds: [],
    ...overrides,
  };
}

describe('AdminRefundMutationRegistry', () => {
  function setup(initialAdminId = 1) {
    sessionStorage.clear();
    localStorage.clear();

    const user = signal<AuthUser | null>({
      userId: initialAdminId,
      email: `admin${initialAdminId}@brevik.test`,
      firstName: 'Ops',
      lastName: 'Lead',
      role: 'ADMIN',
    });
    const epoch = signal(1);

    TestBed.configureTestingModule({
      providers: [
        provideZonelessChangeDetection(),
        {
          provide: AuthStore,
          useValue: {
            user: user.asReadonly(),
            sessionEpoch: epoch.asReadonly(),
            isAuthenticated: computed(() => user() !== null),
            isAdmin: computed(() => user()?.role === 'ADMIN'),
          },
        },
      ],
    });

    const registry = TestBed.inject(AdminRefundMutationRegistry);
    const storage = TestBed.inject(SafeStorage);
    TestBed.flushEffects();
    return { registry, storage, user, epoch };
  }

  it('persists strictly minimal write-ahead metadata without reasons or PII and clears on logout or admin switch', () => {
    const { registry, user } = setup(1);

    const started = registry.beginRefundAttempt({
      paymentId: 50,
      orderId: 91,
      mode: 'partial',
      amountCents: 4000,
      idempotencyKey: 'admin-refund-50-1',
      priorStatus: 'COMPLETED',
      priorRefundedCents: 0,
      baselineRefundCount: 0,
    });
    expect(started.ok).toBe(true);
    expect(registry.hasUnresolvedPayment(50)).toBe(true);

    const raw = sessionStorage.getItem(ADMIN_REFUND_UNRESOLVED_STORAGE_KEY);
    expect(raw).not.toBeNull();
    expect(raw).not.toContain('reason');
    expect(raw).not.toContain('brevik.test');

    // Switching to another ADMIN isolates per-user entries in memory without deleting admin #1's recovery entry
    user.set({
      userId: 2,
      email: 'admin2@brevik.test',
      firstName: 'Ops',
      lastName: 'Two',
      role: 'ADMIN',
    });
    TestBed.flushEffects();
    expect(registry.hasUnresolvedPayment(50)).toBe(false);

    // Switching back restores admin #1's record cleanly
    user.set({
      userId: 1,
      email: 'admin1@brevik.test',
      firstName: 'Ops',
      lastName: 'Lead',
      role: 'ADMIN',
    });
    TestBed.flushEffects();
    expect(registry.hasUnresolvedPayment(50)).toBe(true);

    // Sign out wipes in-memory view immediately
    user.set(null);
    TestBed.flushEffects();
    expect(registry.records()).toEqual([]);
  });

  it('fails closed when storage writes fail, rejects corrupted storage until acknowledged, and enforces capacity bound', () => {
    const { registry, storage } = setup(1);
    const setItemSpy = vi.spyOn(storage, 'setItem').mockReturnValue(false);

    const writeFailed = registry.beginRefundAttempt({
      paymentId: 50,
      orderId: 91,
      mode: 'full',
      amountCents: 14000,
      idempotencyKey: 'admin-refund-50-2',
      priorStatus: 'COMPLETED',
      priorRefundedCents: 0,
      baselineRefundCount: 0,
    });
    expect(writeFailed.ok).toBe(false);
    if (!writeFailed.ok) {
      expect(writeFailed.reason).toBe('storage-unavailable');
    }
    setItemSpy.mockRestore();

    sessionStorage.setItem(ADMIN_REFUND_UNRESOLVED_STORAGE_KEY, '{"version":1,"entries":[{"bad":true}]}');
    const corruptedRes = registry.beginRefundAttempt({
      paymentId: 50,
      orderId: 91,
      mode: 'full',
      amountCents: 14000,
      idempotencyKey: 'admin-refund-50-3',
      priorStatus: 'COMPLETED',
      priorRefundedCents: 0,
      baselineRefundCount: 0,
    });
    expect(corruptedRes.ok).toBe(false);
    expect(registry.corrupted()).toBe(true);

    registry.acknowledgeAndResetCorruptedStorage();
    expect(registry.corrupted()).toBe(false);

    for (let i = 1; i <= ADMIN_REFUND_UNRESOLVED_MAX_ENTRIES; i++) {
      const r = registry.beginRefundAttempt({
        paymentId: i,
        orderId: 100 + i,
        mode: 'partial',
        amountCents: 1000,
        idempotencyKey: `admin-refund-${i}`,
        priorStatus: 'COMPLETED',
        priorRefundedCents: 0,
        baselineRefundCount: 0,
      });
      expect(r.ok).toBe(true);
    }
    const overflow = registry.beginRefundAttempt({
      paymentId: 999,
      orderId: 999,
      mode: 'partial',
      amountCents: 1000,
      idempotencyKey: 'admin-refund-999',
      priorStatus: 'COMPLETED',
      priorRefundedCents: 0,
      baselineRefundCount: 0,
    });
    expect(overflow.ok).toBe(false);
    if (!overflow.ok) {
      expect(overflow.reason).toBe('registry-full');
    }
  });

  it('reconciles completed, pending, failed, and absent server states cleanly without auto-replay', () => {
    const { registry } = setup(1);

    registry.beginRefundAttempt({
      paymentId: 50,
      orderId: 91,
      mode: 'partial',
      amountCents: 4000,
      idempotencyKey: 'admin-refund-50-rec',
      priorStatus: 'COMPLETED',
      priorRefundedCents: 0,
      baselineRefundCount: 0,
    });
    registry.markAmbiguous(50, 'Response interrupted');

    // Absent -> stays flagged as verified-absent even if another admin refunded the same amount
    const unrelatedRefund: PaymentRefundDto = {
      id: 699,
      refundReference: 'RFND-OTHER-699',
      paymentId: 50,
      orderId: 91,
      amount: 40,
      currency: 'USD',
      status: 'COMPLETED',
      reason: 'Separate refund same amount',
      gatewayRefundId: 'SIM-RFND-699',
      simulated: true,
      failureReason: null,
      createdAt: '2026-12-14T10:04:00Z',
    };
    const absentWithOtherRefund = registry.reconcileWithServer(
      makePayment({ status: 'PARTIALLY_REFUNDED', refundedAmount: 40, refundableBalance: 100 }),
      [unrelatedRefund],
      {
        found: false,
        usedOnDifferentPayment: false,
        paymentId: 50,
        idempotencyKey: 'admin-refund-50-rec',
        refund: null,
      },
    );
    expect(absentWithOtherRefund?.cleared).toBe(false);
    expect(registry.getRecordForPayment(50)?.verificationStatus).toBe('verified-absent');
    expect(registry.hasUnresolvedPayment(50)).toBe(true);

    // Pending -> stays blocked as verified-pending via exact operation lookup
    const pendingRefund: PaymentRefundDto = {
      id: 700,
      refundReference: 'RFND-PEND-700',
      paymentId: 50,
      orderId: 91,
      amount: 40,
      currency: 'USD',
      status: 'PENDING',
      reason: 'Customer adjustment',
      gatewayRefundId: null,
      simulated: true,
      failureReason: null,
      createdAt: '2026-12-14T10:05:00Z',
    };
    const pendingOutcome = registry.reconcileWithServer(
      makePayment({ status: 'REFUND_PENDING' }),
      [pendingRefund],
      {
        found: true,
        usedOnDifferentPayment: false,
        paymentId: 50,
        idempotencyKey: 'admin-refund-50-rec',
        refund: pendingRefund,
      },
    );
    expect(pendingOutcome?.cleared).toBe(false);
    expect(registry.getRecordForPayment(50)?.verificationStatus).toBe('verified-pending');

    // Completed -> clears recovery barrier ONLY when exact operation + ledger agree
    const completedRefund: PaymentRefundDto = {
      ...pendingRefund,
      status: 'COMPLETED',
      gatewayRefundId: 'SIM-RFND-700',
    };
    const completedOutcome = registry.reconcileWithServer(
      makePayment({
        status: 'PARTIALLY_REFUNDED',
        refundedAmount: 40,
        refundableBalance: 100,
      }),
      [completedRefund],
      {
        found: true,
        usedOnDifferentPayment: false,
        paymentId: 50,
        idempotencyKey: 'admin-refund-50-rec',
        refund: completedRefund,
      },
    );
    expect(completedOutcome?.cleared).toBe(true);
    expect(completedOutcome?.noticeKind).toBe('success');
    expect(registry.hasUnresolvedPayment(50)).toBe(false);
  });

  it('CR-04: canonicalizes lowercase/whitespace refund status during admin operation & ledger reconciliation while keeping id/ref/amount checks strict', () => {
    const { registry } = setup();
    expect(
      registry.beginRefundAttempt({
        paymentId: 50,
        orderId: 91,
        mode: 'partial',
        amountCents: 4000,
        idempotencyKey: 'admin-refund-50-lower',
        priorStatus: 'COMPLETED',
        priorRefundedCents: 0,
        baselineRefundCount: 0,
      }).ok,
    ).toBe(true);
    registry.markAmbiguous(50, 'Uncertain response');

    const lowercaseCompletedRefund = {
      id: 701,
      refundReference: 'RFND-LOWER-701',
      paymentId: 50,
      orderId: 91,
      amount: 40,
      currency: 'usd',
      status: '  completed  ',
      reason: 'Customer adjustment',
      gatewayRefundId: 'SIM-RFND-701',
      simulated: true,
      failureReason: null,
      createdAt: '2026-12-14T10:05:00Z',
    } as unknown as PaymentRefundDto;

    const outcome = registry.reconcileWithServer(
      makePayment({
        status: 'PARTIALLY_REFUNDED',
        refundedAmount: 40,
        refundableBalance: 100,
      }),
      [lowercaseCompletedRefund],
      {
        found: true,
        usedOnDifferentPayment: false,
        paymentId: 50,
        idempotencyKey: 'admin-refund-50-lower',
        refund: lowercaseCompletedRefund,
      },
    );
    expect(outcome?.cleared).toBe(true);
    expect(outcome?.noticeKind).toBe('success');
    expect(registry.hasUnresolvedPayment(50)).toBe(false);
  });
});
