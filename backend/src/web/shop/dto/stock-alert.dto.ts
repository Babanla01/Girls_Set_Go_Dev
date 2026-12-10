/**
 * stock-alert.dto.ts
 *   POST /api/v1/public/shop/products/:slug/notify-me   { "email": "ada@example.org", "companyWebsite": "" }
 * "Tell me when this is back in stock." companyWebsite is a hidden trap field for robots: leave it empty.
 */
import { Transform } from 'class-transformer';
import { IsEmail, IsOptional, IsString, MaxLength } from 'class-validator';

import { emailText } from '../../forms/dto/form-fields';

export class StockAlertDto {
  @Transform(emailText)
  @IsEmail()
  @MaxLength(254)
  email!: string;

  @IsOptional()
  @IsString()
  @MaxLength(200)
  companyWebsite?: string;
}