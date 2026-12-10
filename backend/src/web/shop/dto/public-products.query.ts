/**
 * public-products.query.ts
 *   GET /api/v1/public/shop/products
 *       ?category=robotics-kits&trackId=<id>&age=AGE_8_11&skill=BEGINNER&minCents=1000&maxCents=6000
 *       &inStock=true&q=robot&sort=price_asc&page=1&pageSize=9
 *   sort: featured (default) | price_asc | price_desc | newest | name
 * Money is whole cents. Search matches the name, SKU, description line and labels.
 */
import { ShopAgeGuidance, ShopSkillLevel } from '@prisma/client';
import { Transform, Type } from 'class-transformer';
import { IsBoolean, IsEnum, IsIn, IsInt, IsOptional, IsString, IsUUID, Matches, Max, MaxLength, Min } from 'class-validator';

import { PaginationQueryDto } from '../../../common/pagination/pagination';
import { SORTS, ShopSort } from '../shop.constants';

export class PublicProductsQuery extends PaginationQueryDto {
  @IsOptional()
  @IsString()
  @Matches(/^[a-z0-9-]{1,60}$/)
  category?: string;

  @IsOptional()
  @IsUUID()
  trackId?: string;

  @IsOptional()
  @IsEnum(ShopAgeGuidance)
  age?: ShopAgeGuidance;

  @IsOptional()
  @IsEnum(ShopSkillLevel)
  skill?: ShopSkillLevel;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  @Max(10_000_000)
  minCents?: number;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  @Max(10_000_000)
  maxCents?: number;

  @IsOptional()
  @Transform(({ value }) => value === 'true' || value === true)
  @IsBoolean()
  inStock?: boolean;

  @IsOptional()
  @Transform(({ value }) => (typeof value === 'string' ? value.trim().toLowerCase() : value))
  @IsString()
  @MaxLength(80)
  q?: string;

  @IsOptional()
  @IsIn(SORTS as readonly string[])
  sort?: ShopSort;
}