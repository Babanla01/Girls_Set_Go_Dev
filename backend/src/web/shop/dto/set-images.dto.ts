/**
 * set-images.dto.ts
 *   PUT /api/v1/admin/shop/products/:id/images
 *   { "baseRevision": 3, "images": [ { "assetId": "<picture from the PRODUCTS folder>", "caption": "Main photo" }, ... ] }
 * The WHOLE list, in order (the first is the main photo). At most 6. An empty list removes them all
 * (not allowed while the product is on sale).
 */
import { Type } from 'class-transformer';
import { ArrayMaxSize, IsArray, IsInt, IsOptional, IsString, IsUUID, MaxLength, Min, ValidateNested } from 'class-validator';

import { MAX_IMAGES } from '../shop.constants';

export class ProductImageItemDto {
  @IsUUID()
  assetId!: string;

  @IsOptional()
  @IsString()
  @MaxLength(40)
  caption?: string;
}

export class SetProductImagesDto {
  @IsInt()
  @Min(1)
  baseRevision!: number;

  @IsArray()
  @ArrayMaxSize(MAX_IMAGES)
  @ValidateNested({ each: true })
  @Type(() => ProductImageItemDto)
  images!: ProductImageItemDto[];
}