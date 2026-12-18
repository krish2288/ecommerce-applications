import { computed, provideZonelessChangeDetection, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { vi } from 'vitest';
import { AuthUser, UserProfile } from '../../../../core/auth/auth.model';
import { AuthStore } from '../../../../core/auth/auth.store';
import { ProfileLoadStatus, ProfileStore } from '../../../account/data/profile.store';
import { ShippingAddressForm } from './shipping-address-form';

describe('ShippingAddressForm', () => {
  it('prefills pristine contact fields from profile without overwriting user edits and enforces 500-char limit', async () => {
    const isAuthSig = signal(true);
    const userSig = signal<AuthUser | null>({
      userId: 10,
      email: 'aria@brevik.test',
      firstName: 'Aria',
      lastName: 'Kerr',
      role: 'CUSTOMER',
    });
    const profileSig = signal<UserProfile | null>(null);
    const profileStatusSig = signal<ProfileLoadStatus>('idle');

    TestBed.configureTestingModule({
      imports: [ShippingAddressForm],
      providers: [
        provideZonelessChangeDetection(),
        {
          provide: AuthStore,
          useValue: {
            isAuthenticated: computed(() => isAuthSig()),
            user: userSig.asReadonly(),
          },
        },
        {
          provide: ProfileStore,
          useValue: {
            profile: profileSig.asReadonly(),
            status: profileStatusSig.asReadonly(),
            loadProfile: vi.fn(),
          },
        },
      ],
    });

    const fixture = TestBed.createComponent(ShippingAddressForm);
    const emitted: { valid: boolean; serializedAddress: string }[] = [];
    fixture.componentInstance.addressStateChange.subscribe((e) => emitted.push(e));
    await fixture.whenStable();

    const form = fixture.componentInstance.form;
    expect(form.controls.fullName.value).toBe('Aria Kerr');

    // User manually types custom phone before async profile arrives
    form.controls.phone.setValue('+44 20 7946 0011');
    form.controls.phone.markAsDirty();
    profileSig.set({
      id: 10,
      firstName: 'Aria',
      lastName: 'Kerr',
      email: 'aria@brevik.test',
      phone: '+1 555 000 0000',
      role: 'CUSTOMER',
      status: 'ACTIVE',
      createdAt: '2026-01-01T00:00:00Z',
    });
    TestBed.flushEffects();
    await fixture.whenStable();

    expect(form.controls.phone.value).toBe('+44 20 7946 0011');

    // Complete required address fields cleanly
    form.patchValue({
      addressLine1: '420 Mercer Street',
      addressLine2: 'Suite 6B',
      city: 'New York',
      stateRegion: 'NY',
      postalCode: '10013',
      country: 'United States',
    });
    await fixture.whenStable();

    const latestValid = emitted.at(-1);
    expect(latestValid?.valid).toBe(true);
    expect(latestValid?.serializedAddress).toContain('420 Mercer Street');

    // Explicit Review Shipping Address shows confirmation, then subsequent edit clears it and invalidates readiness
    const el = fixture.nativeElement as HTMLElement;
    expect(el.querySelector('.shipping-card__footer')?.textContent).toContain('Review Shipping Address');
    expect(fixture.componentInstance.validateForReview()).toBe(true);
    await fixture.whenStable();
    expect(el.querySelector('.shipping-card__confirmed')?.textContent).toContain(
      'postal deliverability is not checked here',
    );

    form.controls.city.setValue('');
    await fixture.whenStable();
    expect(emitted.at(-1)?.valid).toBe(false);
    expect(el.querySelector('.shipping-card__confirmed')).toBeNull();
    expect(el.querySelector('.shipping-card__alert')).toBeTruthy();

    // Exceed 500 chars serialized total via max individual lines
    form.controls.addressLine1.setValue('A'.repeat(150));
    form.controls.addressLine2.setValue('B'.repeat(120));
    form.controls.city.setValue('C'.repeat(80));
    form.controls.stateRegion.setValue('D'.repeat(80));
    form.controls.country.setValue('E'.repeat(80));
    await fixture.whenStable();

    expect(fixture.componentInstance.validateForReview()).toBe(false);
    await fixture.whenStable();
    expect(
      (fixture.nativeElement as HTMLElement).querySelector('.shipping-card__alert')?.textContent,
    ).toContain('500-character');

    // Logout clears sensitive in-memory shipping fields immediately
    isAuthSig.set(false);
    userSig.set(null);
    TestBed.flushEffects();
    await fixture.whenStable();
    expect(form.controls.addressLine1.value).toBe('');
    expect(form.controls.phone.value).toBe('');
    expect(form.controls.country.value).toBe('India');
  });
});
