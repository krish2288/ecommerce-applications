import { computed, DestroyRef, DOCUMENT, inject, Injectable, signal } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { NavigationStart, Router } from '@angular/router';
import { filter } from 'rxjs';
import { OverlayScrollLockService } from './overlay-scroll-lock.service';

export interface ActiveOverlayEntry {
  readonly id: string;
  readonly close: () => void;
  readonly triggerElement: HTMLElement | null;
}

/**
 * Tracks active transient overlays in LIFO stack order, disposes all active overlays
 * cleanly across route navigation, and restores focus safely even if the original trigger
 * element was detached from the DOM while the overlay was open.
 */
@Injectable({ providedIn: 'root' })
export class OverlayStackService {
  private readonly router = inject(Router, { optional: true });
  private readonly destroyRef = inject(DestroyRef);
  private readonly document = inject(DOCUMENT);
  private readonly scrollLock = inject(OverlayScrollLockService);

  private readonly entries = signal<readonly ActiveOverlayEntry[]>([]);

  readonly activeCount = computed(() => this.entries().length);
  readonly topOverlayId = computed(() => {
    const list = this.entries();
    return list.length > 0 ? list[list.length - 1].id : null;
  });

  constructor() {
    if (this.router) {
      this.router.events
        .pipe(
          filter((event) => event instanceof NavigationStart),
          takeUntilDestroyed(this.destroyRef),
        )
        .subscribe(() => {
          this.closeAllOnNavigation();
        });
    }
  }

  register(entry: ActiveOverlayEntry): void {
    const filtered = this.entries().filter((item) => item.id !== entry.id);
    this.entries.set([...filtered, entry]);
  }

  unregister(id: string): void {
    if (!this.entries().some((item) => item.id === id)) {
      return;
    }
    this.entries.set(this.entries().filter((item) => item.id !== id));
  }

  isTopOverlay(id: string): boolean {
    return this.topOverlayId() === id;
  }

  captureActiveElement(): HTMLElement | null {
    const active = this.document?.activeElement;
    return active instanceof HTMLElement ? active : null;
  }

  restoreFocus(preferred: HTMLElement | null): void {
    if (preferred && this.document?.contains(preferred) && typeof preferred.focus === 'function') {
      preferred.focus({ preventScroll: true });
      return;
    }

    const fallback =
      this.document?.querySelector<HTMLElement>('main h1, main, [tabindex="-1"]') ?? null;
    if (fallback && typeof fallback.focus === 'function') {
      if (!fallback.hasAttribute('tabindex')) {
        fallback.setAttribute('tabindex', '-1');
      }
      fallback.focus({ preventScroll: true });
    }
  }

  closeAllOnNavigation(): void {
    const snapshot = [...this.entries()].reverse();
    for (const entry of snapshot) {
      try {
        entry.close();
      } catch {
        // Ignore already-disposed overlays during route teardown
      }
    }
    this.entries.set([]);
    this.scrollLock.releaseAll();
  }
}
