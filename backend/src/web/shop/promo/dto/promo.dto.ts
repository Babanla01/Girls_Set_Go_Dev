/**
 * promo.dto.ts - what the admin sends to create and change promo codes.
 *   POST  /api/v1/admin/shop/promo-codes
 *   { "code": "SUMMER10", "kind": "PERCENT", "percentOff": 10, "description": "Summer fair 2027",
 *     "minSubtotalCents": 3000, "startsAt": "2027-06-01T00:00:00-05:00", "endsAt": "2027-08-31T23:59:59-05:00",
 *     "maxUses": 200, "oncePerEmail": true, "restricted": true, "productIds": ["..."], "categoryIds": ["..."] }
 *   kind: PERCENT (needs percentOff 1-100) | FIXED (needs amountOffCents, at least 50) | FREE_SHIPPING (no amount)
 *   PATCH /api/v1/admin/shop/promo-codes/:id   { "baseRevision": 1, ...only what changes... }  (send null to clear a limit)
 * MONEY IS WHOLE CENTS. The text of a code never changes; what it does cannot change once anyone has used it.
 */
import { ShopPromoKind } from '@prisma/client';
import { Transform } from 'class-transformer';
import { ArrayMaxSize, ArrayUnique, IsArray, IsBoolean, IsDateString, IsEnum, IsInt, IsOptional, IsString, IsUUID, Matches, Max, MaxLength, Min } from 'class-validator';

import { PaginationQueryDto } from '../../../../common/pagination/pagination';
import { oneLine } from '../../../forms/dto/form-fields';
import { PROMO_CODE_PATTERN } from '../promo.rules';

const upper = ({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim().toUpperCase() : value);

export class CreatePromoDto {
  @Transform(upper)
  @Matches(PROMO_CODE_PATTERN, { message: 'A code is 3 to 30 letters, digits, dashes or underscores (it is made upper case).' })
  code!: string;

  @IsEnum(ShopPromoKind)
  kind!: ShopPromoKind;

  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(100)
  percentOff?: number;

  @IsOptional()
  @IsInt()
  @Min(50)
  @Max(2_000_000)
  amountOffCents?: number;

  @IsOptional()
  @Transform(oneLine)
  @IsString()
  @MaxLength(200)
  description?: string;

  @IsOptional()
  @IsInt()
  @Min(50)
  @Max(10_000_000)
  minSubtotalCents?: number;

  @IsOptional()
  @IsDateString()
  startsAt?: string;

  @IsOptional()
  @IsDateString()
  endsAt?: string;

  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(1_000_000)
  maxUses?: number;

  @IsOptional()
  @IsBoolean()
  oncePerEmail?: boolean;

  @IsOptional()
  @IsBoolean()
  active?: boolean;

  /** true = only the chosen products and categories get the discount. */
  @IsOptional()
  @IsBoolean()
  restricted?: boolean;

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(100)
  @ArrayUnique()
  @IsUUID('all', { each: true })
  productIds?: string[];

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(50)
  @ArrayUnique()
  @IsUUID('all', { each: true })
  categoryIds?: string[];
}

export class UpdatePromoDto {
  @IsInt()
  @Min(1)
  baseRevision!: number;

  @IsOptional()
  @IsEnum(ShopPromoKind)
  kind?: ShopPromoKind;

  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(100)
  percentOff?: number | null;

  @IsOptional()
  @IsInt()
  @Min(50)
  @Max(2_000_000)
  amountOffCents?: number | null;

  @IsOptional()
  @Transform(oneLine)
  @IsString()
  @MaxLength(200)
  description?: string;

  @IsOptional()
  @IsInt()
  @Min(50)
  @Max(10_000_000)
  minSubtotalCents?: number | null;

  @IsOptional()
  @IsDateString()
  startsAt?: string | null;

  @IsOptional()
  @IsDateString()
  endsAt?: string | null;

  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(1_000_000)
  maxUses?: number | null;

  @IsOptional()
  @IsBoolean()
  oncePerEmail?: boolean;

  @IsOptional()
  @IsBoolean()
  active?: boolean;

  @IsOptional()
  @IsBoolean()
  restricted?: boolean;

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(100)
  @ArrayUnique()
  @IsUUID('all', { each: true })
  productIds?: string[];

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(50)
  @ArrayUnique()
  @IsUUID('all', { each: true })
  categoryIds?: string[];
}

export class ListPromosQuery extends PaginationQueryDto {
  @IsOptional()
  @Transform(({ value }) => (typeof value === 'string' ? value.trim() : value))
  @IsString()
  @MaxLength(60)
  q?: string;

  /** active = usable now, paused, scheduled (not started), ended */
  @IsOptional()
  @IsEnum({ active: 'active', paused: 'paused', scheduled: 'scheduled', ended: 'ended' })
  state?: 'active' | 'paused' | 'scheduled' | 'ended';
}