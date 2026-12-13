import { ChangeDetectionStrategy, Component } from '@angular/core';

@Component({
  selector: 'app-checkout-progress',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <nav class="checkout-progress" aria-label="Checkout stages">
      <ol class="checkout-progress__list">
        <li class="checkout-progress__step checkout-progress__step--current" aria-current="step">
          <span class="checkout-progress__num tabular-nums">1</span>
          <span class="checkout-progress__label">Shipping &amp; Review</span>
        </li>
        <li class="checkout-progress__step">
          <span class="checkout-progress__num tabular-nums">2</span>
          <span class="checkout-progress__label">Order Placement</span>
        </li>
        <li class="checkout-progress__step">
          <span class="checkout-progress__num tabular-nums">3</span>
          <span class="checkout-progress__label">Payment</span>
        </li>
        <li class="checkout-progress__step">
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
export class CheckoutProgress {}
