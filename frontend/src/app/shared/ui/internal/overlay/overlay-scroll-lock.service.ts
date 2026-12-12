import { BlockScrollStrategy, Overlay } from '@angular/cdk/overlay';
import { computed, inject, Injectable, signal } from '@angular/core';

/**
 * Coordinates background scroll locking across stacked CDK overlays (dialogs, drawers).
 * Maintains a lock-ID set so closing an inner nested overlay never unlocks scrolling
 * prematurely while an outer modal or drawer remains active.
 */
@Injectable({ providedIn: 'root' })
export class OverlayScrollLockService {
  private readonly overlay = inject(Overlay);
  private readonly activeLocks = signal<ReadonlySet<string>>(new Set());
  private sharedStrategy: BlockScrollStrategy | null = null;

  readonly lockCount = computed(() => this.activeLocks().size);
  readonly isLocked = computed(() => this.activeLocks().size > 0);

  acquire(lockId: string): void {
    if (!lockId || this.activeLocks().has(lockId)) {
      return;
    }
    const next = new Set(this.activeLocks());
    const wasEmpty = next.size === 0;
    next.add(lockId);
    this.activeLocks.set(next);

    if (wasEmpty) {
      this.getStrategy().enable();
    }
  }

  release(lockId: string): void {
    if (!lockId || !this.activeLocks().has(lockId)) {
      return;
    }
    const next = new Set(this.activeLocks());
    next.delete(lockId);
    this.activeLocks.set(next);

    if (next.size === 0 && this.sharedStrategy) {
      this.sharedStrategy.disable();
    }
  }

  releaseAll(): void {
    if (this.activeLocks().size === 0) {
      return;
    }
    this.activeLocks.set(new Set());
    if (this.sharedStrategy) {
      this.sharedStrategy.disable();
    }
  }

  private getStrategy(): BlockScrollStrategy {
    if (!this.sharedStrategy) {
      this.sharedStrategy = this.overlay.scrollStrategies.block();
    }
    return this.sharedStrategy;
  }
}
