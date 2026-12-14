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
