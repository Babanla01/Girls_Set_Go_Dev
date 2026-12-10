/**
 * category.dto.ts - create or rename a shop category.
 *   POST  /api/v1/admin/shop/categories        { "name": "Sensors", "displayOrder": 6 }
 *   PATCH /api/v1/admin/shop/categories/:id    { "name": "...", "displayOrder": 2 }
 */
import { Transform } from 'class-transformer';
import { IsInt, IsOptional, IsString, Length, Max, Min } from 'class-validator';

import { oneLine } from '../../forms/dto/form-fields';

export class CreateCategoryDto {
  @Transform(oneLine)
  @IsString()
  @Length(2, 60)
  name!: string;

  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(1000)
  displayOrder?: number;
}

export class UpdateCategoryDto {
  @IsOptional()
  @Transform(oneLine)
  @IsString()
  @Length(2, 60)
  name?: string;

  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(1000)
  displayOrder?: number;
}