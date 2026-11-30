/**
 * unsubscribe.dto.ts
 *   POST /api/v1/public/notify-me/unsubscribe   { "token": "<from the link in the email>" }
 */
import { IsString, Length } from 'class-validator';

export class UnsubscribeDto {
  @IsString()
  @Length(20, 300)
  token!: string;
}