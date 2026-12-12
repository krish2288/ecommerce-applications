import { provideZonelessChangeDetection } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { of, throwError } from 'rxjs';
import { vi } from 'vitest';
import { ApiClient } from '../../../core/api/api-client';
import { ApiError } from '../../../core/errors/api-error.model';
import { CategoryStore } from '../../../features/catalog/data/category.store';
import { CategoryMenu } from './category-menu';

describe('CategoryMenu', () => {
  it('renders active categories and retries cleanly after an error', async () => {
    const getSpy = vi
      .fn()
      .mockReturnValueOnce(
        throwError(
          () =>
            new ApiError({
              kind: 'NETWORK',
              status: 0,
              errorCode: null,
              message: 'Network timeout',
              fieldErrors: null,
              requestId: null,
              timestamp: null,
              path: '/categories',
              isNetworkError: true,
            }),
        ),
      )
      .mockReturnValueOnce(
        of({
          success: true,
          message: 'OK',
          data: [
            {
              id: 1,
              name: 'Electronics',
              description: null,
              status: 'ACTIVE',
              createdAt: '2026-05-01T00:00:00Z',
            },
            {
              id: 2,
              name: 'Books',
              description: null,
              status: 'ACTIVE',
              createdAt: '2026-05-01T00:00:00Z',
            },
          ],
          timestamp: '2026-05-01T00:00:00Z',
        }),
      );

    await TestBed.configureTestingModule({
      imports: [CategoryMenu],
      providers: [
        provideZonelessChangeDetection(),
        provideRouter([]),
        { provide: ApiClient, useValue: { get: getSpy } },
      ],
    }).compileComponents();

    const store = TestBed.inject(CategoryStore);
    store.loadCategories();

    const fixture = TestBed.createComponent(CategoryMenu);
    await fixture.whenStable();

    const el = fixture.nativeElement as HTMLElement;
    expect(el.textContent).toContain('Categories unavailable');

    const retryBtn = el.querySelector('button') as HTMLButtonElement;
    retryBtn.click();
    await fixture.whenStable();

    const links = Array.from(el.querySelectorAll('.category-nav__link')).map((a) =>
      a.textContent?.trim(),
    );
    expect(links).toEqual(['All', 'Electronics', 'Books']);
  });
});
