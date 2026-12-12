export interface CartItemDto {
  readonly id: number;
  readonly productId: number;
  readonly productName: string;
  readonly productSku: string | null;
  readonly unitPrice: number;
  readonly quantity: number;
  readonly subtotal: number;
  readonly imageUrl: string | null;
}

export interface CartDto {
  readonly id: number;
  readonly customerId: number;
  readonly items: readonly CartItemDto[];
  readonly subtotal: number;
  readonly totalItems: number;
}

export type CartPreviewStatus = 'idle' | 'loading' | 'loaded' | 'error';
