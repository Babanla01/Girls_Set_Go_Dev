#!/usr/bin/env bash
# Batch 6C-2 - the "publish without review" setting and its gate, the publish options (notify
# students / suggest to the template), and the weekly admin summary. Run from the repo root.
# (No database change in this batch.)
set -euo pipefail
cd backend

# ============================================================================
cat > src/course-content/courses.settings.ts <<'EOF'
/**
 * courses.settings.ts
 * ---------------------------------------------------------------------------
 * The two admin settings of the course area. They are registered by CourseContentModule when the
 * application starts, so they appear in the admin settings screens like any other setting.
 *
 *   courses.instructors_publish_without_review  (default ON)
 *       ON   an instructor can publish (or restore) her own cohort's course by herself.
 *       OFF  instructors can still edit drafts, but only admins can make a version live.
 *   courses.weekly_admin_summary  (default ON)
 *       ON   `npm run summary:weekly` emails the admins a summary of what instructors published.
 */
import { z } from 'zod';

import { defineSetting } from '../platform/settings/settings.registry';

export const COURSE_SETTING_KEYS = {
  publishWithoutReview: 'courses.instructors_publish_without_review',
  weeklySummary: 'courses.weekly_admin_summary',
} as const;

export const COURSE_SETTINGS = [
  defineSetting<boolean>({
    key: COURSE_SETTING_KEYS.publishWithoutReview,
    group: 'courses',
    label: 'Instructors can publish without admin review',
    description: 'When this is off, instructors can still edit drafts, but only admins can publish or restore a course version.',
    schema: z.boolean(),
    defaultValue: true,
    isPublic: false,
  }),
  defineSetting<boolean>({
    key: COURSE_SETTING_KEYS.weeklySummary,
    group: 'courses',
    label: 'Weekly email summary of instructor course changes',
    description: 'Once a week, email the admins what instructors published and how many template suggestions are waiting.',
    schema: z.boolean(),
    defaultValue: true,
    isPublic: false,
  }),
];
EOF

# ============================================================================
cat > src/course-content/publish-policy.service.ts <<'EOF'
/**
 * publish-policy.service.ts
 * ---------------------------------------------------------------------------
 * "May this person make a course version LIVE right now?"
 *
 * Admins always may. An instructor may unless an admin switched off the setting
 * "Instructors can publish without admin review" - then she can still edit drafts, discard changes,
 * pull template updates and send suggestions, but publishing and restoring (both make a version
 * live for students) are for admins only.
 *
 * The setting is read on every request, so turning it off takes effect at once.
 */
import { ForbiddenException, Injectable } from '@nestjs/common';
import { Role } from '@prisma/client';

import type { AuthenticatedUser } from '../auth/auth.types';
import { SettingsService } from '../platform/settings/settings.service';
import { COURSE_SETTING_KEYS } from './courses.settings';

export const PUBLISH_NEEDS_ADMIN_MESSAGE =
  'An admin needs to publish this course. Your changes are saved as a draft, so ask an admin to review and publish them.';

@Injectable()
export class PublishPolicyService {
  constructor(private readonly settings: SettingsService) {}

  /** Throws a plain 403 when this person may not make a version live. */
  async assertMayPublish(user: AuthenticatedUser): Promise<void> {
    if (user.role === Role.ADMIN) return;
    const allowed = await this.settings.getValue<boolean>(COURSE_SETTING_KEYS.publishWithoutReview);
    if (!allowed) throw new ForbiddenException(PUBLISH_NEEDS_ADMIN_MESSAGE);
  }
}
EOF

# ============================================================================
cat > src/course-content/publish-extras.service.ts <<'EOF'
/**
 * publish-extras.service.ts
 * ---------------------------------------------------------------------------
 * The two OPTIONS on publishing a cohort's course. They run AFTER the version is saved, so a problem
 * with either one can never undo the publish - it is reported in the answer instead.
 *
 *  notifyStudents     Posts a system announcement to the cohort ("<Course> was updated"). The
 *                     message is the instructor's optional `studentMessage`, else the version summary.
 *  suggestToTemplate  Sends a suggestion for each item EDITED in this publish that came from the
 *                     template and still differs from it (at most 25; the rest are skipped), and tells
 *                     the admins once. See template-suggestions.service.ts.
 *
 * Both apply to a COHORT's own copy only: the template has no students and nothing to suggest to.
 */
import { Injectable, Logger } from '@nestjs/common';
import { ContentKind } from '@prisma/client';

import type { AuthenticatedUser, RequestContext } from '../auth/auth.types';
import { PrismaService } from '../prisma/prisma.service';
import { AnnouncementsService } from '../web/announcements/announcements.service';
import type { PublishDto } from './dto/publish.dto';
import { TemplateSuggestionsService } from './template-suggestions.service';

/** What a publish tells this service about itself. */
export interface PublishOutcome {
  versionNumber: number;
  summary: string;
  /** The items EDITED in this publish (not added, removed or moved), by kind. */
  edited: { entity: 'WEEK' | 'LESSON' | 'BLOCK' | 'ASSIGNMENT'; itemId: string }[];
}

export interface PublishExtras {
  notifyStudents?: { sent: boolean; reason: string | null };
  suggestToTemplate?: { created: number; skipped: number; reason: string | null };
}

const MAX_TITLE = 120;

@Injectable()
export class PublishExtrasService {
  private readonly log = new Logger(PublishExtrasService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly announcements: AnnouncementsService,
    private readonly suggestions: TemplateSuggestionsService,
  ) {}

  /** Returns what each requested option did, or null when none was requested. */
  async afterPublish(
    user: AuthenticatedUser,
    contentId: string,
    dto: PublishDto,
    outcome: PublishOutcome,
    context: RequestContext,
  ): Promise<PublishExtras | null> {
    if (!dto.notifyStudents && !dto.suggestToTemplate) return null;

    const content = await this.prisma.courseContent.findUnique({
      where: { id: contentId },
      select: { kind: true, cohortId: true, course: { select: { title: true } } },
    });
    const isCohortCopy = content?.kind === ContentKind.COHORT_COPY && Boolean(content.cohortId);
    const extras: PublishExtras = {};

    if (dto.notifyStudents) {
      extras.notifyStudents = isCohortCopy
        ? await this.announce(user, content!.cohortId!, content!.course.title, dto.studentMessage ?? outcome.summary)
        : { sent: false, reason: "Only a cohort's own course can notify its students." };
    }

    if (dto.suggestToTemplate) {
      extras.suggestToTemplate = isCohortCopy
        ? await this.suggest(user, contentId, outcome, context)
        : { created: 0, skipped: 0, reason: "Only a cohort's own course can send suggestions to the template." };
    }
    return extras;
  }

  // ----------------------------------------------------------------- helpers

  private async announce(user: AuthenticatedUser, cohortId: string, courseTitle: string, message: string) {
    try {
      const title = `${courseTitle} was updated`;
      await this.announcements.publishSystemAnnouncement({
        title: title.length > MAX_TITLE ? `${title.slice(0, MAX_TITLE - 1)}\u2026` : title,
        message,
        cohortId,
        authorId: user.id,
        authorRole: user.role,
      });
      return { sent: true, reason: null };
    } catch (error) {
      this.log.warn(`Could not post the "course updated" announcement for cohort ${cohortId}: ${error instanceof Error ? error.message : String(error)}`);
      return { sent: false, reason: 'The announcement could not be posted. Your course was published.' };
    }
  }

  private async suggest(user: AuthenticatedUser, contentId: string, outcome: PublishOutcome, context: RequestContext) {
    try {
      const result = await this.suggestions.createFromPublish(user, contentId, outcome.edited, outcome.versionNumber, context);
      return { ...result, reason: null };
    } catch (error) {
      this.log.warn(`Could not send suggestions after publishing ${contentId}: ${error instanceof Error ? error.message : String(error)}`);
      return { created: 0, skipped: outcome.edited.length, reason: 'The suggestions could not be sent. Your course was published.' };
    }
  }
}
EOF

# ============================================================================
cat > src/course-content/weekly-summary-rules.ts <<'EOF'
/**
 * weekly-summary-rules.ts
 * ---------------------------------------------------------------------------
 * The pure parts of the weekly admin summary (no database): which week it is, and how the
 * versions that instructors published are grouped per cohort.
 */

/**
 * The ISO week of a moment in a timezone, like "2026-W50". Weeks start on Monday and week 1 is the
 * week with the year's first Thursday. Used so the summary is sent once per week.
 */
export function isoWeekKey(moment: Date, timeZone: string): string {
  // The calendar date in that timezone.
  const parts = new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(moment).split('-');
  const date = new Date(Date.UTC(Number(parts[0]), Number(parts[1]) - 1, Number(parts[2])));

  // Move to the Thursday of this week; that Thursday's year is the ISO year.
  const weekday = date.getUTCDay() === 0 ? 7 : date.getUTCDay(); // Monday = 1 ... Sunday = 7
  date.setUTCDate(date.getUTCDate() + 4 - weekday);
  const yearStart = new Date(Date.UTC(date.getUTCFullYear(), 0, 1));
  const week = Math.ceil(((date.getTime() - yearStart.getTime()) / 86_400_000 + 1) / 7);
  return `${date.getUTCFullYear()}-W${String(week).padStart(2, '0')}`;
}

export interface PublishedVersion {
  source: 'PUBLISH' | 'RESTORE';
  publisherId: string;
  cohortId: string;
  cohortName: string;
  courseTitle: string;
}

export interface CohortLine {
  cohortName: string;
  courseTitle: string;
  versions: number;
  restores: number;
  publishers: string[];
}

/** One line per cohort, the busiest first; publishers are named once each, sorted. */
export function groupByCohort(versions: readonly PublishedVersion[], nameOf: (userId: string) => string): CohortLine[] {
  const byCohort = new Map<string, CohortLine & { people: Set<string> }>();
  for (const version of versions) {
    const line = byCohort.get(version.cohortId) ?? {
      cohortName: version.cohortName,
      courseTitle: version.courseTitle,
      versions: 0,
      restores: 0,
      publishers: [],
      people: new Set<string>(),
    };
    line.versions += 1;
    if (version.source === 'RESTORE') line.restores += 1;
    line.people.add(nameOf(version.publisherId));
    byCohort.set(version.cohortId, line);
  }

  return [...byCohort.values()]
    .map(({ people, ...line }) => ({ ...line, publishers: [...people].sort((a, b) => a.localeCompare(b)) }))
    .sort((a, b) => b.versions - a.versions || a.cohortName.localeCompare(b.cohortName));
}
EOF

# ============================================================================
cat > src/course-content/weekly-summary.service.ts <<'EOF'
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
EOF

# ============================================================================
cat > src/cli/run-weekly-summary.ts <<'EOF'
/**
 * run-weekly-summary.ts
 * ---------------------------------------------------------------------------
 * Command-line tool that queues the weekly summary email for the admins: what instructors published
 * or restored in the last 7 days, and how many template suggestions are waiting.
 *
 *   npm run summary:weekly                 queue the emails (then `npm run email:send` sends them)
 *   npm run summary:weekly -- --dry-run    only say what WOULD be sent; change nothing
 *
 * Safe to run as often as you like: it sends nothing when there is nothing to report, does nothing
 * when the setting is off, and never queues a second summary in the same week. Example (every
 * Monday at 08:00, followed by the email sender a few minutes later):
 *
 *   0 8 * * 1  cd /path/to/backend && npm run summary:weekly >> summary.log 2>&1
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
    const { WeeklySummaryService } = await import('../course-content/weekly-summary.service');

    app = await NestFactory.createApplicationContext(AppModule, { logger: ['error', 'warn'] });
    const result = await app.get(WeeklySummaryService).run({ dryRun });

    switch (result.status) {
      case 'DISABLED':
        console.log('\nThe weekly summary is switched off in the settings. Nothing was done.\n');
        break;
      case 'NOTHING_TO_REPORT':
        console.log(`\nNothing to report for ${result.week}: no instructor published a change and no suggestion is waiting.\n`);
        break;
      case 'ALREADY_SENT':
        console.log(`\nThe summary for ${result.week} was already queued. Nothing was done.\n`);
        break;
      case 'NO_ADMINS':
        console.log('\nThere is no active admin to send the summary to.\n');
        break;
      case 'DRY_RUN':
        console.log(
          `\nDry run for ${result.week}: would email ${result.recipients} admin(s) about ${result.versions} published version(s) in ${result.cohorts} cohort(s), with ${result.pendingSuggestions} suggestion(s) waiting. Nothing was changed.\n`,
        );
        break;
      case 'QUEUED':
        console.log(
          `\nQueued the summary for ${result.week}: ${result.recipients} admin(s), ${result.versions} published version(s) in ${result.cohorts} cohort(s), ${result.pendingSuggestions} suggestion(s) waiting. Run "npm run email:send" to send them.\n`,
        );
        break;
    }
  } catch (error) {
    console.error(`\nThe weekly summary failed: ${(error as Error).message}\n`);
    process.exitCode = 1;
  } finally {
    await app?.close();
  }
}

void main();
EOF
npm pkg set "scripts.summary:weekly=npm run build --silent && node dist/cli/run-weekly-summary.js" >/dev/null

echo "New 6C-2 files created. Now replace the six files shown below the script."
