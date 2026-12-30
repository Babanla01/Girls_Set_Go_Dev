/**
 * fulfilment.dto.ts - what the admin sends to pack, ship and annotate an order.
 *
 *   POST  /api/v1/admin/shop/orders/:id/ship        { "carrier": "UPS", "trackingNumber": "1Z999AA10123456784", "note": "Two boxes", "emailCustomer": true }
 *   PATCH /api/v1/admin/shop/shipments/:id          { "trackingNumber": "...", "carrier": "...", "note": "...", "resendEmail": true }   (fix a typing mistake)
 *   PATCH /api/v1/admin/shop/orders/:id/note        { "note": "Fragile - double box" }                                                 ("" clears it)
 *
 * The tracking number may be pasted with spaces (they are removed); it must be 6 to 40 letters, digits or dashes.
 */
import { Transform } from 'class-transformer';
import { IsBoolean, IsOptional, IsString, Length, Matches, MaxLength } from 'class-validator';

import { oneLine } from '../../../forms/dto/form-fields';

const TRACKING = /^[A-Za-z0-9-]{6,40}$/;
const noSpaces = ({ value }: { value: unknown }) => (typeof value === 'string' ? value.replace(/\s+/g, '') : value);
const trimText = ({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() : value);

export class ShipOrderDto {
  @Transform(oneLine)
  @IsString()
  @Length(2, 40)
  carrier!: string;

  @Transform(noSpaces)
  @Matches(TRACKING, { message: 'The tracking number must be 6 to 40 letters, digits or dashes.' })
  trackingNumber!: string;

  @IsOptional()
  @Transform(oneLine)
  @IsString()
  @MaxLength(300)
  note?: string;

  /** Email the customer the tracking details. Defaults to yes. */
  @IsOptional()
  @IsBoolean()
  emailCustomer?: boolean;
}

export class UpdateShipmentDto {
  @IsOptional()
  @Transform(oneLine)
  @IsString()
  @Length(2, 40)
  carrier?: string;

  @IsOptional()
  @Transform(noSpaces)
  @Matches(TRACKING, { message: 'The tracking number must be 6 to 40 letters, digits or dashes.' })
  trackingNumber?: string;

  @IsOptional()
  @Transform(oneLine)
  @IsString()
  @MaxLength(300)
  note?: string;

  /** Email the corrected details to the customer again. */
  @IsOptional()
  @IsBoolean()
  resendEmail?: boolean;
}

export class OrderNoteDto {
  /** Internal note for the team. Never shown to the customer. An empty note clears it. */
  @Transform(trimText)
  @IsString()
  @MaxLength(1000)
  note!: string;
}