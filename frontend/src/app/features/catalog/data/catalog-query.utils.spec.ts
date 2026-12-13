import { DEFAULT_CATALOG_PAGE_SIZE } from './catalog-query.model';
import {
  countActiveCatalogFilters,
  hasActiveCatalogFilters,
  parseCatalogQuery,
  parseSearchQuery,
  serializeCatalogQuery,
  serializeSearchQuery,
  validatePriceBounds,
} from './catalog-query.utils';

describe('catalog-query.utils', () => {
  it('parses valid canonical catalog parameters without triggering normalization', () => {
    const parsed = parseCatalogQuery({
      categoryId: '1',
      brand: 'SoundMax',
      minPrice: '50',
      maxPrice: '200',
      page: '2',
      size: '24',
      sortBy: 'finalPrice',
      sortDir: 'asc',
    });

    expect(parsed.needsNormalization).toBe(false);
    expect(parsed.query).toEqual({
      categoryId: 1,
      brand: 'SoundMax',
      minPrice: 50,
      maxPrice: 200,
      page: 2,
      size: 24,
      sortBy: 'finalPrice',
      sortDir: 'asc',
    });
    expect(hasActiveCatalogFilters(parsed.query)).toBe(true);
    expect(countActiveCatalogFilters(parsed.query)).toBe(4);
    expect(serializeCatalogQuery(parsed.query)).toEqual({
      categoryId: 1,
      brand: 'SoundMax',
      minPrice: 50,
      maxPrice: 200,
      page: 2,
      size: 24,
      sortBy: 'finalPrice',
      sortDir: 'asc',
    });
  });

  it('normalizes invalid categories, negative/inverted prices, unsupported sorts, unknown keys, and arrays cleanly', () => {
    const parsed = parseCatalogQuery({
      categoryId: '0',
      brand: ['  GamePro  ', 'Duplicate'],
      minPrice: '200',
      maxPrice: '50',
      page: '-3',
      size: '999',
      sortBy: 'popularity',
      sortDir: 'SIDEWAYS',
      utm_source: 'ignored',
    });

    expect(parsed.needsNormalization).toBe(true);
    expect(parsed.query).toEqual({
      categoryId: null,
      brand: 'GamePro',
      minPrice: null,
      maxPrice: null,
      page: 0,
      size: DEFAULT_CATALOG_PAGE_SIZE,
      sortBy: 'createdAt',
      sortDir: 'desc',
    });
  });

  it('rejects non-finite, negative, decimal-overflow, and non-numeric catalog price params cleanly', () => {
    const parsed = parseCatalogQuery({
      categoryId: '1.5',
      brand: '   ',
      minPrice: 'Infinity',
      maxPrice: '-10',
      page: 'NaN',
      size: '1',
    });

    expect(parsed.needsNormalization).toBe(true);
    expect(parsed.query).toEqual({
      categoryId: null,
      brand: null,
      minPrice: null,
      maxPrice: null,
      page: 0,
      size: 12,
      sortBy: 'createdAt',
      sortDir: 'desc',
    });

    // Zero is valid when explicitly supplied as lower bound
    const zeroFloor = parseCatalogQuery({ minPrice: '0', maxPrice: '99.99' });
    expect(zeroFloor.needsNormalization).toBe(false);
    expect(zeroFloor.query.minPrice).toBe(0);
    expect(zeroFloor.query.maxPrice).toBe(99.99);
  });

  it('validates interactive price bounds consistently for min, max, and 0 values', () => {
    expect(validatePriceBounds('0', '150')).toEqual({
      valid: true,
      minPrice: 0,
      maxPrice: 150,
      error: null,
    });
    expect(validatePriceBounds('-5', '100').valid).toBe(false);
    expect(validatePriceBounds('200', '100').valid).toBe(false);
    expect(validatePriceBounds('abc', '').valid).toBe(false);
    expect(validatePriceBounds('', '').valid).toBe(true);
  });

  it('parses search queries safely while stripping unsupported catalog filter/sort params', () => {
    const parsed = parseSearchQuery({
      q: '  keyboard  ',
      categoryId: '1',
      sortBy: 'finalPrice',
      page: '1',
      size: '24',
    });

    expect(parsed.needsNormalization).toBe(true);
    expect(parsed.query).toEqual({
      q: 'keyboard',
      page: 1,
      size: 24,
    });
    expect(serializeSearchQuery(parsed.query)).toEqual({
      q: 'keyboard',
      page: 1,
      size: 24,
    });
  });
});

