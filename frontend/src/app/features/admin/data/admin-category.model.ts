import { CategoryMutationRequest } from '../../catalog/data/catalog-api.service';
import { CategoryDto } from '../../catalog/data/category.model';

export const ADMIN_CATEGORY_NAME_MAX_LENGTH = 100;
export const ADMIN_CATEGORY_DESCRIPTION_MAX_LENGTH = 500;

export type AdminCategoryDrawerMode = 'closed' | 'create' | 'edit';
export type AdminCategoryMutationKind = 'create' | 'update' | 'deactivate';
export type AdminCategoryAmbiguousResolution =
  | 'unresolved'
  | 'confirmed'
  | 'name-mismatch'
  | 'not-applied'
  | 'inactive-conflict'
  | 'in-use'
  | 'not-found';

export interface AdminCategoryAmbiguousState {
  readonly kind: AdminCategoryMutationKind;
  readonly categoryId: number | null;
  readonly name: string | null;
  readonly message: string;
  readonly submittedRequest: CategoryMutationRequest | null;
  readonly reconciled: boolean;
  readonly resolutionStatus: AdminCategoryAmbiguousResolution;
  readonly allowRetry: boolean;
  readonly resolutionNote: string | null;
}

export interface AdminCategoryConflictState {
  readonly categoryId: number;
  readonly latestCategory: CategoryDto;
  readonly message: string;
}
