export type ToastVariant = 'success' | 'error' | 'warning' | 'info';

export interface ToastOptions {
  readonly variant: ToastVariant;
  readonly title: string;
  readonly message?: string;
  /**
   * Auto-dismiss duration in milliseconds. Defaults to `5000`.
   * Set `0` or `persistent: true` to require explicit dismissal.
   */
  readonly durationMs?: number;
  readonly persistent?: boolean;
  readonly dismissible?: boolean;
  readonly dedupeKey?: string;
}

export interface ToastRecord {
  readonly id: string;
  readonly variant: ToastVariant;
  readonly title: string;
  readonly message: string | null;
  readonly dismissible: boolean;
  readonly persistent: boolean;
  readonly durationMs: number;
  readonly dedupeKey: string;
  readonly createdAtMs: number;
}
