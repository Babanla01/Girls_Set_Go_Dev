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
