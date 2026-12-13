import { ChangeDetectionStrategy, Component, computed, input } from '@angular/core';

export type CheckoutStepState = 'default' | 'current' | 'done' | 'warning' | 'failed';

@Component({
  selector: 'app-checkout-progress',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <nav class="checkout-progress" aria-label="Checkout stages">
      <ol class="checkout-progress__list">
        <li
          class="checkout-progress__step"
          [class.checkout-progress__step--current]="activeStep() === 1"
          [class.checkout-progress__step--done]="activeStep() > 1"
          [attr.aria-current]="activeStep() === 1 ? 'step' : null"
        >
          <span class="checkout-progress__num tabular-nums">1</span>
          <span class="checkout-progress__label">Shipping &amp; Review</span>
        </li>
        <li
          class="checkout-progress__step"
          [class.checkout-progress__step--current]="activeStep() === 2"
          [class.checkout-progress__step--done]="activeStep() > 2"
          [attr.aria-current]="activeStep() === 2 ? 'step' : null"
        >
          <span class="checkout-progress__num tabular-nums">2</span>
          <span class="checkout-progress__label">Order Placement</span>
        </li>
        <li
          class="checkout-progress__step"
          [class.checkout-progress__step--current]="resolvedStep3() === 'current'"
          [class.checkout-progress__step--done]="resolvedStep3() === 'done'"
          [class.checkout-progress__step--warning]="resolvedStep3() === 'warning'"
          [class.checkout-progress__step--failed]="resolvedStep3() === 'failed'"
          [attr.aria-current]="activeStep() === 3 ? 'step' : null"
        >
          <span class="checkout-progress__num tabular-nums" aria-hidden="true">
            {{ resolvedStep3() === 'failed' ? '!' : '3' }}
          </span>
          <span class="checkout-progress__label">
            Payment
            @if (resolvedStep3() === 'failed') {
              <span class="checkout-progress__state-tag">(Failed)</span>
            } @else if (resolvedStep3() === 'warning') {
              <span class="checkout-progress__state-tag">(Pending)</span>
            }
          </span>
        </li>
        <li
          class="checkout-progress__step"
          [class.checkout-progress__step--current]="resolvedStep4() === 'current'"
          [class.checkout-progress__step--done]="resolvedStep4() === 'done'"
          [class.checkout-progress__step--warning]="resolvedStep4() === 'warning'"
          [class.checkout-progress__step--failed]="resolvedStep4() === 'failed'"
          [attr.aria-current]="activeStep() === 4 ? 'step' : null"
        >
          <span class="checkout-progress__num tabular-nums">4</span>
          <span class="checkout-progress__label">Confirmation</span>
        </li>
      </ol>
    </nav>
  `,
  styles: [
    `
      .checkout-progress__list {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        gap: var(--sp-2) var(--sp-5);
        list-style: none;
        margin: 0;
        padding: 0;
      }

      .checkout-progress__step {
        display: inline-flex;
        align-items: center;
        gap: var(--sp-2);
        font-size: var(--fs-body-sm);
        color: var(--text-muted);

        &--current {
          color: var(--text-primary);
          font-weight: var(--fw-semibold);

          .checkout-progress__num {
            background-color: var(--bg-obsidian);
            border-color: var(--bg-obsidian);
            color: var(--text-inverse);
          }
        }

        &--done {
          color: var(--status-success);

          .checkout-progress__num {
            border-color: var(--status-success-border);
            background-color: var(--status-success-bg);
            color: var(--status-success);
          }
        }

        &--warning {
          color: var(--status-warning);
          font-weight: var(--fw-medium);

          .checkout-progress__num {
            border-color: var(--status-warning-border);
            background-color: var(--status-warning-bg);
            color: var(--status-warning);
          }
        }

        &--failed {
          color: var(--status-error);
          font-weight: var(--fw-semibold);

          .checkout-progress__num {
            border-color: var(--status-error-border);
            background-color: var(--status-error-bg);
            color: var(--status-error);
          }
        }
      }

      .checkout-progress__state-tag {
        font-size: var(--fs-xs);
        font-weight: var(--fw-medium);
      }

      .checkout-progress__num {
        display: inline-flex;
        align-items: center;
        justify-content: center;
        width: 24px;
        height: 24px;
        border-radius: 50%;
        border: 1px solid var(--border-control);
        font-size: var(--fs-label);
        font-weight: var(--fw-semibold);
      }
    `,
  ],
})
export class CheckoutProgress {
  readonly activeStep = input<1 | 2 | 3 | 4>(1);
  readonly markFinalComplete = input<boolean>(false);
  readonly paymentStepStatus = input<CheckoutStepState>('default');
  readonly confirmationStepStatus = input<CheckoutStepState>('default');

  protected readonly resolvedStep3 = computed<CheckoutStepState>(() => {
    const explicit = this.paymentStepStatus();
    if (explicit !== 'default') {
      return explicit;
    }
    if (this.activeStep() === 3) {
      return 'current';
    }
    return this.activeStep() > 3 ? 'done' : 'default';
  });

  protected readonly resolvedStep4 = computed<CheckoutStepState>(() => {
    const explicit = this.confirmationStepStatus();
    if (explicit !== 'default') {
      return explicit;
    }
    if (this.activeStep() !== 4) {
      return 'default';
    }
    return this.markFinalComplete() ? 'done' : 'current';
  });
}
