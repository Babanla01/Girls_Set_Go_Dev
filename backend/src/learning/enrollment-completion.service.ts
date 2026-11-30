/**
 * enrollment-completion.service.ts
 * ---------------------------------------------------------------------------
 * Completes an enrollment when the student has finished the whole course (the rule is in
 * completion-rules.ts).
 *
 *  - An ACTIVE enrollment becomes COMPLETED and its end date is set. The read-only mode that
 *    keeps her course readable then switches on by itself.
 *  - It is PERMANENT: it never reopens by itself, even if the capstone review is edited later.
 *  - It runs right after the two actions that can finish a course - completing a lesson and
 *    saving a review - and NEVER blocks either: a problem here is logged and ignored.
 *  - A student who already qualifies (before this feature existed) is caught by the sweep:
 *    `npm run completion:sweep` (add `-- --dry-run` to only count).
 *  - Completing twice is impossible: the status change only happens while she is still ACTIVE.
 *  - The change, the "You finished the course" activity line and the audit entry are written in
 *    ONE transaction. The audit entry has no actor (the system did it) and says what triggered it.
 */
import { Injectable, Logger } from '@nestjs/common';
import { ActivityType, EnrollmentStatus } from '@prisma/client';

import { ActivityService } from '../achievements/activity.service';
import { AuditService } from '../common/audit/audit.service';
import { PrismaService } from '../prisma/prisma.service';
import { courseCompletion } from './completion-rules';
import { PublishedCourseService } from './published-course.service';

/** What triggered the check (kept in the audit entry). */
export type CompletionVia = 'lesson' | 'review' | 'sweep';

@Injectable()
export class EnrollmentCompletionService {
  private readonly log = new Logger(EnrollmentCompletionService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly published: PublishedCourseService,
    private readonly audit: AuditService,
    private readonly activity: ActivityService,
  ) {}

  /** Completes the enrollment if she qualifies. Returns true only when it became completed just now. */
  async check(enrollmentId: string, via: CompletionVia): Promise<boolean> {
    if (!(await this.isEligible(enrollmentId))) return false;
    return this.complete(enrollmentId, via);
  }

  /** The same, for use right after an action: a failure is logged and never reaches the student or instructor. */
  async checkQuietly(enrollmentId: string, via: CompletionVia): Promise<boolean> {
    try {
      return await this.check(enrollmentId, via);
    } catch (error) {
      this.log.warn(`Completion check failed for enrollment ${enrollmentId}: ${error instanceof Error ? error.message : String(error)}`);
      return false;
    }
  }

  /** Every ACTIVE student of a published course who already qualifies. `dryRun` only counts. */
  async sweep(dryRun: boolean): Promise<{ checked: number; eligible: number; completed: number }> {
    const rows = await this.prisma.enrollment.findMany({
      where: { status: EnrollmentStatus.ACTIVE, cohort: { courseContent: { publishedVersion: { not: null } } } },
      orderBy: { id: 'asc' },
      select: { id: true },
    });

    let eligible = 0;
    let completed = 0;
    for (const row of rows) {
      try {
        if (!(await this.isEligible(row.id))) continue;
        eligible += 1;
        if (!dryRun && (await this.complete(row.id, 'sweep'))) completed += 1;
      } catch (error) {
        this.log.warn(`Sweep skipped enrollment ${row.id}: ${error instanceof Error ? error.message : String(error)}`);
      }
    }
    return { checked: rows.length, eligible, completed };
  }

  // ----------------------------------------------------------------- helpers

  /** Does she qualify right now? Reads only; changes nothing. */
  async isEligible(enrollmentId: string): Promise<boolean> {
    const enrollment = await this.prisma.enrollment.findUnique({
      where: { id: enrollmentId },
      select: { status: true, cohort: { select: { courseContent: { select: { id: true, publishedVersion: true } } } } },
    });
    if (!enrollment || enrollment.status !== EnrollmentStatus.ACTIVE) return false;

    const content = enrollment.cohort.courseContent;
    if (!content || content.publishedVersion === null) return false;
    const snapshot = await this.published.get(content.id, content.publishedVersion).catch(() => null);
    if (!snapshot) return false;

    const [lessons, submissions] = await Promise.all([
      this.prisma.lessonProgress.findMany({ where: { enrollmentId, completedAt: { not: null } }, select: { lessonId: true } }),
      this.prisma.submission.findMany({ where: { enrollmentId }, select: { assignmentId: true, status: true } }),
    ]);

    return courseCompletion(
      { weeks: snapshot.weeks.map((week) => ({ lessonIds: week.lessons.map((lesson) => lesson.id), assignmentId: week.assignment?.id ?? null })) },
      new Set(lessons.map((row) => row.lessonId)),
      new Map(submissions.map((row) => [row.assignmentId, row.status])),
    ).complete;
  }

  /** Does the change. Only works while she is still ACTIVE, so two checks at once cannot both succeed. */
  private async complete(enrollmentId: string, via: CompletionVia): Promise<boolean> {
    return this.prisma.$transaction(async (tx) => {
      const now = new Date();
      const changed = await tx.enrollment.updateMany({
        where: { id: enrollmentId, status: EnrollmentStatus.ACTIVE },
        data: { status: EnrollmentStatus.COMPLETED, endedAt: now },
      });
      if (changed.count === 0) return false; // someone else completed it first

      await this.activity.record(tx, {
        enrollmentId,
        type: ActivityType.COURSE_COMPLETED,
        refKey: 'course-completed',
        occurredAt: now,
        details: {},
      });
      await this.audit.record(
        { actorId: null, action: 'enrollment.completed', entityType: 'enrollment', entityId: enrollmentId, metadata: { via } },
        tx,
      );
      return true;
    });
  }
}
