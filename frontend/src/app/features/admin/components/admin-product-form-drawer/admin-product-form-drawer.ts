import { CurrencyPipe } from '@angular/common';
import {
  ChangeDetectionStrategy,
  Component,
  computed,
  effect,
  inject,
  input,
  output,
  signal,
  untracked,
} from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import {
  AbstractControl,
  FormBuilder,
  ReactiveFormsModule,
  ValidationErrors,
  Validators,
} from '@angular/forms';
import { ProductImage } from '../../../../shared/commerce/product-image/product-image';
import { Badge } from '../../../../shared/ui/badge/badge';
import { Button } from '../../../../shared/ui/button/button';
import { ConfirmDialogService } from '../../../../shared/ui/confirm-dialog/confirm-dialog.service';
import { Drawer } from '../../../../shared/ui/drawer/drawer';
import { Icon } from '../../../../shared/ui/icon/icon';
import { Input } from '../../../../shared/ui/input/input';
import { Select, SelectOption } from '../../../../shared/ui/select/select';
import { Skeleton } from '../../../../shared/ui/skeleton/skeleton';
import { Textarea } from '../../../../shared/ui/textarea/textarea';
import { CreateProductRequest, UpdateProductRequest } from '../../../catalog/data/catalog-api.service';
import { CategoryDto } from '../../../catalog/data/category.model';
import {
  PRODUCT_FALLBACK_IMAGE,
  ProductDto,
  resolveProductMedia,
} from '../../../catalog/data/product.model';
import {
  ADMIN_PRODUCT_BRAND_MAX_LENGTH,
  ADMIN_PRODUCT_IMAGE_URL_MAX_LENGTH,
  ADMIN_PRODUCT_NAME_MAX_LENGTH,
  ADMIN_PRODUCT_SKU_MAX_LENGTH,
  AdminProductAmbiguousState,
  AdminProductConflictState,
  AdminProductDrawerMode,
} from '../../data/admin-product.model';
import {
  calculateFinalPricePreview,
  parseStrictDiscountPercentage,
  parseStrictProductPrice,
  validateProductImageUrl,
} from '../../data/admin-product.utils';

function trimmedRequiredValidator(maxLen: number) {
  return (control: AbstractControl): ValidationErrors | null => {
    const raw = typeof control.value === 'string' ? control.value.trim() : '';
    if (!raw) {
      return { required: true };
    }
    if (raw.length > maxLen) {
      return { maxLength: { max: maxLen, actual: raw.length } };
    }
    return null;
  };
}

function strictPriceValidator(control: AbstractControl): ValidationErrors | null {
  return parseStrictProductPrice(control.value) === null ? { invalidPrice: true } : null;
}

function strictDiscountValidator(control: AbstractControl): ValidationErrors | null {
  return parseStrictDiscountPercentage(control.value) === null ? { invalidDiscount: true } : null;
}

function safeImageUrlValidator(control: AbstractControl): ValidationErrors | null {
  const result = validateProductImageUrl(control.value);
  return result.valid ? null : { invalidImageUrl: result.error };
}

@Component({
  selector: 'app-admin-product-form-drawer',
  standalone: true,
  imports: [
    CurrencyPipe,
    ReactiveFormsModule,
    Drawer,
    Input,
    Select,
    Textarea,
    Button,
    Badge,
    Icon,
    Skeleton,
    ProductImage,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './admin-product-form-drawer.html',
  styleUrl: './admin-product-form-drawer.scss',
})
export class AdminProductFormDrawer {
  private readonly fb = inject(FormBuilder);
  private readonly confirmDialog = inject(ConfirmDialogService);

  readonly mode = input<AdminProductDrawerMode>('closed');
  readonly loadingTarget = input<boolean>(false);
  readonly product = input<ProductDto | null>(null);
  readonly categories = input<readonly CategoryDto[]>([]);
  readonly mutating = input<boolean>(false);
  readonly reconciling = input<boolean>(false);
  readonly serverError = input<string | null>(null);
  readonly fieldErrors = input<Readonly<Record<string, string>> | null>(null);
  readonly conflictState = input<AdminProductConflictState | null>(null);
  readonly ambiguousState = input<AdminProductAmbiguousState | null>(null);

  readonly createSubmitted = output<CreateProductRequest>();
  readonly updateSubmitted = output<{
    readonly id: number;
    readonly payload: UpdateProductRequest;
    readonly baseline: ProductDto;
  }>();
  readonly reconcileRequested = output<void>();
  readonly ambiguousDismissRequested = output<void>();
  readonly conflictReloadRequested = output<ProductDto>();
  readonly closeRequested = output<void>();

  protected readonly submitted = signal(false);
  protected readonly formDirtyTick = signal(0);
  private readonly confirmingDiscard = signal(false);

  protected readonly form = this.fb.nonNullable.group({
    sku: ['', [trimmedRequiredValidator(ADMIN_PRODUCT_SKU_MAX_LENGTH)]],
    name: ['', [trimmedRequiredValidator(ADMIN_PRODUCT_NAME_MAX_LENGTH)]],
    brand: ['', [Validators.maxLength(ADMIN_PRODUCT_BRAND_MAX_LENGTH)]],
    categoryId: ['', [Validators.required]],
    price: ['', [strictPriceValidator]],
    discountPercentage: ['0', [strictDiscountValidator]],
    imageUrl: ['', [safeImageUrlValidator]],
    description: [''],
  });

  protected readonly categoryOptions = computed<readonly SelectOption<string>[]>(() =>
    this.categories().map((cat) => ({ label: cat.name, value: String(cat.id) })),
  );

  protected readonly isDirty = computed(() => {
    this.formDirtyTick();
    return this.form.dirty;
  });

  protected readonly drawerTitle = computed(() =>
    this.mode() === 'edit' ? 'Edit Product' : 'Add Product',
  );

  protected readonly drawerDescription = computed(() =>
    this.mode() === 'edit'
      ? 'SKU is immutable after creation. Updates apply to the active catalog record.'
      : 'Creates a new ACTIVE product in the catalog.',
  );

  protected readonly pricePreview = computed(() => {
    this.formDirtyTick();
    return calculateFinalPricePreview(
      this.form.controls.price.value,
      this.form.controls.discountPercentage.value,
    );
  });

  protected readonly isZeroFinalPrice = computed(
    () => this.pricePreview().valid && this.pricePreview().finalPrice === 0,
  );

  protected readonly imagePreviewState = computed(() => {
    this.formDirtyTick();
    const rawUrl = this.form.controls.imageUrl.value;
    const urlCheck = validateProductImageUrl(rawUrl);
    if (!urlCheck.valid) {
      return {
        src: PRODUCT_FALLBACK_IMAGE,
        label: 'Invalid Image URL — Fallback Shown',
        note: urlCheck.error ?? 'Invalid image URL.',
        isFallback: true,
      };
    }

    const sku =
      this.mode() === 'edit' ? (this.product()?.sku ?? '') : this.form.controls.sku.value.trim();
    const curatedAsset = sku ? resolveProductMedia({ sku, imageUrl: null }) : null;
    const hasCuratedSkuAsset = Boolean(curatedAsset && !curatedAsset.isFallback);

    if (hasCuratedSkuAsset && curatedAsset && urlCheck.normalizedUrl) {
      return {
        src: curatedAsset.src,
        label: 'Curated SKU Asset Takes Precedence',
        note: 'Curated BREVIK SKU photography takes storefront display precedence over custom imageUrl values.',
        isFallback: false,
      };
    }

    if (hasCuratedSkuAsset && curatedAsset) {
      return {
        src: curatedAsset.src,
        label: 'Curated SKU Asset',
        note: 'Mapped local BREVIK studio photography for this SKU.',
        isFallback: false,
      };
    }

    if (urlCheck.normalizedUrl) {
      return {
        src: urlCheck.normalizedUrl,
        label: 'Custom URL Preview (Unverified)',
        note: 'URL syntax checked; remote reachability and image contents are not verified by the backend.',
        isFallback: false,
      };
    }

    return {
      src: PRODUCT_FALLBACK_IMAGE,
      label: 'Default Studio Placeholder',
      note: 'No custom URL supplied; catalog cards render the default studio placeholder.',
      isFallback: true,
    };
  });

  protected readonly nameLimit = ADMIN_PRODUCT_NAME_MAX_LENGTH;
  protected readonly skuLimit = ADMIN_PRODUCT_SKU_MAX_LENGTH;
  protected readonly imageUrlLimit = ADMIN_PRODUCT_IMAGE_URL_MAX_LENGTH;

  constructor() {
    this.form.valueChanges.pipe(takeUntilDestroyed()).subscribe(() => {
      this.formDirtyTick.update((n) => n + 1);
    });

    effect(() => {
      const m = this.mode();
      const target = this.product();
      untracked(() => {
        this.submitted.set(false);
        if (m === 'create') {
          this.form.controls.sku.enable({ emitEvent: false });
          this.form.reset(
            {
              sku: '',
              name: '',
              brand: '',
              categoryId: '',
              price: '',
              discountPercentage: '0',
              imageUrl: '',
              description: '',
            },
            { emitEvent: false },
          );
          this.form.markAsPristine();
          this.form.markAsUntouched();
          this.formDirtyTick.update((n) => n + 1);
        } else if (m === 'edit' && target) {
          this.form.controls.sku.disable({ emitEvent: false });
          this.form.reset(
            {
              sku: target.sku,
              name: target.name,
              brand: target.brand ?? '',
              categoryId: String(target.categoryId),
              price: target.price.toFixed(2),
              discountPercentage: String(target.discountPercentage ?? 0),
              imageUrl: target.imageUrl ?? '',
              description: target.description ?? '',
            },
            { emitEvent: false },
          );
          this.form.markAsPristine();
          this.form.markAsUntouched();
          this.formDirtyTick.update((n) => n + 1);
        }
      });
    });
  }

  protected fieldError(
    field: 'sku' | 'name' | 'brand' | 'categoryId' | 'price' | 'discountPercentage' | 'imageUrl',
  ): string | null {
    const serverMap = this.fieldErrors();
    const serverMsg = serverMap?.[field];
    const ctrl = this.form.controls[field];
    if (serverMsg && (!ctrl.dirty || !ctrl.touched)) {
      return serverMsg;
    }

    const shouldShow = this.submitted() || ctrl.touched;
    if (!shouldShow || !ctrl.errors) {
      return serverMsg ?? null;
    }

    if (ctrl.errors['required']) {
      switch (field) {
        case 'sku':
          return 'SKU is required.';
        case 'name':
          return 'Product name is required.';
        case 'categoryId':
          return 'Select an active category.';
      }
    }
    if (ctrl.errors['maxLength'] || ctrl.errors['maxlength']) {
      return `Exceeds backend character limit for ${field}.`;
    }
    if (ctrl.errors['invalidPrice']) {
      return 'Enter a valid price between 0.01 and 99,999,999.99 (max 2 decimals).';
    }
    if (ctrl.errors['invalidDiscount']) {
      return 'Discount must be between 0.00 and 100.00 (max 2 decimals).';
    }
    if (ctrl.errors['invalidImageUrl']) {
      return String(ctrl.errors['invalidImageUrl']);
    }
    return serverMsg ?? null;
  }

  protected onSubmit(): void {
    this.submitted.set(true);
    this.form.markAllAsTouched();
    if (this.mutating() || this.form.invalid) {
      return;
    }

    const categoryId = Number(this.form.controls.categoryId.value);
    const price = parseStrictProductPrice(this.form.controls.price.value);
    const discountPercentage = parseStrictDiscountPercentage(
      this.form.controls.discountPercentage.value,
    );
    const urlCheck = validateProductImageUrl(this.form.controls.imageUrl.value);

    if (
      !Number.isSafeInteger(categoryId) ||
      categoryId < 1 ||
      price === null ||
      discountPercentage === null ||
      !urlCheck.valid
    ) {
      return;
    }

    const activeCatExists = this.categories().some((c) => c.id === categoryId);
    if (!activeCatExists) {
      this.form.controls.categoryId.setErrors({ required: true });
      return;
    }

    if (this.mode() === 'create') {
      this.createSubmitted.emit({
        sku: this.form.controls.sku.value.trim(),
        name: this.form.controls.name.value.trim(),
        description: this.form.controls.description.value.trim() || null,
        categoryId,
        brand: this.form.controls.brand.value.trim() || null,
        price,
        discountPercentage,
        imageUrl: urlCheck.normalizedUrl,
      });
      return;
    }

    const baseline = this.product();
    if (!baseline) {
      return;
    }

    this.updateSubmitted.emit({
      id: baseline.id,
      baseline,
      payload: {
        name: this.form.controls.name.value.trim(),
        description: this.form.controls.description.value.trim(),
        categoryId,
        brand: this.form.controls.brand.value.trim(),
        price,
        discountPercentage,
        imageUrl: urlCheck.normalizedUrl ?? '',
      },
    });
  }

  protected onCancelRequested(): void {
    if (this.mutating() || this.confirmingDiscard()) {
      return;
    }
    if (!this.form.dirty) {
      this.closeRequested.emit();
      return;
    }

    this.confirmingDiscard.set(true);
    this.confirmDialog
      .confirm({
        title: 'Discard Unsaved Changes?',
        message: 'Your unsaved product edits will be lost if you close this panel.',
        confirmLabel: 'Discard Changes',
        cancelLabel: 'Continue Editing',
        variant: 'destructive',
      })
      .subscribe((confirmed) => {
        this.confirmingDiscard.set(false);
        if (confirmed) {
          this.closeRequested.emit();
        }
      });
  }

  protected onDrawerClosed(reason: string): void {
    if (reason !== 'programmatic') {
      this.closeRequested.emit();
    }
  }

  protected onEscapePressed(event: Event): void {
    if (this.form.dirty && !this.mutating()) {
      event.stopPropagation();
      event.preventDefault();
      this.onCancelRequested();
    }
  }
}
