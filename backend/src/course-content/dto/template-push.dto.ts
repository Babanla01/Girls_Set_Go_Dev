/**
 * template-push.dto.ts - an admin pushing a template update to selected cohorts.
 *
 *   {
 *     "cohortIds": ["<cohort id>", ...],     // 1 to 50 running cohorts of the course
 *     "mode": "NOTIFY" | "APPLY_CLEAN",      // default NOTIFY (only tell the instructors)
 *     "templateVersion": 4                   // the template version the admin looked at in the preview
 *   }
 *
 * NOTIFY       tells the instructors there is an update to pull. Nothing in any copy changes.
 * APPLY_CLEAN  also applies the update to the DRAFT of every cohort that has NO conflicts.
 *              A cohort with conflicts is only notified. Nothing is ever published.
 */
import { ArrayMaxSize, ArrayMinSize, IsArray, IsIn, IsInt, IsOptional, IsUUID, Min } from 'class-validator';

export const PUSH_MODES = ['NOTIFY', 'APPLY_CLEAN'] as const;
export type PushMode = (typeof PUSH_MODES)[number];

/** The most cohorts one push may name. */
export const MAX_PUSH_COHORTS = 50;

export class PushTemplateDto {
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(MAX_PUSH_COHORTS)
  @IsUUID('all', { each: true })
  cohortIds!: string[];

  @IsOptional()
  @IsIn(PUSH_MODES)
  mode?: PushMode;

  @IsInt()
  @Min(1)
  templateVersion!: number;
}
