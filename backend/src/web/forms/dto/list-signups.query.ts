/**
 * list-signups.query.ts - ?status=SUBSCRIBED&search=ada@&page=1  (newest first)
 */
import { FormNotifyMeStatus } from '@prisma/client';
import { Transform } from 'class-transformer';
import { IsEnum, IsOptional, IsString, MaxLength } from 'class-validator';

import { PaginationQueryDto } from '../../../common/pagination/pagination';

export class ListSignupsQuery extends PaginationQueryDto {
  @IsOptional()
  @IsEnum(FormNotifyMeStatus)
  status?: FormNotifyMeStatus;

  @IsOptional()
  @Transform(({ value }) => (typeof value === 'string' ? value.trim().toLowerCase() : value))
  @IsString()
  @MaxLength(100)
  search?: string;
}