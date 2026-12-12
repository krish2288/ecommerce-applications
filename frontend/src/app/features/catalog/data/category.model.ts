export type CategoryStatus = 'ACTIVE' | 'INACTIVE';

export interface CategoryDto {
  readonly id: number;
  readonly name: string;
  readonly description: string | null;
  readonly status: CategoryStatus | string;
  readonly createdAt: string;
}

export type CategoryLoadStatus = 'idle' | 'loading' | 'loaded' | 'error';
