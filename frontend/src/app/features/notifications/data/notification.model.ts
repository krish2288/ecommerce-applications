export interface NotificationUnreadCountDto {
  readonly count: number;
}

export type NotificationIndicatorStatus = 'idle' | 'loading' | 'loaded' | 'error';
