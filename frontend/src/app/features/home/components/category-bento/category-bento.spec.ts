import { provideZonelessChangeDetection } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { of, throwError } from 'rxjs';
import { vi } from 'vitest';
import { ApiClient } from '../../../../core/api/api-client';
import { ApiError } from '../../../../core/errors/api-error.model';
import { CategoryStore } from '../../../catalog/data/category.store';
import { CategoryBento } from './category-bento';

describe('CategoryBento', () => {
  it('renders backend active categories with canonical /catalog?categoryId= links and supports error retry', async () => {
    const getSpy = vi
      .fn()
      .mockReturnValueOnce(
        throwError(
          () =>
            new ApiError({
              kind: 'NETWORK',
              status: 0,
              errorCode: null,
              message: 'Categories offline',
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
            { id: 1, name: 'Electronics', description: 'Audio & tech', status: 'ACTIVE', createdAt: '' },
            { id: 2, name: 'Clothing', description: 'Apparel', status: 'ACTIVE', createdAt: '' },
            { id: 3, name: 'Home & Kitchen', description: 'Living', status: 'ACTIVE', createdAt: '' },
            { id: 4, name: 'Books', description: 'Study', status: 'ACTIVE', createdAt: '' },
          ],
          timestamp: '',
        }),
      );

    await TestBed.configureTestingModule({
      imports: [CategoryBento],
      providers: [
        provideZonelessChangeDetection(),
        provideRouter([]),
        { provide: ApiClient, useValue: { get: getSpy } },
      ],
    }).compileComponents();

    const store = TestBed.inject(CategoryStore);
    store.loadCategories();

    const fixture = TestBed.createComponent(CategoryBento);
    await fixture.whenStable();

    const el = fixture.nativeElement as HTMLElement;
    expect(el.textContent).toContain('Categories offline');

    (el.querySelector('button') as HTMLButtonElement).click();
    await fixture.whenStable();

    const links = Array.from(el.querySelectorAll('a.bento-card')).map((a) =>
      a.getAttribute('href'),
    );
    expect(links).toEqual([
      '/catalog?categoryId=1',
      '/catalog?categoryId=2',
      '/catalog?categoryId=3',
      '/catalog?categoryId=4',
    ]);
    expect(el.textContent).toContain('4 curated departments');
    expect(el.querySelector('.bento-compact__img')?.getAttribute('src')).toBe(
      '/images/categories/books.webp',
    );
  });
});
