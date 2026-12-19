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
import { Skeleton } from '../../../../shared/ui/skeleton/skeleton';
import { Textarea } from '../../../../shared/ui/textarea/textarea';
import { CategoryMutationRequest } from '../../../catalog/data/catalog-api.service';
import { CategoryDto } from '../../../catalog/data/category.model';
import { resolveCategoryImage } from '../../../catalog/data/product.model';
import {
  ADMIN_CATEGORY_DESCRIPTION_MAX_LENGTH,
  ADMIN_CATEGORY_NAME_MAX_LENGTH,
  AdminCategoryAmbiguousState,
  AdminCategoryConflictState,
  AdminCategoryDrawerMode,
} from '../../data/admin-category.model';

function trimmedRequiredNameValidator(maxLen: number) {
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

@Component({
  selector: 'app-admin-category-form-drawer',
  standalone: true,
  imports: [
    ReactiveFormsModule,
    Drawer,
    Input,
    Textarea,
    Button,
    Badge,
    Icon,
    Skeleton,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './admin-category-form-drawer.html',
  styleUrl: './admin-category-form-drawer.scss',
})
export class AdminCategoryFormDrawer {
  private readonly fb = inject(FormBuilder);
  private readonly confirmDialog = inject(ConfirmDialogService);

  readonly mode = input<AdminCategoryDrawerMode>('closed');
  readonly loadingTarget = input<boolean>(false);
  readonly category = input<CategoryDto | null>(null);
  readonly mutating = input<boolean>(false);
  readonly reconciling = input<boolean>(false);
  readonly serverError = input<string | null>(null);
  readonly fieldErrors = input<Readonly<Record<string, string>> | null>(null);
  readonly conflictState = input<AdminCategoryConflictState | null>(null);
  readonly ambiguousState = input<AdminCategoryAmbiguousState | null>(null);

  readonly createSubmitted = output<CategoryMutationRequest>();
  readonly updateSubmitted = output<{
    readonly id: number;
    readonly payload: CategoryMutationRequest;
    readonly baseline: CategoryDto;
  }>();
  readonly reconcileRequested = output<void>();
  readonly ambiguousDismissRequested = output<void>();
  readonly conflictReloadRequested = output<CategoryDto>();
  readonly closeRequested = output<void>();

  protected readonly submitted = signal(false);
  protected readonly formDirtyTick = signal(0);
  private readonly confirmingDiscard = signal(false);

  protected readonly nameLimit = ADMIN_CATEGORY_NAME_MAX_LENGTH;
  protected readonly descriptionLimit = ADMIN_CATEGORY_DESCRIPTION_MAX_LENGTH;

  protected readonly form = this.fb.nonNullable.group({
    name: ['', [trimmedRequiredNameValidator(ADMIN_CATEGORY_NAME_MAX_LENGTH)]],
    description: ['', [Validators.maxLength(ADMIN_CATEGORY_DESCRIPTION_MAX_LENGTH)]],
  });

  protected readonly isDirty = computed(() => {
    this.formDirtyTick();
    return this.form.dirty;
  });

  protected readonly drawerTitle = computed(() =>
    this.mode() === 'edit' ? 'Edit Category' : 'Add Category',
  );

  protected readonly drawerDescription = computed(() =>
    this.mode() === 'edit'
      ? 'Updates active category metadata. Best-effort pre-save comparison is used.'
      : 'Creates a new ACTIVE catalog category (name and description only).',
  );

  protected readonly mediaPreviewState = computed(() => {
    this.formDirtyTick();
    const candidateName =
      this.form.controls.name.value.trim() || this.category()?.name || '';
    const curatedSrc = resolveCategoryImage(candidateName);
    if (curatedSrc) {
      return {
        src: curatedSrc,
        label: 'Curated Department Artwork',
        note: 'Matches BREVIK local storefront department imagery. Category records store name and description only (no backend imageUrl field).',
      };
    }
    return {
      src: null,
      label: 'Studio Icon Frame (Default)',
      note: 'No custom URL is persisted on Category records; Storefront and Admin render a stone frame fallback for new departments.',
    };
  });

  constructor() {
    this.form.valueChanges.pipe(takeUntilDestroyed()).subscribe(() => {
      this.formDirtyTick.update((n) => n + 1);
    });

    effect(() => {
      const m = this.mode();
      const target = this.category();
      untracked(() => {
        this.submitted.set(false);
        if (m === 'create') {
          this.form.reset({ name: '', description: '' }, { emitEvent: false });
          this.form.markAsPristine();
          this.form.markAsUntouched();
          this.formDirtyTick.update((n) => n + 1);
        } else if (m === 'edit' && target) {
          this.form.reset(
            {
              name: target.name,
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

  protected fieldError(field: 'name' | 'description'): string | null {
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
      return 'Category name is required.';
    }
    if (ctrl.errors['maxLength'] || ctrl.errors['maxlength']) {
      return field === 'name'
        ? `Category name must not exceed ${this.nameLimit} characters.`
        : `Description must not exceed ${this.descriptionLimit} characters.`;
    }
    return serverMsg ?? null;
  }

  protected onSubmit(): void {
    this.submitted.set(true);
    this.form.markAllAsTouched();
    if (this.mutating() || this.form.invalid) {
      return;
    }

    const trimmedName = this.form.controls.name.value.trim();
    const trimmedDesc = this.form.controls.description.value.trim();

    if (this.mode() === 'create') {
      this.createSubmitted.emit({
        name: trimmedName,
        ...(trimmedDesc ? { description: trimmedDesc } : {}),
      });
      return;
    }

    const baseline = this.category();
    if (!baseline) {
      return;
    }

    // Preserve omitted optional description if baseline had null and user left it untouched.
    const includeDescription =
      baseline.description !== null || this.form.controls.description.dirty || trimmedDesc !== '';

    this.updateSubmitted.emit({
      id: baseline.id,
      baseline,
      payload: {
        name: trimmedName,
        ...(includeDescription ? { description: trimmedDesc } : {}),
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
        message: 'Your unsaved category edits will be lost if you close this panel.',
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
