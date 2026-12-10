/**
 * update-product.dto.ts - change a product. Send only what should change, plus "baseRevision":
 * the revision you last saw (a stale one is refused, so two admins never overwrite each other).
 * Send null to clear: linkedTrackId, ageGuidance, skillLevel, compareAtCents, stripeTaxCode, weightGrams, lowStockAt.
 * Stock is NOT changed here: use POST /admin/shop/products/:id/stock (it is written to the ledger).
 * The kind (physical / sponsor) cannot be changed after creation.
 */
import { ShopAgeGuidance, ShopSkillLevel } from '@prisma/client';
import { Transform } from 'class-transformer';
import { ArrayMaxSize, IsArray, IsBoolean, IsEnum, IsInt, IsOptional, IsString, IsUUID, Length, Matches, Max, MaxLength, Min } from 'class-validator';

import { oneLine, trim } from '../../forms/dto/form-fields';
import { MAX_BOX_ITEMS, MAX_LABELS } from '../shop.constants';
import { SKU_PATTERN, TAX_CODE_PATTERN, upper } from './create-product.dto';

const eachTrimmed = ({ value }: { value: unknown }) => (Array.isArray(value) ? value.map((item) => (typeof item === 'string' ? item.trim() : item)) : value);

export class UpdateProductDto {
  /** The revision you last saw. */
  @IsInt()
  @Min(1)
  baseRevision!: number;

  @IsOptional()
  @Transform(oneLine)
  @IsString()
  @Length(2, 120)
  name?: string;

  @IsOptional()
  @Transform(oneLine)
  @IsString()
  @Length(5, 200)
  shortDescription?: string;

  @IsOptional()
  @Transform(trim)
  @IsString()
  @MaxLength(5000)
  description?: string;

  @IsOptional()
  @Transform(upper)
  @Matches(SKU_PATTERN, { message: 'The SKU uses capital letters, numbers and . _ - only (2 to 40 characters).' })
  sku?: string;

  @IsOptional()
  @IsUUID()
  categoryId?: string;

  @IsOptional()
  @IsInt()
  @Min(50)
  @Max(2_000_000)
  priceCents?: number;

  @IsOptional()
  @IsInt()
  @Min(51)
  @Max(2_000_000)
  compareAtCents?: number | null;

  @IsOptional()
  @IsUUID()
  linkedTrackId?: string | null;

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(MAX_LABELS)
  @Transform(eachTrimmed)
  @IsString({ each: true })
  @Length(2, 24, { each: true })
  labels?: string[];

  @IsOptional()
  @IsEnum(ShopAgeGuidance)
  ageGuidance?: ShopAgeGuidance | null;

  @IsOptional()
  @IsEnum(ShopSkillLevel)
  skillLevel?: ShopSkillLevel | null;

  @IsOptional()
  @IsBoolean()
  showEnrolledNote?: boolean;

  @IsOptional()
  @Matches(TAX_CODE_PATTERN, { message: 'A Stripe tax code looks like txcd_99999999.' })
  stripeTaxCode?: string | null;

  @IsOptional()
  @IsBoolean()
  shipsByPost?: boolean;

  @IsOptional()
  @IsBoolean()
  collectable?: boolean;

  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(50_000)
  weightGrams?: number | null;

  @IsOptional()
  @IsBoolean()
  trackStock?: boolean;

  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(1000)
  lowStockAt?: number | null;

  @IsOptional()
  @IsBoolean()
  allowNotifyMe?: boolean;

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(MAX_BOX_ITEMS)
  @Transform(eachTrimmed)
  @IsString({ each: true })
  @Length(1, 120, { each: true })
  boxContents?: string[];

  @IsOptional()
  @IsBoolean()
  smallPartsWarning?: boolean;

  @IsOptional()
  @Transform(trim)
  @IsString()
  @MaxLength(600)
  safetyText?: string;

  @IsOptional()
  @Transform(trim)
  @IsString()
  @MaxLength(1500)
  teachingNotes?: string;

  @IsOptional()
  @IsBoolean()
  isFeatured?: boolean;

  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(100_000)
  displayOrder?: number;
}