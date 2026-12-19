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
import { Badge, BadgeVariant } from '../../../../shared/ui/badge/badge';
import { Button } from '../../../../shared/ui/button/button';
import { Checkbox } from '../../../../shared/ui/checkbox/checkbox';
import { ConfirmDialogService } from '../../../../shared/ui/confirm-dialog/confirm-dialog.service';
import { Drawer } from '../../../../shared/ui/drawer/drawer';
import { Icon } from '../../../../shared/ui/icon/icon';
import { Input } from '../../../../shared/ui/input/input';
import { Skeleton } from '../../../../shared/ui/skeleton/skeleton';
import { ProductDto } from '../../../catalog/data/product.model';
import {
  InventoryDto,
  InventoryStockStatus,
  UpdateInventoryThresholdRequest,
} from '../../../inventory/data/inventory.model';
import {
  ADMIN_INVENTORY_MAX_WAREHOUSE_LENGTH,
  AdminInventoryAmbiguousState,
  AdminInventoryMutationKind,
  AdminInventoryThresholdConflictState,
} from '../../data/admin-inventory.model';
import { UnresolvedAddStockRecord } from '../../data/admin-inventory-mutation-registry.service';
import {
  calculateExpectedAvailableStock,
  calculatePhysicalStock,
  parseStrictNonNegativeIntInput,
  parseStrictPositiveIntInput,
} from '../../data/admin-inventory.utils';

function strictPositiveIntValidator() {
  return (control: AbstractControl): ValidationErrors | null => {
    const raw = String(control.value ?? '').trim();
    if (!raw) {
      return { required: true };
    }
    return parseStrictPositiveIntInput(raw) === null ? { integerPositive: true } : null;
  };
}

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
  selector: 'app-admin-inventory-adjust-drawer',
  standalone: true,
  imports: [
    ReactiveFormsModule,
    Drawer,
    Input,
    Button,
    Badge,
    Checkbox,
    Icon,
    Skeleton,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './admin-inventory-adjust-drawer.html',
  styleUrl: './admin-inventory-adjust-drawer.scss',
})
export class AdminInventoryAdjustDrawer {
  private readonly fb = inject(FormBuilder);
  private readonly confirmDialog = inject(ConfirmDialogService);

  readonly open = input<boolean>(false);
  readonly loadingTarget = input<boolean>(false);
  readonly inventory = input<InventoryDto | null>(null);
  readonly product = input<ProductDto | null>(null);
  readonly mutatingAction = input<AdminInventoryMutationKind | null>(null);
  readonly reconciling = input<boolean>(false);
  readonly serverError = input<string | null>(null);
  readonly fieldErrors = input<Readonly<Record<string, string>> | null>(null);
  readonly thresholdConflict = input<AdminInventoryThresholdConflictState | null>(null);
  readonly ambiguousState = input<AdminInventoryAmbiguousState | null>(null);
  readonly unresolvedRecord = input<UnresolvedAddStockRecord | null>(null);
  readonly storageCorrupted = input<boolean>(false);
  readonly hasUnresolvedAddStock = input<boolean>(false);

  readonly addStockSubmitted = output<{
    readonly productId: number;
    readonly quantity: number;
    readonly baseline: InventoryDto;
    readonly acknowledgedUnresolved: boolean;
  }>();
  readonly thresholdSubmitted = output<{
    readonly productId: number;
    readonly payload: UpdateInventoryThresholdRequest;
    readonly baseline: InventoryDto;
  }>();
  readonly reconcileRequested = output<void>();
  readonly acknowledgeUnresolvedRequested = output<{
    readonly productId: number;
    readonly confirmed: boolean;
  }>();
  readonly ambiguousDismissRequested = output<void>();
  readonly conflictReloadRequested = output<InventoryDto>();
  readonly closeRequested = output<void>();

  protected readonly addSubmitted = signal(false);
  protected readonly thresholdSubmittedFlag = signal(false);
  protected readonly acknowledgedUnresolved = signal(false);
  protected readonly formDirtyTick = signal(0);
  private readonly confirmingDiscard = signal(false);
  private lastSyncedTargetKey: string | null = null;

  protected readonly warehouseLimit = ADMIN_INVENTORY_MAX_WAREHOUSE_LENGTH;

  protected readonly addStockForm = this.fb.nonNullable.group({
    quantity: ['10', [strictPositiveIntValidator()]],
  });

  protected readonly thresholdForm = this.fb.nonNullable.group({
    reorderLevel: ['10', [strictNonNegativeIntValidator()]],
    warehouseLocation: ['', [Validators.maxLength(ADMIN_INVENTORY_MAX_WAREHOUSE_LENGTH)]],
  });

  protected readonly isMutating = computed(() => this.mutatingAction() !== null);

  protected readonly isDirty = computed(() => {
    this.formDirtyTick();
    return this.addStockForm.dirty || this.thresholdForm.dirty;
  });

  protected readonly drawerTitle = computed(() => {
    const inv = this.inventory();
    return inv ? `Manage Stock · ${inv.sku}` : 'Manage Stock';
  });

  protected readonly drawerDescription = computed(() => {
    const inv = this.inventory();
    const prod = this.product();
    if (!inv) {
      return 'Add stock or update reorder level and warehouse location.';
    }
    return prod
      ? `${prod.name} (Product #${inv.productId}) · Reserved stock is read-only.`
      : `Product #${inv.productId} · Reserved stock is read-only.`;
  });

  protected readonly hasActiveAddStockBlock = computed(
    () => this.storageCorrupted() || this.hasUnresolvedAddStock() || this.unresolvedRecord() !== null,
  );

  protected readonly currentPhysicalTotal = computed(() => {
    const inv = this.inventory();
    if (!inv) {
      return null;
    }
    const calc = calculatePhysicalStock(inv.availableQuantity, inv.reservedQuantity);
    return calc === 'overflow' ? null : calc;
  });

  protected readonly parsedAddQuantity = computed(() => {
    this.formDirtyTick();
    return parseStrictPositiveIntInput(this.addStockForm.controls.quantity.value);
  });

  protected readonly expectedAvailablePreview = computed<number | 'overflow' | null>(() => {
    const inv = this.inventory();
    const qty = this.parsedAddQuantity();
    if (!inv || qty === null) {
      return null;
    }
    return calculateExpectedAvailableStock(inv.availableQuantity, qty, inv.reservedQuantity);
  });

  protected readonly expectedPhysicalPreview = computed<number | 'overflow' | null>(() => {
    const inv = this.inventory();
    const expectedAvail = this.expectedAvailablePreview();
    if (!inv || expectedAvail === null) {
      return null;
    }
    if (expectedAvail === 'overflow') {
      return 'overflow';
    }
    return calculatePhysicalStock(expectedAvail, inv.reservedQuantity);
  });

  constructor() {
    this.addStockForm.valueChanges.pipe(takeUntilDestroyed()).subscribe(() => {
      this.formDirtyTick.update((v) => v + 1);
    });
    this.thresholdForm.valueChanges.pipe(takeUntilDestroyed()).subscribe(() => {
      this.formDirtyTick.update((v) => v + 1);
    });

    effect(() => {
      const isOpen = this.open();
      const target = this.inventory();
      untracked(() => {
        if (!isOpen) {
          this.addSubmitted.set(false);
          this.thresholdSubmittedFlag.set(false);
          this.acknowledgedUnresolved.set(false);
          this.lastSyncedTargetKey = null;
          return;
        }
        if (target) {
          const nextKey = `${target.productId}:${target.reorderLevel}:${target.warehouseLocation ?? ''}`;
          if (this.lastSyncedTargetKey === null || !this.lastSyncedTargetKey.startsWith(`${target.productId}:`)) {
            this.addSubmitted.set(false);
            this.thresholdSubmittedFlag.set(false);
            this.acknowledgedUnresolved.set(false);
            this.addStockForm.reset({ quantity: '10' });
            this.thresholdForm.reset({
              reorderLevel: String(target.reorderLevel),
              warehouseLocation: target.warehouseLocation ?? '',
            });
            this.addStockForm.markAsPristine();
            this.addStockForm.markAsUntouched();
            this.thresholdForm.markAsPristine();
            this.thresholdForm.markAsUntouched();
          } else if (this.lastSyncedTargetKey !== nextKey) {
            this.thresholdSubmittedFlag.set(false);
            this.thresholdForm.reset({
              reorderLevel: String(target.reorderLevel),
              warehouseLocation: target.warehouseLocation ?? '',
            });
            this.thresholdForm.markAsPristine();
            this.thresholdForm.markAsUntouched();
          } else {
            this.addSubmitted.set(false);
            this.acknowledgedUnresolved.set(false);
            this.addStockForm.reset({ quantity: '10' });
            this.addStockForm.markAsPristine();
            this.addStockForm.markAsUntouched();
          }
          this.lastSyncedTargetKey = nextKey;
          this.formDirtyTick.update((v) => v + 1);
        }
      });
    });
  }

  protected statusVariant(status: InventoryStockStatus): BadgeVariant {
    switch (status) {
      case 'OUT_OF_STOCK':
        return 'error';
      case 'LOW_STOCK':
        return 'warning';
      case 'IN_STOCK':
      default:
        return 'success';
    }
  }

  protected addQuantityError(): string | null {
    const serverMsg = this.fieldErrors()?.['quantity'];
    const ctrl = this.addStockForm.controls.quantity;
    if (serverMsg && (!ctrl.dirty || !ctrl.touched)) {
      return serverMsg;
    }
    if (this.expectedAvailablePreview() === 'overflow') {
      return 'Addition exceeds maximum supported total stock capacity (2,147,483,647).';
    }
    const show = this.addSubmitted() || ctrl.touched;
    if (!show || !ctrl.errors) {
      return serverMsg ?? null;
    }
    if (ctrl.errors['required'] || ctrl.errors['integerPositive']) {
      return 'Enter a whole number >= 1 (max 2,147,483,647).';
    }
    return serverMsg ?? null;
  }

  protected thresholdFieldError(field: 'reorderLevel' | 'warehouseLocation'): string | null {
    const serverMsg = this.fieldErrors()?.[field];
    const ctrl = this.thresholdForm.controls[field];
    if (serverMsg && (!ctrl.dirty || !ctrl.touched)) {
      return serverMsg;
    }
    const show = this.thresholdSubmittedFlag() || ctrl.touched;
    if (!show || !ctrl.errors) {
      return serverMsg ?? null;
    }
    if (ctrl.errors['required'] || ctrl.errors['integerNonNegative']) {
      return 'Enter a whole number >= 0 (max 2,147,483,647).';
    }
    if (ctrl.errors['maxlength']) {
      return `Warehouse location must not exceed ${this.warehouseLimit} characters.`;
    }
    return serverMsg ?? null;
  }

  protected onSubmitAddStock(): void {
    this.addSubmitted.set(true);
    this.addStockForm.markAllAsTouched();
    const target = this.inventory();
    const qty = this.parsedAddQuantity();
    if (
      !target ||
      this.isMutating() ||
      this.addStockForm.invalid ||
      qty === null ||
      this.expectedAvailablePreview() === 'overflow'
    ) {
      return;
    }
    if (this.storageCorrupted() || (this.hasActiveAddStockBlock() && !this.acknowledgedUnresolved())) {
      return;
    }
    this.addStockSubmitted.emit({
      productId: target.productId,
      quantity: qty,
      baseline: target,
      acknowledgedUnresolved: this.acknowledgedUnresolved(),
    });
  }

  protected onAcknowledgeUnresolvedWarning(): void {
    const target = this.inventory();
    if (!target || this.isMutating() || this.storageCorrupted() || !this.acknowledgedUnresolved()) {
      return;
    }
    this.acknowledgeUnresolvedRequested.emit({
      productId: target.productId,
      confirmed: true,
    });
    this.acknowledgedUnresolved.set(false);
  }

  protected onSubmitThreshold(): void {
    this.thresholdSubmittedFlag.set(true);
    this.thresholdForm.markAllAsTouched();
    const target = this.inventory();
    const reorder = parseStrictNonNegativeIntInput(this.thresholdForm.controls.reorderLevel.value);
    if (!target || this.isMutating() || this.thresholdForm.invalid || reorder === null) {
      return;
    }
    const wh = this.thresholdForm.controls.warehouseLocation.value.trim();

    this.thresholdSubmitted.emit({
      productId: target.productId,
      baseline: target,
      payload: {
        reorderLevel: reorder,
        warehouseLocation: wh,
      },
    });
  }

  protected onCancelRequested(): void {
    if (this.isMutating() || this.confirmingDiscard()) {
      return;
    }
    if (!this.isDirty()) {
      this.closeRequested.emit();
      return;
    }
    this.confirmingDiscard.set(true);
    this.confirmDialog
      .confirm({
        title: 'Discard Unsaved Stock Edits?',
        message: 'Any unsaved stock quantity or threshold changes in this panel will be discarded.',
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
    if (this.isDirty() && !this.isMutating()) {
      event.stopPropagation();
      event.preventDefault();
      this.onCancelRequested();
    }
  }
}
