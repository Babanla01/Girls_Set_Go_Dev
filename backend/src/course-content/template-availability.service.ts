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
