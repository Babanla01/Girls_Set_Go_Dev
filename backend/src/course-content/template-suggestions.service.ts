/**
 * template-suggestions.service.ts
 * ---------------------------------------------------------------------------
 * Instructors SUGGEST changes to the course template; admins ACCEPT or DECLINE them.
 *
 *  INSTRUCTOR (only instructors assigned to the cohort; admins edit the template directly)
 *    create    Suggest that ONE item of her copy (a week, a lesson, a block or an assignment) becomes
 *              the template's version. The item must come from the template and must differ from the
 *              template's live version. It records her version, the template's version at that
 *              moment, and an optional message. One pending suggestion per item per copy.
 *    list      Her suggestions for that copy, with their status and the admin's note.
 *    withdraw  While it is still pending.
 *
 *  ADMIN
 *    list      The review queue (default: pending), with counts per status.
 *    detail    The template's version when she suggested it, her version, and the template's version
 *              NOW (its draft) - and whether the template has changed since ("outdated").
 *    accept    Applies her version to the template's DRAFT. It is never published: an admin does that
 *              as usual, and the instructor is credited by name in that version's summary. An
 *              outdated suggestion needs an explicit "overwrite".
 *    decline   Needs a note, which the instructor sees.
 *
 *  Notifications: admins are told of a new suggestion; the instructor is told when it is accepted or
 *  declined. A notification problem never blocks anything. Audit entries hold facts, never the text.
 */
import { ConflictException, ForbiddenException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { ContentKind, Prisma, Role, SuggestionStatus } from '@prisma/client';

import type { AuthenticatedUser, RequestContext } from '../auth/auth.types';
import { AuditService } from '../common/audit/audit.service';
import { buildPage } from '../common/pagination/pagination';
import { NotificationsService } from '../platform/notifications/notifications.service';
import { PrismaService } from '../prisma/prisma.service';
import { ContentEditor } from './content-editor.service';
import type { AcceptSuggestionDto, CreateSuggestionDto, DeclineSuggestionDto, ListSuggestionsQuery } from './dto/template-suggestion.dto';
import { loadDraft, parseSnapshot } from './snapshot';
import { applyContent, byId, byOrigin, contentOf, describeContent, ItemContent, labelOf, locate, sameContent, SuggestionEntity } from './template-content';
import { clearDraft, writeSnapshot } from './write-snapshot';

/** Where an admin opens the suggestion queue in the portal (a placeholder until a front-end exists). */
export const SUGGESTIONS_PAGE_PATH = '/admin/template-suggestions';

/** The most suggestions one publish can send by itself (the "suggest to the template" option). */
export const MAX_AUTOMATIC_SUGGESTIONS = 25;

const adminSelect = {
  id: true,
  entity: true,
  label: true,
  message: true,
  status: true,
  baseTemplateVersion: true,
  createdAt: true,
  reviewedAt: true,
  appliedInVersion: true,
  suggestedBy: { select: { id: true, fullName: true } },
  course: { select: { id: true, title: true } },
  cohort: { select: { id: true, name: true } },
} satisfies Prisma.TemplateSuggestionSelect;

@Injectable()
export class TemplateSuggestionsService {
  private readonly log = new Logger(TemplateSuggestionsService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly editor: ContentEditor,
    private readonly audit: AuditService,
    private readonly notifications: NotificationsService,
  ) {}

  // =================================================================== INSTRUCTOR

  async create(user: AuthenticatedUser, contentId: string, dto: CreateSuggestionDto, context: RequestContext, options: { notifyAdmins?: boolean } = {}) {
    if (user.role !== Role.INSTRUCTOR) throw new ForbiddenException('Admins edit the template directly, so only instructors send suggestions.');
    await this.editor.open(user, contentId); // permission: the cohort's own instructors

    const content = await this.prisma.courseContent.findUnique({
      where: { id: contentId },
      select: { id: true, kind: true, courseId: true, cohortId: true, course: { select: { title: true } }, cohort: { select: { name: true } } },
    });
    if (!content) throw new NotFoundException('Course content not found.');
    if (content.kind !== ContentKind.COHORT_COPY || !content.cohortId) throw new ConflictException("Suggestions are sent from a cohort's copy of the course.");

    // The template as it is live now.
    const template = await this.prisma.courseContent.findFirst({
      where: { courseId: content.courseId, kind: ContentKind.TEMPLATE },
      select: { id: true, publishedVersion: true },
    });
    if (!template || template.publishedVersion === null) {
      throw new ConflictException('The course template has not been published yet, so there is nothing to compare with.');
    }
    const theirsRow = await this.prisma.courseVersion.findUnique({
      where: { contentId_number: { contentId: template.id, number: template.publishedVersion } },
      select: { snapshot: true },
    });
    if (!theirsRow) throw new ConflictException("The template's live version could not be found.");
    const theirs = parseSnapshot(theirsRow.snapshot);

    // Her item, in her draft.
    const mine = (await loadDraft(this.prisma, contentId)).snapshot;
    const found = locate(mine, dto.entity, byId(dto.itemId));
    if (!found) throw new NotFoundException('That item is not in your copy.');
    const originId = found.item.originId;
    if (!originId) {
      throw new ConflictException('This item is yours, not from the template. Suggesting brand-new items is not available yet.');
    }

    const templateItem = locate(theirs, dto.entity, byId(originId));
    if (!templateItem) throw new ConflictException('The template no longer has this item.');

    const proposed = contentOf(dto.entity, found.item);
    const base = contentOf(dto.entity, templateItem.item);
    if (sameContent(proposed, base)) throw new ConflictException("Your version is the same as the template's, so there is nothing to suggest.");

    const pending = await this.prisma.templateSuggestion.findFirst({
      where: { contentId, itemId: originId, status: SuggestionStatus.NEW },
      select: { id: true },
    });
    if (pending) throw new ConflictException('You already have a pending suggestion for this item. Withdraw it first to send a new one.');

    let row;
    try {
      row = await this.prisma.templateSuggestion.create({
        data: {
          courseId: content.courseId,
          cohortId: content.cohortId,
          contentId,
          suggestedById: user.id,
          entity: dto.entity,
          itemId: originId,
          label: labelOf(dto.entity, found),
          message: dto.message ?? null,
          baseTemplateVersion: template.publishedVersion,
          base: base as Prisma.InputJsonObject,
          proposed: proposed as Prisma.InputJsonObject,
        },
        select: { id: true, entity: true, label: true, message: true, status: true, baseTemplateVersion: true, createdAt: true, reviewNote: true, reviewedAt: true, appliedInVersion: true },
      });
    } catch (error) {
      // Two sends at the same moment: the database allows only one pending suggestion per item.
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
        throw new ConflictException('You already have a pending suggestion for this item. Withdraw it first to send a new one.');
      }
      throw error;
    }

    await this.audit.record({
      actorId: user.id,
      action: 'template.suggestion_sent',
      entityType: 'template_suggestion',
      entityId: row.id,
      metadata: { courseId: content.courseId, cohortId: content.cohortId, entity: dto.entity },
      ipAddress: context.ipAddress,
    });
    if (options.notifyAdmins !== false) await this.tellAdmins(row.id, user.fullName, content.course.title, row.label);

    return this.instructorView(row);
  }

  /**
   * The "suggest to the template" option of publishing: suggests each item EDITED in that publish.
   * Items that do not qualify (not from the template, the same as the template, already suggested)
   * are quietly skipped; at most 25 are sent. The admins get ONE notification for the whole batch.
   */
  async createFromPublish(
    user: AuthenticatedUser,
    contentId: string,
    items: { entity: SuggestionEntity; itemId: string }[],
    versionNumber: number,
    context: RequestContext,
  ): Promise<{ created: number; skipped: number }> {
    if (user.role !== Role.INSTRUCTOR) return { created: 0, skipped: items.length };

    let created = 0;
    for (const item of items.slice(0, MAX_AUTOMATIC_SUGGESTIONS)) {
      try {
        await this.create(user, contentId, { entity: item.entity, itemId: item.itemId }, context, { notifyAdmins: false });
        created += 1;
      } catch {
        // Not from the template, the same as the template, or already suggested: simply skipped.
      }
    }

    if (created > 0) {
      const content = await this.prisma.courseContent.findUnique({
        where: { id: contentId },
        select: { cohort: { select: { name: true } }, course: { select: { title: true } } },
      });
      await this.tellAdmins(
        `${contentId}:${versionNumber}`,
        user.fullName,
        content?.course.title ?? '',
        `${created} change${created === 1 ? '' : 's'} from ${content?.cohort?.name ?? 'a cohort'}`,
      );
    }
    return { created, skipped: items.length - created };
  }

  async listMine(user: AuthenticatedUser, contentId: string) {
    await this.editor.open(user, contentId);
    const rows = await this.prisma.templateSuggestion.findMany({
      where: { contentId },
      orderBy: [{ createdAt: 'desc' }, { id: 'asc' }],
      select: { id: true, entity: true, label: true, message: true, status: true, baseTemplateVersion: true, createdAt: true, reviewNote: true, reviewedAt: true, appliedInVersion: true, suggestedById: true },
    });
    return { items: rows.map((row) => ({ ...this.instructorView(row), mine: row.suggestedById === user.id })) };
  }

  async withdraw(user: AuthenticatedUser, contentId: string, suggestionId: string, context: RequestContext) {
    await this.editor.open(user, contentId);
    const row = await this.prisma.templateSuggestion.findFirst({ where: { id: suggestionId, contentId }, select: { id: true, status: true, suggestedById: true } });
    if (!row) throw new NotFoundException('Suggestion not found.');
    if (row.suggestedById !== user.id) throw new ForbiddenException('Only the instructor who sent a suggestion can withdraw it.');

    const changed = await this.prisma.templateSuggestion.updateMany({ where: { id: suggestionId, status: SuggestionStatus.NEW }, data: { status: SuggestionStatus.WITHDRAWN } });
    if (changed.count === 0) throw new ConflictException('This suggestion was already reviewed or withdrawn.');

    await this.audit.record({
      actorId: user.id,
      action: 'template.suggestion_withdrawn',
      entityType: 'template_suggestion',
      entityId: suggestionId,
      ipAddress: context.ipAddress,
    });
    return { id: suggestionId, status: SuggestionStatus.WITHDRAWN };
  }

  // ======================================================================== ADMIN

  async listAdmin(_admin: AuthenticatedUser, query: ListSuggestionsQuery) {
    const status = query.status ?? 'NEW';
    const scope: Prisma.TemplateSuggestionWhereInput = query.courseId ? { courseId: query.courseId } : {};
    const where: Prisma.TemplateSuggestionWhereInput = status === 'ALL' ? scope : { ...scope, status };

    const [rows, total, grouped] = await Promise.all([
      this.prisma.templateSuggestion.findMany({
        where,
        orderBy: [{ createdAt: 'desc' }, { id: 'asc' }],
        skip: (query.page - 1) * query.pageSize,
        take: query.pageSize,
        select: adminSelect,
      }),
      this.prisma.templateSuggestion.count({ where }),
      this.prisma.templateSuggestion.groupBy({ by: ['status'], where: scope, _count: { _all: true } }),
    ]);

    const count = (wanted: SuggestionStatus) => grouped.find((row) => row.status === wanted)?._count._all ?? 0;
    return {
      ...buildPage(rows, total, query),
      status,
      counts: { new: count('NEW'), accepted: count('ACCEPTED'), declined: count('DECLINED'), withdrawn: count('WITHDRAWN') },
    };
  }

  async detail(_admin: AuthenticatedUser, suggestionId: string) {
    const row = await this.prisma.templateSuggestion.findUnique({
      where: { id: suggestionId },
      select: { ...adminSelect, courseId: true, itemId: true, base: true, proposed: true, reviewNote: true, reviewedBy: { select: { id: true, fullName: true } } },
    });
    if (!row) throw new NotFoundException('Suggestion not found.');

    const entity = row.entity as SuggestionEntity;
    const base = row.base as ItemContent;
    const proposed = row.proposed as ItemContent;

    // The template's version NOW (its draft - what accepting would change).
    const current = await this.currentTemplateContent(row.courseId, entity, row.itemId);
    return {
      id: row.id,
      entity,
      label: row.label,
      message: row.message,
      status: row.status,
      suggestedBy: row.suggestedBy,
      course: row.course,
      cohort: row.cohort,
      createdAt: row.createdAt,
      baseTemplateVersion: row.baseTemplateVersion,
      reviewedBy: row.reviewedBy,
      reviewedAt: row.reviewedAt,
      reviewNote: row.reviewNote,
      appliedInVersion: row.appliedInVersion,
      /** The template's version when she suggested it, her version, and the template's version now. */
      base,
      proposed,
      current,
      summaries: { base: describeContent(entity, base), proposed: describeContent(entity, proposed), current: describeContent(entity, current) },
      /** true when the template's draft is no longer what she saw (or no longer has this item). */
      outdated: current === null || !sameContent(current, base),
      templateItemMissing: current === null,
    };
  }

  async accept(admin: AuthenticatedUser, suggestionId: string, dto: AcceptSuggestionDto, context: RequestContext) {
    const first = await this.prisma.templateSuggestion.findUnique({ where: { id: suggestionId }, select: { id: true, courseId: true, status: true } });
    if (!first) throw new NotFoundException('Suggestion not found.');
    if (first.status !== SuggestionStatus.NEW) throw new ConflictException('This suggestion was already reviewed or withdrawn.');

    const template = await this.prisma.courseContent.findFirst({ where: { courseId: first.courseId, kind: ContentKind.TEMPLATE }, select: { id: true } });
    if (!template) throw new ConflictException('This course has no template to apply the suggestion to.');

    // The template's draft changes and the suggestion is marked accepted in ONE transaction.
    const reviewed = await this.editor.edit(admin, template.id, async (tx) => {
      const row = await tx.templateSuggestion.findUnique({
        where: { id: suggestionId },
        select: { id: true, status: true, entity: true, itemId: true, base: true, proposed: true, label: true, suggestedById: true, courseId: true },
      });
      if (!row || row.status !== SuggestionStatus.NEW) throw new ConflictException('This suggestion was already reviewed or withdrawn.');
      const entity = row.entity as SuggestionEntity;

      const draft = (await loadDraft(tx, template.id)).snapshot;
      const found = locate(draft, entity, byId(row.itemId));
      if (!found) throw new ConflictException('The template no longer has this item in its draft, so the suggestion cannot be applied.');

      const outdated = !sameContent(contentOf(entity, found.item), row.base);
      if (outdated && !dto.overwrite) {
        throw new ConflictException({
          message: 'The template changed since this was suggested. Review its current version, then accept again with "overwrite" to replace it.',
          code: 'OUTDATED',
        });
      }

      applyContent(entity, found.item, row.proposed as ItemContent);
      await clearDraft(tx, template.id);
      await writeSnapshot(tx, template.id, draft, { freshIds: false });

      const changed = await tx.templateSuggestion.updateMany({
        where: { id: suggestionId, status: SuggestionStatus.NEW },
        data: { status: SuggestionStatus.ACCEPTED, reviewedById: admin.id, reviewedAt: new Date(), reviewNote: dto.note ?? null },
      });
      if (changed.count === 0) throw new ConflictException('This suggestion was already reviewed or withdrawn.');

      await this.audit.record(
        {
          actorId: admin.id,
          action: 'template.suggestion_accepted',
          entityType: 'template_suggestion',
          entityId: suggestionId,
          metadata: { courseId: row.courseId, entity, overwrote: outdated },
          ipAddress: context.ipAddress,
        },
        tx,
      );
      return { id: suggestionId, label: row.label, suggestedById: row.suggestedById, courseId: row.courseId, overwrote: outdated };
    });

    await this.tellInstructor(reviewed.suggestedById, 'suggestion.accepted', reviewed.id, reviewed.label, reviewed.courseId);
    return { id: reviewed.id, status: SuggestionStatus.ACCEPTED, overwrote: reviewed.overwrote, message: 'Added to the template draft. It goes live when the template is published.' };
  }

  async decline(admin: AuthenticatedUser, suggestionId: string, dto: DeclineSuggestionDto, context: RequestContext) {
    const row = await this.prisma.templateSuggestion.findUnique({ where: { id: suggestionId }, select: { id: true, label: true, suggestedById: true, courseId: true, status: true } });
    if (!row) throw new NotFoundException('Suggestion not found.');

    await this.prisma.$transaction(async (tx) => {
      const changed = await tx.templateSuggestion.updateMany({
        where: { id: suggestionId, status: SuggestionStatus.NEW },
        data: { status: SuggestionStatus.DECLINED, reviewedById: admin.id, reviewedAt: new Date(), reviewNote: dto.note },
      });
      if (changed.count === 0) throw new ConflictException('This suggestion was already reviewed or withdrawn.');
      await this.audit.record(
        {
          actorId: admin.id,
          action: 'template.suggestion_declined',
          entityType: 'template_suggestion',
          entityId: suggestionId,
          metadata: { courseId: row.courseId },
          ipAddress: context.ipAddress,
        },
        tx,
      );
    });

    await this.tellInstructor(row.suggestedById, 'suggestion.declined', row.id, row.label, row.courseId);
    return { id: row.id, status: SuggestionStatus.DECLINED };
  }

  // ----------------------------------------------------------------- helpers

  private instructorView(row: {
    id: string;
    entity: string;
    label: string;
    message: string | null;
    status: SuggestionStatus;
    baseTemplateVersion: number;
    createdAt: Date;
    reviewNote: string | null;
    reviewedAt: Date | null;
    appliedInVersion: number | null;
  }) {
    return {
      id: row.id,
      entity: row.entity,
      label: row.label,
      message: row.message,
      status: row.status,
      baseTemplateVersion: row.baseTemplateVersion,
      createdAt: row.createdAt,
      reviewedAt: row.reviewedAt,
      // The admin's note is for the instructor; it exists only once the suggestion was reviewed.
      reviewNote: row.reviewNote,
      appliedInVersion: row.appliedInVersion,
    };
  }

  /** The template's DRAFT version of an item, or null when the draft no longer has it. */
  private async currentTemplateContent(courseId: string, entity: SuggestionEntity, itemId: string): Promise<ItemContent | null> {
    const template = await this.prisma.courseContent.findFirst({ where: { courseId, kind: ContentKind.TEMPLATE }, select: { id: true } });
    if (!template) return null;
    const found = locate((await loadDraft(this.prisma, template.id)).snapshot, entity, byId(itemId));
    return found ? contentOf(entity, found.item) : null;
  }

  private async tellAdmins(suggestionId: string, instructorName: string, courseTitle: string, label: string): Promise<void> {
    try {
      await this.notifications.notifyAdmins(
        'suggestion.new',
        { instructorName, courseTitle, label, link: SUGGESTIONS_PAGE_PATH },
        { dedupeKey: `suggestion-new:${suggestionId}` },
      );
    } catch (error) {
      this.log.warn(`Could not notify the admins about suggestion ${suggestionId}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  private async tellInstructor(recipientId: string, type: 'suggestion.accepted' | 'suggestion.declined', suggestionId: string, label: string, courseId: string): Promise<void> {
    try {
      const course = await this.prisma.course.findUnique({ where: { id: courseId }, select: { title: true } });
      await this.notifications.notify(recipientId, type, { label, courseTitle: course?.title ?? '', link: '/instructor' }, { dedupeKey: `${type}:${suggestionId}` });
    } catch (error) {
      this.log.warn(`Could not notify about suggestion ${suggestionId}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
}