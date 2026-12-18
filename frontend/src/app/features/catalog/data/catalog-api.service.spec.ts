import { provideZonelessChangeDetection } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { of } from 'rxjs';
import { vi } from 'vitest';
import { ApiClient } from '../../../core/api/api-client';
import { CatalogApiService } from './catalog-api.service';
import {
  PRODUCT_FALLBACK_IMAGE,
  ProductDto,
  resolveCategoryImage,
  resolveProductMedia,
} from './product.model';

describe('CatalogApiService & product media resolution', () => {
  const sampleProduct: ProductDto = {
    id: 5,
    sku: 'ELEC-005',
    name: 'Mechanical Gaming Keyboard',
    description: 'RGB backlit mechanical keyboard with Cherry MX switches',
    categoryId: 1,
    categoryName: 'Electronics',
    brand: 'GamePro',
    price: 89.99,
    discountPercentage: 20,
    finalPrice: 71.99,
    imageUrl: 'https://placehold.co/400x300/3b82f6/ffffff?text=Keyboard',
    rating: 4.6,
    status: 'ACTIVE',
    createdAt: '2026-01-10T00:00:00Z',
  };

  it('calls /products, /products/top-rated, and /products/{id} through ApiClient cleanly', () => {
    const getSpy = vi.fn().mockImplementation((endpoint: string) => {
      if (endpoint === '/products/top-rated') {
        return of({ success: true, message: 'OK', data: [sampleProduct], timestamp: '' });
      }
      if (endpoint === '/products/5') {
        return of({ success: true, message: 'OK', data: sampleProduct, timestamp: '' });
      }
      return of({
        success: true,
        message: 'OK',
        data: {
          content: [sampleProduct],
          totalElements: 1,
          totalPages: 1,
          size: 12,
          number: 0,
          first: true,
          last: true,
          empty: false,
        },
        timestamp: '',
      });
    });

    TestBed.configureTestingModule({
      providers: [
        provideZonelessChangeDetection(),
        { provide: ApiClient, useValue: { get: getSpy } },
      ],
    });

    const service = TestBed.inject(CatalogApiService);

    let listCount = 0;
    service.getProducts({ size: 12 }).subscribe((p) => {
      listCount = p.content.length;
    });
    expect(getSpy).toHaveBeenCalledWith('/products', {
      params: { page: 0, size: 12, sortBy: 'createdAt', sortDir: 'desc' },
    });
    expect(listCount).toBe(1);

    let topName = '';
    service.getTopRatedProducts(8).subscribe((items) => {
      topName = items[0]?.name ?? '';
    });
    expect(getSpy).toHaveBeenCalledWith('/products/top-rated', { params: { limit: 8 } });
    expect(topName).toBe('Mechanical Gaming Keyboard');

    let byIdSku = '';
    service.getProductById(5).subscribe((item) => {
      byIdSku = item.sku;
    });
    expect(getSpy).toHaveBeenCalledWith('/products/5');
    expect(byIdSku).toBe('ELEC-005');

    service
      .getFilteredProducts({
        categoryId: 1,
        brand: ' SoundMax ',
        minPrice: 0,
        maxPrice: 200,
        page: 1,
        size: 12,
        sortBy: 'finalPrice',
        sortDir: 'asc',
      })
      .subscribe();
    expect(getSpy).toHaveBeenCalledWith('/products/filter', {
      params: {
        categoryId: 1,
        brand: 'SoundMax',
        minPrice: 0,
        maxPrice: 200,
        page: 1,
        size: 12,
        sortBy: 'finalPrice',
        sortDir: 'asc',
      },
    });

    service.searchProducts('  keyboard ', 0, 24).subscribe();
    expect(getSpy).toHaveBeenCalledWith('/products/search', {
      params: { keyword: 'keyboard', page: 0, size: 24 },
    });

    let blankError: Error | null = null;
    service.searchProducts('   ').subscribe({ error: (err) => (blankError = err) });
    expect(blankError).toBeTruthy();
  });

  it('maps verified local SKU art cleanly and falls back instead of loading placehold.co/Stitch URLs', () => {
    const expectedMapped: ReadonlyArray<readonly [string, string]> = [
      ['ELEC-001', '/images/products/elec-001-headphones.webp'],
      ['ELEC-002', '/images/products/elec-002-smartwatch.webp'],
      ['ELEC-003', '/images/products/elec-003-usb-hub.jpg'],
      ['ELEC-004', '/images/products/elec-004-powerbank.webp'],
      ['ELEC-005', '/images/products/elec-005-keyboard.jpg'],
      ['CLO-001', '/images/products/clo-001-denim-jacket.webp'],
      ['CLO-002', '/images/products/clo-002-running-sneakers.webp'],
      ['CLO-003', '/images/products/clo-003-cotton-tshirts.webp'],
      ['CLO-004', '/images/products/clo-004-slim-fit-chinos.webp'],
      ['CLO-005', '/images/products/clo-005-winter-coat.webp'],
      ['HK-001', '/images/products/hk-001-cookware-set.webp'],
      ['HK-002', '/images/products/hk-002-robot-vacuum.webp'],
      ['HK-003', '/images/products/hk-003-air-purifier.webp'],
      ['HK-004', '/images/products/hk-004-kitchen-scale.webp'],
      ['HK-005', '/images/products/hk-005-electric-kettle.webp'],
      ['BK-001', '/images/products/bk-001-readable-code-workbook.webp'],
      ['BK-002', '/images/products/bk-002-software-design-pattern-lab.webp'],
      ['BK-003', '/images/products/bk-003-java-service-workshop.webp'],
      ['BK-004', '/images/products/bk-004-distributed-service-fieldbook.webp'],
      ['BK-005', '/images/products/bk-005-modern-web-ui-workshop.webp'],
      ['SPT-001', '/images/products/spt-001-yoga-mat.webp'],
      ['SPT-002', '/images/products/spt-002-adjustable-dumbbells.webp'],
      ['SPT-003', '/images/products/spt-003-resistance-bands.webp'],
      ['SPT-004', '/images/products/spt-004-stainless-steel-water-bottle.webp'],
      ['SPT-005', '/images/products/spt-005-jump-rope.webp'],
      ['BEA-001', '/images/products/bea-001-vitamin-c-serum.webp'],
      ['BEA-002', '/images/products/bea-002-sunscreen-spf50.webp'],
      ['BEA-003', '/images/products/bea-003-moisturizer-cream.webp'],
      ['TOY-001', '/images/products/toy-001-building-blocks.webp'],
      ['TOY-002', '/images/products/toy-002-rc-racing-car.webp'],
      ['TOY-003', '/images/products/toy-003-puzzle-1000.webp'],
    ];

    for (const [sku, expectedSrc] of expectedMapped) {
      expect(resolveProductMedia({ sku: ` ${sku.toLowerCase()} `, imageUrl: 'https://placehold.co/x' })).toEqual({
        src: expectedSrc,
        isFallback: false,
      });
    }

    const fallbackSkus = ['UNKNOWN-999', 'CUSTOM-UNMAPPED'];
    for (const sku of fallbackSkus) {
      expect(
        resolveProductMedia({
          sku,
          imageUrl: 'https://placehold.co/400x300',
        }),
      ).toEqual({
        src: PRODUCT_FALLBACK_IMAGE,
        isFallback: true,
      });
    }

    expect(
      resolveProductMedia({
        sku: 'CUSTOM-UNMAPPED',
        imageUrl: 'https://lh3.googleusercontent.com/aida-public/expiring-url',
      }),
    ).toEqual({
      src: PRODUCT_FALLBACK_IMAGE,
      isFallback: true,
    });
    expect(
      resolveProductMedia({
        sku: 'CUSTOM-UNMAPPED',
        imageUrl: 'https://via.placeholder.com/400x300',
      }),
    ).toEqual({
      src: PRODUCT_FALLBACK_IMAGE,
      isFallback: true,
    });
    expect(
      resolveProductMedia({
        sku: 'CUSTOM-001',
        imageUrl: 'https://cdn.example.com/custom-item.webp',
      }),
    ).toEqual({
      src: 'https://cdn.example.com/custom-item.webp',
      isFallback: false,
    });
    expect(resolveCategoryImage('Electronics')).toBe('/images/categories/electronics.jpg');
    expect(resolveCategoryImage('Clothing')).toBe('/images/categories/clothing.webp');
    expect(resolveCategoryImage('Home & Kitchen')).toBe('/images/categories/home-kitchen.webp');
    expect(resolveCategoryImage('Books')).toBe('/images/categories/books.webp');
    expect(resolveCategoryImage('Sports')).toBe('/images/categories/sports.webp');
    expect(resolveCategoryImage('Beauty')).toBe('/images/categories/beauty.webp');
    expect(resolveCategoryImage('Toys')).toBe('/images/categories/toys.webp');
    expect(resolveCategoryImage('Automotive')).toBe('/images/categories/automotive.webp');
    expect(resolveCategoryImage('Unlisted')).toBeNull();
  });

  it('dispatches create, update, and soft-deactivate product contracts while blocking invalid IDs', () => {
    const postSpy = vi.fn().mockReturnValue(of({ success: true, message: 'OK', data: sampleProduct, timestamp: '' }));
    const putSpy = vi.fn().mockReturnValue(of({ success: true, message: 'OK', data: sampleProduct, timestamp: '' }));
    const deleteSpy = vi.fn().mockReturnValue(of({ success: true, message: 'OK', data: null, timestamp: '' }));

    TestBed.configureTestingModule({
      providers: [
        provideZonelessChangeDetection(),
        { provide: ApiClient, useValue: { post: postSpy, put: putSpy, delete: deleteSpy } },
      ],
    });

    const service = TestBed.inject(CatalogApiService);
    const createPayload = {
      sku: 'BRV-999',
      name: 'Studio Lamp',
      categoryId: 1,
      price: 129,
      discountPercentage: 10,
    };
    service.createProduct(createPayload).subscribe();
    expect(postSpy).toHaveBeenCalledWith('/products', createPayload);

    service.updateProduct(5, { name: 'Updated Lamp', price: 139 }).subscribe();
    expect(putSpy).toHaveBeenCalledWith('/products/5', { name: 'Updated Lamp', price: 139 });

    service.deactivateProduct(5).subscribe();
    expect(deleteSpy).toHaveBeenCalledWith('/products/5');

    let invalidErr = '';
    service.updateProduct(0, { name: 'Bad' }).subscribe({ error: (e) => (invalidErr = e.message) });
    expect(invalidErr).toContain('Invalid product identifier');
    expect(putSpy).toHaveBeenCalledTimes(1);
  });

  it('dispatches category get-by-id, create, update, and deactivate contracts while blocking invalid IDs', () => {
    const sampleCategory = {
      id: 4,
      name: 'Books',
      description: 'Architecture and design books',
      status: 'ACTIVE',
      createdAt: '2026-01-10T00:00:00Z',
    };
    const getSpy = vi.fn().mockReturnValue(of({ success: true, message: 'OK', data: sampleCategory, timestamp: '' }));
    const postSpy = vi.fn().mockReturnValue(of({ success: true, message: 'OK', data: sampleCategory, timestamp: '' }));
    const putSpy = vi.fn().mockReturnValue(of({ success: true, message: 'OK', data: sampleCategory, timestamp: '' }));
    const deleteSpy = vi.fn().mockReturnValue(of({ success: true, message: 'OK', data: null, timestamp: '' }));

    TestBed.configureTestingModule({
      providers: [
        provideZonelessChangeDetection(),
        { provide: ApiClient, useValue: { get: getSpy, post: postSpy, put: putSpy, delete: deleteSpy } },
      ],
    });

    const service = TestBed.inject(CatalogApiService);
    service.getCategoryById(4).subscribe();
    expect(getSpy).toHaveBeenCalledWith('/categories/4');

    service.createCategory({ name: 'Lighting', description: 'Desk lighting' }).subscribe();
    expect(postSpy).toHaveBeenCalledWith('/categories', {
      name: 'Lighting',
      description: 'Desk lighting',
    });

    service.updateCategory(4, { name: 'Studio Books' }).subscribe();
    expect(putSpy).toHaveBeenCalledWith('/categories/4', { name: 'Studio Books' });

    service.deactivateCategory(4).subscribe();
    expect(deleteSpy).toHaveBeenCalledWith('/categories/4');

    let invalidErr = '';
    service.deactivateCategory(0).subscribe({ error: (e) => (invalidErr = e.message) });
    expect(invalidErr).toContain('Invalid category identifier');
    expect(deleteSpy).toHaveBeenCalledTimes(1);
  });
});
