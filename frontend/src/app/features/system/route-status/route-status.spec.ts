import { provideZonelessChangeDetection } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { ActivatedRoute, convertToParamMap, provideRouter } from '@angular/router';
import { BehaviorSubject } from 'rxjs';
import { RouteStatus } from './route-status';

describe('RouteStatus', () => {
  it('renders scheduled notice metadata and query context honestly', async () => {
    const data$ = new BehaviorSubject({
      kind: 'upcoming',
      eyebrow: 'CATALOG SEARCH',
      title: 'Search & Filtering',
      description: 'Scheduled for Phase 9.6 catalog discovery.',
      scheduledPhase: 'Phase 9.6',
      primaryActionLabel: 'Browse Storefront Home',
      primaryActionRoute: '/',
    });
    const queryParamMap$ = new BehaviorSubject(
      convertToParamMap({ q: 'headphones', categoryId: '3' }),
    );

    await TestBed.configureTestingModule({
      imports: [RouteStatus],
      providers: [
        provideZonelessChangeDetection(),
        provideRouter([]),
        {
          provide: ActivatedRoute,
          useValue: {
            data: data$.asObservable(),
            queryParamMap: queryParamMap$.asObservable(),
          },
        },
      ],
    }).compileComponents();

    const fixture = TestBed.createComponent(RouteStatus);
    await fixture.whenStable();

    const el = fixture.nativeElement as HTMLElement;
    expect(el.querySelector('h1')?.textContent?.trim()).toBe('Search & Filtering');
    expect(el.textContent).toContain('Phase 9.6');
    expect(el.textContent).toContain('headphones');
    expect(el.textContent).toContain('#3');
  });
});
