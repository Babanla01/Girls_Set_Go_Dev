/**
 * cart.dto.ts - the cart, as the website keeps it: product ids and quantities. NO PRICES: the server works them out.
 *   POST /api/v1/public/shop/cart/quote   { "items": [ { "productId": "<id>", "quantity": 2 } ], "delivery": "SHIP" }
 */
import { Type } from 'class-transformer';
import { ArrayMaxSize, ArrayMinSize, ArrayUnique, IsArray, IsIn, IsInt, IsOptional, IsUUID, Max, Min, ValidateNested } from 'class-validator';

import { MAX_CART_LINES, MAX_QTY_PER_LINE } from '../checkout.constants';

export class CartLineDto {
  @IsUUID()
  productId!: string;

  @IsInt()
  @Min(1)
  @Max(MAX_QTY_PER_LINE)
  quantity!: number;
}

export class QuoteDto {
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(MAX_CART_LINES)
  @ArrayUnique((line: CartLineDto) => line.productId, { message: 'Each product can appear only once in the cart.' })
  @ValidateNested({ each: true })
  @Type(() => CartLineDto)
  items!: CartLineDto[];

  /** SHIP (posted) or COLLECT (at an event). Ignored when nothing in the cart is physical. */
  @IsOptional()
  @IsIn(['SHIP', 'COLLECT'])
  delivery?: 'SHIP' | 'COLLECT';
}