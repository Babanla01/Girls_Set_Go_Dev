/**
 * template-update.dto.ts - applying a template update to a cohort's copy.
 *
 *   {
 *     "templateVersion": 4,        // the template version she looked at in the preview
 *     "draftRevision": 17,         // the draft revision she looked at in the preview
 *     "decisions": [ { "key": "BLOCK:<template item id>", "choice": "MINE" | "TEMPLATE" }, ... ]
 *   }
 *
 * Every change that is a CONFLICT needs a decision. Clean changes need none: they are always applied.
 * If the template or her draft changed since the preview, the request is refused so nothing is
 * applied that she did not see.
 */
import { Type } from 'class-transformer';
import { ArrayMaxSize, IsArray, IsIn, IsInt, IsString, Matches, Min, ValidateNested } from 'class-validator';

export class TemplateDecisionDto {
  /** For example "BLOCK:4f1c...". */
  @IsString()
  @Matches(/^(WEEK|LESSON|BLOCK|ASSIGNMENT):[0-9a-f-]{36}$/i, { message: 'Each decision needs the key of a change from the preview.' })
  key!: string;

  @IsIn(['MINE', 'TEMPLATE'])
  choice!: 'MINE' | 'TEMPLATE';
}

export class ApplyTemplateUpdateDto {
  @IsInt()
  @Min(1)
  templateVersion!: number;

  @IsInt()
  @Min(0)
  draftRevision!: number;

  @IsArray()
  @ArrayMaxSize(1000)
  @ValidateNested({ each: true })
  @Type(() => TemplateDecisionDto)
  decisions!: TemplateDecisionDto[];
}
