/**
 * template-suggestion.dto.ts - sending, reviewing and listing suggestions for the course template.
 */
import { Transform } from 'class-transformer';
import { IsBoolean, IsIn, IsOptional, IsString, IsUUID, Length, MaxLength } from 'class-validator';

import { PaginationQueryDto } from '../../common/pagination/pagination';
import { SUGGESTION_ENTITIES, SuggestionEntity } from '../template-content';

const textOrUndefined = ({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() || undefined : value);
const trimmed = ({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() : value);

/** An instructor suggests that ONE item of her copy becomes the template's version. */
export class CreateSuggestionDto {
  @IsIn(SUGGESTION_ENTITIES as unknown as string[])
  entity!: SuggestionEntity;

  /** The id of the item IN HER COPY. */
  @IsUUID()
  itemId!: string;

  /** Why she suggests it (optional). */
  @IsOptional()
  @Transform(textOrUndefined)
  @IsString()
  @MaxLength(500)
  message?: string;
}

/** An admin accepts. `overwrite` is required when the template changed since the suggestion was made. */
export class AcceptSuggestionDto {
  @IsOptional()
  @IsBoolean()
  overwrite?: boolean;

  @IsOptional()
  @Transform(textOrUndefined)
  @IsString()
  @MaxLength(500)
  note?: string;
}

/** An admin declines. The note is required and is shown to the instructor. */
export class DeclineSuggestionDto {
  @Transform(trimmed)
  @IsString()
  @Length(1, 500, { message: 'Please tell the instructor why the suggestion was not accepted (up to 500 characters).' })
  note!: string;
}

export const SUGGESTION_STATUS_FILTERS = ['NEW', 'ACCEPTED', 'DECLINED', 'WITHDRAWN', 'ALL'] as const;
export type SuggestionStatusFilter = (typeof SUGGESTION_STATUS_FILTERS)[number];

/** ?status=NEW|ACCEPTED|DECLINED|WITHDRAWN|ALL (default NEW)  &courseId=<uuid>  &page=1&pageSize=20 */
export class ListSuggestionsQuery extends PaginationQueryDto {
  @IsOptional()
  @IsIn(SUGGESTION_STATUS_FILTERS as unknown as string[])
  status?: SuggestionStatusFilter;

  @IsOptional()
  @IsUUID()
  courseId?: string;
}
