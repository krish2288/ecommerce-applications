import { computed, provideZonelessChangeDetection, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { of } from 'rxjs';
import { vi } from 'vitest';
import { ApiClient } from '../../../../core/api/api-client';
import { AuthUser } from '../../../../core/auth/auth.model';
import { AuthStore } from '../../../../core/auth/auth.store';
import { ConfirmDialogService } from '../../../../shared/ui/confirm-dialog/confirm-dialog.service';
import { ProductDto } from '../../../catalog/data/product.model';
import { AdminProductsPage } from './admin-products';

describe('AdminProductsPage', () => {
  const sampleProduct: ProductDto = {
    id: 15,
    sku: 'BRV-LAMP-15',
    name: 'Nordic Desk Lamp',
    description: 'Warm matte anodized lamp',
    categoryId: 2,
    categoryName: 'Lighting',
    brand: 'NordicCraft',
    price: 120.0,
    discountPercentage: 10,
    finalPrice: 108.0,
    imageUrl: null,
    rating: 4.2,
    status: 'ACTIVE',
    createdAt: '2026-12-01T00:00:00Z',
  };

  function setupPage(confirmResult = false) {
    const getSpy = vi.fn().mockImplementation((endpoint: string) => {
      if (endpoint === '/categories') {
        return of({
          success: true,
          message: 'OK',
          data: [{ id: 2, name: 'Lighting', description: null, status: 'ACTIVE', createdAt: '' }],
          timestamp: '',
        });
      }
      if (endpoint === '/products/15') {
        return of({ success: true, message: 'OK', data: sampleProduct, timestamp: '' });
      }
      return of({
        success: true,
        message: 'OK',
        data: {
          content: [sampleProduct],
          totalElements: 1,
          totalPages: 1,
          number: 0,
          size: 10,
          first: true,
          last: true,
          empty: false,
        },
        timestamp: '',
      });
    });
    const postSpy = vi.fn().mockReturnValue(of({ success: true, message: 'OK', data: { ...sampleProduct, id: 16, sku: 'BRV-NEW-16' }, timestamp: '' }));
    const putSpy = vi.fn().mockReturnValue(of({ success: true, message: 'OK', data: { ...sampleProduct, price: 140 }, timestamp: '' }));
    const deleteSpy = vi.fn().mockReturnValue(of({ success: true, message: 'OK', data: null, timestamp: '' }));
    const confirmSpy = vi.fn().mockReturnValue(of(confirmResult));

    TestBed.configureTestingModule({
      imports: [AdminProductsPage],
      providers: [
        provideZonelessChangeDetection(),
        provideRouter([]),
        { provide: ApiClient, useValue: { get: getSpy, post: postSpy, put: putSpy, delete: deleteSpy } },
        { provide: ConfirmDialogService, useValue: { confirm: confirmSpy } },
        {
          provide: AuthStore,
          useValue: {
            isAuthenticated: computed(() => true),
            isAdmin: computed(() => true),
            sessionEpoch: signal(1).asReadonly(),
            user: signal<AuthUser | null>({
              userId: 1,
              email: 'admin@brevik.test',
              firstName: 'Ops',
              lastName: 'Admin',
              role: 'ADMIN',
            }).asReadonly(),
            getValidToken: () => 'admin-jwt',
          },
        },
      ],
    });

    const fixture = TestBed.createComponent(AdminProductsPage);
    return { fixture, getSpy, postSpy, putSpy, deleteSpy, confirmSpy };
  }

  it('renders active products table/cards, distinguishes total vs filtered counts, discloses no-inventory/SKU search limits, and verifies delete cancel vs confirm', async () => {
    const { fixture, deleteSpy, confirmSpy, getSpy } = setupPage(false);
    await fixture.whenStable();

    const el = fixture.nativeElement as HTMLElement;
    expect(el.textContent).toContain('Active Products');
    expect(el.textContent).toContain('1 total active');
    expect(el.textContent).toContain('Nordic Desk Lamp');
    expect(el.textContent).toContain('BRV-LAMP-15');
    expect(el.textContent).toContain('ACTIVE');
    expect(el.textContent).toContain('Availability Unconfirmed');
    expect(el.textContent).toContain('does not match SKU');
    expect(el.textContent).not.toContain('stock quantity');

    // Keyword search labels subset count distinctly from global total
    const keywordInput = el.querySelector('input[name="keyword"]') as HTMLInputElement;
    keywordInput.value = 'Nordic';
    keywordInput.dispatchEvent(new Event('input', { bubbles: true }));
    const searchBtn = Array.from(el.querySelectorAll('button')).find((b) =>
      b.textContent?.trim() === 'Search',
    ) as HTMLButtonElement;
    searchBtn.click();
    await fixture.whenStable();
    expect(el.textContent).toContain('1 matching results');
    expect(el.textContent).not.toContain('1 total active');

    // Click Deactivate -> fetches fresh target -> dialog cancelled -> ZERO DELETE requests
    const deactivateBtn = Array.from(el.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('Deactivate'),
    ) as HTMLButtonElement;
    deactivateBtn.click();
    await fixture.whenStable();

    expect(getSpy).toHaveBeenCalledWith('/products/15');
    expect(confirmSpy).toHaveBeenCalledTimes(1);
    expect(confirmSpy.mock.calls[0][0].message).toContain('BRV-LAMP-15');
    expect(deleteSpy).not.toHaveBeenCalled();

    // Confirming soft delete dispatches DELETE /products/15 once
    confirmSpy.mockReturnValueOnce(of(true));
    deactivateBtn.click();
    await fixture.whenStable();
    expect(deleteSpy).toHaveBeenCalledTimes(1);
    expect(deleteSpy).toHaveBeenCalledWith('/products/15');
  });

  it('opens immutable SKU edit drawer cleanly from authoritative product details', async () => {
    const { fixture, getSpy } = setupPage(false);
    await fixture.whenStable();

    const el = fixture.nativeElement as HTMLElement;
    const editBtn = Array.from(el.querySelectorAll('button')).find((b) =>
      b.textContent?.trim() === 'Edit',
    ) as HTMLButtonElement;
    editBtn.click();
    await fixture.whenStable();

    expect(getSpy).toHaveBeenCalledWith('/products/15');
    expect(document.body.textContent).toContain('SKU (Immutable)');
    expect(document.body.textContent).toContain('BRV-LAMP-15');
    expect(document.body.textContent).toContain('Save Product Changes');
  });

  it('validates create drawer submission contract and live final price preview', async () => {
    const { fixture, postSpy } = setupPage(false);
    await fixture.whenStable();

    const el = fixture.nativeElement as HTMLElement;
    const addBtn = Array.from(el.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('Add Product'),
    ) as HTMLButtonElement;
    addBtn.click();
    await fixture.whenStable();

    // Submit empty -> validation errors prevent POST
    const createSubmit = Array.from(document.body.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('Create Product'),
    ) as HTMLButtonElement;
    createSubmit.click();
    await fixture.whenStable();
    expect(postSpy).not.toHaveBeenCalled();
    expect(document.body.textContent).toContain('SKU is required');

    // Fill valid fields inside drawer form (.apf-form)
    const setVal = (name: string, value: string, tag: 'input' | 'select' = 'input') => {
      const ctrl = document.body.querySelector(`.apf-form ${tag}[name="${name}"]`) as
        | HTMLInputElement
        | HTMLSelectElement;
      ctrl.value = value;
      ctrl.dispatchEvent(new Event(tag === 'select' ? 'change' : 'input', { bubbles: true }));
    };
    setVal('sku', 'BRV-NEW-16');
    setVal('name', 'Oak Monitor Stand');
    setVal('categoryId', '2', 'select');
    setVal('price', '100.00');
    setVal('discountPercentage', '15');
    await fixture.whenStable();

    expect(document.body.textContent).toContain('$85.00');
    createSubmit.click();
    await fixture.whenStable();

    expect(postSpy).toHaveBeenCalledWith(
      '/products',
      expect.objectContaining({
        sku: 'BRV-NEW-16',
        name: 'Oak Monitor Stand',
        categoryId: 2,
        price: 100,
        discountPercentage: 15,
      }),
    );
  });

  it('pins drawer footer actions outside scrollable form, distinguishes curated SKU vs custom URL precedence, and warns on 100% $0.00 discount', async () => {
    const { fixture } = setupPage(false);
    await fixture.whenStable();

    const el = fixture.nativeElement as HTMLElement;
    const addBtn = Array.from(el.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('Add Product'),
    ) as HTMLButtonElement;
    addBtn.click();
    await fixture.whenStable();

    // Pinned footer exists inside .ui-drawer__footer outside form body
    expect(document.body.querySelector('.ui-drawer__footer .apf-actions')).toBeTruthy();
    expect(document.body.querySelector('.apf-form .apf-actions')).toBeNull();
    expect(document.body.textContent).not.toContain('Verified image preview');

    const setVal = (name: string, value: string) => {
      const ctrl = document.body.querySelector(`.apf-form input[name="${name}"]`) as HTMLInputElement;
      ctrl.value = value;
      ctrl.dispatchEvent(new Event('input', { bubbles: true }));
    };

    // Custom URL shows unverified preview note; curated SKU takes precedence when matching ELEC-001
    setVal('imageUrl', 'https://cdn.example.com/custom.jpg');
    await fixture.whenStable();
    expect(document.body.textContent).toContain('Custom URL Preview (Unverified)');

    setVal('sku', 'ELEC-001');
    await fixture.whenStable();
    expect(document.body.textContent).toContain('Curated SKU Asset Takes Precedence');

    // 100% discount surfaces checkout / PaymentService $0.00 incompatibility disclosure
    setVal('price', '50.00');
    setVal('discountPercentage', '100');
    await fixture.whenStable();
    expect(document.body.textContent).toContain('$0.00');
    expect(document.body.textContent).toContain('INVALID_ORDER_TOTAL');
  });
});
