import {
  ChangeDetectionStrategy,
  Component,
  computed,
  effect,
  input,
  output,
  signal,
} from '@angular/core';
import { Button } from '../../../../shared/ui/button/button';
import { Input } from '../../../../shared/ui/input/input';
import { Radio, RadioOption } from '../../../../shared/ui/radio/radio';
import { Skeleton } from '../../../../shared/ui/skeleton/skeleton';
import { CategoryDto } from '../../data/category.model';
import { validatePriceBounds } from '../../data/catalog-query.utils';

export interface CatalogFilterCriteria {
  readonly categoryId: number | null;
  readonly brand: string | null;
  readonly minPrice: number | null;
  readonly maxPrice: number | null;
}

@Component({
  selector: 'app-catalog-filters',
  standalone: true,
  imports: [Radio, Input, Button, Skeleton],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './catalog-filters.html',
  styleUrl: './catalog-filters.scss',
})
export class CatalogFilters {
  readonly categories = input<readonly CategoryDto[]>([]);
  readonly categoriesLoading = input<boolean>(false);
  readonly categoriesError = input<string | null>(null);
  readonly categoryId = input<number | null>(null);
  readonly brand = input<string | null>(null);
  readonly minPrice = input<number | null>(null);
  readonly maxPrice = input<number | null>(null);
  readonly mode = input<'instant' | 'draft'>('instant');
  readonly showHeader = input<boolean>(true);
  readonly resetNonce = input<number>(0);

  readonly filtersApply = output<CatalogFilterCriteria>();
  readonly clearAll = output<void>();
  readonly retryCategories = output<void>();

  protected readonly draftCategoryValue = signal<string>('all');
  protected readonly draftBrand = signal<string>('');
  protected readonly draftMinPrice = signal<string>('');
  protected readonly draftMaxPrice = signal<string>('');
  protected readonly priceError = signal<string | null>(null);

  protected readonly categoryOptions = computed<readonly RadioOption<string>[]>(() => [
    { value: 'all', label: 'All Categories' },
    ...this.categories().map((cat) => ({
      value: String(cat.id),
      label: cat.name,
    })),
  ]);

  protected readonly hasAnyApplied = computed(
    () =>
      this.categoryId() !== null ||
      this.brand() !== null ||
      this.minPrice() !== null ||
      this.maxPrice() !== null,
  );

  constructor() {
    effect(() => {
      // Re-sync draft fields whenever canonical URL state changes or drawer re-opens.
      this.resetNonce();
      const catId = this.categoryId();
      const brandVal = this.brand();
      const minVal = this.minPrice();
      const maxVal = this.maxPrice();

      this.draftCategoryValue.set(catId !== null ? String(catId) : 'all');
      this.draftBrand.set(brandVal ?? '');
      this.draftMinPrice.set(minVal !== null ? String(minVal) : '');
      this.draftMaxPrice.set(maxVal !== null ? String(maxVal) : '');
      this.priceError.set(null);
    });
  }

  protected onCategorySelected(value: string): void {
    this.draftCategoryValue.set(value);
    if (this.mode() === 'instant') {
      const catId = value === 'all' ? null : Number(value);
      const validated = validatePriceBounds(this.draftMinPrice(), this.draftMaxPrice());
      this.filtersApply.emit({
        categoryId: catId !== null && Number.isFinite(catId) ? catId : null,
        brand: normalizeBrandDraft(this.draftBrand(), this.brand()),
        minPrice: validated.valid ? validated.minPrice : this.minPrice(),
        maxPrice: validated.valid ? validated.maxPrice : this.maxPrice(),
      });
    }
  }

  protected onMinInput(val: string): void {
    this.draftMinPrice.set(val);
    if (this.priceError()) {
      this.priceError.set(null);
    }
  }

  protected onMaxInput(val: string): void {
    this.draftMaxPrice.set(val);
    if (this.priceError()) {
      this.priceError.set(null);
    }
  }

  protected onFormSubmit(event: Event): void {
    event.preventDefault();
    const collected = this.validateAndCollect();
    if (collected) {
      this.filtersApply.emit(collected);
    }
  }

  /**
   * Validates current draft inputs and returns normalized criteria or `null` when price bounds fail.
   */
  validateAndCollect(): CatalogFilterCriteria | null {
    const validated = validatePriceBounds(this.draftMinPrice(), this.draftMaxPrice());
    if (!validated.valid) {
      this.priceError.set(validated.error);
      return null;
    }
    this.priceError.set(null);

    const catRaw = this.draftCategoryValue();
    const categoryId = catRaw === 'all' ? null : Number(catRaw);
    const trimmedBrand = this.draftBrand().trim();

    return {
      categoryId: categoryId !== null && Number.isFinite(categoryId) ? categoryId : null,
      brand: trimmedBrand ? trimmedBrand : null,
      minPrice: validated.minPrice,
      maxPrice: validated.maxPrice,
    };
  }

  clearDraftInputs(): void {
    this.draftCategoryValue.set('all');
    this.draftBrand.set('');
    this.draftMinPrice.set('');
    this.draftMaxPrice.set('');
    this.priceError.set(null);
  }
}

function normalizeBrandDraft(draft: string, fallback: string | null): string | null {
  const trimmed = draft.trim();
  if (trimmed) {
    return trimmed;
  }
  return draft === '' ? null : fallback;
}

