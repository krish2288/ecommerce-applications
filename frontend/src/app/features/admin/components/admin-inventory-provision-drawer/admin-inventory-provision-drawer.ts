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
import { Badge } from '../../../../shared/ui/badge/badge';
import { Button } from '../../../../shared/ui/button/button';
import { ConfirmDialogService } from '../../../../shared/ui/confirm-dialog/confirm-dialog.service';
import { Drawer } from '../../../../shared/ui/drawer/drawer';
import { Icon } from '../../../../shared/ui/icon/icon';
import { Input } from '../../../../shared/ui/input/input';
import { Select, SelectOption } from '../../../../shared/ui/select/select';
import { ProductDto } from '../../../catalog/data/product.model';
import { CreateInventoryRequest } from '../../../inventory/data/inventory.model';
import {
  ADMIN_INVENTORY_MAX_WAREHOUSE_LENGTH,
  AdminInventoryAmbiguousState,
  ProvisionEligibilityState,
} from '../../data/admin-inventory.model';
import { parseStrictNonNegativeIntInput, parseStrictPositiveIntInput } from '../../data/admin-inventory.utils';

function strictNonNegativeIntValidator() {
  return (control: AbstractControl): ValidationErrors | null => {
    const raw = String(control.value ?? '').trim();
    if (!raw) {
      return { required: true };
    }
    return parseStrictNonNegativeIntInput(raw) === null ? { integerNonNegative: true } : null;
  };
}

@Component({
  selector: 'app-admin-inventory-provision-drawer',
  standalone: true,
  imports: [
    ReactiveFormsModule,
    Drawer,
    Select,
    Input,
    Button,
    Badge,
    Icon,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './admin-inventory-provision-drawer.html',
  styleUrl: './admin-inventory-provision-drawer.scss',
})
export class AdminInventoryProvisionDrawer {
  private readonly fb = inject(FormBuilder);
  private readonly confirmDialog = inject(ConfirmDialogService);

  readonly open = input<boolean>(false);
  readonly unprovisionedProducts = input<readonly ProductDto[]>([]);
  readonly searchResults = input<readonly ProductDto[]>([]);
  readonly searchLoading = input<boolean>(false);
  readonly searchError = input<string | null>(null);
  readonly catalogScopeComplete = input<boolean>(true);
  readonly catalogAvailable = input<boolean>(true);
  readonly eligibility = input<ProvisionEligibilityState | null>(null);
  readonly mutating = input<boolean>(false);
  readonly reconciling = input<boolean>(false);
  readonly serverError = input<string | null>(null);
  readonly fieldErrors = input<Readonly<Record<string, string>> | null>(null);
  readonly ambiguousState = input<AdminInventoryAmbiguousState | null>(null);

  readonly productSelected = output<number>();
  readonly catalogSearchRequested = output<string>();
  readonly provisionSubmitted = output<CreateInventoryRequest>();
  readonly reconcileRequested = output<void>();
  readonly ambiguousDismissRequested = output<void>();
  readonly closeRequested = output<void>();

  protected readonly submitted = signal(false);
  protected readonly formDirtyTick = signal(0);
  protected readonly catalogKeyword = signal('');
  private readonly confirmingDiscard = signal(false);

  protected readonly warehouseLimit = ADMIN_INVENTORY_MAX_WAREHOUSE_LENGTH;

  protected readonly form = this.fb.nonNullable.group({
    productId: ['', [Validators.required]],
    availableQuantity: ['10', [strictNonNegativeIntValidator()]],
    reorderLevel: ['10', [strictNonNegativeIntValidator()]],
    warehouseLocation: ['', [Validators.maxLength(ADMIN_INVENTORY_MAX_WAREHOUSE_LENGTH)]],
  });

  protected readonly candidateProducts = computed<readonly ProductDto[]>(() => {
    const merged = new Map<number, ProductDto>();
    for (const p of this.unprovisionedProducts()) {
      merged.set(p.id, p);
    }
    for (const p of this.searchResults()) {
      merged.set(p.id, p);
    }
    return Array.from(merged.values()).sort((a, b) => a.id - b.id);
  });

  protected readonly productOptions = computed<readonly SelectOption<string>[]>(() =>
    this.candidateProducts().map((p) => ({
      value: String(p.id),
      label: `#${p.id} · ${p.sku} — ${p.name}`,
    })),
  );

  protected readonly selectedProduct = computed<ProductDto | null>(() => {
    this.formDirtyTick();
    const id = parseStrictPositiveIntInput(this.form.controls.productId.value);
    if (id === null) {
      return null;
    }
    return this.candidateProducts().find((p) => p.id === id) ?? null;
  });

  protected readonly isDirty = computed(() => {
    this.formDirtyTick();
    return this.form.dirty;
  });

  protected readonly canSubmitProvision = computed(() => {
    if (this.mutating()) {
      return false;
    }
    const elig = this.eligibility();
    const prod = this.selectedProduct();
    if (!prod) {
      return false;
    }
    if (elig && elig.productId === prod.id && elig.kind !== 'eligible-absent') {
      return false;
    }
    return true;
  });

  constructor() {
    this.form.valueChanges.pipe(takeUntilDestroyed()).subscribe(() => {
      this.formDirtyTick.update((v) => v + 1);
    });

    effect(() => {
      const isOpen = this.open();
      untracked(() => {
        if (!isOpen) {
          this.submitted.set(false);
          this.catalogKeyword.set('');
          return;
        }
        this.submitted.set(false);
        this.catalogKeyword.set('');
        this.form.reset({
          productId: '',
          availableQuantity: '10',
          reorderLevel: '10',
          warehouseLocation: '',
        });
        this.form.markAsPristine();
        this.form.markAsUntouched();
        this.formDirtyTick.update((v) => v + 1);
      });
    });
  }

  protected onProductChanged(rawValue: string | null): void {
    const val = rawValue ?? '';
    this.form.controls.productId.setValue(val);
    this.form.controls.productId.markAsDirty();
    this.form.controls.productId.markAsTouched();
    this.formDirtyTick.update((v) => v + 1);

    const parsedId = parseStrictPositiveIntInput(val);
    if (parsedId !== null) {
      this.productSelected.emit(parsedId);
    }
  }

  protected onSearchCatalog(): void {
    this.catalogSearchRequested.emit(this.catalogKeyword().trim());
  }

  protected fieldError(
    field: 'productId' | 'availableQuantity' | 'reorderLevel' | 'warehouseLocation',
  ): string | null {
    const serverMsg = this.fieldErrors()?.[field];
    const ctrl = this.form.controls[field];
    if (serverMsg && (!ctrl.dirty || !ctrl.touched)) {
      return serverMsg;
    }
    const show = this.submitted() || ctrl.touched;
    if (!show || !ctrl.errors) {
      return serverMsg ?? null;
    }
    if (ctrl.errors['required']) {
      return field === 'productId'
        ? 'Select an eligible active catalog product.'
        : 'Whole number value (0 or greater) is required.';
    }
    if (ctrl.errors['integerNonNegative']) {
      return 'Enter a whole integer between 0 and 2,147,483,647.';
    }
    if (ctrl.errors['maxlength']) {
      return `Warehouse location must not exceed ${this.warehouseLimit} characters.`;
    }
    return serverMsg ?? null;
  }

  protected onSubmit(): void {
    this.submitted.set(true);
    this.form.markAllAsTouched();
    if (!this.canSubmitProvision() || this.form.invalid) {
      return;
    }
    const prod = this.selectedProduct();
    const available = parseStrictNonNegativeIntInput(this.form.controls.availableQuantity.value);
    const reorder = parseStrictNonNegativeIntInput(this.form.controls.reorderLevel.value);
    if (!prod || available === null || reorder === null) {
      return;
    }
    const warehouse = this.form.controls.warehouseLocation.value.trim();

    this.provisionSubmitted.emit({
      productId: prod.id,
      sku: prod.sku,
      availableQuantity: available,
      reorderLevel: reorder,
      ...(warehouse ? { warehouseLocation: warehouse } : {}),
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
        title: 'Discard Inventory Initialization?',
        message: 'Your unsaved initialization inputs will be lost if you close this panel.',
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
