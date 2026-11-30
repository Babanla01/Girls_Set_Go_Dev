/**
 * update-submission.dto.ts - PATCH /api/v1/admin/forms/:id   { "status": "READ" | "ARCHIVED" | "NEW" }
 */
import { FormSubmissionStatus } from '@prisma/client';
import { IsEnum } from 'class-validator';

export class UpdateSubmissionDto {
  @IsEnum(FormSubmissionStatus)
  status!: FormSubmissionStatus;
}