import { provideZonelessChangeDetection } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { EmptyState } from './empty-state';

describe('EmptyState', () => {
  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [EmptyState],
      providers: [provideZonelessChangeDetection()],
    }).compileComponents();
  });

  it('renders title, description, optional icon, and emits actionClick on CTA press', async () => {
    const fixture = TestBed.createComponent(EmptyState);
    let actionTriggered = 0;
    fixture.componentRef.setInput('title', 'No matching products');
    fixture.componentRef.setInput('description', 'Adjust category filters or clear your search.');
    fixture.componentRef.setInput('actionLabel', 'Reset Filters');
    fixture.componentInstance.actionClick.subscribe(() => {
      actionTriggered += 1;
    });
    await fixture.whenStable();

    const el = fixture.nativeElement as HTMLElement;
    expect(el.querySelector('h2')?.textContent?.trim()).toBe('No matching products');
    expect(el.querySelector('.ui-empty-state__description')?.textContent?.trim()).toContain(
      'Adjust category filters',
    );
    (el.querySelector('app-button button') as HTMLButtonElement).click();
    expect(actionTriggered).toBe(1);
  });
});
