import {
  ChangeDetectionStrategy,
  Component,
  computed,
  effect,
  inject,
  input,
  OnInit,
  output,
  signal,
  untracked,
} from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { FormControl, FormGroup, ReactiveFormsModule, Validators } from '@angular/forms';
import { AuthStore } from '../../../../core/auth/auth.store';
import { Button } from '../../../../shared/ui/button/button';
import { Input } from '../../../../shared/ui/input/input';
import { ProfileStore } from '../../../account/data/profile.store';
import { serializeShippingAddress } from '../../data/checkout-query.utils';
import {
  SHIPPING_ADDRESS_MAX_LENGTH,
  ShippingAddressFormValue,
} from '../../data/checkout.model';

const PHONE_PATTERN = /^[+]?[\d\s().-]{7,25}$/;

@Component({
  selector: 'app-shipping-address-form',
  standalone: true,
  imports: [ReactiveFormsModule, Input, Button],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './shipping-address-form.html',
  styleUrl: './shipping-address-form.scss',
})
export class ShippingAddressForm implements OnInit {
  private readonly authStore = inject(AuthStore);
  private readonly profileStore = inject(ProfileStore);

  readonly locked = input<boolean>(false);

  readonly addressStateChange = output<{
    readonly valid: boolean;
    readonly serializedAddress: string;
  }>();

  protected readonly maxSerializedLength = SHIPPING_ADDRESS_MAX_LENGTH;
  protected readonly validationAttempted = signal(false);
  protected readonly reviewConfirmed = signal(false);

  readonly form = new FormGroup({
    fullName: new FormControl('', {
      nonNullable: true,
      validators: [Validators.required, Validators.minLength(2), Validators.maxLength(100)],
    }),
    phone: new FormControl('', {
      nonNullable: true,
      validators: [
        Validators.required,
        Validators.maxLength(30),
        Validators.pattern(PHONE_PATTERN),
      ],
    }),
    addressLine1: new FormControl('', {
      nonNullable: true,
      validators: [Validators.required, Validators.minLength(3), Validators.maxLength(150)],
    }),
    addressLine2: new FormControl('', {
      nonNullable: true,
      validators: [Validators.maxLength(120)],
    }),
    city: new FormControl('', {
      nonNullable: true,
      validators: [Validators.required, Validators.minLength(2), Validators.maxLength(80)],
    }),
    stateRegion: new FormControl('', {
      nonNullable: true,
      validators: [Validators.required, Validators.minLength(2), Validators.maxLength(80)],
    }),
    postalCode: new FormControl('', {
      nonNullable: true,
      validators: [Validators.required, Validators.minLength(2), Validators.maxLength(24)],
    }),
    country: new FormControl('United States', {
      nonNullable: true,
      validators: [Validators.required, Validators.minLength(2), Validators.maxLength(80)],
    }),
  });

  private readonly formSnapshot = signal<ShippingAddressFormValue>(this.form.getRawValue());
  private readonly formControlsValid = signal(this.form.valid);

  protected readonly serializedPreview = computed(() =>
    serializeShippingAddress(this.formSnapshot()),
  );
  protected readonly serializedLength = computed(() => this.serializedPreview().length);
  protected readonly serializedTooLong = computed(
    () => this.serializedLength() > SHIPPING_ADDRESS_MAX_LENGTH,
  );

  protected readonly isOverallValid = computed(
    () =>
      this.formControlsValid() &&
      this.serializedLength() > 0 &&
      !this.serializedTooLong(),
  );

  constructor() {
    this.form.valueChanges.pipe(takeUntilDestroyed()).subscribe(() => {
      this.reviewConfirmed.set(false);
      this.syncOutputState();
    });

    // Clear on logout / user switch; prefill pristine empty name/phone once from profile/auth.
    effect(() => {
      const authenticated = this.authStore.isAuthenticated();
      const user = this.authStore.user();
      const profile = this.profileStore.profile();

      untracked(() => {
        if (!authenticated || !user) {
          this.validationAttempted.set(false);
          this.reviewConfirmed.set(false);
          this.form.reset(
            {
              fullName: '',
              phone: '',
              addressLine1: '',
              addressLine2: '',
              city: '',
              stateRegion: '',
              postalCode: '',
              country: 'United States',
            },
            { emitEvent: false },
          );
          this.form.markAsPristine();
          this.form.markAsUntouched();
          this.syncOutputState();
          return;
        }

        const fullNameCtrl = this.form.controls.fullName;
        if (fullNameCtrl.pristine && !fullNameCtrl.value.trim()) {
          const first = profile?.firstName ?? user.firstName ?? '';
          const last = profile?.lastName ?? user.lastName ?? '';
          const combined = `${first} ${last}`.trim();
          if (combined) {
            fullNameCtrl.setValue(combined, { emitEvent: true });
            fullNameCtrl.markAsPristine();
          }
        }

        const phoneCtrl = this.form.controls.phone;
        if (phoneCtrl.pristine && !phoneCtrl.value.trim() && profile?.phone?.trim()) {
          phoneCtrl.setValue(profile.phone.trim(), { emitEvent: true });
          phoneCtrl.markAsPristine();
        }
      });
    });
  }

  ngOnInit(): void {
    if (this.authStore.isAuthenticated() && this.profileStore.status() === 'idle') {
      this.profileStore.loadProfile();
    }
    this.syncOutputState();
  }

  validateForReview(): boolean {
    if (this.locked()) {
      return this.isOverallValid();
    }
    this.validationAttempted.set(true);
    this.form.markAllAsTouched();
    this.syncOutputState();
    const valid = this.isOverallValid();
    this.reviewConfirmed.set(valid);
    return valid;
  }

  protected controlError(
    controlName: keyof ShippingAddressFormValue,
    label: string,
  ): string | null {
    const ctrl = this.form.controls[controlName];
    if (!ctrl.invalid || (!ctrl.dirty && !ctrl.touched && !this.validationAttempted())) {
      return null;
    }
    if (ctrl.hasError('required')) {
      return `${label} is required.`;
    }
    if (ctrl.hasError('minlength')) {
      return `${label} is too short.`;
    }
    if (ctrl.hasError('maxlength')) {
      return `${label} exceeds its maximum length.`;
    }
    if (ctrl.hasError('pattern')) {
      return `Enter a valid ${label.toLowerCase()}.`;
    }
    return `Enter a valid ${label.toLowerCase()}.`;
  }

  private syncOutputState(): void {
    const raw = this.form.getRawValue();
    this.formSnapshot.set(raw);
    this.formControlsValid.set(this.form.valid);
    const serialized = serializeShippingAddress(raw);
    const valid =
      this.form.valid &&
      serialized.length > 0 &&
      serialized.length <= SHIPPING_ADDRESS_MAX_LENGTH;
    this.addressStateChange.emit({ valid, serializedAddress: serialized });
  }
}
