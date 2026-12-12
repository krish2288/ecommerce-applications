import { OverlayContainer } from '@angular/cdk/overlay';
import { Component, computed, provideZonelessChangeDetection, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { of } from 'rxjs';
import { vi } from 'vitest';
import { ApiClient } from '../../../core/api/api-client';
import { AuthUser } from '../../../core/auth/auth.model';
import { AuthService } from '../../../core/auth/auth.service';
import { AuthStore } from '../../../core/auth/auth.store';
import { CategoryStore } from '../../../features/catalog/data/category.store';
import { OverlayScrollLockService } from '../../../shared/ui/internal/overlay/overlay-scroll-lock.service';
import { MobileNavigation } from './mobile-navigation';

@Component({ standalone: true, template: '' })
class DummyRouteComponent {}

describe('MobileNavigation', () => {
  afterEach(() => {
    TestBed.inject(OverlayScrollLockService).releaseAll();
    TestBed.inject(OverlayContainer).ngOnDestroy();
  });

  it('renders categories and role-aware links inside drawer and emits close when link is clicked', async () => {
    const isAuthSig = signal(true);
    const epochSig = signal(1);
    const userSig = signal<AuthUser | null>({
      userId: 1,
      email: 'admin@brevik.test',
      firstName: 'Nadia',
      lastName: 'Sol',
      role: 'ADMIN',
    });

    const getSpy = vi.fn().mockImplementation((endpoint: string) => {
      if (endpoint === '/categories') {
        return of({
          success: true,
          message: 'OK',
          data: [
            {
              id: 5,
              name: 'Electronics',
              description: null,
              status: 'ACTIVE',
              createdAt: '2026-05-01T00:00:00Z',
            },
          ],
          timestamp: '',
        });
      }
      return of({ success: true, message: 'OK', data: { count: 2 }, timestamp: '' });
    });

    await TestBed.configureTestingModule({
      imports: [MobileNavigation],
      providers: [
        provideZonelessChangeDetection(),
        provideRouter([{ path: '**', component: DummyRouteComponent }]),
        { provide: ApiClient, useValue: { get: getSpy } },
        {
          provide: AuthStore,
          useValue: {
            isAuthenticated: computed(() => isAuthSig()),
            isAdmin: computed(() => userSig()?.role === 'ADMIN'),
            sessionEpoch: epochSig.asReadonly(),
            user: userSig.asReadonly(),
          },
        },
        { provide: AuthService, useValue: { logout: vi.fn() } },
      ],
    }).compileComponents();

    TestBed.inject(CategoryStore).loadCategories();

    const fixture = TestBed.createComponent(MobileNavigation);
    fixture.componentRef.setInput('open', true);
    await fixture.whenStable();
    await new Promise((r) => setTimeout(r, 0));
    await fixture.whenStable();

    const overlayContainer = TestBed.inject(OverlayContainer);
    const panel = overlayContainer.getContainerElement().querySelector('section.ui-drawer') as HTMLElement;
    expect(panel).toBeTruthy();
    expect(panel.textContent).toContain('Electronics');
    expect(panel.textContent).toContain('Admin Workspace');

    const closeEvents: boolean[] = [];
    fixture.componentInstance.openChange.subscribe((v) => closeEvents.push(v));

    const firstCategoryLink = panel.querySelector('a.mobile-nav__link') as HTMLAnchorElement;
    firstCategoryLink.click();
    await fixture.whenStable();
    expect(closeEvents.length).toBeGreaterThanOrEqual(1);
    expect(closeEvents.every((v) => v === false)).toBe(true);

    fixture.destroy();
  });
});
