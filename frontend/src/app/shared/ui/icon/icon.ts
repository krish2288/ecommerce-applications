import { ChangeDetectionStrategy, Component, computed, input } from '@angular/core';

export type IconName =
  | 'search'
  | 'user'
  | 'cart'
  | 'menu'
  | 'close'
  | 'chevron-left'
  | 'chevron-right'
  | 'chevron-down'
  | 'check'
  | 'check-circle'
  | 'alert'
  | 'info'
  | 'eye'
  | 'eye-off'
  | 'loading'
  | 'minus'
  | 'plus'
  | 'filter'
  | 'bell'
  | 'logout'
  | 'credit-card'
  | 'smartphone'
  | 'landmark'
  | 'grid'
  | 'package'
  | 'tag'
  | 'layers'
  | 'refresh'
  | 'external-link'
  | 'shield'
  | 'edit'
  | 'trash';

export type IconSize = 'xs' | 'sm' | 'md' | 'lg' | number;

interface SvgIconDefinition {
  readonly paths: readonly string[];
  readonly circles?: readonly { readonly cx: number; readonly cy: number; readonly r: number }[];
  readonly rects?: readonly {
    readonly x: number;
    readonly y: number;
    readonly width: number;
    readonly height: number;
    readonly rx?: number;
  }[];
}

const ICON_DEFINITIONS: Readonly<Record<IconName, SvgIconDefinition>> = {
  search: {
    circles: [{ cx: 11, cy: 11, r: 7 }],
    paths: ['M20 20l-3.5-3.5'],
  },
  user: {
    circles: [{ cx: 12, cy: 8, r: 4 }],
    paths: ['M5 20a7 7 0 0 1 14 0'],
  },
  cart: {
    circles: [
      { cx: 9, cy: 20, r: 1.25 },
      { cx: 17, cy: 20, r: 1.25 },
    ],
    paths: ['M3 4h2l2.4 10.5a1 1 0 0 0 1 .75h8.9a1 1 0 0 0 .97-.76L20 7H6.2'],
  },
  menu: {
    paths: ['M4 6h16', 'M4 12h16', 'M4 18h16'],
  },
  close: {
    paths: ['M6 6l12 12', 'M18 6l-12 12'],
  },
  'chevron-left': {
    paths: ['M15 6l-6 6 6 6'],
  },
  'chevron-right': {
    paths: ['M9 6l6 6-6 6'],
  },
  'chevron-down': {
    paths: ['M6 9l6 6 6-6'],
  },
  check: {
    paths: ['M5 13l4 4L19 7'],
  },
  'check-circle': {
    circles: [{ cx: 12, cy: 12, r: 9 }],
    paths: ['M8.5 12.5l2.5 2.5 4.5-5'],
  },
  alert: {
    paths: [
      'M12 3.5L2.7 19.5a1.1 1.1 0 0 0 .95 1.65h16.7a1.1 1.1 0 0 0 .95-1.65L12 3.5Z',
      'M12 9.5v4.5',
      'M12 17.2h.01',
    ],
  },
  info: {
    circles: [{ cx: 12, cy: 12, r: 9 }],
    paths: ['M12 11v5', 'M12 8h.01'],
  },
  eye: {
    circles: [{ cx: 12, cy: 12, r: 3 }],
    paths: ['M2.5 12s3.8-6.5 9.5-6.5 9.5 6.5 9.5 6.5-3.8 6.5-9.5 6.5-9.5-6.5-9.5-6.5Z'],
  },
  'eye-off': {
    paths: [
      'M3 3l18 18',
      'M10.6 10.6a2 2 0 0 0 2.8 2.8',
      'M9.9 5.2A9.8 9.8 0 0 1 12 5c5.7 0 9.5 7 9.5 7a16.4 16.4 0 0 1-3.3 4.3',
      'M6.6 6.6A16.5 16.5 0 0 0 2.5 12s3.8 7 9.5 7c1.4 0 2.7-.4 3.8-1',
    ],
  },
  loading: {
    paths: ['M12 3a9 9 0 1 0 9 9'],
  },
  minus: {
    paths: ['M5 12h14'],
  },
  plus: {
    paths: ['M12 5v14', 'M5 12h14'],
  },
  filter: {
    paths: ['M4 6h16', 'M7 12h10', 'M10 18h4'],
  },
  bell: {
    paths: [
      'M18 8A6 6 0 0 0 6 8c0 7-3 9-3 9h18s-3-2-3-9',
      'M13.73 21a2 2 0 0 1-3.46 0',
    ],
  },
  logout: {
    paths: [
      'M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4',
      'M16 17l5-5-5-5',
      'M21 12H9',
    ],
  },
  'credit-card': {
    rects: [{ x: 2.5, y: 5, width: 19, height: 14, rx: 2 }],
    paths: ['M2.5 10h19', 'M6.5 15h4'],
  },
  smartphone: {
    rects: [{ x: 6, y: 2.5, width: 12, height: 19, rx: 2 }],
    paths: ['M11 18h2'],
  },
  landmark: {
    paths: [
      'M3 10h18L12 3 3 10Z',
      'M6 10v8',
      'M10 10v8',
      'M14 10v8',
      'M18 10v8',
      'M3 20h18',
    ],
  },
  grid: {
    rects: [
      { x: 3.5, y: 3.5, width: 7, height: 7, rx: 1.2 },
      { x: 13.5, y: 3.5, width: 7, height: 7, rx: 1.2 },
      { x: 3.5, y: 13.5, width: 7, height: 7, rx: 1.2 },
      { x: 13.5, y: 13.5, width: 7, height: 7, rx: 1.2 },
    ],
    paths: [],
  },
  package: {
    paths: [
      'M12 3L4 7.5v9L12 21l8-4.5v-9L12 3Z',
      'M4 7.5L12 12l8-4.5',
      'M12 12v9',
    ],
  },
  tag: {
    circles: [{ cx: 7.5, cy: 7.5, r: 1.25 }],
    paths: ['M3.5 3.5h7.2l9.3 9.3a1.5 1.5 0 0 1 0 2.1l-5.1 5.1a1.5 1.5 0 0 1-2.1 0L3.5 10.7V3.5Z'],
  },
  layers: {
    paths: [
      'M12 3L3 8l9 5 9-5-9-5Z',
      'M3 13l9 5 9-5',
      'M3 17.5l9 5 9-5',
    ],
  },
  refresh: {
    paths: [
      'M20 5v5h-5',
      'M19.4 10A8 8 0 1 0 20 14',
    ],
  },
  'external-link': {
    paths: [
      'M14 4h6v6',
      'M10 14L20 4',
      'M19 14v5a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2h5',
    ],
  },
  shield: {
    paths: [
      'M12 3l7.5 3v5.5c0 4.6-3.2 8.2-7.5 9.5-4.3-1.3-7.5-4.9-7.5-9.5V6L12 3Z',
    ],
  },
  edit: {
    paths: [
      'M12 20h9',
      'M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4L16.5 3.5Z',
    ],
  },
  trash: {
    paths: [
      'M3 6h18',
      'M8 6V4h8v2',
      'M6 6l1 14h10l1-14',
      'M10 11v5',
      'M14 11v5',
    ],
  },
};

const SIZE_MAP: Readonly<Record<'xs' | 'sm' | 'md' | 'lg', number>> = {
  xs: 14,
  sm: 16,
  md: 20,
  lg: 24,
};

@Component({
  selector: 'app-icon',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './icon.html',
  styleUrl: './icon.scss',
})
export class Icon {
  readonly name = input.required<IconName>();
  readonly size = input<IconSize>('md');
  readonly label = input<string | null>(null);
  readonly spin = input<boolean>(false);

  protected readonly pixelSize = computed(() => {
    const s = this.size();
    if (typeof s === 'number') {
      return Math.max(12, Math.min(64, s));
    }
    return SIZE_MAP[s];
  });

  protected readonly definition = computed(() => ICON_DEFINITIONS[this.name()]);

  protected readonly accessibleLabel = computed(() => {
    const trimmed = this.label()?.trim();
    return trimmed ? trimmed : null;
  });

  protected readonly isSpinning = computed(
    () => this.spin() || this.name() === 'loading',
  );
}
