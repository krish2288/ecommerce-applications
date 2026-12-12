import { Component, provideZonelessChangeDetection, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { Badge, BadgeVariant } from './badge';

@Component({
  standalone: true,
  imports: [Badge],
  template: `<app-badge [variant]="variant()" [prefixLabel]="prefix()">In Stock</app-badge>`,
})
class BadgeHostComponent {
  readonly variant = signal<BadgeVariant>('success');
  readonly prefix = signal<string | null>('Inventory status');
}

describe('Badge', () => {
  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [BadgeHostComponent],
      providers: [provideZonelessChangeDetection()],
    }).compileComponents();
  });

  it('renders semantic variant classes with non-color-only icon and optional screen-reader prefix', async () => {
    const fixture = TestBed.createComponent(BadgeHostComponent);
    await fixture.whenStable();

    const badge = fixture.nativeElement.querySelector('.ui-badge') as HTMLElement;
    expect(badge.classList).toContain('ui-badge--success');
    expect(badge.querySelector('app-icon')).not.toBeNull();
    expect(badge.querySelector('.sr-only')?.textContent?.trim()).toBe('Inventory status:');
    expect(badge.textContent).toContain('In Stock');

    fixture.componentRef.instance.variant.set('neutral');
    await fixture.whenStable();
    expect(badge.classList).toContain('ui-badge--neutral');
    expect(badge.querySelector('.ui-badge__dot')).not.toBeNull();
  });
});
