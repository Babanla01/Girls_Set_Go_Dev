/**
 * contact-form.dto.ts - the Contact form.
 *   firstName, lastName, email, phone (optional), role ("I am a..."), message (10 to 2000 characters)
 *   companyWebsite is a HIDDEN trap field: people leave it empty, robots fill it in. The website must
 *   include it as an invisible input and leave it empty.
 */
import { Transform } from 'class-transformer';
import { IsEmail, IsOptional, IsString, Length, Matches, MaxLength } from 'class-validator';

import { emailText, oneLine, PHONE_MESSAGE, PHONE_PATTERN, trim, trimOrUndefined } from './form-fields';

export class ContactFormDto {
  @Transform(oneLine)
  @IsString()
  @Length(1, 60)
  firstName!: string;

  @Transform(oneLine)
  @IsString()
  @Length(1, 60)
  lastName!: string;

  @Transform(emailText)
  @IsEmail()
  @MaxLength(254)
  email!: string;

  @IsOptional()
  @Transform(trimOrUndefined)
  @Matches(PHONE_PATTERN, { message: PHONE_MESSAGE })
  phone?: string;

  @Transform(trim)
  @IsString()
  @Length(2, 60)
  role!: string;

  @Transform(trim)
  @IsString()
  @Length(10, 2000)
  message!: string;

  @IsOptional()
  @IsString()
  @MaxLength(200)
  companyWebsite?: string;
}