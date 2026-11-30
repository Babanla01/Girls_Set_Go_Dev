/**
 * notify-me.dto.ts - "Notify me when applications open".
 *   email, role ("I am a..."), interestedIn (a track name or "Not sure yet"),
 *   guardianKnows (ticked by someone under 18: "my parent or guardian knows"),
 *   companyWebsite (hidden trap field, leave empty)
 */
import { Transform } from 'class-transformer';
import { IsBoolean, IsEmail, IsOptional, IsString, Length, MaxLength } from 'class-validator';

import { emailText, oneLine, trim } from './form-fields';

export class NotifyMeDto {
  @Transform(emailText)
  @IsEmail()
  @MaxLength(254)
  email!: string;

  @Transform(trim)
  @IsString()
  @Length(2, 60)
  role!: string;

  @Transform(oneLine)
  @IsString()
  @Length(2, 100)
  interestedIn!: string;

  @IsOptional()
  @IsBoolean()
  guardianKnows?: boolean;

  @IsOptional()
  @IsString()
  @MaxLength(200)
  companyWebsite?: string;
}