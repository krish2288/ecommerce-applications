import { CategoryMutationRequest } from '../../catalog/data/catalog-api.service';
import { CategoryDto } from '../../catalog/data/category.model';

export function isValidCategoryDto(raw: unknown): raw is CategoryDto {
  if (!raw || typeof raw !== 'object') {
    return false;
  }
  const c = raw as Partial<CategoryDto>;
  return (
    typeof c.id === 'number' &&
    Number.isSafeInteger(c.id) &&
    c.id > 0 &&
    typeof c.name === 'string' &&
    c.name.trim().length > 0 &&
    (c.description === undefined || c.description === null || typeof c.description === 'string') &&
    typeof c.status === 'string' &&
    c.status.trim().length > 0
  );
}

export function normalizeCategoryText(value: string | null | undefined): string {
  return value?.trim() ?? '';
}

/**
 * Preserves the backend's authoritative array order while filtering locally
 * against the complete active category collection.
 */
export function filterCategoriesLocally(
  categories: readonly CategoryDto[],
  rawKeyword: string,
): readonly CategoryDto[] {
  const kw = rawKeyword.trim().toLowerCase();
  if (!kw) {
    return categories;
  }
  return categories.filter((cat) => {
    const nameMatch = cat.name.toLowerCase().includes(kw);
    const descMatch = (cat.description ?? '').toLowerCase().includes(kw);
    return nameMatch || descMatch;
  });
}

/**
 * Best-effort comparison between the initially opened Edit snapshot and a fresh
 * server read before dispatching `PUT /api/categories/{id}` (not atomic locking).
 */
export function detectCategorySnapshotConflict(
  baseline: CategoryDto,
  latest: CategoryDto,
): boolean {
  return (
    baseline.name.trim() !== latest.name.trim() ||
    normalizeCategoryText(baseline.description) !== normalizeCategoryText(latest.description) ||
    String(baseline.status).toUpperCase() !== String(latest.status).toUpperCase()
  );
}

export function doesCategoryCollideIgnoreCase(category: CategoryDto, name: string): boolean {
  return category.name.trim().toLowerCase() === name.trim().toLowerCase();
}

/**
 * Verifies authoritative ACTIVE category record matches both exact trimmed name
 * and description (when specified) so a name collision alone never confirms creation.
 */
export function doesCategoryMatchMutationRequest(
  category: CategoryDto,
  submitted: CategoryMutationRequest,
): boolean {
  return (
    String(category.status).toUpperCase() === 'ACTIVE' &&
    category.name.trim() === submitted.name.trim() &&
    (submitted.description === undefined ||
      normalizeCategoryText(category.description) === normalizeCategoryText(submitted.description))
  );
}
