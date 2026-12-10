/**
 * set-status.dto.ts
 *   POST /api/v1/admin/shop/products/:id/status   { "status": "ACTIVE", "baseRevision": 3 }
 * ACTIVE puts the product on sale (only when complete); DRAFT hides it again; ARCHIVED withdraws it
 * (its order history is kept).
 */
import { ShopProductStatus } from '@prisma/client';
import { IsEnum, IsInt, Min } from 'class-validator';

export class SetProductStatusDto {
  @IsEnum(ShopProductStatus)
  status!: ShopProductStatus;

  @IsInt()
  @Min(1)
  baseRevision!: number;
}