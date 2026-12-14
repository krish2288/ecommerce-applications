import { computed, provideZonelessChangeDetection, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { AuthUser } from '../../../core/auth/auth.model';
import { AuthStore } from '../../../core/auth/auth.store';
import { SafeStorage } from '../../../core/utils/safe-storage';
import { OrderDto } from '../../orders/data/order.model';
import {
  ADMIN_ORDER_UNRESOLVED_STORAGE_KEY,
  AdminOrderMutationRegistry,
} from './admin-order-mutation-registry.service';

function makeOrder(overrides: Partial<OrderDto> = {}): OrderDto {
  return {
    id: 55,
    orderNumber: 'ORD-55',
    customerId: 10,
    totalAmount: 100,
    taxAmount: 18,
    shippingAmount: 0,
    finalAmount: 118,
    orderStatus: 'PROCESSING',
    paymentStatus: 'COMPLETED',
    paymentClaimStatus: 'COMPLETED',
    inventoryStatus: 'CONFIRMED',
    reconciliationStatus: 'NONE',
    shippingAddress: '420 Mercer Street, NY',
    failureReason: null,
    createdAt: '2026-12-14T10:00:00Z',
    items: [],
    ...overrides,
  };
}

describe('AdminOrderMutationRegistry', () => {
  function setup(initialUserId = 1, rawSeed?: string) {
    const storeMap = new Map<string, string>();
    if (rawSeed !== undefined) {
      storeMap.set(ADMIN_ORDER_UNRESOLVED_STORAGE_KEY, rawSeed);
    }

    const userSignal = signal<AuthUser | null>(
      initialUserId > 0
        ? {
            userId: initialUserId,
            email: `admin${initialUserId}@brevik.test`,
            firstName: 'Ops',
            lastName: 'Lead',
            role: 'ADMIN',
          }
        : null,
    );
    const epochSignal = signal(1);

    TestBed.configureTestingModule({
      providers: [
        provideZonelessChangeDetection(),
        AdminOrderMutationRegistry,
        {
          provide: AuthStore,
          useValue: {
            isAuthenticated: computed(() => userSignal() !== null),
            isAdmin: computed(() => userSignal()?.role === 'ADMIN'),
            user: userSignal.asReadonly(),
            sessionEpoch: epochSignal.asReadonly(),
          },
        },
        {
          provide: SafeStorage,
          useValue: {
            getItem: (k: string) => storeMap.get(k) ?? null,
            setItem: (k: string, v: string) => {
              storeMap.set(k, v);
              return true;
            },
            removeItem: (k: string) => {
              storeMap.delete(k);
              return true;
            },
          },
        },
      ],
    });

    const registry = TestBed.inject(AdminOrderMutationRegistry);
    TestBed.flushEffects();
    return { registry, storeMap, userSignal, epochSignal };
  }

  it('stores minimal recovery metadata without PII and promotes interrupted entries on restore', () => {
    const { registry, storeMap } = setup(1);
    const began = registry.beginTransition(55, 'advance', 'CONFIRMED', 'PROCESSING');
    expect(began.ok).toBe(true);

    const raw = storeMap.get(ADMIN_ORDER_UNRESOLVED_STORAGE_KEY) ?? '';
    expect(raw).not.toContain('Mercer');
    expect(raw).not.toContain('brevik.test');
    expect(registry.hasUnresolvedOrder(55)).toBe(true);

    // Reconcile when server confirms target status
    expect(registry.reconcileWithServerOrder(makeOrder({ orderStatus: 'PROCESSING' }))).toBe(
      'confirmed',
    );
    expect(registry.hasUnresolvedOrder(55)).toBe(false);
    expect(storeMap.has(ADMIN_ORDER_UNRESOLVED_STORAGE_KEY)).toBe(false);
  });

  it('isolates unresolved markers across admin users and detects corrupted storage safely', () => {
    const seed = JSON.stringify({
      version: 1,
      entries: [
        {
          version: 1,
          userId: 1,
          orderId: 55,
          action: 'advance',
          previousStatus: 'CONFIRMED',
          targetStatus: 'PROCESSING',
          state: 'in-flight',
          updatedAtEpochMs: Date.now(),
        },
      ],
    });
    const { registry, userSignal, epochSignal } = setup(1, seed);
    expect(registry.hasUnresolvedOrder(55)).toBe(true);
    expect(registry.records()[0]?.state).toBe('ambiguous');

    // Switch to admin #2 -> admin #1 entry hidden without leaking
    userSignal.set({
      userId: 2,
      email: 'admin2@brevik.test',
      firstName: 'Second',
      lastName: 'Admin',
      role: 'ADMIN',
    });
    epochSignal.set(2);
    TestBed.flushEffects();
    expect(registry.hasUnresolvedOrder(55)).toBe(false);
    expect(registry.records().length).toBe(0);
  });

  it('detects corrupted recovery storage and requires explicit acknowledgment reset', () => {
    const corrupted = setup(1, '{bad-json');
    expect(corrupted.registry.corrupted()).toBe(true);
    expect(
      corrupted.registry.beginTransition(56, 'advance', 'CONFIRMED', 'PROCESSING').ok,
    ).toBe(false);
    expect(corrupted.registry.acknowledgeAndResetCorruptedStorage()).toBe(true);
    expect(corrupted.registry.corrupted()).toBe(false);
  });
});
