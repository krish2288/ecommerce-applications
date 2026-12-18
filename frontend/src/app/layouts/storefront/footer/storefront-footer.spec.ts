import { provideZonelessChangeDetection } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { of } from 'rxjs';
import { vi } from 'vitest';
import { ApiClient } from '../../../core/api/api-client';
import { CategoryStore } from '../../../features/catalog/data/category.store';
import { StorefrontFooter } from './storefront-footer';

describe('StorefrontFooter', () => {
  it('renders obsidian footer with active categories and honest shipping policy', async () => {
    const getSpy = vi.fn().mockReturnValue(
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
        ],
        timestamp: '',
      }),
    );

    await TestBed.configureTestingModule({
      imports: [StorefrontFooter],
      providers: [
        provideZonelessChangeDetection(),
        provideRouter([]),
        { provide: ApiClient, useValue: { get: getSpy } },
      ],
    }).compileComponents();

    TestBed.inject(CategoryStore).loadCategories();

    const fixture = TestBed.createComponent(StorefrontFooter);
    await fixture.whenStable();

    const el = fixture.nativeElement as HTMLElement;
    expect(el.textContent).toContain('Complimentary standard shipping on orders ₹1,999+');
    expect(el.textContent).toContain('Electronics');
    expect(el.querySelector('a[href="/cart"]')).toBeTruthy();
    expect(el.querySelector('a[href="/account/orders"]')).toBeTruthy();
  });
});
