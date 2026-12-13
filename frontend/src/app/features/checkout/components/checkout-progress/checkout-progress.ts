import { ChangeDetectionStrategy, Component, input } from '@angular/core';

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
          [class.checkout-progress__step--current]="activeStep() === 3"
          [class.checkout-progress__step--done]="activeStep() > 3"
          [attr.aria-current]="activeStep() === 3 ? 'step' : null"
        >
          <span class="checkout-progress__num tabular-nums">3</span>
          <span class="checkout-progress__label">Payment</span>
        </li>
        <li
          class="checkout-progress__step"
          [class.checkout-progress__step--current]="activeStep() === 4"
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
}
