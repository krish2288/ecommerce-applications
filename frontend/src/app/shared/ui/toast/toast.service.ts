import { AriaLivePoliteness, LiveAnnouncer } from '@angular/cdk/a11y';
import { computed, inject, Injectable, OnDestroy, signal } from '@angular/core';
import { createControlId } from '../internal/form-control-state';
import { ToastOptions, ToastRecord, ToastVariant } from './toast.model';

const DEFAULT_DURATION_MS = 5000;
const MAX_VISIBLE_TOASTS = 3;

interface TimerEntry {
  timerId: ReturnType<typeof setTimeout> | null;
  startedAtMs: number;
  remainingMs: number;
}

/**
 * Signal-driven transient UI toast notification state.
 * Keep separate from persisted backend notifications (`/api/notifications`).
 */
@Injectable({ providedIn: 'root' })
export class ToastService implements OnDestroy {
  private readonly liveAnnouncer = inject(LiveAnnouncer);
  private readonly items = signal<readonly ToastRecord[]>([]);
  private readonly timers = new Map<string, TimerEntry>();

  readonly toasts = this.items.asReadonly();
  readonly count = computed(() => this.items().length);

  show(options: ToastOptions): string {
    const title = options.title.trim();
    const message = options.message?.trim() ? options.message.trim() : null;
    if (!title) {
      return '';
    }

    const persistent = options.persistent === true || options.durationMs === 0;
    const durationMs = persistent
      ? 0
      : Math.max(500, options.durationMs ?? DEFAULT_DURATION_MS);
    const dismissible = options.dismissible ?? true;
    const dedupeKey =
      options.dedupeKey?.trim() || `${options.variant}::${title}::${message ?? ''}`;

    const existing = this.items().find((t) => t.dedupeKey === dedupeKey);
    if (existing) {
      const updated: ToastRecord = {
        ...existing,
        title,
        message,
        dismissible,
        persistent,
        durationMs,
        createdAtMs: Date.now(),
      };
      this.items.update((list) => list.map((t) => (t.id === existing.id ? updated : t)));
      this.clearTimer(existing.id);
      if (!persistent) {
        this.startTimer(existing.id, durationMs);
      }
      this.announceToast(options.variant, title, message);
      return existing.id;
    }

    const id = createControlId('brevik-toast');
    const record: ToastRecord = {
      id,
      variant: options.variant,
      title,
      message,
      dismissible,
      persistent,
      durationMs,
      dedupeKey,
      createdAtMs: Date.now(),
    };

    const current = this.items();
    let next = [...current, record];
    if (next.length > MAX_VISIBLE_TOASTS) {
      const evictCandidate =
        next.find((t) => !t.persistent) ?? next[0];
      this.clearTimer(evictCandidate.id);
      next = next.filter((t) => t.id !== evictCandidate.id);
    }

    this.items.set(next);
    if (!persistent) {
      this.startTimer(id, durationMs);
    }
    this.announceToast(options.variant, title, message);
    return id;
  }

  success(title: string, message?: string, overrides?: Partial<ToastOptions>): string {
    return this.show({ ...overrides, variant: 'success', title, message });
  }

  info(title: string, message?: string, overrides?: Partial<ToastOptions>): string {
    return this.show({ ...overrides, variant: 'info', title, message });
  }

  warning(title: string, message?: string, overrides?: Partial<ToastOptions>): string {
    return this.show({ ...overrides, variant: 'warning', title, message });
  }

  error(title: string, message?: string, overrides?: Partial<ToastOptions>): string {
    return this.show({ ...overrides, variant: 'error', title, message });
  }

  dismiss(id: string): void {
    this.clearTimer(id);
    this.items.update((list) => list.filter((t) => t.id !== id));
  }

  dismissByDedupeKey(dedupeKey: string): void {
    const cleanKey = dedupeKey.trim();
    if (!cleanKey) {
      return;
    }
    const matchingIds = this.items()
      .filter((t) => t.dedupeKey === cleanKey)
      .map((t) => t.id);
    if (matchingIds.length === 0) {
      return;
    }
    for (const id of matchingIds) {
      this.clearTimer(id);
    }
    const idSet = new Set(matchingIds);
    this.items.update((list) => list.filter((t) => !idSet.has(t.id)));
  }

  clear(): void {
    for (const id of this.timers.keys()) {
      this.clearTimer(id);
    }
    this.timers.clear();
    this.items.set([]);
    this.liveAnnouncer.clear();
  }

  pauseTimer(id: string): void {
    const entry = this.timers.get(id);
    if (!entry || entry.timerId === null) {
      return;
    }
    clearTimeout(entry.timerId);
    entry.timerId = null;
    const elapsed = Math.max(0, Date.now() - entry.startedAtMs);
    entry.remainingMs = Math.max(100, entry.remainingMs - elapsed);
  }

  resumeTimer(id: string): void {
    const record = this.items().find((t) => t.id === id);
    if (!record || record.persistent) {
      return;
    }
    const existing = this.timers.get(id);
    const remaining = existing?.remainingMs ?? record.durationMs;
    if (existing && existing.timerId !== null) {
      return;
    }
    this.startTimer(id, remaining);
  }

  ngOnDestroy(): void {
    this.clear();
  }

  private announceToast(variant: ToastVariant, title: string, message: string | null): void {
    const politeness: AriaLivePoliteness =
      variant === 'error' || variant === 'warning' ? 'assertive' : 'polite';
    const text = message ? `${title}. ${message}` : title;
    void this.liveAnnouncer.announce(text, politeness);
  }

  private startTimer(id: string, durationMs: number): void {
    this.clearTimer(id);
    const entry: TimerEntry = {
      timerId: setTimeout(() => {
        this.dismiss(id);
      }, durationMs),
      startedAtMs: Date.now(),
      remainingMs: durationMs,
    };
    this.timers.set(id, entry);
  }

  private clearTimer(id: string): void {
    const entry = this.timers.get(id);
    if (entry?.timerId !== null && entry?.timerId !== undefined) {
      clearTimeout(entry.timerId);
    }
    this.timers.delete(id);
  }
}
