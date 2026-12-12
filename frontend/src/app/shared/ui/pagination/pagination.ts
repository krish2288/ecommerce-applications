import { ChangeDetectionStrategy, Component, computed, input, output } from '@angular/core';
import { Icon } from '../icon/icon';

export type PaginationEntry =
  | { readonly kind: 'page'; readonly pageIndex: number; readonly label: number; readonly key: string }
  | { readonly kind: 'ellipsis'; readonly key: string };

@Component({
  selector: 'app-pagination',
  standalone: true,
  imports: [Icon],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './pagination.html',
  styleUrl: './pagination.scss',
})
export class Pagination {
  readonly pageIndex = input<number>(0);
  readonly totalPages = input<number>(0);
  readonly totalElements = input<number | null>(null);
  readonly pageSize = input<number | null>(null);
  readonly maxVisiblePages = input<number>(5);
  readonly ariaLabel = input<string>('Pagination navigation');

  readonly pageChange = output<number>();

  protected readonly normalizedTotalPages = computed(() =>
    Math.max(0, Math.trunc(this.totalPages())),
  );

  protected readonly safePageIndex = computed(() => {
    const total = this.normalizedTotalPages();
    if (total === 0) {
      return 0;
    }
    const raw = Math.trunc(this.pageIndex());
    return Math.min(total - 1, Math.max(0, raw));
  });

  protected readonly isVisible = computed(() => this.normalizedTotalPages() > 0);
  protected readonly isFirstPage = computed(() => this.safePageIndex() <= 0);
  protected readonly isLastPage = computed(
    () => this.normalizedTotalPages() === 0 || this.safePageIndex() >= this.normalizedTotalPages() - 1,
  );

  protected readonly summaryLabel = computed(() => {
    const totalPages = this.normalizedTotalPages();
    if (totalPages === 0) {
      return null;
    }
    const currentOneBased = this.safePageIndex() + 1;
    const elements = this.totalElements();
    const size = this.pageSize();

    if (
      typeof elements === 'number' &&
      elements >= 0 &&
      typeof size === 'number' &&
      size > 0
    ) {
      if (elements === 0) {
        return '0 results';
      }
      const start = this.safePageIndex() * size + 1;
      const end = Math.min(elements, start + size - 1);
      return `Showing ${start}–${end} of ${elements}`;
    }

    return `Page ${currentOneBased} of ${totalPages}`;
  });

  protected readonly entries = computed<readonly PaginationEntry[]>(() => {
    const total = this.normalizedTotalPages();
    if (total <= 0) {
      return [];
    }

    const maxButtons = Math.max(3, Math.trunc(this.maxVisiblePages()));
    if (total <= maxButtons) {
      return Array.from({ length: total }, (_, idx) => ({
        kind: 'page',
        pageIndex: idx,
        label: idx + 1,
        key: `p-${idx}`,
      }));
    }

    const current = this.safePageIndex();
    const sideCount = Math.max(1, Math.floor((maxButtons - 3) / 2));
    let start = Math.max(1, current - sideCount);
    let end = Math.min(total - 2, current + sideCount);

    while (end - start + 1 < Math.max(1, maxButtons - 2)) {
      if (start > 1) {
        start -= 1;
      } else if (end < total - 2) {
        end += 1;
      } else {
        break;
      }
    }

    const list: PaginationEntry[] = [
      { kind: 'page', pageIndex: 0, label: 1, key: 'p-0' },
    ];

    if (start > 1) {
      list.push({ kind: 'ellipsis', key: 'e-left' });
    }

    for (let idx = start; idx <= end; idx += 1) {
      list.push({ kind: 'page', pageIndex: idx, label: idx + 1, key: `p-${idx}` });
    }

    if (end < total - 2) {
      list.push({ kind: 'ellipsis', key: 'e-right' });
    }

    list.push({
      kind: 'page',
      pageIndex: total - 1,
      label: total,
      key: `p-${total - 1}`,
    });

    return list;
  });

  protected selectPage(targetIndex: number): void {
    const total = this.normalizedTotalPages();
    const current = this.safePageIndex();
    if (total <= 1) {
      return;
    }
    const clamped = Math.trunc(targetIndex);
    if (clamped < 0 || clamped >= total || clamped === current) {
      return;
    }
    this.pageChange.emit(clamped);
  }
}
