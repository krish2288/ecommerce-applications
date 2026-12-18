export type ProductStatus = 'ACTIVE' | 'INACTIVE';

export interface ProductDto {
  readonly id: number;
  readonly sku: string;
  readonly name: string;
  readonly description: string | null;
  readonly categoryId: number;
  readonly categoryName: string | null;
  readonly brand: string | null;
  readonly price: number;
  readonly discountPercentage: number;
  readonly finalPrice: number;
  readonly imageUrl: string | null;
  readonly rating: number | null;
  readonly status: ProductStatus | string;
  readonly createdAt: string;
}

export interface ProductMediaResolution {
  readonly src: string;
  readonly isFallback: boolean;
}

const APPROVED_LOCAL_PRODUCT_IMAGES: Readonly<Record<string, string>> = {
  'ELEC-001': '/images/products/elec-001-headphones.webp',
  'ELEC-002': '/images/products/elec-002-smartwatch.webp',
  'ELEC-003': '/images/products/elec-003-usb-hub.jpg',
  'ELEC-004': '/images/products/elec-004-powerbank.webp',
  'ELEC-005': '/images/products/elec-005-keyboard.jpg',
  'CLO-001': '/images/products/clo-001-denim-jacket.webp',
  'CLO-002': '/images/products/clo-002-running-sneakers.webp',
  'CLO-003': '/images/products/clo-003-cotton-tshirts.webp',
  'CLO-004': '/images/products/clo-004-slim-fit-chinos.webp',
  'CLO-005': '/images/products/clo-005-winter-coat.webp',
  'HK-001': '/images/products/hk-001-cookware-set.webp',
  'HK-002': '/images/products/hk-002-robot-vacuum.webp',
  'HK-003': '/images/products/hk-003-air-purifier.webp',
  'HK-004': '/images/products/hk-004-kitchen-scale.webp',
  'HK-005': '/images/products/hk-005-electric-kettle.webp',
  'BK-001': '/images/products/bk-001-readable-code-workbook.webp',
  'BK-002': '/images/products/bk-002-software-design-pattern-lab.webp',
  'BK-003': '/images/products/bk-003-java-service-workshop.webp',
  'BK-004': '/images/products/bk-004-distributed-service-fieldbook.webp',
  'BK-005': '/images/products/bk-005-modern-web-ui-workshop.webp',
  'SPT-001': '/images/products/spt-001-yoga-mat.webp',
  'SPT-002': '/images/products/spt-002-adjustable-dumbbells.webp',
  'SPT-003': '/images/products/spt-003-resistance-bands.webp',
  'SPT-004': '/images/products/spt-004-stainless-steel-water-bottle.webp',
  'SPT-005': '/images/products/spt-005-jump-rope.webp',
  'BEA-001': '/images/products/bea-001-vitamin-c-serum.webp',
  'BEA-002': '/images/products/bea-002-sunscreen-spf50.webp',
  'BEA-003': '/images/products/bea-003-moisturizer-cream.webp',
  'TOY-001': '/images/products/toy-001-building-blocks.webp',
  'TOY-002': '/images/products/toy-002-rc-racing-car.webp',
  'TOY-003': '/images/products/toy-003-puzzle-1000.webp',
};

const APPROVED_LOCAL_CATEGORY_IMAGES: Readonly<Record<string, string>> = {
  electronics: '/images/categories/electronics.jpg',
  clothing: '/images/categories/clothing.webp',
  'home & kitchen': '/images/categories/home-kitchen.webp',
  books: '/images/categories/books.webp',
  sports: '/images/categories/sports.webp',
  beauty: '/images/categories/beauty.webp',
  toys: '/images/categories/toys.webp',
  automotive: '/images/categories/automotive.webp',
};

export const PRODUCT_FALLBACK_IMAGE = '/images/placeholders/product-placeholder.svg';

/**
 * Resolves a verified local studio photo or trustworthy URL for a catalog product,
 * blocking placeholder.co/ephemeral prototype CDN URLs cleanly in favor of BREVIK's fallback asset.
 */
export function resolveProductMedia(
  product: Pick<ProductDto, 'sku' | 'imageUrl'>,
): ProductMediaResolution {
  const skuKey = product.sku?.trim().toUpperCase();
  if (skuKey && APPROVED_LOCAL_PRODUCT_IMAGES[skuKey]) {
    return { src: APPROVED_LOCAL_PRODUCT_IMAGES[skuKey], isFallback: false };
  }

  const rawUrl = product.imageUrl?.trim() ?? '';
  if (
    rawUrl &&
    !isDisallowedPlaceholderOrPrototypeUrl(rawUrl) &&
    (rawUrl.startsWith('/images/') || /^https?:\/\//i.test(rawUrl))
  ) {
    return { src: rawUrl, isFallback: false };
  }

  return { src: PRODUCT_FALLBACK_IMAGE, isFallback: true };
}

/**
 * Resolves verified local category artwork when present; returns `null` when
 * department photography has not yet been procured so the UI renders an honest stone frame.
 */
export function resolveCategoryImage(categoryName: string | null | undefined): string | null {
  const key = categoryName?.trim().toLowerCase() ?? '';
  return APPROVED_LOCAL_CATEGORY_IMAGES[key] ?? null;
}

export function isDisallowedPlaceholderOrPrototypeUrl(url: string): boolean {
  const lower = url.toLowerCase();
  return (
    lower.includes('placehold.co') ||
    lower.includes('lh3.googleusercontent.com') ||
    lower.includes('aida-public') ||
    lower.includes('via.placeholder.com')
  );
}
