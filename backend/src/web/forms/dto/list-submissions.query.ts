/**
 * list-submissions.query.ts - ?type=CONTACT&status=NEW&search=ada&page=1  (newest first)
 */
import { FormSubmissionStatus, FormSubmissionType } from '@prisma/client';
import { Transform } from 'class-transformer';
import { IsEnum, IsOptional, IsString, MaxLength } from 'class-validator';

import { PaginationQueryDto } from '../../../common/pagination/pagination';

export class ListSubmissionsQuery extends PaginationQueryDto {
  @IsOptional()
  @IsEnum(FormSubmissionType)
  type?: FormSubmissionType;

  @IsOptional()
  @IsEnum(FormSubmissionStatus)
  status?: FormSubmissionStatus;

  /** Matches part of the sender's name, email or the start of the message. */
  @IsOptional()
  @Transform(({ value }) => (typeof value === 'string' ? value.trim() : value))
  @IsString()
  @MaxLength(100)
  search?: string;
}