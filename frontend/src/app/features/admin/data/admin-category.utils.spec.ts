import { CategoryDto } from '../../catalog/data/category.model';
import {
  detectCategorySnapshotConflict,
  doesCategoryCollideIgnoreCase,
  doesCategoryMatchMutationRequest,
  filterCategoriesLocally,
  isValidCategoryDto,
} from './admin-category.utils';

describe('admin-category.utils', () => {
  const categories: CategoryDto[] = [
    {
      id: 1,
      name: 'Electronics',
      description: 'Audio and computing gear',
      status: 'ACTIVE',
      createdAt: '2026-01-01T00:00:00Z',
    },
    {
      id: 2,
      name: 'Books',
      description: null,
      status: 'ACTIVE',
      createdAt: '2026-01-02T00:00:00Z',
    },
  ];

  it('validates DTOs and filters locally while preserving backend order', () => {
    expect(isValidCategoryDto(categories[0])).toBe(true);
    expect(isValidCategoryDto({ id: 0, name: 'Bad', status: 'ACTIVE' })).toBe(false);
    expect(isValidCategoryDto({ id: 3, name: '  ', status: 'ACTIVE' })).toBe(false);

    expect(filterCategoriesLocally(categories, '')).toEqual(categories);
    expect(filterCategoriesLocally(categories, 'audio').map((c) => c.id)).toEqual([1]);
    expect(filterCategoriesLocally(categories, 'books').map((c) => c.id)).toEqual([2]);
  });

  it('detects best-effort snapshot conflicts, case-insensitive collisions, and exact mutation field matches', () => {
    const base = categories[0];
    expect(detectCategorySnapshotConflict(base, { ...base })).toBe(false);
    expect(detectCategorySnapshotConflict(base, { ...base, name: 'Pro Electronics' })).toBe(true);
    expect(detectCategorySnapshotConflict(base, { ...base, status: 'INACTIVE' })).toBe(true);

    expect(doesCategoryCollideIgnoreCase(base, '  electronics  ')).toBe(true);
    expect(
      doesCategoryMatchMutationRequest(base, {
        name: 'Electronics',
        description: 'Audio and computing gear',
      }),
    ).toBe(true);
    expect(
      doesCategoryMatchMutationRequest(base, {
        name: 'electronics',
        description: 'Different description',
      }),
    ).toBe(false);
    expect(
      doesCategoryMatchMutationRequest(
        { ...base, status: 'INACTIVE' },
        { name: 'Electronics', description: 'Audio and computing gear' },
      ),
    ).toBe(false);
  });
});
