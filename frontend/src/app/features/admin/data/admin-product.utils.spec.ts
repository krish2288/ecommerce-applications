import { ProductDto } from '../../catalog/data/product.model';
import {
  calculateFinalPricePreview,
  detectProductSnapshotConflict,
  doesProductMatchCreateRequest,
  doesProductMatchUpdateRequest,
  parseAdminProductQueryParams,
  parseStrictDiscountPercentage,
  parseStrictProductPrice,
  serializeAdminProductQueryParams,
  validateProductImageUrl,
} from './admin-product.utils';

describe('admin-product.utils', () => {
  it('parses and normalizes URL query parameters while separating search from filter/sort', () => {
    const searchWithExtra = parseAdminProductQueryParams({
      q: '  oak desk ',
      categoryId: '2',
      sortBy: 'price',
      sortDir: 'asc',
      size: '20',
      page: '1',
      unknown: 'x',
    });
    expect(searchWithExtra.needsNormalization).toBe(true);
    expect(searchWithExtra.query).toEqual({
      q: 'oak desk',
      categoryId: null,
      brand: null,
      minPrice: null,
      maxPrice: null,
      page: 1,
      size: 20,
      sortBy: 'createdAt',
      sortDir: 'desc',
    });

    const invalidPriceRange = parseAdminProductQueryParams({
      categoryId: '3',
      minPrice: '200',
      maxPrice: '100',
      size: '15',
    });
    expect(invalidPriceRange.needsNormalization).toBe(true);
    expect(invalidPriceRange.query.minPrice).toBeNull();
    expect(invalidPriceRange.query.maxPrice).toBeNull();
    expect(invalidPriceRange.query.size).toBe(10);

    expect(
      serializeAdminProductQueryParams({
        q: '',
        categoryId: 3,
        brand: 'SoundMax',
        minPrice: 25,
        maxPrice: 300,
        page: 2,
        size: 50,
        sortBy: 'price',
        sortDir: 'asc',
      }),
    ).toEqual({
      categoryId: '3',
      brand: 'SoundMax',
      minPrice: '25',
      maxPrice: '300',
      sortBy: 'price',
      sortDir: 'asc',
      page: '2',
      size: '50',
    });
  });

  it('validates price/discount bounds, HALF_UP price previews, safe image URLs, and conflict detection', () => {
    expect(parseStrictProductPrice('0.00')).toBeNull();
    expect(parseStrictProductPrice('12.345')).toBeNull();
    expect(parseStrictProductPrice('99999999.99')).toBe(99999999.99);
    expect(parseStrictDiscountPercentage('-1')).toBeNull();
    expect(parseStrictDiscountPercentage('100.01')).toBeNull();
    expect(parseStrictDiscountPercentage('12.50')).toBe(12.5);

    expect(calculateFinalPricePreview('149.99', '10')).toEqual({
      valid: true,
      basePrice: 149.99,
      discountPercentage: 10,
      finalPrice: 134.99,
    });
    expect(calculateFinalPricePreview('10.01', '50')).toEqual({
      valid: true,
      basePrice: 10.01,
      discountPercentage: 50,
      finalPrice: 5.0,
    });
    expect(calculateFinalPricePreview('79.99', '100')).toEqual({
      valid: true,
      basePrice: 79.99,
      discountPercentage: 100,
      finalPrice: 0,
    });

    expect(validateProductImageUrl('javascript:alert(1)').valid).toBe(false);
    expect(validateProductImageUrl('https://placehold.co/300x300').valid).toBe(false);
    expect(validateProductImageUrl('/images/products/elec-001-headphones.webp').valid).toBe(true);
    expect(validateProductImageUrl('https://cdn.brevik.example/chair.webp').valid).toBe(true);

    const baseline: ProductDto = {
      id: 5,
      sku: 'ELEC-005',
      name: 'Keyboard',
      description: 'Tactile',
      categoryId: 1,
      categoryName: 'Electronics',
      brand: 'GamePro',
      price: 89.99,
      discountPercentage: 20,
      finalPrice: 71.99,
      imageUrl: null,
      rating: 4.5,
      status: 'ACTIVE',
      createdAt: '',
    };
    expect(detectProductSnapshotConflict(baseline, { ...baseline })).toBe(false);
    expect(detectProductSnapshotConflict(baseline, { ...baseline, price: 99.99 })).toBe(true);

    expect(
      doesProductMatchCreateRequest(baseline, {
        sku: 'elec-005',
        name: 'Keyboard',
        description: 'Tactile',
        categoryId: 1,
        brand: 'GamePro',
        price: 89.99,
        discountPercentage: 20,
        imageUrl: null,
      }),
    ).toBe(true);
    expect(
      doesProductMatchCreateRequest(
        { ...baseline, name: 'Different Product Same SKU' },
        {
          sku: 'ELEC-005',
          name: 'Keyboard',
          categoryId: 1,
          price: 89.99,
          discountPercentage: 20,
        },
      ),
    ).toBe(false);
    expect(
      doesProductMatchUpdateRequest(baseline, {
        name: 'Keyboard',
        price: 89.99,
        discountPercentage: 20,
      }),
    ).toBe(true);
    expect(
      doesProductMatchUpdateRequest(
        { ...baseline, status: 'INACTIVE' },
        { name: 'Keyboard', price: 89.99 },
      ),
    ).toBe(false);
  });
});
