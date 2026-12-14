#!/usr/bin/env bash
# Batch 6B - the admin push of a template update, the "updates available" list, and the
# notification to instructors when an update is pulled. Run from the repo root.
# (No database change in this batch.)
set -euo pipefail
cd backend
mkdir -p src/course-content/dto

# ============================================================================
cat > src/course-content/dto/template-push.dto.ts <<'EOF'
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
EOF

# ============================================================================
# Changed file (6A's service, now with the "pulled" notification). Complete file.
cat > src/course-content/template-update.service.ts <<'EOF'
/**
 * template-update.service.ts
 * ---------------------------------------------------------------------------
 * "The template has an update": preview it, then apply it to a cohort's copy.
 *
 *  PREVIEW  Compares the template's latest published version with the version this copy was
 *           based on and with the copy as it is now (see template-merge.ts). Lists every change
 *           as CLEAN (will be applied) or CONFLICT (she chooses Keep mine / Take the template's).
 *           Changes nothing.
 *
 *  APPLY    Writes the merged result into her DRAFT - it never goes live by itself. She reviews
 *           it and publishes as usual. Every conflict needs a decision. It is refused (409) when
 *           the template or her draft changed after the preview, so she never applies something
 *           she has not seen. Afterwards the copy counts as based on the new template version, so
 *           "update available" goes away. The audit entry holds counts only.
 *           The cohort's OTHER instructors are then told (bell notification "template update
 *           pulled"): everyone assigned except the person who did it. This never blocks the pull.
 *           (An admin's push applies updates through here too, but sends its own notification.)
 *
 * Who: the cohort's instructors and admins (the same rule as editing that copy). The template
 * itself has nothing to pull from.
 */
import { BadRequestException, ConflictException, Injectable, InternalServerErrorException, Logger, NotFoundException } from '@nestjs/common';
import { AccountStatus, ContentKind } from '@prisma/client';

import type { AuthenticatedUser } from '../auth/auth.types';
import { AuditService } from '../common/audit/audit.service';
import type { DbClient } from '../common/types/db-client';
import { NotificationsService } from '../platform/notifications/notifications.service';
import { PrismaService } from '../prisma/prisma.service';
import { ContentEditor } from './content-editor.service';
import type { ApplyTemplateUpdateDto } from './dto/template-update.dto';
import { EMPTY_SNAPSHOT, loadDraft, parseSnapshot, Snapshot } from './snapshot';
import { Choice, mergeTemplate } from './template-merge';
import { clearDraft, writeSnapshot } from './write-snapshot';

/**
 * Where an instructor opens a cohort in the portal: <path>/<cohort id>.
 * There is no front-end yet, so this is the ONE place to change when its real address is known.
 */
export const COHORT_PAGE_PATH = '/instructor/cohorts';

interface Loaded {
  contentId: string;
  baseVersion: number;
  draftRevision: number;
  /** The template's latest published version (null when the template was never published). */
  templateVersion: number | null;
  base: Snapshot;
  theirs: Snapshot;
  mine: Snapshot;
}

@Injectable()
export class TemplateUpdateService {
  private readonly log = new Logger(TemplateUpdateService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly editor: ContentEditor,
    private readonly audit: AuditService,
    private readonly notifications: NotificationsService,
  ) {}

  // ----------------------------------------------------------------- preview

  async preview(user: AuthenticatedUser, contentId: string) {
    await this.editor.open(user, contentId); // permission: the same rule as editing this copy

    const loaded = await this.load(this.prisma, contentId);
    const base = {
      contentId,
      baseVersion: loaded.baseVersion,
      templateVersion: loaded.templateVersion,
      draftRevision: loaded.draftRevision,
    };

    if (loaded.templateVersion === null) {
      return { ...base, updateAvailable: false, message: 'The course template has not been published yet.', summary: { total: 0, clean: 0, conflicts: 0 }, changes: [] };
    }
    if (loaded.templateVersion <= loaded.baseVersion) {
      return { ...base, updateAvailable: false, message: 'Your copy is up to date with the template.', summary: { total: 0, clean: 0, conflicts: 0 }, changes: [] };
    }

    const { changes } = mergeTemplate({ base: loaded.base, theirs: loaded.theirs, mine: loaded.mine }, null);
    const conflicts = changes.filter((change) => change.status === 'CONFLICT').length;
    return {
      ...base,
      updateAvailable: true,
      message:
        changes.length === 0
          ? 'The template has a new version, but nothing in it changes your copy. Applying it just marks your copy as up to date.'
          : 'The template has an update.',
      summary: { total: changes.length, clean: changes.length - conflicts, conflicts },
      changes,
    };
  }

  // ------------------------------------------------------------------- apply

  /**
   * `options.notifyInstructors` (default true) tells the cohort's other instructors afterwards. An
   * admin's push passes false, because it sends its own "template update pushed" notification.
   */
  async apply(user: AuthenticatedUser, contentId: string, dto: ApplyTemplateUpdateDto, options: { notifyInstructors?: boolean } = {}) {
    const result = await this.editor.edit(user, contentId, async (tx) => {
      const loaded = await this.load(tx, contentId);

      if (loaded.templateVersion === null) throw new ConflictException('The course template has not been published yet.');
      if (loaded.templateVersion <= loaded.baseVersion) throw new ConflictException('Your copy is already up to date with the template.');
      if (dto.templateVersion !== loaded.templateVersion) {
        throw new ConflictException('The template was updated while you were reviewing. Reload to see the latest changes.');
      }
      if (dto.draftRevision !== loaded.draftRevision) {
        throw new ConflictException('Your draft changed while you were reviewing. Reload to see the latest changes.');
      }

      // Every conflict needs a decision; extra decisions for things that are not changes are ignored.
      const decisions = new Map<string, Choice>(dto.decisions.map((decision) => [decision.key, decision.choice]));
      const { changes } = mergeTemplate({ base: loaded.base, theirs: loaded.theirs, mine: loaded.mine }, null);
      const undecided = changes.filter((change) => change.status === 'CONFLICT' && !decisions.has(change.key));
      if (undecided.length > 0) {
        throw new BadRequestException([
          'Choose "Keep mine" or "Take the template\'s" for every change that needs a decision:',
          ...undecided.map((change) => `${change.label}${change.where ? ` (${change.where})` : ''}`),
        ]);
      }

      const { merged } = mergeTemplate({ base: loaded.base, theirs: loaded.theirs, mine: loaded.mine }, decisions);

      // Replace the draft with the merged copy (the same safe way restore does), then move the base forward.
      await clearDraft(tx, contentId);
      await writeSnapshot(tx, contentId, merged, { freshIds: false });
      await tx.courseContent.update({ where: { id: contentId }, data: { baseTemplateVersion: loaded.templateVersion } });

      const conflicts = changes.filter((change) => change.status === 'CONFLICT');
      const applied = {
        total: changes.length,
        clean: changes.length - conflicts.length,
        keptMine: conflicts.filter((change) => decisions.get(change.key) === 'MINE').length,
        tookTemplate: conflicts.filter((change) => decisions.get(change.key) === 'TEMPLATE').length,
      };

      // Counts only - never the course's text.
      await this.audit.record(
        {
          actorId: user.id,
          action: 'course.template_update_applied',
          entityType: 'course_content',
          entityId: contentId,
          metadata: { fromTemplateVersion: loaded.baseVersion, toTemplateVersion: loaded.templateVersion, ...applied },
        },
        tx,
      );

      return { applied, baseVersion: loaded.templateVersion };
    });

    if (options.notifyInstructors !== false) await this.notifyPulled(user, contentId, dto.templateVersion);
    return result;
  }

  // ----------------------------------------------------------------- helpers

  /** Tells the cohort's other active instructors that an update was pulled. Never blocks the pull. */
  private async notifyPulled(user: AuthenticatedUser, contentId: string, templateVersion: number): Promise<void> {
    try {
      const content = await this.prisma.courseContent.findUnique({
        where: { id: contentId },
        select: { cohort: { select: { id: true, name: true, instructors: { select: { instructor: { select: { id: true, status: true } } } } } } },
      });
      const cohort = content?.cohort;
      if (!cohort) return;

      const recipients = cohort.instructors
        .filter((row) => row.instructor.status === AccountStatus.ACTIVE && row.instructor.id !== user.id)
        .map((row) => row.instructor.id);
      if (recipients.length === 0) return;

      await this.notifications.notifyMany(
        recipients,
        'template.update_pulled',
        { cohortName: cohort.name, link: `${COHORT_PAGE_PATH}/${cohort.id}` },
        { dedupeKey: `template-pulled:${contentId}:${templateVersion}` },
      );
    } catch (error) {
      this.log.warn(`Could not send the "template update pulled" notification for ${contentId}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  /** Her copy, the template's latest published version, and the template version her copy was based on. */
  private async load(db: DbClient, contentId: string): Promise<Loaded> {
    const content = await db.courseContent.findUnique({
      where: { id: contentId },
      select: { id: true, kind: true, courseId: true, baseTemplateVersion: true, draftRevision: true },
    });
    if (!content) throw new NotFoundException('Course content not found.');
    if (content.kind !== ContentKind.COHORT_COPY) {
      throw new ConflictException('This is the course template itself, so there is nothing to pull from it.');
    }

    const empty = { contentId, baseVersion: content.baseTemplateVersion, draftRevision: content.draftRevision, base: EMPTY_SNAPSHOT, theirs: EMPTY_SNAPSHOT };
    const template = await db.courseContent.findFirst({
      where: { courseId: content.courseId, kind: ContentKind.TEMPLATE },
      select: { id: true, publishedVersion: true },
    });
    if (!template || template.publishedVersion === null) {
      return { ...empty, templateVersion: null, mine: EMPTY_SNAPSHOT };
    }

    const [theirsRow, baseRow] = await Promise.all([
      db.courseVersion.findUnique({
        where: { contentId_number: { contentId: template.id, number: template.publishedVersion } },
        select: { snapshot: true },
      }),
      content.baseTemplateVersion > 0
        ? db.courseVersion.findUnique({
            where: { contentId_number: { contentId: template.id, number: content.baseTemplateVersion } },
            select: { snapshot: true },
          })
        : Promise.resolve(null),
    ]);
    if (!theirsRow) throw new InternalServerErrorException('The template\'s published version could not be found.');

    return {
      ...empty,
      templateVersion: template.publishedVersion,
      theirs: parseSnapshot(theirsRow.snapshot),
      // An old copy whose base version is no longer stored is treated as "based on nothing".
      base: baseRow ? parseSnapshot(baseRow.snapshot) : EMPTY_SNAPSHOT,
      mine: (await loadDraft(db, contentId)).snapshot,
    };
  }
}
EOF

# ============================================================================
cat > src/course-content/template-push.service.ts <<'EOF'
/**
 * template-push.service.ts
 * ---------------------------------------------------------------------------
 * An ADMIN pushes a template update to selected running cohorts of a course.
 *
 *  PREVIEW  For every running cohort (planned or active) of the course: its instructors, whether
 *           it has a copy yet, which template version the copy is based on, whether an update is
 *           available, how many changes are CLEAN and how many are CONFLICTS, and whether the
 *           instructors have unpublished draft work. Changes nothing.
 *
 *  PUSH     For each chosen cohort:
 *             NOTIFY       the cohort's instructors get a bell notification. No copy changes.
 *             APPLY_CLEAN  the update is also applied to the cohort's DRAFT - but only when it has
 *                          NO conflicts. A cohort with conflicts is only notified. All or nothing,
 *                          so a half-applied update never hides conflicts from the instructor.
 *           Nothing is ever PUBLISHED and no conflict is ever decided for the instructor.
 *
 *  - A cohort that is not a running cohort of this course, has no copy yet (it starts from the
 *    latest template when first opened) or is already up to date is skipped, with the reason.
 *  - The notification is de-duplicated per cohort and template version, so pushing the same
 *    version twice does not spam anyone - the answer says "already notified".
 *  - One problem never stops the others: every cohort gets its own result.
 *  - One audit entry per acted-on cohort (counts only, never the course's text).
 */
import { ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { AccountStatus, CohortStatus, ContentKind, Prisma } from '@prisma/client';

import type { AuthenticatedUser, RequestContext } from '../auth/auth.types';
import { AuditService } from '../common/audit/audit.service';
import { NotificationsService } from '../platform/notifications/notifications.service';
import { PrismaService } from '../prisma/prisma.service';
import type { PushMode, PushTemplateDto } from './dto/template-push.dto';
import { COHORT_PAGE_PATH, TemplateUpdateService } from './template-update.service';

export type PushOutcome = 'APPLIED' | 'NOTIFIED' | 'SKIPPED' | 'REFUSED' | 'FAILED';

export interface PushResult {
  cohortId: string;
  cohortName: string | null;
  outcome: PushOutcome;
  /** Plain English: why it was skipped, refused or only notified. Null when all went as asked. */
  reason: string | null;
  clean: number | null;
  conflicts: number | null;
  /** How many instructors got a NEW notification. */
  notified: number;
  /** Everyone had already been told about this template version. */
  alreadyNotified: boolean;
}

/** What is read about each running cohort. */
const cohortSelect = {
  id: true,
  name: true,
  status: true,
  startsOn: true,
  courseContent: { select: { id: true, baseTemplateVersion: true, draftRevision: true, publishedDraftRevision: true } },
  instructors: { select: { instructor: { select: { id: true, fullName: true, status: true } } } },
} satisfies Prisma.CohortSelect;

type PushCohort = Prisma.CohortGetPayload<{ select: typeof cohortSelect }>;

/** Her copy has changes that were never published. */
const hasUnpublishedChanges = (copy: { draftRevision: number; publishedDraftRevision: number | null }): boolean =>
  copy.publishedDraftRevision === null ? copy.draftRevision > 0 : copy.draftRevision !== copy.publishedDraftRevision;

@Injectable()
export class TemplatePushService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly updates: TemplateUpdateService,
    private readonly notifications: NotificationsService,
    private readonly audit: AuditService,
  ) {}

  // ----------------------------------------------------------------- preview

  async preview(admin: AuthenticatedUser, courseId: string) {
    const course = await this.prisma.course.findUnique({ where: { id: courseId }, select: { id: true, title: true } });
    if (!course) throw new NotFoundException('Course not found.');

    const templateVersion = await this.templateVersion(courseId);
    const cohorts = await this.prisma.cohort.findMany({
      where: { courseId, status: { in: [CohortStatus.PLANNED, CohortStatus.ACTIVE] } },
      orderBy: [{ startsOn: 'asc' }, { name: 'asc' }, { id: 'asc' }],
      select: cohortSelect,
    });

    const rows = [];
    for (const cohort of cohorts) {
      const copy = cohort.courseContent;
      const row = {
        cohortId: cohort.id,
        cohortName: cohort.name,
        status: cohort.status,
        startsOn: cohort.startsOn,
        instructors: cohort.instructors.filter((r) => r.instructor.status === AccountStatus.ACTIVE).map((r) => r.instructor.fullName),
        hasCopy: copy !== null,
        baseVersion: copy?.baseTemplateVersion ?? null,
        templateVersion,
        updateAvailable: false,
        summary: null as { total: number; clean: number; conflicts: number } | null,
        canApplyClean: false,
        hasUnpublishedChanges: copy ? hasUnpublishedChanges(copy) : false,
      };

      if (copy && templateVersion !== null && copy.baseTemplateVersion < templateVersion) {
        const preview = await this.updates.preview(admin, copy.id);
        row.updateAvailable = preview.updateAvailable;
        row.summary = preview.summary;
        row.canApplyClean = preview.updateAvailable && preview.summary.conflicts === 0;
      }
      rows.push(row);
    }

    return {
      course: { id: course.id, title: course.title },
      templateVersion,
      message: templateVersion === null ? 'The course template has not been published yet.' : null,
      cohorts: rows,
    };
  }

  // -------------------------------------------------------------------- push

  async push(admin: AuthenticatedUser, courseId: string, dto: PushTemplateDto, context: RequestContext) {
    const course = await this.prisma.course.findUnique({ where: { id: courseId }, select: { id: true } });
    if (!course) throw new NotFoundException('Course not found.');

    const templateVersion = await this.templateVersion(courseId);
    if (templateVersion === null) throw new ConflictException('The course template has not been published yet.');
    if (dto.templateVersion !== templateVersion) {
      throw new ConflictException('The template was updated while you were reviewing. Reload to see the latest changes.');
    }

    const mode: PushMode = dto.mode ?? 'NOTIFY';
    const ids = [...new Set(dto.cohortIds)];
    const cohorts = await this.prisma.cohort.findMany({
      where: { courseId, status: { in: [CohortStatus.PLANNED, CohortStatus.ACTIVE] }, id: { in: ids } },
      select: cohortSelect,
    });
    const byId = new Map(cohorts.map((cohort) => [cohort.id, cohort]));

    const results: PushResult[] = [];
    for (const id of ids) {
      results.push(await this.pushOne(admin, courseId, templateVersion, mode, id, byId.get(id), context));
    }

    const count = (outcome: PushOutcome) => results.filter((result) => result.outcome === outcome).length;
    return {
      templateVersion,
      mode,
      summary: { applied: count('APPLIED'), notified: count('NOTIFIED'), skipped: count('SKIPPED'), refused: count('REFUSED'), failed: count('FAILED') },
      results,
    };
  }

  // ----------------------------------------------------------------- helpers

  private async pushOne(
    admin: AuthenticatedUser,
    courseId: string,
    templateVersion: number,
    mode: PushMode,
    cohortId: string,
    cohort: PushCohort | undefined,
    context: RequestContext,
  ): Promise<PushResult> {
    const result = (outcome: PushOutcome, reason: string | null, extra: Partial<PushResult> = {}): PushResult => ({
      cohortId,
      cohortName: cohort?.name ?? null,
      outcome,
      reason,
      clean: null,
      conflicts: null,
      notified: 0,
      alreadyNotified: false,
      ...extra,
    });

    if (!cohort) return result('REFUSED', "This is not one of the course's running cohorts.");
    const copy = cohort.courseContent;
    if (!copy) return result('SKIPPED', 'This cohort has no course copy yet. It will start from the latest template when it is first opened.');
    if (copy.baseTemplateVersion >= templateVersion) return result('SKIPPED', 'This cohort is already up to date.');

    // What the update would do to this copy.
    let clean = 0;
    let conflicts = 0;
    let draftRevision = 0;
    try {
      const preview = await this.updates.preview(admin, copy.id);
      clean = preview.summary.clean;
      conflicts = preview.summary.conflicts;
      draftRevision = preview.draftRevision;
    } catch (error) {
      return this.failed(result, error);
    }

    // APPLY_CLEAN: only a cohort with no conflicts is changed - and only its DRAFT.
    let applied = false;
    let reason: string | null = null;
    if (mode === 'APPLY_CLEAN') {
      if (conflicts === 0) {
        try {
          await this.updates.apply(admin, copy.id, { templateVersion, draftRevision, decisions: [] }, { notifyInstructors: false });
          applied = true;
        } catch (error) {
          return this.failed(result, error, { clean, conflicts });
        }
      } else {
        reason = `${conflicts} change${conflicts === 1 ? ' needs' : 's need'} the instructor's decision, so nothing was applied to this cohort. The instructors were notified.`;
      }
    }

    // Tell the instructors (once per cohort and template version).
    const recipients = cohort.instructors.filter((row) => row.instructor.status === AccountStatus.ACTIVE).map((row) => row.instructor.id);
    let notified = 0;
    if (recipients.length > 0) {
      notified = await this.notifications.notifyMany(
        recipients,
        'template.update_pushed',
        { cohortName: cohort.name, link: `${COHORT_PAGE_PATH}/${cohortId}` },
        { dedupeKey: `template-pushed:${cohortId}:${templateVersion}` },
      );
    } else {
      reason = reason ?? 'No instructors are assigned to this cohort, so nobody was notified.';
    }
    const alreadyNotified = recipients.length > 0 && notified === 0;

    // Counts only - never the course's text.
    await this.audit.record({
      actorId: admin.id,
      action: 'course.template_pushed',
      entityType: 'cohort',
      entityId: cohortId,
      metadata: { courseId, templateVersion, mode, outcome: applied ? 'APPLIED' : 'NOTIFIED', clean, conflicts, notified, alreadyNotified },
      ipAddress: context.ipAddress,
    });

    return result(applied ? 'APPLIED' : 'NOTIFIED', reason, { clean, conflicts, notified, alreadyNotified });
  }

  /** A failure for one cohort is reported for that cohort only - the others carry on. */
  private failed(
    result: (outcome: PushOutcome, reason: string | null, extra?: Partial<PushResult>) => PushResult,
    error: unknown,
    extra: Partial<PushResult> = {},
  ): PushResult {
    return result('FAILED', error instanceof Error ? error.message : 'Something went wrong.', extra);
  }

  /** The template's latest published version (null when it was never published). */
  private async templateVersion(courseId: string): Promise<number | null> {
    const template = await this.prisma.courseContent.findFirst({
      where: { courseId, kind: ContentKind.TEMPLATE },
      select: { publishedVersion: true },
    });
    return template?.publishedVersion ?? null;
  }
}
EOF

# ============================================================================
cat > src/course-content/template-push.controller.ts <<'EOF'
/**
 * template-push.controller.ts  (admins only)
 * ---------------------------------------------------------------------------
 *   GET  /api/v1/admin/courses/:courseId/template-push   preview: each running cohort, its update status and conflicts
 *   POST /api/v1/admin/courses/:courseId/template-push   push the update to the chosen cohorts (notify, or also apply clean changes to drafts)
 */
import { Body, Controller, Get, HttpCode, Param, ParseUUIDPipe, Post, Req } from '@nestjs/common';
import { Role } from '@prisma/client';
import type { Request } from 'express';

import { AuthenticatedUser, getRequestContext } from '../auth/auth.types';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { Roles } from '../auth/decorators/roles.decorator';
import { PushTemplateDto } from './dto/template-push.dto';
import { TemplatePushService } from './template-push.service';

@Roles(Role.ADMIN)
@Controller('admin/courses')
export class TemplatePushController {
  constructor(private readonly pushes: TemplatePushService) {}

  @Get(':courseId/template-push')
  preview(@CurrentUser() admin: AuthenticatedUser, @Param('courseId', new ParseUUIDPipe()) courseId: string) {
    return this.pushes.preview(admin, courseId);
  }

  @Post(':courseId/template-push')
  @HttpCode(200)
  push(
    @CurrentUser() admin: AuthenticatedUser,
    @Param('courseId', new ParseUUIDPipe()) courseId: string,
    @Body() dto: PushTemplateDto,
    @Req() req: Request,
  ) {
    return this.pushes.push(admin, courseId, dto, getRequestContext(req));
  }
}
EOF

# ============================================================================
cat > src/course-content/template-availability.service.ts <<'EOF'
/**
 * template-availability.service.ts
 * ---------------------------------------------------------------------------
 * "Which of my cohorts have a template update waiting?" - a cheap list for a badge or banner.
 *
 *  - It compares VERSION NUMBERS only (the copy's base version against the template's latest
 *    published version). It does NOT work out the changes, so it is fast enough for every page load.
 *    The detailed preview is GET /course-content/:contentId/template-update.
 *  - An instructor sees only her own cohorts; an admin sees every running cohort.
 *  - Only running cohorts (planned or active) that already have a copy and whose template has a
 *    newer published version are listed.
 */
import { Injectable } from '@nestjs/common';
import { CohortStatus, ContentKind, Role } from '@prisma/client';

import type { AuthenticatedUser } from '../auth/auth.types';
import { PrismaService } from '../prisma/prisma.service';

@Injectable()
export class TemplateAvailabilityService {
  constructor(private readonly prisma: PrismaService) {}

  async list(user: AuthenticatedUser) {
    // An instructor: only the cohorts assigned to her.
    let cohortIds: string[] | null = null;
    if (user.role !== Role.ADMIN) {
      const assignments = await this.prisma.cohortInstructor.findMany({ where: { instructorId: user.id }, select: { cohortId: true } });
      cohortIds = assignments.map((row) => row.cohortId);
      if (cohortIds.length === 0) return { count: 0, items: [] };
    }

    const cohorts = await this.prisma.cohort.findMany({
      where: {
        status: { in: [CohortStatus.PLANNED, CohortStatus.ACTIVE] },
        courseContent: { isNot: null },
        ...(cohortIds ? { id: { in: cohortIds } } : {}),
      },
      orderBy: [{ startsOn: 'asc' }, { name: 'asc' }, { id: 'asc' }],
      select: {
        id: true,
        name: true,
        status: true,
        startsOn: true,
        course: { select: { id: true, title: true } },
        courseContent: { select: { id: true, baseTemplateVersion: true } },
      },
    });
    if (cohorts.length === 0) return { count: 0, items: [] };

    const templates = await this.prisma.courseContent.findMany({
      where: { kind: ContentKind.TEMPLATE, publishedVersion: { not: null }, courseId: { in: [...new Set(cohorts.map((cohort) => cohort.course.id))] } },
      select: { courseId: true, publishedVersion: true },
    });
    const templateVersionOf = new Map(templates.map((row) => [row.courseId, row.publishedVersion as number]));

    const items = cohorts.flatMap((cohort) => {
      const copy = cohort.courseContent;
      const templateVersion = templateVersionOf.get(cohort.course.id);
      if (!copy || templateVersion === undefined || copy.baseTemplateVersion >= templateVersion) return [];
      return [
        {
          contentId: copy.id,
          cohort: { id: cohort.id, name: cohort.name, status: cohort.status, startsOn: cohort.startsOn },
          course: cohort.course,
          baseVersion: copy.baseTemplateVersion,
          templateVersion,
        },
      ];
    });
    return { count: items.length, items };
  }
}
EOF

cat > src/course-content/template-availability.controller.ts <<'EOF'
/**
 * template-availability.controller.ts
 * ---------------------------------------------------------------------------
 *   GET /api/v1/template-updates   the running cohorts that have a template update waiting
 *                                  (an instructor sees her own cohorts; an admin sees all)
 */
import { Controller, Get } from '@nestjs/common';
import { Role } from '@prisma/client';

import type { AuthenticatedUser } from '../auth/auth.types';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { Roles } from '../auth/decorators/roles.decorator';
import { TemplateAvailabilityService } from './template-availability.service';

@Roles(Role.ADMIN, Role.INSTRUCTOR)
@Controller('template-updates')
export class TemplateAvailabilityController {
  constructor(private readonly availability: TemplateAvailabilityService) {}

  @Get()
  list(@CurrentUser() user: AuthenticatedUser) {
    return this.availability.list(user);
  }
}
EOF

echo "Batch 6B files created. Now replace the module shown below the script."