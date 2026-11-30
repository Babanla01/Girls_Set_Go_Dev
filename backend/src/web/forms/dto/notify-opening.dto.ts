/**
 * notify-opening.dto.ts
 *   POST /api/v1/admin/notify-me/notify-opening   { "confirm": true, "renotify": false }
 * Emails everyone on the list that applications are open. "confirm" must be true (it cannot be done
 * by accident). By default only people who were never told are emailed; "renotify": true emails
 * everyone who is still subscribed.
 */
import { Equals, IsBoolean, IsOptional } from 'class-validator';

export class NotifyOpeningDto {
  @Equals(true, { message: 'Send "confirm": true to confirm that you want to email everyone on the list.' })
  confirm!: boolean;

  @IsOptional()
  @IsBoolean()
  renotify?: boolean;
}