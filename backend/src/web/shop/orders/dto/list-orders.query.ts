/**
 * list-orders.query.ts
 *   GET /api/v1/admin/shop/orders?q=GSG-1042&paymentStatus=PAID&fulfilmentStatus=PENDING&delivery=SHIP&needsReview=true&page=1
 *   GET /api/v1/admin/shop/checkouts?status=FAILED&q=ada@&page=1     (checkouts that did not become orders: "No order")
 * Newest first. The search matches the order number, the email address or the last name.
 */
import { ShopCheckoutStatus, ShopDeliveryMethod, ShopFulfilmentStatus, ShopPaymentStatus } from '@prisma/client';
import { Transform } from 'class-transformer';
import { IsBoolean, IsEnum, IsOptional, IsString, MaxLength } from 'class-validator';

import { PaginationQueryDto } from '../../../../common/pagination/pagination';

const trimmed = ({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() : value);

export class ListOrdersQuery extends PaginationQueryDto {
  @IsOptional()
  @Transform(trimmed)
  @IsString()
  @MaxLength(100)
  q?: string;

  @IsOptional()
  @IsEnum(ShopPaymentStatus)
  paymentStatus?: ShopPaymentStatus;

  @IsOptional()
  @IsEnum(ShopFulfilmentStatus)
  fulfilmentStatus?: ShopFulfilmentStatus;

  @IsOptional()
  @IsEnum(ShopDeliveryMethod)
  delivery?: ShopDeliveryMethod;

  /** true = only orders that need a person to look at them. */
  @IsOptional()
  @Transform(({ value }) => value === 'true' || value === true)
  @IsBoolean()
  needsReview?: boolean;
}

export class ListCheckoutsQuery extends PaginationQueryDto {
  @IsOptional()
  @Transform(trimmed)
  @IsString()
  @MaxLength(100)
  q?: string;

  @IsOptional()
  @IsEnum(ShopCheckoutStatus)
  status?: ShopCheckoutStatus;
}