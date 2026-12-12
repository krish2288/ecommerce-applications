import { provideZonelessChangeDetection } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { ErrorState } from './error-state';

describe('ErrorState', () => {
  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [ErrorState],
      providers: [provideZonelessChangeDetection()],
    }).compileComponents();
  });

  it('announces error via role=alert and emits retry only upon explicit user click', async () => {
    const fixture = TestBed.createComponent(ErrorState);
    let retries = 0;
    fixture.componentRef.setInput('title', 'Catalog unavailable');
    fixture.componentRef.setInput('message', 'Please try again in a moment.');
    fixture.componentInstance.retry.subscribe(() => {
      retries += 1;
    });
    await fixture.whenStable();

    const alertEl = fixture.nativeElement.querySelector('[role="alert"]') as HTMLElement;
    expect(alertEl).not.toBeNull();
    expect(retries).toBe(0);

    (alertEl.querySelector('app-button button') as HTMLButtonElement).click();
    expect(retries).toBe(1);

    fixture.componentRef.setInput('retrying', true);
    await fixture.whenStable();
    (alertEl.querySelector('app-button button') as HTMLButtonElement).click();
    expect(retries).toBe(1);
  });
});
