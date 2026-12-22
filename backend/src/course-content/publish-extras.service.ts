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
