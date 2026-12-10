/**
 * set-related.dto.ts
 *   PUT /api/v1/admin/shop/products/:id/related   { "baseRevision": 3, "ids": ["<product id>", ...] }
 * The "goes well with" add-ons, in order (at most 6; never the product itself).
 */
import { ArrayMaxSize, ArrayUnique, IsArray, IsInt, IsUUID, Min } from 'class-validator';

import { MAX_RELATED } from '../shop.constants';

export class SetRelatedDto {
  @IsInt()
  @Min(1)
  baseRevision!: number;

  @IsArray()
  @ArrayMaxSize(MAX_RELATED)
  @ArrayUnique()
  @IsUUID('all', { each: true })
  ids!: string[];
}