#!/usr/bin/env bash
# Batch 6C-1 - instructors suggest changes to the course template; admins accept or decline them.
# Run from the repo root.
set -euo pipefail
cd backend
mkdir -p prisma/migrations/20261212000000_template_suggestions src/course-content/dto

# ============================================================================
cat > prisma/migrations/20261212000000_template_suggestions/migration.sql <<'EOF'
-- Batch 6C-1: instructors suggest changes to the course TEMPLATE.
--
-- One row per suggestion. It records what was suggested (her version and the template's version at
-- that moment), who sent it, and how an admin answered. Written by hand because it uses rules
-- Prisma cannot express: CHECK rules, a partial unique index and triggers.
--
--   * One PENDING suggestion per item per course copy (a partial unique index).
--   * What was suggested can never change; a suggestion is never deleted (a trigger).
--   * A reviewed or withdrawn suggestion can no longer change - except that an ACCEPTED one is
--     stamped, once, with the template version that finally included it (the credit).
--   * The review fields always match the status, and a decline always has a note.

CREATE TYPE "SuggestionStatus" AS ENUM ('NEW', 'ACCEPTED', 'DECLINED', 'WITHDRAWN');

CREATE TABLE "template_suggestions" (
  "id"                    UUID               NOT NULL DEFAULT gen_random_uuid(),
  "course_id"             UUID               NOT NULL,
  "cohort_id"             UUID               NOT NULL,
  -- The cohort's course copy it came from (a plain id: copies are kept for history).
  "content_id"            UUID               NOT NULL,
  "suggested_by_id"       UUID               NOT NULL,
  "entity"                VARCHAR(12)        NOT NULL,
  -- The TEMPLATE item it is about (the item her copy was made from).
  "item_id"               UUID               NOT NULL,
  "label"                 VARCHAR(200)       NOT NULL,
  "message"               VARCHAR(500),
  "base_template_version" INTEGER            NOT NULL,
  "base"                  JSONB              NOT NULL,
  "proposed"              JSONB              NOT NULL,
  "status"                "SuggestionStatus" NOT NULL DEFAULT 'NEW',
  "reviewed_by_id"        UUID,
  "reviewed_at"           TIMESTAMPTZ(3),
  "review_note"           VARCHAR(500),
  "applied_in_version"    INTEGER,
  "created_at"            TIMESTAMPTZ(3)     NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at"            TIMESTAMPTZ(3)     NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "template_suggestions_pkey" PRIMARY KEY ("id")
);

ALTER TABLE "template_suggestions"
  ADD CONSTRAINT "template_suggestions_course_id_fkey"
    FOREIGN KEY ("course_id") REFERENCES "courses"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  ADD CONSTRAINT "template_suggestions_cohort_id_fkey"
    FOREIGN KEY ("cohort_id") REFERENCES "cohorts"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  ADD CONSTRAINT "template_suggestions_suggested_by_id_fkey"
    FOREIGN KEY ("suggested_by_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  ADD CONSTRAINT "template_suggestions_reviewed_by_id_fkey"
    FOREIGN KEY ("reviewed_by_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "template_suggestions"
  ADD CONSTRAINT "template_suggestions_entity_check" CHECK ("entity" IN ('WEEK', 'LESSON', 'BLOCK', 'ASSIGNMENT')),
  ADD CONSTRAINT "template_suggestions_text_check" CHECK (
    btrim("label") <> '' AND ("message" IS NULL OR btrim("message") <> '') AND ("review_note" IS NULL OR btrim("review_note") <> '')
  ),
  ADD CONSTRAINT "template_suggestions_version_check" CHECK (
    "base_template_version" >= 1 AND ("applied_in_version" IS NULL OR "applied_in_version" >= 1)
  ),
  ADD CONSTRAINT "template_suggestions_json_check" CHECK (jsonb_typeof("base") = 'object' AND jsonb_typeof("proposed") = 'object'),
  -- Reviewed (accepted or declined) = a reviewer and a time; new or withdrawn = neither.
  ADD CONSTRAINT "template_suggestions_review_check" CHECK (
    ("status" IN ('ACCEPTED', 'DECLINED') AND "reviewed_by_id" IS NOT NULL AND "reviewed_at" IS NOT NULL)
    OR ("status" IN ('NEW', 'WITHDRAWN') AND "reviewed_by_id" IS NULL AND "reviewed_at" IS NULL)
  ),
  ADD CONSTRAINT "template_suggestions_decline_note_check" CHECK ("status" <> 'DECLINED' OR "review_note" IS NOT NULL),
  ADD CONSTRAINT "template_suggestions_applied_check" CHECK ("applied_in_version" IS NULL OR "status" = 'ACCEPTED');

-- One pending suggestion per item per course copy.
CREATE UNIQUE INDEX "template_suggestions_one_pending_key" ON "template_suggestions" ("content_id", "item_id") WHERE "status" = 'NEW';
-- Accepted suggestions still waiting to be credited in a published template version.
CREATE INDEX "template_suggestions_uncredited_idx" ON "template_suggestions" ("course_id") WHERE "status" = 'ACCEPTED' AND "applied_in_version" IS NULL;
CREATE INDEX "template_suggestions_status_created_at_idx" ON "template_suggestions" ("status", "created_at" DESC);
CREATE INDEX "template_suggestions_course_id_status_idx" ON "template_suggestions" ("course_id", "status");
CREATE INDEX "template_suggestions_suggested_by_id_created_at_idx" ON "template_suggestions" ("suggested_by_id", "created_at" DESC);

-- ------------------------------------------------------------------ HAND-WRITTEN: the guard
CREATE FUNCTION template_suggestions_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'Suggestions are never deleted.';
  END IF;

  -- What was suggested never changes.
  IF NEW."course_id" IS DISTINCT FROM OLD."course_id"
     OR NEW."cohort_id" IS DISTINCT FROM OLD."cohort_id"
     OR NEW."content_id" IS DISTINCT FROM OLD."content_id"
     OR NEW."suggested_by_id" IS DISTINCT FROM OLD."suggested_by_id"
     OR NEW."entity" IS DISTINCT FROM OLD."entity"
     OR NEW."item_id" IS DISTINCT FROM OLD."item_id"
     OR NEW."label" IS DISTINCT FROM OLD."label"
     OR NEW."message" IS DISTINCT FROM OLD."message"
     OR NEW."base_template_version" IS DISTINCT FROM OLD."base_template_version"
     OR NEW."base" IS DISTINCT FROM OLD."base"
     OR NEW."proposed" IS DISTINCT FROM OLD."proposed"
     OR NEW."created_at" IS DISTINCT FROM OLD."created_at" THEN
    RAISE EXCEPTION 'What was suggested can never be changed.';
  END IF;

  -- Once reviewed or withdrawn it is final, except for the one-time credit stamp.
  IF OLD."status" <> 'NEW' THEN
    IF NEW."status" <> OLD."status"
       OR NEW."reviewed_by_id" IS DISTINCT FROM OLD."reviewed_by_id"
       OR NEW."reviewed_at" IS DISTINCT FROM OLD."reviewed_at"
       OR NEW."review_note" IS DISTINCT FROM OLD."review_note" THEN
      RAISE EXCEPTION 'A reviewed or withdrawn suggestion can no longer change.';
    END IF;
    IF OLD."applied_in_version" IS NOT NULL AND NEW."applied_in_version" IS DISTINCT FROM OLD."applied_in_version" THEN
      RAISE EXCEPTION 'The version a suggestion went into can not be changed.';
    END IF;
  END IF;

  RETURN NEW;
END
$$;

CREATE TRIGGER template_suggestions_guard_update BEFORE UPDATE ON "template_suggestions"
  FOR EACH ROW EXECUTE FUNCTION template_suggestions_guard();
CREATE TRIGGER template_suggestions_guard_delete BEFORE DELETE ON "template_suggestions"
  FOR EACH ROW EXECUTE FUNCTION template_suggestions_guard();
EOF

# ============================================================================
cat > src/course-content/template-content.ts <<'EOF'
/**
 * template-content.ts
 * ---------------------------------------------------------------------------
 * Helpers for working with ONE item of a course (a week, a lesson, a block or an assignment) by
 * kind: what its "content" is, whether two versions are the same, where it sits, how to describe
 * it, and how to apply content to it. Pure functions (no database).
 *
 * "Content" is exactly what the template merge compares (template-merge.ts) - everything except an
 * item's id, origin, position and the things inside it - so a suggestion and a template update
 * always agree on what counts as a change.
 */
import type { Snapshot, SnapshotAssignment, SnapshotBlock, SnapshotLesson, SnapshotWeek } from './snapshot';
import { assignmentContent, BLOCK_LABEL, blockContent, canon, lessonContent, shortText, weekContent } from './template-merge';

export const SUGGESTION_ENTITIES = ['WEEK', 'LESSON', 'BLOCK', 'ASSIGNMENT'] as const;
export type SuggestionEntity = (typeof SUGGESTION_ENTITIES)[number];

export type SnapshotItem = SnapshotWeek | SnapshotLesson | SnapshotBlock | SnapshotAssignment;
export type ItemContent = Record<string, unknown>;

const clone = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T;

/** What an item's content is (see above). */
export function contentOf(entity: SuggestionEntity, item: SnapshotItem): ItemContent {
  switch (entity) {
    case 'WEEK':
      return weekContent(item as SnapshotWeek);
    case 'LESSON':
      return lessonContent(item as SnapshotLesson);
    case 'BLOCK':
      return blockContent(item as SnapshotBlock);
    case 'ASSIGNMENT':
      return assignmentContent(item as SnapshotAssignment);
  }
}

/** Two contents are the same when they hold the same values, whatever the order of their keys. */
export const sameContent = (a: unknown, b: unknown): boolean => canon(a) === canon(b);

/** Puts content onto an item (the item's id, origin, position and children are left alone). */
export function applyContent(entity: SuggestionEntity, item: SnapshotItem, content: ItemContent): void {
  const value = clone(content);
  switch (entity) {
    case 'WEEK': {
      const week = item as SnapshotWeek;
      week.title = value.title as string;
      week.summary = value.summary as string | null;
      return;
    }
    case 'LESSON': {
      const lesson = item as SnapshotLesson;
      lesson.title = value.title as string;
      lesson.summary = value.summary as string | null;
      lesson.estimatedMinutes = value.estimatedMinutes as number | null;
      return;
    }
    case 'BLOCK': {
      const block = item as SnapshotBlock;
      block.type = value.type as SnapshotBlock['type'];
      block.instructorOnly = value.instructorOnly as boolean;
      block.data = value.data as SnapshotBlock['data'];
      return;
    }
    case 'ASSIGNMENT': {
      const assignment = item as SnapshotAssignment;
      assignment.title = value.title as string;
      assignment.brief = value.brief as string;
      assignment.includes = value.includes as string[];
      assignment.successEvidence = value.successEvidence as string | null;
      assignment.expectedMinutes = value.expectedMinutes as number | null;
      assignment.allowedFileTypes = value.allowedFileTypes as string[];
      assignment.rubric = value.rubric as SnapshotAssignment['rubric'];
      assignment.rubricVisible = value.rubricVisible as boolean;
    }
  }
}

/** Where an item was found. */
export interface Located {
  item: SnapshotItem;
  weekPosition: number;
  weekTitle: string;
  /** For a block: the lesson it is in. */
  lessonTitle: string | null;
}

/** Finds an item of this kind for which `match` is true (by its id, or by the template item it came from). */
export function locate(snapshot: Snapshot, entity: SuggestionEntity, match: (item: { id: string; originId: string | null }) => boolean): Located | null {
  for (let weekIndex = 0; weekIndex < snapshot.weeks.length; weekIndex++) {
    const week = snapshot.weeks[weekIndex];
    const at = (item: SnapshotItem, lessonTitle: string | null): Located => ({ item, weekPosition: weekIndex + 1, weekTitle: week.title, lessonTitle });

    if (entity === 'WEEK' && match(week)) return at(week, null);
    if (entity === 'ASSIGNMENT' && week.assignment && match(week.assignment)) return at(week.assignment, null);
    for (const lesson of week.lessons) {
      if (entity === 'LESSON' && match(lesson)) return at(lesson, null);
      if (entity === 'BLOCK') {
        const block = lesson.blocks.find((candidate) => match(candidate));
        if (block) return at(block, lesson.title);
      }
    }
  }
  return null;
}

export const byId = (id: string) => (item: { id: string }) => item.id === id;
export const byOrigin = (originId: string) => (item: { originId: string | null }) => item.originId === originId;

const MAX_LABEL = 200;

/** A short human label such as `Lesson "Colour" (Week 2)`. */
export function labelOf(entity: SuggestionEntity, found: Located): string {
  const week = `Week ${found.weekPosition}`;
  let label: string;
  switch (entity) {
    case 'WEEK':
      label = `${week} \u00b7 ${(found.item as SnapshotWeek).title}`;
      break;
    case 'LESSON':
      label = `Lesson \u201c${(found.item as SnapshotLesson).title}\u201d (${week})`;
      break;
    case 'BLOCK': {
      const block = found.item as SnapshotBlock;
      label = `${BLOCK_LABEL[block.type] ?? block.type} block in \u201c${found.lessonTitle ?? 'a lesson'}\u201d (${week})`;
      break;
    }
    case 'ASSIGNMENT':
      label = `Assignment \u201c${(found.item as SnapshotAssignment).title}\u201d (${week})`;
      break;
  }
  return label.length > MAX_LABEL ? `${label.slice(0, MAX_LABEL - 1)}\u2026` : label;
}

/** A short description of a content, for lists. */
export function describeContent(entity: SuggestionEntity, content: ItemContent | null): string | null {
  if (content === null) return null;
  if (entity === 'BLOCK') return `${BLOCK_LABEL[content.type as string] ?? String(content.type)}: ${shortText(content.data)}`;
  return typeof content.title === 'string' ? content.title : null;
}
EOF

# ============================================================================
cat > src/course-content/suggestion-credits.ts <<'EOF'
/**
 * suggestion-credits.ts
 * ---------------------------------------------------------------------------
 * The credit line added to a template version's summary when it includes accepted suggestions,
 * for example "Includes suggestions from Ina Obi and Ivy Eze." Pure functions.
 *
 * A published version can never be edited, so the credit has to be written when the version is
 * created. The summary is limited to 500 characters: the credit is always kept in full and the
 * publisher's own summary is shortened if there is not enough room.
 */
const MAX_SUMMARY = 500;
const MAX_NAMES_SHOWN = 3;

/** The credit sentence for these people (null when there are none). Each person is named once. */
export function creditLine(names: readonly string[]): string | null {
  const unique = [...new Set(names.map((name) => name.trim()).filter((name) => name !== ''))].sort((a, b) => a.localeCompare(b));
  if (unique.length === 0) return null;
  if (unique.length === 1) return `Includes a suggestion from ${unique[0]}.`;

  const shown = unique.slice(0, MAX_NAMES_SHOWN);
  const more = unique.length - shown.length;
  const list =
    more > 0
      ? `${shown.join(', ')} and ${more} more`
      : `${shown.slice(0, -1).join(', ')} and ${shown[shown.length - 1]}`;
  return `Includes suggestions from ${list}.`;
}

/** The summary with the credit added, never longer than 500 characters. */
export function withCredits(summary: string, names: readonly string[], max: number = MAX_SUMMARY): string {
  const line = creditLine(names);
  if (!line) return summary;
  if (line.length >= max) return `${line.slice(0, max - 1)}\u2026`;

  const room = max - line.length - 1; // one space between the summary and the credit
  const shortened = summary.length <= room ? summary : `${summary.slice(0, Math.max(0, room - 1)).trimEnd()}\u2026`;
  return shortened === '' ? line : `${shortened} ${line}`;
}
EOF

# ============================================================================
cat > src/course-content/suggestion-credits.service.ts <<'EOF'
/**
 * suggestion-credits.service.ts
 * ---------------------------------------------------------------------------
 * The database side of crediting suggestions. When the course TEMPLATE is published, the
 * publisher (course-versions.service.ts) asks this service which accepted suggestions have not yet
 * been credited, writes their authors' names into the new version's summary, and then stamps each
 * of those suggestions with the version number that included it - all in the publish transaction.
 */
import { Injectable } from '@nestjs/common';
import { SuggestionStatus } from '@prisma/client';

import type { DbClient } from '../common/types/db-client';

@Injectable()
export class SuggestionCreditsService {
  /** The accepted suggestions of this course that no published version has credited yet. */
  async pending(db: DbClient, courseId: string): Promise<{ ids: string[]; names: string[] }> {
    const rows = await db.templateSuggestion.findMany({
      where: { courseId, status: SuggestionStatus.ACCEPTED, appliedInVersion: null },
      orderBy: [{ reviewedAt: 'asc' }, { id: 'asc' }],
      select: { id: true, suggestedBy: { select: { fullName: true } } },
    });
    return { ids: rows.map((row) => row.id), names: rows.map((row) => row.suggestedBy.fullName) };
  }

  /** Stamps those suggestions with the template version that included them. */
  async markApplied(db: DbClient, ids: readonly string[], version: number): Promise<void> {
    if (ids.length === 0) return;
    await db.templateSuggestion.updateMany({
      where: { id: { in: [...ids] }, status: SuggestionStatus.ACCEPTED, appliedInVersion: null },
      data: { appliedInVersion: version },
    });
  }
}
EOF

# ============================================================================
cat > src/course-content/dto/template-suggestion.dto.ts <<'EOF'
/**
 * template-suggestion.dto.ts - sending, reviewing and listing suggestions for the course template.
 */
import { Transform } from 'class-transformer';
import { IsBoolean, IsIn, IsOptional, IsString, IsUUID, Length, MaxLength } from 'class-validator';

import { PaginationQueryDto } from '../../common/pagination/pagination';
import { SUGGESTION_ENTITIES, SuggestionEntity } from '../template-content';

const textOrUndefined = ({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() || undefined : value);
const trimmed = ({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() : value);

/** An instructor suggests that ONE item of her copy becomes the template's version. */
export class CreateSuggestionDto {
  @IsIn(SUGGESTION_ENTITIES as unknown as string[])
  entity!: SuggestionEntity;

  /** The id of the item IN HER COPY. */
  @IsUUID()
  itemId!: string;

  /** Why she suggests it (optional). */
  @IsOptional()
  @Transform(textOrUndefined)
  @IsString()
  @MaxLength(500)
  message?: string;
}

/** An admin accepts. `overwrite` is required when the template changed since the suggestion was made. */
export class AcceptSuggestionDto {
  @IsOptional()
  @IsBoolean()
  overwrite?: boolean;

  @IsOptional()
  @Transform(textOrUndefined)
  @IsString()
  @MaxLength(500)
  note?: string;
}

/** An admin declines. The note is required and is shown to the instructor. */
export class DeclineSuggestionDto {
  @Transform(trimmed)
  @IsString()
  @Length(1, 500, { message: 'Please tell the instructor why the suggestion was not accepted (up to 500 characters).' })
  note!: string;
}

export const SUGGESTION_STATUS_FILTERS = ['NEW', 'ACCEPTED', 'DECLINED', 'WITHDRAWN', 'ALL'] as const;
export type SuggestionStatusFilter = (typeof SUGGESTION_STATUS_FILTERS)[number];

/** ?status=NEW|ACCEPTED|DECLINED|WITHDRAWN|ALL (default NEW)  &courseId=<uuid>  &page=1&pageSize=20 */
export class ListSuggestionsQuery extends PaginationQueryDto {
  @IsOptional()
  @IsIn(SUGGESTION_STATUS_FILTERS as unknown as string[])
  status?: SuggestionStatusFilter;

  @IsOptional()
  @IsUUID()
  courseId?: string;
}
EOF

# ============================================================================
cat > src/course-content/template-suggestions.service.ts <<'EOF'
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

  async create(user: AuthenticatedUser, contentId: string, dto: CreateSuggestionDto, context: RequestContext) {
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
    await this.tellAdmins(row.id, user.fullName, content.course.title, row.label);

    return this.instructorView(row);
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
EOF

# ============================================================================
cat > src/course-content/template-suggestions.controller.ts <<'EOF'
/**
 * template-suggestions.controller.ts  (instructors)
 * ---------------------------------------------------------------------------
 * An instructor suggests changes to the course template from her cohort's copy.
 *
 *   POST /api/v1/course-content/:contentId/suggestions                           suggest one item of her copy
 *   GET  /api/v1/course-content/:contentId/suggestions                           the suggestions made from this copy, with their status
 *   POST /api/v1/course-content/:contentId/suggestions/:suggestionId/withdraw    withdraw a pending suggestion
 */
import { Body, Controller, Get, HttpCode, Param, ParseUUIDPipe, Post, Req } from '@nestjs/common';
import { Role } from '@prisma/client';
import type { Request } from 'express';

import { AuthenticatedUser, getRequestContext } from '../auth/auth.types';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { Roles } from '../auth/decorators/roles.decorator';
import { CreateSuggestionDto } from './dto/template-suggestion.dto';
import { TemplateSuggestionsService } from './template-suggestions.service';

@Roles(Role.INSTRUCTOR)
@Controller('course-content')
export class TemplateSuggestionsController {
  constructor(private readonly suggestions: TemplateSuggestionsService) {}

  @Post(':contentId/suggestions')
  create(
    @CurrentUser() user: AuthenticatedUser,
    @Param('contentId', new ParseUUIDPipe()) contentId: string,
    @Body() dto: CreateSuggestionDto,
    @Req() req: Request,
  ) {
    return this.suggestions.create(user, contentId, dto, getRequestContext(req));
  }

  @Get(':contentId/suggestions')
  list(@CurrentUser() user: AuthenticatedUser, @Param('contentId', new ParseUUIDPipe()) contentId: string) {
    return this.suggestions.listMine(user, contentId);
  }

  @Post(':contentId/suggestions/:suggestionId/withdraw')
  @HttpCode(200)
  withdraw(
    @CurrentUser() user: AuthenticatedUser,
    @Param('contentId', new ParseUUIDPipe()) contentId: string,
    @Param('suggestionId', new ParseUUIDPipe()) suggestionId: string,
    @Req() req: Request,
  ) {
    return this.suggestions.withdraw(user, contentId, suggestionId, getRequestContext(req));
  }
}
EOF

cat > src/course-content/template-suggestions-admin.controller.ts <<'EOF'
/**
 * template-suggestions-admin.controller.ts  (admins only)
 * ---------------------------------------------------------------------------
 *   GET  /api/v1/admin/template-suggestions                the review queue (?status=NEW|ACCEPTED|DECLINED|WITHDRAWN|ALL, ?courseId, paging)
 *   GET  /api/v1/admin/template-suggestions/:id            one suggestion: the template then, hers, and the template now
 *   POST /api/v1/admin/template-suggestions/:id/accept     apply it to the template's DRAFT (never published by this)
 *   POST /api/v1/admin/template-suggestions/:id/decline    decline, with a note for the instructor
 */
import { Body, Controller, Get, HttpCode, Param, ParseUUIDPipe, Post, Query, Req } from '@nestjs/common';
import { Role } from '@prisma/client';
import type { Request } from 'express';

import { AuthenticatedUser, getRequestContext } from '../auth/auth.types';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { Roles } from '../auth/decorators/roles.decorator';
import { AcceptSuggestionDto, DeclineSuggestionDto, ListSuggestionsQuery } from './dto/template-suggestion.dto';
import { TemplateSuggestionsService } from './template-suggestions.service';

@Roles(Role.ADMIN)
@Controller('admin/template-suggestions')
export class TemplateSuggestionsAdminController {
  constructor(private readonly suggestions: TemplateSuggestionsService) {}

  @Get()
  list(@CurrentUser() admin: AuthenticatedUser, @Query() query: ListSuggestionsQuery) {
    return this.suggestions.listAdmin(admin, query);
  }

  @Get(':id')
  detail(@CurrentUser() admin: AuthenticatedUser, @Param('id', new ParseUUIDPipe()) id: string) {
    return this.suggestions.detail(admin, id);
  }

  @Post(':id/accept')
  @HttpCode(200)
  accept(
    @CurrentUser() admin: AuthenticatedUser,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body() dto: AcceptSuggestionDto,
    @Req() req: Request,
  ) {
    return this.suggestions.accept(admin, id, dto, getRequestContext(req));
  }

  @Post(':id/decline')
  @HttpCode(200)
  decline(
    @CurrentUser() admin: AuthenticatedUser,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body() dto: DeclineSuggestionDto,
    @Req() req: Request,
  ) {
    return this.suggestions.decline(admin, id, dto, getRequestContext(req));
  }
}
EOF

echo "New 6C-1 files created. Now replace the five files shown below the script."