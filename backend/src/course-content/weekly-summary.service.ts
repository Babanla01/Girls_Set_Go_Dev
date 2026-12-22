/**
 * weekly-summary.service.ts
 * ---------------------------------------------------------------------------
 * The weekly email to the admins: what instructors PUBLISHED or RESTORED in the last 7 days
 * (per cohort and course, with the instructors' names) and how many template suggestions are waiting.
 *
 *  - Run by `npm run summary:weekly` (add `-- --dry-run` to see what would be sent and send nothing).
 *  - Does nothing when the setting "Weekly email summary of instructor course changes" is off.
 *  - Sends NOTHING when there is nothing to report (no instructor publishes and no suggestions waiting).
 *  - Sends at most ONCE PER WEEK: the emails are filed under the ISO week ("2026-W50") and a second
 *    run in the same week finds them and stops. (Weeks are counted in the programme's timezone.)
 *  - Goes to every ACTIVE admin. The emails are queued in one transaction (all or none).
 *  - Names instructors and courses only - never students.
 */
import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { AccountStatus, ContentKind, Prisma, Role, SuggestionStatus } from '@prisma/client';

import { OutboxService } from '../common/outbox/outbox.service';
import { branding } from '../config/branding.config';
import type { Env } from '../config/env.validation';
import { SettingsService } from '../platform/settings/settings.service';
import { PrismaService } from '../prisma/prisma.service';
import { COURSE_SETTING_KEYS } from './courses.settings';
import { groupByCohort, isoWeekKey } from './weekly-summary-rules';

/** What is filed against each queued email, so a second run in the same week can find it. */
export const SUMMARY_ENTITY = 'weekly_course_summary';

/** At most this many cohorts are listed in the email; the rest are counted. */
const MAX_COHORT_LINES = 30;
const PERIOD_DAYS = 7;

export type SummaryResult =
  | { status: 'DISABLED' }
  | { status: 'NOTHING_TO_REPORT'; week: string }
  | { status: 'ALREADY_SENT'; week: string }
  | { status: 'NO_ADMINS'; week: string }
  | { status: 'DRY_RUN'; week: string; recipients: number; cohorts: number; versions: number; pendingSuggestions: number }
  | { status: 'QUEUED'; week: string; recipients: number; cohorts: number; versions: number; pendingSuggestions: number };

@Injectable()
export class WeeklySummaryService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly settings: SettingsService,
    private readonly outbox: OutboxService,
    private readonly config: ConfigService<Env, true>,
  ) {}

  async run(options: { dryRun: boolean; now?: Date }): Promise<SummaryResult> {
    if (!(await this.settings.getValue<boolean>(COURSE_SETTING_KEYS.weeklySummary))) return { status: 'DISABLED' };

    const now = options.now ?? new Date();
    const start = new Date(now.getTime() - PERIOD_DAYS * 86_400_000);
    const week = isoWeekKey(now, branding.timezone);

    // What instructors published or restored this week.
    const versions = await this.prisma.courseVersion.findMany({
      where: { createdAt: { gte: start, lt: now }, publishedByRole: Role.INSTRUCTOR, content: { kind: ContentKind.COHORT_COPY } },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      select: {
        source: true,
        publishedById: true,
        content: { select: { cohort: { select: { id: true, name: true } }, course: { select: { title: true } } } },
      },
    });
    const people = await this.prisma.user.findMany({
      where: { id: { in: [...new Set(versions.map((version) => version.publishedById))] } },
      select: { id: true, fullName: true },
    });
    const names = new Map(people.map((person) => [person.id, person.fullName]));

    const lines = groupByCohort(
      versions.flatMap((version) =>
        version.content.cohort
          ? [{ source: version.source, publisherId: version.publishedById, cohortId: version.content.cohort.id, cohortName: version.content.cohort.name, courseTitle: version.content.course.title }]
          : [],
      ),
      (userId) => names.get(userId) ?? 'An instructor',
    );

    const [pendingSuggestions, newSuggestions] = await Promise.all([
      this.prisma.templateSuggestion.count({ where: { status: SuggestionStatus.NEW } }),
      this.prisma.templateSuggestion.count({ where: { createdAt: { gte: start, lt: now } } }),
    ]);

    if (lines.length === 0 && pendingSuggestions === 0) return { status: 'NOTHING_TO_REPORT', week };

    // Once per week: if this week's emails were already queued, stop.
    const already = await this.prisma.emailOutbox.findFirst({ where: { entityType: SUMMARY_ENTITY, entityId: week }, select: { id: true } });
    if (already) return { status: 'ALREADY_SENT', week };

    const admins = await this.prisma.user.findMany({
      where: { role: Role.ADMIN, status: AccountStatus.ACTIVE },
      orderBy: { email: 'asc' },
      select: { fullName: true, email: true },
    });
    if (admins.length === 0) return { status: 'NO_ADMINS', week };

    const totals = { recipients: admins.length, cohorts: lines.length, versions: versions.length, pendingSuggestions };
    if (options.dryRun) return { status: 'DRY_RUN', week, ...totals };

    const appUrl = this.config.get('APP_URL', { infer: true }).replace(/\/+$/, '');
    const day = (date: Date) => new Intl.DateTimeFormat('en-US', { timeZone: branding.timezone, month: 'short', day: 'numeric', year: 'numeric' }).format(date);
    const facts = {
      periodStart: day(start),
      periodEnd: day(now),
      cohorts: lines.slice(0, MAX_COHORT_LINES),
      moreCohorts: Math.max(0, lines.length - MAX_COHORT_LINES),
      totalVersions: versions.length,
      pendingSuggestions,
      newSuggestions,
      actionUrl: `${appUrl}/admin/template-suggestions`,
    };

    // All the emails or none (one transaction).
    await this.prisma.$transaction(async (tx) => {
      for (const admin of admins) {
        await this.outbox.enqueue(
          { toEmail: admin.email, template: 'course-weekly-summary', payload: { fullName: admin.fullName, ...facts } as unknown as Prisma.InputJsonObject, entityType: SUMMARY_ENTITY, entityId: week },
          tx,
        );
      }
    });
    return { status: 'QUEUED', week, ...totals };
  }
}
