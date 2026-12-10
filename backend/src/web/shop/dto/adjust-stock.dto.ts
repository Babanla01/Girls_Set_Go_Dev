/**
 * adjust-stock.dto.ts
 *   POST /api/v1/admin/shop/products/:id/stock   { "delta": 12 }                                  new stock arrived (RESTOCK)
 *                                               { "delta": -2, "reason": "Damaged in storage" }   a correction (ADJUSTMENT)
 *                                               { "delta": 1, "reason": "Recount", "correction": true }
 * A positive number adds units, a negative one removes them. A correction always needs a reason.
 * Everything is written to the stock ledger, which can never be edited.
 */
import { Transform } from 'class-transformer';
import { IsBoolean, IsInt, IsOptional, IsString, Max, MaxLength, Min } from 'class-validator';

import { trimOrUndefined } from '../../forms/dto/form-fields';

export class AdjustStockDto {
  @IsInt()
  @Min(-1_000_000)
  @Max(1_000_000)
  delta!: number;

  @IsOptional()
  @Transform(trimOrUndefined)
  @IsString()
  @MaxLength(200)
  reason?: string;

  /** true = record a positive change as a correction rather than a restock. */
  @IsOptional()
  @IsBoolean()
  correction?: boolean;
}