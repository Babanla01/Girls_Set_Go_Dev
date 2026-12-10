/**
 * list-products.query.ts (admin) - ?q=robot&status=ACTIVE&categoryId=<id>&stock=low|sold_out&page=1
 * Most recently changed first.
 */
import { ShopProductStatus } from '@prisma/client';
import { Transform } from 'class-transformer';
import { IsEnum, IsIn, IsOptional, IsString, IsUUID, MaxLength } from 'class-validator';

import { PaginationQueryDto } from '../../../common/pagination/pagination';

export class ListProductsQuery extends PaginationQueryDto {
  /** Matches the name, SKU or labels. */
  @IsOptional()
  @Transform(({ value }) => (typeof value === 'string' ? value.trim().toLowerCase() : value))
  @IsString()
  @MaxLength(100)
  q?: string;

  @IsOptional()
  @IsEnum(ShopProductStatus)
  status?: ShopProductStatus;

  @IsOptional()
  @IsUUID()
  categoryId?: string;

  /** low = at or below the low-stock level; sold_out = none available. */
  @IsOptional()
  @IsIn(['low', 'sold_out'])
  stock?: 'low' | 'sold_out';
}