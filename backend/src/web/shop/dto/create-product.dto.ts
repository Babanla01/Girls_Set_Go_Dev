/**
 * create-product.dto.ts - a new product (it starts as a DRAFT; it goes on sale later, once complete).
 * MONEY IS WHOLE CENTS: "priceCents": 4500 is $45.00.
 *   { "name": "Robotics Starter Kit", "shortDescription": "Build your first robot.", "categoryId": "<id>",
 *     "priceCents": 4500, "sku": "ROB-001", "initialStock": 24 }
 * A sponsor-a-kit ("kind": "SPONSOR") is paid for but never shipped, collected or counted in stock.
 */
import { ShopAgeGuidance, ShopProductKind, ShopSkillLevel } from '@prisma/client';
import { Transform } from 'class-transformer';
import {
  ArrayMaxSize,
  IsArray,
  IsBoolean,
  IsEnum,
  IsInt,
  IsOptional,
  IsString,
  IsUUID,
  Length,
  Matches,
  Max,
  MaxLength,
  Min,
} from 'class-validator';

import { oneLine, trim } from '../../forms/dto/form-fields';
import { MAX_BOX_ITEMS, MAX_LABELS } from '../shop.constants';

export const upper = ({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim().toUpperCase() : value);
export const SKU_PATTERN = /^[A-Z0-9][A-Z0-9._-]{1,39}$/;
export const TAX_CODE_PATTERN = /^txcd_[0-9]{8}$/;

export class CreateProductDto {
  @Transform(oneLine)
  @IsString()
  @Length(2, 120)
  name!: string;

  @Transform(oneLine)
  @IsString()
  @Length(5, 200)
  shortDescription!: string;

  @IsUUID()
  categoryId!: string;

  @IsInt()
  @Min(50)
  @Max(2_000_000)
  priceCents!: number;

  @Transform(upper)
  @Matches(SKU_PATTERN, { message: 'The SKU uses capital letters, numbers and . _ - only (2 to 40 characters).' })
  sku!: string;

  @IsOptional()
  @IsEnum(ShopProductKind)
  kind?: ShopProductKind;

  @IsOptional()
  @Transform(trim)
  @IsString()
  @MaxLength(5000)
  description?: string;

  @IsOptional()
  @IsInt()
  @Min(51)
  @Max(2_000_000)
  compareAtCents?: number;

  @IsOptional()
  @IsUUID()
  linkedTrackId?: string;

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(MAX_LABELS)
  @Transform(({ value }) => (Array.isArray(value) ? value.map((item) => (typeof item === 'string' ? item.trim() : item)) : value))
  @IsString({ each: true })
  @Length(2, 24, { each: true })
  labels?: string[];

  @IsOptional()
  @IsEnum(ShopAgeGuidance)
  ageGuidance?: ShopAgeGuidance;

  @IsOptional()
  @IsEnum(ShopSkillLevel)
  skillLevel?: ShopSkillLevel;

  @IsOptional()
  @IsBoolean()
  showEnrolledNote?: boolean;

  /** Stripe's tax code for this kind of product, e.g. txcd_99999999. Optional. */
  @IsOptional()
  @Matches(TAX_CODE_PATTERN, { message: 'A Stripe tax code looks like txcd_99999999.' })
  stripeTaxCode?: string;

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
  weightGrams?: number;

  /** false = unlimited (not counted). */
  @IsOptional()
  @IsBoolean()
  trackStock?: boolean;

  /** How many units there are to start with (written to the stock ledger). */
  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(1_000_000)
  initialStock?: number;

  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(1000)
  lowStockAt?: number;

  @IsOptional()
  @IsBoolean()
  allowNotifyMe?: boolean;

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(MAX_BOX_ITEMS)
  @Transform(({ value }) => (Array.isArray(value) ? value.map((item) => (typeof item === 'string' ? item.trim() : item)) : value))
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
}