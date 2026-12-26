/**
 * refund.dto.ts
 *   POST /api/v1/admin/shop/orders/:id/refunds
 *   { "amountCents": 2500, "reason": "Arrived damaged", "restock": [ { "orderItemId": "<line id>", "quantity": 1 } ] }
 * MONEY IS WHOLE CENTS. A partial refund is allowed (never more than what is left). "restock" is OPTIONAL: the
 * items the admin chooses to put back into stock when the refund succeeds (nothing goes back unless listed).
 * A reason is required.
 */
import { Transform, Type } from 'class-transformer';
import { ArrayMaxSize, ArrayUnique, IsArray, IsInt, IsOptional, IsString, IsUUID, Length, Max, Min, ValidateNested } from 'class-validator';

export class RestockItemDto {
  @IsUUID()
  orderItemId!: string;

  @IsInt()
  @Min(1)
  @Max(99)
  quantity!: number;
}

export class RefundDto {
  @IsInt()
  @Min(1)
  @Max(2_000_000)
  amountCents!: number;

  @Transform(({ value }) => (typeof value === 'string' ? value.trim() : value))
  @IsString()
  @Length(3, 300)
  reason!: string;

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(30)
  @ArrayUnique((item: RestockItemDto) => item.orderItemId, { message: 'Each item can be listed once.' })
  @ValidateNested({ each: true })
  @Type(() => RestockItemDto)
  restock?: RestockItemDto[];
}