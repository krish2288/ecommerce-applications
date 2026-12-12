import { OverlayContainer } from '@angular/cdk/overlay';
import { Component, provideZonelessChangeDetection } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { Dropdown, DropdownActionItem, DropdownItem } from './dropdown';

@Component({
  standalone: true,
  imports: [Dropdown],
  template: `
    <app-dropdown
      triggerLabel="Account Actions"
      [items]="items"
      (itemSelected)="selected = $event"
    />
  `,
})
class DropdownHostComponent {
  readonly items: readonly DropdownItem<string>[] = [
    { id: 'profile', label: 'Profile Settings', icon: 'user', value: 'profile' },
    { id: 'locked', label: 'Export Locked', disabled: true, value: 'locked' },
    { kind: 'separator', id: 'sep-1' },
    { id: 'signout', label: 'Sign Out', destructive: true, value: 'signout' },
  ];
  selected: DropdownActionItem<string> | null = null;
}

describe('Dropdown', () => {
  let overlayContainer: OverlayContainer;

  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [DropdownHostComponent],
      providers: [provideZonelessChangeDetection()],
    }).compileComponents();
    overlayContainer = TestBed.inject(OverlayContainer);
  });

  afterEach(() => {
    overlayContainer.ngOnDestroy();
  });

  it('opens menu, supports ArrowDown skipping disabled items/separators, emits action, and restores focus', async () => {
    const fixture = TestBed.createComponent(DropdownHostComponent);
    await fixture.whenStable();

    const trigger = fixture.nativeElement.querySelector('button.ui-dropdown-trigger') as HTMLButtonElement;
    trigger.focus();
    trigger.click();
    await fixture.whenStable();
    await new Promise((r) => setTimeout(r, 0));

    expect(trigger.getAttribute('aria-expanded')).toBe('true');

    const menu = overlayContainer.getContainerElement().querySelector('[role="menu"]') as HTMLElement;
    const menuItems = Array.from(menu.querySelectorAll('[role="menuitem"]')) as HTMLButtonElement[];
    expect(menuItems.length).toBe(3);
    expect(document.activeElement).toBe(menuItems[0]);

    // ArrowDown must skip disabled item index 1 and focus index 2 ('Sign Out')
    menu.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }));
    expect(document.activeElement).toBe(menuItems[2]);
    expect(menuItems[2].classList).toContain('ui-dropdown-menu__item--destructive');

    menuItems[2].click();
    await fixture.whenStable();
    await new Promise((r) => setTimeout(r, 0));

    expect(fixture.componentInstance.selected?.id).toBe('signout');
    expect(trigger.getAttribute('aria-expanded')).toBe('false');
    expect(document.activeElement).toBe(trigger);
  });

  it('closes on Escape and backdrop outside click cleanly', async () => {
    const fixture = TestBed.createComponent(DropdownHostComponent);
    await fixture.whenStable();

    const trigger = fixture.nativeElement.querySelector('button.ui-dropdown-trigger') as HTMLButtonElement;
    trigger.click();
    await fixture.whenStable();
    await new Promise((r) => setTimeout(r, 0));

    const menu = overlayContainer.getContainerElement().querySelector('[role="menu"]') as HTMLElement;
    menu.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    await fixture.whenStable();
    expect(overlayContainer.getContainerElement().querySelector('[role="menu"]')).toBeNull();
    expect(trigger.getAttribute('aria-expanded')).toBe('false');

    trigger.click();
    await fixture.whenStable();
    await new Promise((r) => setTimeout(r, 0));
    const backdrop = overlayContainer.getContainerElement().querySelector('.cdk-overlay-backdrop') as HTMLElement;
    backdrop.click();
    await fixture.whenStable();
    expect(overlayContainer.getContainerElement().querySelector('[role="menu"]')).toBeNull();
  });
});
