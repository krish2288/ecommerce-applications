import { provideZonelessChangeDetection } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { of, Subject, throwError } from 'rxjs';
import { vi } from 'vitest';
import { ApiClient } from '../../../core/api/api-client';
import { ApiResponse } from '../../../core/api/api-response.model';
import { ApiError } from '../../../core/errors/api-error.model';
import { CategoryDto } from './category.model';
import { CategoryStore } from './category.store';

describe('CategoryStore', () => {
  const sampleCategories: CategoryDto[] = [
    {
      id: 1,
      name: 'Electronics',
      description: 'Audio, precision computing, and portable gear',
      status: 'ACTIVE',
      createdAt: '2026-01-10T10:00:00Z',
    },
    {
      id: 2,
      name: 'Archived Line',
      description: null,
      status: 'INACTIVE',
      createdAt: '2026-01-01T10:00:00Z',
    },
    {
      id: 3,
      name: 'Home & Kitchen',
      description: 'Architectural objects for living spaces',
      status: 'ACTIVE',
      createdAt: '2026-01-11T10:00:00Z',
    },
  ];

  function setup(getImpl: ReturnType<typeof vi.fn>) {
    TestBed.configureTestingModule({
      providers: [
        provideZonelessChangeDetection(),
        {
          provide: ApiClient,
          useValue: { get: getImpl },
        },
      ],
    });
    return TestBed.inject(CategoryStore);
  }

  it('loads categories from /categories and exposes active entries only', () => {
    const response: ApiResponse<readonly CategoryDto[]> = {
      success: true,
      message: 'OK',
      data: sampleCategories,
      timestamp: '2026-05-01T00:00:00Z',
    };
    const getSpy = vi.fn().mockReturnValue(of(response));
    const store = setup(getSpy);

    store.loadCategories();
    store.loadCategories(); // Deduplicated once loaded

    expect(getSpy).toHaveBeenCalledTimes(1);
    expect(getSpy).toHaveBeenCalledWith('/categories');
    expect(store.status()).toBe('loaded');
    expect(store.activeCategories().map((c) => c.name)).toEqual([
      'Electronics',
      'Home & Kitchen',
    ]);
  });

  it('prevents concurrent duplicate requests while loading and supports force retry after error', () => {
    const pending$ = new Subject<ApiResponse<readonly CategoryDto[]>>();
    const getSpy = vi
      .fn()
      .mockReturnValueOnce(
        throwError(
          () =>
            new ApiError({
              kind: 'NETWORK',
              status: 0,
              errorCode: null,
              message: 'Gateway unreachable',
              fieldErrors: null,
              requestId: null,
              timestamp: null,
              path: '/categories',
              isNetworkError: true,
            }),
        ),
      )
      .mockReturnValueOnce(pending$.asObservable());

    const store = setup(getSpy);
    store.loadCategories();

    expect(store.status()).toBe('error');
    expect(store.errorMessage()).toBe('Gateway unreachable');
    expect(store.activeCategories()).toEqual([]);

    store.loadCategories();
    store.loadCategories(true); // Ignored while in-flight
    expect(getSpy).toHaveBeenCalledTimes(2);
    expect(store.isLoading()).toBe(true);

    pending$.next({
      success: true,
      message: 'OK',
      data: [sampleCategories[0]],
      timestamp: '2026-05-01T00:00:00Z',
    });
    pending$.complete();

    expect(store.status()).toBe('loaded');
    expect(store.activeCategories().length).toBe(1);
  });

  it('synchronizes authoritative category updates and invalidates cache cleanly', () => {
    const getSpy = vi.fn().mockReturnValue(
      of({
        success: true,
        message: 'OK',
        data: sampleCategories,
        timestamp: '2026-05-01T00:00:00Z',
      }),
    );
    const store = setup(getSpy);

    store.loadCategories();
    expect(getSpy).toHaveBeenCalledTimes(1);

    const renamed = [
      { ...sampleCategories[0], name: 'Precision Electronics' },
      { ...sampleCategories[2] },
    ];
    store.syncLoadedCategories(renamed);
    expect(store.status()).toBe('loaded');
    expect(store.activeCategories().map((c) => c.name)).toEqual([
      'Precision Electronics',
      'Home & Kitchen',
    ]);

    store.invalidate();
    expect(store.status()).toBe('idle');
    store.loadCategories();
    expect(getSpy).toHaveBeenCalledTimes(2);
  });
});
