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
