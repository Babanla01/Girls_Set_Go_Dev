#!/usr/bin/env bash
# Batch 5D - the admin dashboard, automatic course completion, the weeks-completed fix,
# the admin students export and the admin password-reset link. Run from the repo root.
set -euo pipefail
cd backend
mkdir -p prisma/migrations/20261127000000_course_completed_event src/admin/dashboard

# ============================================================================
cat > prisma/migrations/20261127000000_course_completed_event/migration.sql <<'EOF'
-- Batch 5D: a student who finishes the whole course gets a line in her activity feed.
--
-- One new kind of activity event. (It is only ever USED after this migration has finished, so
-- adding the value inside the migration's own transaction is fine.)

ALTER TYPE "ActivityType" ADD VALUE 'COURSE_COMPLETED';
EOF

# ============================================================================
cat > src/learning/completion-rules.ts <<'EOF'
/**
 * completion-rules.ts
 * ---------------------------------------------------------------------------
 * WHEN IS A COURSE FINISHED? One pure function (no database).
 *
 * A student has finished the course when:
 *   1. every lesson of the live course is complete (a course with no lessons never "finishes"), AND
 *   2. her CAPSTONE - the assignment of the LAST week - has been marked COMPLETED by an instructor.
 *
 * If the last week has no assignment (so there is no capstone), the course is finished when every
 * lesson is complete and EVERY assignment in the course has been reviewed (in any outcome).
 */
export type SubmissionStatusValue = 'SUBMITTED' | 'REVIEWED' | 'NEEDS_REVISION' | 'COMPLETED';

/** The shape of the live course: for each week, its lessons and its assignment (if any). */
export interface CourseOutline {
  weeks: { lessonIds: readonly string[]; assignmentId: string | null }[];
}

export type CompletionReason =
  | 'COMPLETE'
  | 'NO_LESSONS'
  | 'LESSONS_REMAINING'
  | 'CAPSTONE_NOT_COMPLETED'
  | 'ASSIGNMENTS_NOT_REVIEWED';

export interface CompletionResult {
  complete: boolean;
  reason: CompletionReason;
}

export function courseCompletion(
  outline: CourseOutline,
  completedLessons: ReadonlySet<string>,
  statusByAssignment: ReadonlyMap<string, SubmissionStatusValue>,
): CompletionResult {
  const lessonIds = outline.weeks.flatMap((week) => week.lessonIds);
  if (lessonIds.length === 0) return { complete: false, reason: 'NO_LESSONS' };
  if (lessonIds.some((id) => !completedLessons.has(id))) return { complete: false, reason: 'LESSONS_REMAINING' };

  const capstone = outline.weeks[outline.weeks.length - 1]?.assignmentId ?? null;
  if (capstone) {
    return statusByAssignment.get(capstone) === 'COMPLETED'
      ? { complete: true, reason: 'COMPLETE' }
      : { complete: false, reason: 'CAPSTONE_NOT_COMPLETED' };
  }

  // No capstone: every assignment must have been reviewed (it exists and is no longer waiting).
  const assignmentIds = outline.weeks.flatMap((week) => (week.assignmentId ? [week.assignmentId] : []));
  const allReviewed = assignmentIds.every((id) => {
    const status = statusByAssignment.get(id);
    return status !== undefined && status !== 'SUBMITTED';
  });
  return allReviewed ? { complete: true, reason: 'COMPLETE' } : { complete: false, reason: 'ASSIGNMENTS_NOT_REVIEWED' };
}
EOF

# ============================================================================
cat > src/learning/enrollment-completion.service.ts <<'EOF'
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
EOF

# ============================================================================
cat > src/cli/run-completion-sweep.ts <<'EOF'
/**
 * run-completion-sweep.ts
 * ---------------------------------------------------------------------------
 * Command-line tool that completes the enrollment of every student who has ALREADY finished
 * her course (all lessons done and the capstone marked Completed) but whose enrollment is
 * still marked active - for example students who finished before automatic completion existed.
 *
 *   npm run completion:sweep                 do it
 *   npm run completion:sweep -- --dry-run    only count who qualifies; change nothing
 *
 * New completions happen by themselves right after the last lesson or the capstone review, so
 * this is only a safety net. Safe to run as often as you like: a completed enrollment is never
 * touched again. Example (every day at 04:00):
 *
 *   0 4 * * *  cd /path/to/backend && npm run completion:sweep >> completion.log 2>&1
 */
import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import type { INestApplicationContext } from '@nestjs/common';

async function main(): Promise<void> {
  const dryRun = process.argv.includes('--dry-run');
  let app: INestApplicationContext | undefined;

  try {
    // Loaded only now, so setup errors are reported as one friendly message.
    const { AppModule } = await import('../app.module');
    const { EnrollmentCompletionService } = await import('../learning/enrollment-completion.service');

    app = await NestFactory.createApplicationContext(AppModule, { logger: ['error', 'warn'] });
    const completion = app.get(EnrollmentCompletionService);

    const { checked, eligible, completed } = await completion.sweep(dryRun);
    if (dryRun) {
      console.log(`\nDry run: ${eligible} of ${checked} active student(s) have finished their course. Nothing was changed.\n`);
      return;
    }
    console.log(`\nDone: ${completed} enrollment(s) completed (${eligible} qualified, ${checked} active student(s) checked).\n`);
    if (completed < eligible) {
      console.error('Some students could not be completed (see the messages above). They will be retried next run.\n');
      process.exitCode = 1;
    }
  } catch (error) {
    console.error(`\nThe completion sweep failed: ${(error as Error).message}\n`);
    process.exitCode = 1;
  } finally {
    await app?.close();
  }
}

void main();
EOF
npm pkg set "scripts.completion:sweep=npm run build --silent && node dist/cli/run-completion-sweep.js" >/dev/null

# ============================================================================
cat > src/admin/dashboard/admin-dashboard-rules.ts <<'EOF'
/**
 * admin-dashboard-rules.ts
 * ---------------------------------------------------------------------------
 * Small pure rules for the admin dashboard (no database).
 */

/** A cohort is "nearly full" at this share of its seats. */
export const NEARLY_FULL_RATIO = 0.9;

/** How many cohorts the capacity panel lists (the ones with the fewest open seats). */
export const CAPACITY_LIST_SIZE = 3;

/** How many recent applications the dashboard shows. */
export const RECENT_APPLICATIONS = 5;

/** How many failed-email applications the warning lists. */
export const FAILED_EMAIL_LIST = 5;

export interface Seats {
  enrolled: number;
  capacity: number;
  openSeats: number;
  percentFull: number;
  nearlyFull: boolean;
  full: boolean;
}

/** Seats taken and left. Open seats never go below 0, even if a cohort was over-filled by hand. */
export function seats(enrolled: number, capacity: number): Seats {
  return {
    enrolled,
    capacity,
    openSeats: Math.max(0, capacity - enrolled),
    percentFull: capacity > 0 ? Math.round((enrolled * 100) / capacity) : 0,
    nearlyFull: capacity > 0 && enrolled / capacity >= NEARLY_FULL_RATIO,
    full: capacity > 0 && enrolled >= capacity,
  };
}

/** The cohorts with the fewest open seats first (then the fullest, then by name). */
export function tightest<T extends { name: string; seats: Seats }>(cohorts: readonly T[], limit: number = CAPACITY_LIST_SIZE): T[] {
  return [...cohorts]
    .sort(
      (a, b) =>
        a.seats.openSeats - b.seats.openSeats || b.seats.percentFull - a.seats.percentFull || a.name.localeCompare(b.name),
    )
    .slice(0, limit);
}
EOF

# ============================================================================
cat > src/admin/dashboard/admin-dashboard.service.ts <<'EOF'
/**
 * admin-dashboard.service.ts
 * ---------------------------------------------------------------------------
 * The admin's home screen, in ONE call:
 *
 *   numbers             pending applications (and the oldest waiting), active students (and in
 *                       how many cohorts), instructors (and how many teach now), published
 *                       courses (and how many tracks)
 *   recentApplications  the latest 5, newest first
 *   capacity            the cohorts with the fewest open seats, with a warning from 90% full
 *   emailWarning        acceptance emails that FAILED to send (listed with the application, so an
 *                       admin can fix them) and a count of other failed emails
 *
 * "Teaching now" means an active instructor assigned to a cohort that is ACTIVE.
 * Only counts and names are returned - no contact details, no private notes.
 */
import { Injectable } from '@nestjs/common';
import { AccountStatus, ApplicationStatus, CohortStatus, CourseStatus, EmailStatus, EnrollmentStatus, Role } from '@prisma/client';

import type { AuthenticatedUser } from '../../auth/auth.types';
import { branding } from '../../config/branding.config';
import { PrismaService } from '../../prisma/prisma.service';
import { FAILED_EMAIL_LIST, NEARLY_FULL_RATIO, RECENT_APPLICATIONS, seats, tightest } from './admin-dashboard-rules';

const ACCEPTED_EMAIL_TEMPLATE = 'application-accepted';
const APPLICATION_EMAIL_ENTITY = 'student_application';

@Injectable()
export class AdminDashboardService {
  constructor(private readonly prisma: PrismaService) {}

  async get(admin: AuthenticatedUser) {
    const [pending, oldestPending, perCohort, instructors, invited, teaching, publishedCourses, recent, cohorts, acceptanceFailures, otherFailed] =
      await Promise.all([
        this.prisma.studentApplication.count({ where: { status: ApplicationStatus.PENDING } }),
        this.prisma.studentApplication.findFirst({
          where: { status: ApplicationStatus.PENDING },
          orderBy: { submittedAt: 'asc' },
          select: { submittedAt: true },
        }),
        this.prisma.enrollment.groupBy({ by: ['cohortId'], where: { status: EnrollmentStatus.ACTIVE }, _count: { _all: true } }),
        this.prisma.user.count({ where: { role: Role.INSTRUCTOR, status: AccountStatus.ACTIVE } }),
        this.prisma.user.count({ where: { role: Role.INSTRUCTOR, status: AccountStatus.INVITED } }),
        this.prisma.cohortInstructor.findMany({
          where: { cohort: { status: CohortStatus.ACTIVE }, instructor: { status: AccountStatus.ACTIVE } },
          distinct: ['instructorId'],
          select: { instructorId: true },
        }),
        this.prisma.course.findMany({ where: { status: CourseStatus.PUBLISHED }, select: { trackId: true } }),
        this.prisma.studentApplication.findMany({
          orderBy: [{ submittedAt: 'desc' }, { id: 'asc' }],
          take: RECENT_APPLICATIONS,
          select: {
            id: true,
            reference: true,
            status: true,
            submittedAt: true,
            student: { select: { fullName: true } },
            preferredTrack: { select: { name: true } },
          },
        }),
        this.prisma.cohort.findMany({
          where: { status: { in: [CohortStatus.PLANNED, CohortStatus.ACTIVE] }, capacity: { not: null } },
          select: {
            id: true,
            name: true,
            startsOn: true,
            status: true,
            capacity: true,
            course: { select: { title: true, track: { select: { name: true } } } },
          },
        }),
        this.prisma.emailOutbox.findMany({
          where: { status: EmailStatus.FAILED, template: ACCEPTED_EMAIL_TEMPLATE, entityType: APPLICATION_EMAIL_ENTITY },
          orderBy: { createdAt: 'desc' },
          take: 200,
          select: { entityId: true },
        }),
        this.prisma.emailOutbox.count({ where: { status: EmailStatus.FAILED, template: { not: ACCEPTED_EMAIL_TEMPLATE } } }),
      ]);

    // Active students, and in how many cohorts; the same counts feed the capacity panel.
    const enrolledIn = new Map(perCohort.map((row) => [row.cohortId, row._count._all]));
    const activeStudents = perCohort.reduce((sum, row) => sum + row._count._all, 0);

    // Cohorts with a capacity: the tightest few.
    const capacityRows = tightest(
      cohorts.map((cohort) => ({
        id: cohort.id,
        name: cohort.name,
        course: cohort.course.title,
        track: cohort.course.track.name,
        startsOn: cohort.startsOn,
        status: cohort.status,
        seats: seats(enrolledIn.get(cohort.id) ?? 0, cohort.capacity!),
      })),
    ).map(({ seats: s, ...rest }) => ({ ...rest, ...s }));

    // The applications whose acceptance email failed (one entry per application).
    const failedApplicationIds = [...new Set(acceptanceFailures.flatMap((row) => (row.entityId ? [row.entityId] : [])))];
    const failedApplications = failedApplicationIds.length
      ? await this.prisma.studentApplication.findMany({
          where: { id: { in: failedApplicationIds.slice(0, FAILED_EMAIL_LIST) } },
          select: { id: true, reference: true, student: { select: { fullName: true } } },
        })
      : [];

    return {
      timezone: branding.timezone,
      admin: { fullName: admin.fullName },
      numbers: {
        pendingApplications: { count: pending, oldestSubmittedAt: oldestPending?.submittedAt ?? null },
        activeStudents: { count: activeStudents, activeCohorts: perCohort.length },
        instructors: { count: instructors, invited, teachingNow: teaching.length },
        publishedCourses: { count: publishedCourses.length, tracks: new Set(publishedCourses.map((course) => course.trackId)).size },
      },
      recentApplications: recent.map((row) => ({
        id: row.id,
        reference: row.reference,
        status: row.status,
        submittedAt: row.submittedAt,
        student: { fullName: row.student.fullName },
        preferredTrack: row.preferredTrack?.name ?? null,
      })),
      capacity: { warningAtPercent: Math.round(NEARLY_FULL_RATIO * 100), cohorts: capacityRows },
      emailWarning: {
        hasWarning: failedApplicationIds.length > 0 || otherFailed > 0,
        failedAcceptance: failedApplicationIds.length,
        failedOther: otherFailed,
        applications: failedApplications.map((row) => ({ applicationId: row.id, reference: row.reference, studentName: row.student.fullName })),
      },
    };
  }
}
EOF

cat > src/admin/dashboard/admin-dashboard.controller.ts <<'EOF'
/**
 * admin-dashboard.controller.ts  (admins only)
 * ---------------------------------------------------------------------------
 *   GET /api/v1/admin/dashboard   the admin's home screen in one call
 */
import { Controller, Get } from '@nestjs/common';
import { Role } from '@prisma/client';

import type { AuthenticatedUser } from '../../auth/auth.types';
import { CurrentUser } from '../../auth/decorators/current-user.decorator';
import { Roles } from '../../auth/decorators/roles.decorator';
import { AdminDashboardService } from './admin-dashboard.service';

@Roles(Role.ADMIN)
@Controller('admin')
export class AdminDashboardController {
  constructor(private readonly dashboard: AdminDashboardService) {}

  @Get('dashboard')
  get(@CurrentUser() admin: AuthenticatedUser) {
    return this.dashboard.get(admin);
  }
}
EOF

# ============================================================================
cat > src/admin/students/students-export.service.ts <<'EOF'
/**
 * students-export.service.ts
 * ---------------------------------------------------------------------------
 * The admin's students list as a CSV file (same filters as the list screen: search, account
 * status, application status, track, cohort).
 *
 *  - It reads the list through AdminStudentsService, so the file always matches the screen.
 *  - Because the file LEAVES the system, it holds only: name, email, whether the email is
 *    confirmed, account status, application status and date, track, course, cohort and when the
 *    account was created. NEVER a phone number, school, date of birth or guardian detail.
 *  - Safe to open in a spreadsheet (names that look like formulas are neutralised), at most
 *    5,000 rows, and written to the audit log with counts and filters - never names.
 */
import { Injectable } from '@nestjs/common';

import type { AuthenticatedUser, RequestContext } from '../../auth/auth.types';
import { AuditService } from '../../common/audit/audit.service';
import { MAX_PAGE_SIZE } from '../../common/pagination/pagination';
import { branding } from '../../config/branding.config';
import { toCsv } from '../../instructor/workspace/csv';
import type { ListStudentsQuery } from './dto/list-students.query';
import type { StudentSummary } from './student.view';
import { AdminStudentsService } from './students.service';

/** The most students one export may contain. */
export const ADMIN_EXPORT_MAX_ROWS = 5000;

@Injectable()
export class StudentsExportService {
  constructor(
    private readonly students: AdminStudentsService,
    private readonly audit: AuditService,
  ) {}

  async exportCsv(admin: AuthenticatedUser, query: ListStudentsQuery, context: RequestContext): Promise<string> {
    // Page through the SAME list the screen shows, 100 at a time.
    const rows: StudentSummary[] = [];
    let total = 0;
    for (let page = 1; rows.length < ADMIN_EXPORT_MAX_ROWS; page++) {
      const result = await this.students.list({ ...query, page, pageSize: MAX_PAGE_SIZE } as ListStudentsQuery);
      total = result.total;
      rows.push(...result.items);
      if (result.items.length < MAX_PAGE_SIZE || rows.length >= total) break;
    }
    const selected = rows.slice(0, ADMIN_EXPORT_MAX_ROWS);

    const header = [
      'Student', 'Email', 'Email confirmed', 'Account status', 'Application status', 'Applied on',
      'Track', 'Course', 'Cohort', 'Account created',
    ];
    const body = selected.map((row) => [
      row.fullName,
      row.email,
      row.emailVerified ? 'Yes' : 'No',
      row.accountStatus,
      row.application?.status ?? '',
      row.application ? row.application.submittedAt.toISOString() : '',
      row.enrollment?.trackName ?? '',
      row.enrollment?.courseTitle ?? '',
      row.enrollment?.cohortName ?? '',
      row.createdAt.toISOString(),
    ]);

    // The audit entry holds the numbers and the filters used - never a student's name or email.
    await this.audit.record({
      actorId: admin.id,
      action: 'admin.students_exported',
      entityType: 'student_list',
      metadata: {
        rows: selected.length,
        truncated: total > selected.length,
        accountStatus: query.accountStatus ?? null,
        applicationStatus: query.applicationStatus ?? null,
        trackId: query.trackId ?? null,
        cohortId: query.cohortId ?? null,
        searched: Boolean(query.search),
      },
      ipAddress: context.ipAddress,
    });

    return toCsv([header, ...body]);
  }

  /** The date in the filename: today in the programme's timezone, like 2026-11-27. */
  fileDate(now: Date = new Date()): string {
    return new Intl.DateTimeFormat('en-CA', { timeZone: branding.timezone }).format(now);
  }
}
EOF

cat > src/admin/students/students-export.controller.ts <<'EOF'
/**
 * students-export.controller.ts  (admins only)
 * ---------------------------------------------------------------------------
 *   GET /api/v1/admin/students/export   the students list as a CSV file (10 a minute)
 *        accepts the same filters as the list: search, accountStatus, applicationStatus, trackId, cohortId
 *
 * IMPORTANT: this controller is registered BEFORE the one with "students/:id" (see AdminModule),
 * so "export" is never mistaken for a student id.
 */
import { Controller, Get, Query, Req, Res } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { Role } from '@prisma/client';
import type { Request, Response } from 'express';

import { AuthenticatedUser, getRequestContext } from '../../auth/auth.types';
import { CurrentUser } from '../../auth/decorators/current-user.decorator';
import { Roles } from '../../auth/decorators/roles.decorator';
import { ListStudentsQuery } from './dto/list-students.query';
import { StudentsExportService } from './students-export.service';

@Roles(Role.ADMIN)
@Controller('admin/students')
export class StudentsExportController {
  constructor(private readonly exporter: StudentsExportService) {}

  @Get('export')
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  async export(
    @CurrentUser() admin: AuthenticatedUser,
    @Query() query: ListStudentsQuery,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ): Promise<string> {
    const csv = await this.exporter.exportCsv(admin, query, getRequestContext(req));
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="students-${this.exporter.fileDate()}.csv"`);
    res.setHeader('Cache-Control', 'no-store');
    return csv;
  }
}
EOF

# ============================================================================
cat > src/admin/students/student-password-reset.service.ts <<'EOF'
/**
 * student-password-reset.service.ts
 * ---------------------------------------------------------------------------
 * An admin sends a student the normal "reset your password" email.
 *
 *  - The student gets the usual one-time link at HER OWN email address. The admin never sees
 *    the link or the new password, so the admin cannot sign in as her.
 *  - Only for an ACTIVE student account (a suspended or still-invited account cannot use it).
 *  - The request is written to the audit log (who asked, for which student).
 */
import { ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { AccountStatus, Role } from '@prisma/client';

import type { AuthenticatedUser, RequestContext } from '../../auth/auth.types';
import { AuthService } from '../../auth/auth.service';
import { AuditService } from '../../common/audit/audit.service';
import { PrismaService } from '../../prisma/prisma.service';

@Injectable()
export class StudentPasswordResetService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly auth: AuthService,
    private readonly audit: AuditService,
  ) {}

  async send(admin: AuthenticatedUser, studentId: string, context: RequestContext) {
    const student = await this.prisma.user.findFirst({
      where: { id: studentId, role: Role.STUDENT },
      select: { id: true, email: true, status: true },
    });
    if (!student) throw new NotFoundException('Student not found.');
    if (student.status !== AccountStatus.ACTIVE) {
      throw new ConflictException('A password reset link can only be sent to an active account.');
    }

    await this.auth.requestPasswordReset(student.email, context);

    await this.audit.record({
      actorId: admin.id,
      action: 'admin.student_password_reset_requested',
      entityType: 'user',
      entityId: student.id,
      ipAddress: context.ipAddress,
    });

    return { sent: true as const, message: 'A password reset link was emailed to the student. It works once and expires soon.' };
  }
}
EOF

cat > src/admin/students/student-password.controller.ts <<'EOF'
/**
 * student-password.controller.ts  (admins only)
 * ---------------------------------------------------------------------------
 *   POST /api/v1/admin/students/:id/reset-password   email the student a password reset link (10 a minute)
 */
import { Controller, HttpCode, Param, ParseUUIDPipe, Post, Req } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { Role } from '@prisma/client';
import type { Request } from 'express';

import { AuthenticatedUser, getRequestContext } from '../../auth/auth.types';
import { CurrentUser } from '../../auth/decorators/current-user.decorator';
import { Roles } from '../../auth/decorators/roles.decorator';
import { StudentPasswordResetService } from './student-password-reset.service';

@Roles(Role.ADMIN)
@Controller('admin/students')
export class StudentPasswordController {
  constructor(private readonly passwordReset: StudentPasswordResetService) {}

  @Post(':id/reset-password')
  @HttpCode(200)
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  send(@CurrentUser() admin: AuthenticatedUser, @Param('id', new ParseUUIDPipe()) id: string, @Req() req: Request) {
    return this.passwordReset.send(admin, id, getRequestContext(req));
  }
}
EOF

# ============================================================================
# Changed files (rewritten in full)
cat > src/achievements/activity-text.ts <<'EOF'
/**
 * activity-text.ts
 * ---------------------------------------------------------------------------
 * Turns a logged event into the plain-English line shown in the student's activity feed.
 * Pure function. It only uses the small facts stored with the event - never feedback text or
 * scores - and it copes with missing facts (an old event whose lesson no longer exists, say).
 */
import { OUTCOME_LABEL } from '../learning/feedback-view';
import { badgeInfo } from './badge-catalog';

type Details = Record<string, unknown>;

const text = (value: unknown): string => (typeof value === 'string' ? value.trim() : '');
const count = (value: unknown): number => (typeof value === 'number' && Number.isFinite(value) ? value : 0);
const quoted = (value: string, fallback: string): string => (value ? `\u201c${value}\u201d` : fallback);

export function describeEvent(type: string, details: unknown): string {
  const d: Details = details !== null && typeof details === 'object' && !Array.isArray(details) ? (details as Details) : {};

  switch (type) {
    case 'ENROLLED':
      return text(d.cohortName) ? `You joined ${text(d.cohortName)}.` : 'You joined your cohort.';

    case 'LESSON_COMPLETED': {
      const week = count(d.weekPosition);
      return `You completed ${quoted(text(d.lessonTitle), 'a lesson')}${week > 0 ? ` (Week ${week})` : ''}.`;
    }

    case 'SUBMISSION_SENT': {
      const title = quoted(text(d.assignmentTitle), 'an assignment');
      const version = count(d.version);
      const files = count(d.files);
      const what = version > 1 ? `You sent version ${version} of ${title}` : `You submitted ${title}`;
      return `${what}${files > 0 ? ` with ${files} file${files === 1 ? '' : 's'}` : ''}${d.late === true ? ' (late)' : ''}.`;
    }

    case 'REVIEW_RECEIVED': {
      const title = quoted(text(d.assignmentTitle), 'your assignment');
      const outcome = OUTCOME_LABEL[text(d.outcome) as keyof typeof OUTCOME_LABEL];
      return outcome ? `Your instructor reviewed ${title}: ${outcome}.` : `Your instructor reviewed ${title}.`;
    }

    case 'BADGE_EARNED': {
      const badge = badgeInfo(text(d.badge));
      return badge ? `You earned the \u201c${badge.name}\u201d badge.` : 'You earned a badge.';
    }

    case 'COURSE_COMPLETED':
      return 'You finished the course. Well done!';

    default:
      return 'Something happened in your learning.';
  }
}
EOF

cat > src/learning/learning.module.ts <<'EOF'
/**
 * learning.module.ts
 * ---------------------------------------------------------------------------
 * The student's learning experience: the course overview, lessons, completion,
 * video resume, assignments and submissions, the learning dashboard, and opening a week early
 * for one student.
 *
 * It relies on the ownership rule registered by CourseContentModule
 * ("course-content.manage") for the early-open action, so both modules must be
 * part of the application (they are, in AppModule). File storage and signed links come
 * from the shared PlatformModule (src/platform), which is global.
 *
 * It uses AchievementsModule to record activity and award badges. It also completes a
 * student's enrollment when she finishes the whole course (EnrollmentCompletionService).
 * ProgressStateService, SubmissionFilesService, EnrollmentCompletionService and the
 * published-course reader are exported because the grading module uses them too.
 */
import { Module } from '@nestjs/common';

import { AchievementsModule } from '../achievements/achievements.module';
import { AuthModule } from '../auth/auth.module';
import { AssignmentContextService } from './assignment-context.service';
import { AssignmentsController } from './assignments.controller';
import { AssignmentsService } from './assignments.service';
import { DashboardController } from './dashboard.controller';
import { DashboardService } from './dashboard.service';
import { EnrollmentCompletionService } from './enrollment-completion.service';
import { EnrollmentUnlockController } from './enrollment-unlock.controller';
import { LearningAccessService } from './learning-access.service';
import { LearningController } from './learning.controller';
import { LearningService } from './learning.service';
import { ProgressStateService } from './progress-state.service';
import { PublishedCourseModule } from './published-course.module';
import { SubmissionFilesService } from './submission-files.service';
import { SubmissionsService } from './submissions.service';
import { WeekUnlockService } from './week-unlock.service';

@Module({
  imports: [AuthModule, PublishedCourseModule, AchievementsModule],
  controllers: [LearningController, AssignmentsController, DashboardController, EnrollmentUnlockController],
  providers: [
    LearningAccessService,
    ProgressStateService,
    LearningService,
    AssignmentContextService,
    AssignmentsService,
    DashboardService,
    EnrollmentCompletionService,
    SubmissionFilesService,
    SubmissionsService,
    WeekUnlockService,
  ],
  exports: [PublishedCourseModule, ProgressStateService, SubmissionFilesService, EnrollmentCompletionService],
})
export class LearningModule {}
EOF

echo "New 5D files created. Now replace the four files shown below the script."