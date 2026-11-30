/**
 * partner-form.dto.ts - the Partnership form.
 *   name, organisation, email, whoYouAre (one of the partner types), howHelp (short), message (your idea),
 *   companyWebsite (hidden trap field, leave empty)
 */
import { Transform } from 'class-transformer';
import { IsEmail, IsOptional, IsString, Length, MaxLength } from 'class-validator';

import { emailText, oneLine, trim } from './form-fields';

export class PartnerFormDto {
  @Transform(oneLine)
  @IsString()
  @Length(2, 120)
  name!: string;

  @Transform(oneLine)
  @IsString()
  @Length(2, 150)
  organisation!: string;

  @Transform(emailText)
  @IsEmail()
  @MaxLength(254)
  email!: string;

  @Transform(trim)
  @IsString()
  @Length(2, 60)
  whoYouAre!: string;

  /** How you would like to help (a short answer). */
  @Transform(trim)
  @IsString()
  @Length(5, 500)
  howHelp!: string;

  /** Your idea, in your own words. */
  @Transform(trim)
  @IsString()
  @Length(10, 2000)
  message!: string;

  @IsOptional()
  @IsString()
  @MaxLength(200)
  companyWebsite?: string;
}