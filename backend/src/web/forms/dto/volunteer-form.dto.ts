/**
 * volunteer-form.dto.ts - the Volunteer form.
 *   firstName, lastName, email, phone (optional), role (one of the volunteer roles),
 *   experience, availability and message (all optional), companyWebsite (hidden trap field, leave empty)
 */
import { Transform } from 'class-transformer';
import { IsEmail, IsOptional, IsString, Length, Matches, MaxLength } from 'class-validator';

import { emailText, oneLine, PHONE_MESSAGE, PHONE_PATTERN, trim, trimOrUndefined } from './form-fields';

export class VolunteerFormDto {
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

  /** Relevant experience (optional). */
  @IsOptional()
  @Transform(trimOrUndefined)
  @IsString()
  @MaxLength(1000)
  experience?: string;

  /** When they could help (optional). */
  @IsOptional()
  @Transform(trimOrUndefined)
  @IsString()
  @MaxLength(300)
  availability?: string;

  /** Anything else (optional). */
  @IsOptional()
  @Transform(trimOrUndefined)
  @IsString()
  @MaxLength(1500)
  message?: string;

  @IsOptional()
  @IsString()
  @MaxLength(200)
  companyWebsite?: string;
}