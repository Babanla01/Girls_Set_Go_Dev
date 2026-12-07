#!/usr/bin/env bash
# Batch 6A - pull template updates into a cohort's course copy. Run from the repo root.
# (No database change in this batch.)
set -euo pipefail
cd backend
mkdir -p src/course-content/dto

# ============================================================================
cat > src/course-content/template-merge.ts <<'EOF'
/**
 * template-merge.ts
 * ---------------------------------------------------------------------------
 * PULLING A TEMPLATE UPDATE INTO A COHORT'S COPY, as one pure function (no database).
 *
 * Three versions are compared:
 *   BASE    the template exactly as it was when this cohort's copy was made (or last updated)
 *   THEIRS  the template's latest published version
 *   MINE    the cohort's copy as it is now (her DRAFT)
 *
 * Items are matched through their ORIGIN: every item in a copy remembers the template item it
 * was made from. Weeks, lessons, blocks and assignments are merged; LIVE CLASSES are never
 * touched (a class date belongs to the cohort). For each template item:
 *
 *   new in the template                    -> ADD it to her copy (clean)
 *   changed in the template, she did NOT   -> UPDATE hers (clean)
 *   changed in the template, she DID too   -> CONFLICT: she chooses Keep mine / Take the template's
 *   she deleted it, the template changed it-> CONFLICT: Keep it deleted / Bring it back updated
 *   removed in the template, she did NOT   -> REMOVE hers (clean)
 *   removed in the template, she changed it-> CONFLICT: she chooses
 *
 * Things she added herself (no origin) are never touched. A week or lesson that the template
 * adds or removes is handled as ONE change together with everything inside it. Reordering done in
 * the template is NOT applied to her copy; a new item is placed right after the item that came
 * before it in the template.
 *
 * A CLEAN change is always applied. A CONFLICT is applied only when its decision is "TEMPLATE".
 * With no decisions at all (the preview), nothing in conflict is applied.
 */
import { randomUUID } from 'node:crypto';

import type { Snapshot, SnapshotAssignment, SnapshotBlock, SnapshotLesson, SnapshotWeek } from './snapshot';

export type MergeEntity = 'WEEK' | 'LESSON' | 'BLOCK' | 'ASSIGNMENT';
export type MergeKind = 'ADD' | 'UPDATE' | 'REMOVE';
export type MergeStatus = 'CLEAN' | 'CONFLICT';
export type Choice = 'MINE' | 'TEMPLATE';

/** One thing the template update would do to her copy. */
export interface MergeChange {
  /** What her decision refers to: "<ENTITY>:<template item id>". */
  key: string;
  entity: MergeEntity;
  kind: MergeKind;
  status: MergeStatus;
  /** For example "Week 2 - Wireframes" or "Text block". */
  label: string;
  /** Where it sits, for example 'Lesson "Colour"'. Null for a week. */
  where: string | null;
  /** A short description of her version (null when she has none). */
  mine: string | null;
  /** A short description of the template's version (null when the template removed it). */
  template: string | null;
  /** A plain-English hint for a conflict. */
  note: string | null;
}

export interface MergeInput {
  base: Snapshot;
  theirs: Snapshot;
  mine: Snapshot;
}

export interface MergeOutcome {
  changes: MergeChange[];
  /** Her copy with every clean change - and every conflict she chose the template's side for - applied. */
  merged: Snapshot;
}

// ----------------------------------------------------------------- helpers

interface Identified {
  id: string;
  originId: string | null;
}

interface Ctx {
  decisions: ReadonlyMap<string, Choice> | null;
  newId: () => string;
  changes: MergeChange[];
}

const clone = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T;

function sortKeys(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortKeys);
  if (value !== null && typeof value === 'object') {
    const source = value as Record<string, unknown>;
    return Object.fromEntries(Object.keys(source).sort().map((key) => [key, sortKeys(source[key])]));
  }
  return value;
}

/** Two values are "the same" when they hold the same content, whatever the order of their keys. */
const canon = (value: unknown): string => JSON.stringify(sortKeys(value));

const BLOCK_LABEL: Record<string, string> = {
  TEXT: 'Text',
  VIDEO: 'Video',
  ACTIVITY: 'Activity',
  STEPS: 'Steps',
  CALLOUT: 'Callout',
  RESOURCE: 'Resource',
};

/** The first piece of readable text inside a block's data, shortened. */
function shortText(value: unknown): string {
  const find = (node: unknown): string | null => {
    if (typeof node === 'string') return node.trim() === '' ? null : node;
    if (Array.isArray(node)) {
      for (const item of node) {
        const found = find(item);
        if (found) return found;
      }
    } else if (node !== null && typeof node === 'object') {
      for (const item of Object.values(node as Record<string, unknown>)) {
        const found = find(item);
        if (found) return found;
      }
    }
    return null;
  };
  const text = (find(value) ?? '').replace(/\s+/g, ' ').trim();
  return text.length > 100 ? `${text.slice(0, 99)}\u2026` : text;
}

// The content of each kind of item - everything EXCEPT its id, origin, position and children.
const weekContent = (week: SnapshotWeek) => ({ title: week.title, summary: week.summary });
const lessonContent = (lesson: SnapshotLesson) => ({ title: lesson.title, summary: lesson.summary, estimatedMinutes: lesson.estimatedMinutes });
const blockContent = (block: SnapshotBlock) => ({ type: block.type, instructorOnly: block.instructorOnly, data: block.data });
const assignmentContent = (assignment: SnapshotAssignment) => ({
  title: assignment.title,
  brief: assignment.brief,
  includes: assignment.includes,
  successEvidence: assignment.successEvidence,
  expectedMinutes: assignment.expectedMinutes,
  allowedFileTypes: assignment.allowedFileTypes,
  rubric: assignment.rubric,
  rubricVisible: assignment.rubricVisible,
});

// New copies of template items: new ids, origin = the template item. A new week never carries the template's class date.
const newBlock = (tpl: SnapshotBlock, newId: () => string): SnapshotBlock => ({ ...clone(tpl), id: newId(), originId: tpl.id });
const newAssignment = (tpl: SnapshotAssignment, newId: () => string): SnapshotAssignment => ({ ...clone(tpl), id: newId(), originId: tpl.id });
const newLesson = (tpl: SnapshotLesson, newId: () => string): SnapshotLesson => ({
  ...clone(tpl),
  id: newId(),
  originId: tpl.id,
  blocks: tpl.blocks.map((block) => newBlock(block, newId)),
});
const newWeek = (tpl: SnapshotWeek, newId: () => string): SnapshotWeek => ({
  ...clone(tpl),
  id: newId(),
  originId: tpl.id,
  lessons: tpl.lessons.map((lesson) => newLesson(lesson, newId)),
  assignment: tpl.assignment ? newAssignment(tpl.assignment, newId) : null,
  classSession: null,
});

// ------------------------------------------------- "has she touched this?" (deep)

const sameBlock = (mine: SnapshotBlock, base: SnapshotBlock) => canon(blockContent(mine)) === canon(blockContent(base));

function sameLessonTree(mine: SnapshotLesson, base: SnapshotLesson): boolean {
  if (canon(lessonContent(mine)) !== canon(lessonContent(base))) return false;
  if (mine.blocks.length !== base.blocks.length) return false;
  return mine.blocks.every((block) => {
    const original = base.blocks.find((candidate) => candidate.id === block.originId);
    return original !== undefined && sameBlock(block, original);
  });
}

function sameWeekTree(mine: SnapshotWeek, base: SnapshotWeek): boolean {
  if (canon(weekContent(mine)) !== canon(weekContent(base))) return false;
  if (mine.lessons.length !== base.lessons.length) return false;
  const lessonsMatch = mine.lessons.every((lesson) => {
    const original = base.lessons.find((candidate) => candidate.id === lesson.originId);
    return original !== undefined && sameLessonTree(lesson, original);
  });
  if (!lessonsMatch) return false;

  const mineAssignment = mine.assignment ?? null;
  const baseAssignment = base.assignment ?? null;
  if (mineAssignment === null && baseAssignment === null) return true;
  return (
    mineAssignment !== null &&
    baseAssignment !== null &&
    mineAssignment.originId === baseAssignment.id &&
    canon(assignmentContent(mineAssignment)) === canon(assignmentContent(baseAssignment))
  );
}

// ---------------------------------------------------------------- the engine

interface Spec<T extends Identified> {
  entity: MergeEntity;
  where: string | null;
  /** A slot that holds at most one item (a week's assignment). */
  single?: boolean;
  same(a: T, b: T): boolean;
  /** Is her item identical to the base item, INCLUDING everything inside it? */
  sameTree(mine: T, base: T): boolean;
  copyContent(target: T, source: T): void;
  makeNew(template: T, newId: () => string): T;
  describe(item: T): string;
  label(item: T, position: number): string;
}

/** Puts a new item right after the item that came before it in the template (or first when there is none). */
function insertAfterPrevious<T extends Identified>(work: T[], theirs: readonly T[], template: T, item: T): void {
  const index = theirs.findIndex((candidate) => candidate.id === template.id);
  for (let before = index - 1; before >= 0; before--) {
    const at = work.findIndex((candidate) => candidate.originId === theirs[before].id);
    if (at >= 0) {
      work.splice(at + 1, 0, item);
      return;
    }
  }
  work.unshift(item);
}

/** Notes the change, and applies it when it is clean or when she chose the template's side. */
function decide(ctx: Ctx, change: MergeChange, apply: () => void): void {
  ctx.changes.push(change);
  if (change.status === 'CLEAN' || ctx.decisions?.get(change.key) === 'TEMPLATE') apply();
}

/**
 * Merges ONE list (the weeks, the lessons of a week, the blocks of a lesson, or an assignment slot).
 * `work` is HER list and is changed in place. Returns the template ids that were added as a whole
 * (so the caller does not look inside them again).
 */
function reconcile<T extends Identified>(spec: Spec<T>, baseList: readonly T[], theirsList: readonly T[], work: T[], ctx: Ctx): Set<string> {
  const added = new Set<string>();
  const baseById = new Map(baseList.map((item) => [item.id, item]));
  const theirsById = new Map(theirsList.map((item) => [item.id, item]));
  const mineFor = (templateId: string): T | undefined => work.find((item) => item.originId === templateId);
  const key = (templateId: string) => `${spec.entity}:${templateId}`;

  const change = (kind: MergeKind, status: MergeStatus, templateId: string, title: T, position: number, mine: T | null, template: T | null, note: string | null): MergeChange => ({
    key: key(templateId),
    entity: spec.entity,
    kind,
    status,
    label: spec.label(title, position),
    where: spec.where,
    mine: mine ? spec.describe(mine) : null,
    template: template ? spec.describe(template) : null,
    note,
  });

  // 1) Removed in the template (first, so a freed assignment slot can be filled by step 2).
  baseList.forEach((base, index) => {
    if (theirsById.has(base.id)) return;
    const mine = mineFor(base.id);
    if (!mine) return; // already gone from her copy
    const clean = spec.sameTree(mine, base);
    decide(
      ctx,
      change('REMOVE', clean ? 'CLEAN' : 'CONFLICT', base.id, base, index + 1, mine, null, clean ? null : 'You changed this in your copy, or added to it.'),
      () => {
        const at = work.indexOf(mine);
        if (at >= 0) work.splice(at, 1);
      },
    );
  });

  // 2) New or changed in the template, in the template's order.
  theirsList.forEach((template, index) => {
    const base = baseById.get(template.id);
    const mine = mineFor(template.id);
    const position = index + 1;

    if (base === undefined) {
      // New in the template.
      if (mine) return; // she already has it
      if (spec.single && work.length > 0) {
        // Her own item already fills the slot.
        decide(ctx, change('ADD', 'CONFLICT', template.id, template, position, work[0], template, 'Your copy already has its own item here.'), () => {
          work.splice(0, work.length, spec.makeNew(template, ctx.newId));
          added.add(template.id);
        });
      } else {
        decide(ctx, change('ADD', 'CLEAN', template.id, template, position, null, template, null), () => {
          insertAfterPrevious(work, theirsList, template, spec.makeNew(template, ctx.newId));
          added.add(template.id);
        });
      }
      return;
    }

    if (spec.same(base, template)) return; // unchanged in the template

    // The template changed it.
    if (!mine) {
      decide(ctx, change('UPDATE', 'CONFLICT', template.id, template, position, null, template, 'You deleted this in your copy.'), () => {
        insertAfterPrevious(work, theirsList, template, spec.makeNew(template, ctx.newId));
        added.add(template.id);
      });
    } else if (spec.same(mine, template)) {
      // Hers already matches the template: nothing to do.
    } else if (spec.same(mine, base)) {
      decide(ctx, change('UPDATE', 'CLEAN', template.id, template, position, mine, template, null), () => spec.copyContent(mine, template));
    } else {
      decide(ctx, change('UPDATE', 'CONFLICT', template.id, template, position, mine, template, 'You and the template both changed this.'), () =>
        spec.copyContent(mine, template),
      );
    }
  });

  return added;
}

// ------------------------------------------------------ the four kinds of item

const weekSpec: Spec<SnapshotWeek> = {
  entity: 'WEEK',
  where: null,
  same: (a, b) => canon(weekContent(a)) === canon(weekContent(b)),
  sameTree: sameWeekTree,
  copyContent: (target, source) => {
    target.title = source.title;
    target.summary = source.summary;
  },
  makeNew: newWeek,
  describe: (item) => item.title,
  label: (item, position) => `Week ${position} \u00b7 ${item.title}`,
};

const lessonSpec = (where: string): Spec<SnapshotLesson> => ({
  entity: 'LESSON',
  where,
  same: (a, b) => canon(lessonContent(a)) === canon(lessonContent(b)),
  sameTree: sameLessonTree,
  copyContent: (target, source) => {
    target.title = source.title;
    target.summary = source.summary;
    target.estimatedMinutes = source.estimatedMinutes;
  },
  makeNew: newLesson,
  describe: (item) => item.title,
  label: (item) => `Lesson \u201c${item.title}\u201d`,
});

const blockSpec = (where: string): Spec<SnapshotBlock> => ({
  entity: 'BLOCK',
  where,
  same: (a, b) => canon(blockContent(a)) === canon(blockContent(b)),
  sameTree: sameBlock,
  copyContent: (target, source) => {
    target.type = source.type;
    target.instructorOnly = source.instructorOnly;
    target.data = clone(source.data);
  },
  makeNew: newBlock,
  describe: (item) => `${BLOCK_LABEL[item.type] ?? item.type}: ${shortText(item.data)}`,
  label: (item) => `${BLOCK_LABEL[item.type] ?? item.type} block`,
});

const assignmentSpec = (where: string): Spec<SnapshotAssignment> => ({
  entity: 'ASSIGNMENT',
  where,
  single: true,
  same: (a, b) => canon(assignmentContent(a)) === canon(assignmentContent(b)),
  sameTree: (mine, base) => canon(assignmentContent(mine)) === canon(assignmentContent(base)),
  copyContent: (target, source) => {
    const content = clone(assignmentContent(source));
    target.title = content.title;
    target.brief = content.brief;
    target.includes = content.includes;
    target.successEvidence = content.successEvidence;
    target.expectedMinutes = content.expectedMinutes;
    target.allowedFileTypes = content.allowedFileTypes;
    target.rubric = content.rubric;
    target.rubricVisible = content.rubricVisible;
  },
  makeNew: newAssignment,
  describe: (item) => item.title,
  label: (item) => `Assignment \u201c${item.title}\u201d`,
});

// ---------------------------------------------------------------- the whole tree

function mergeWeeks(ctx: Ctx, base: readonly SnapshotWeek[], theirs: readonly SnapshotWeek[], work: SnapshotWeek[]): void {
  const addedWeeks = reconcile(weekSpec, base, theirs, work, ctx);

  for (const templateWeek of theirs) {
    if (addedWeeks.has(templateWeek.id)) continue; // brought in whole - nothing to look inside
    const mineWeek = work.find((week) => week.originId === templateWeek.id);
    if (!mineWeek) continue; // she deleted the week: what is inside it is not offered separately
    const baseWeek = base.find((week) => week.id === templateWeek.id);
    const weekWhere = weekSpec.label(mineWeek, work.indexOf(mineWeek) + 1);

    // Lessons, and the blocks inside them.
    const addedLessons = reconcile(lessonSpec(weekWhere), baseWeek?.lessons ?? [], templateWeek.lessons, mineWeek.lessons, ctx);
    for (const templateLesson of templateWeek.lessons) {
      if (addedLessons.has(templateLesson.id)) continue;
      const mineLesson = mineWeek.lessons.find((lesson) => lesson.originId === templateLesson.id);
      if (!mineLesson) continue;
      const baseLesson = baseWeek?.lessons.find((lesson) => lesson.id === templateLesson.id);
      reconcile(blockSpec(`Lesson \u201c${mineLesson.title}\u201d`), baseLesson?.blocks ?? [], templateLesson.blocks, mineLesson.blocks, ctx);
    }

    // The week's assignment (a slot that holds one).
    const slot = mineWeek.assignment ? [mineWeek.assignment] : [];
    reconcile(
      assignmentSpec(weekWhere),
      baseWeek?.assignment ? [baseWeek.assignment] : [],
      templateWeek.assignment ? [templateWeek.assignment] : [],
      slot,
      ctx,
    );
    mineWeek.assignment = slot[0] ?? null;
  }
}

/**
 * Works out what a template update would do to her copy and returns the merged copy.
 * `decisions` (key -> "MINE" | "TEMPLATE") settles the conflicts; pass null to only preview.
 */
export function mergeTemplate(
  input: MergeInput,
  decisions: ReadonlyMap<string, Choice> | null = null,
  newId: () => string = randomUUID,
): MergeOutcome {
  const mine = clone(input.mine);
  const ctx: Ctx = { decisions, newId, changes: [] };
  mergeWeeks(ctx, input.base.weeks, input.theirs.weeks, mine.weeks);
  return { changes: ctx.changes, merged: mine };
}
EOF

# ============================================================================
cat > src/course-content/dto/template-update.dto.ts <<'EOF'
/**
 * template-update.dto.ts - applying a template update to a cohort's copy.
 *
 *   {
 *     "templateVersion": 4,        // the template version she looked at in the preview
 *     "draftRevision": 17,         // the draft revision she looked at in the preview
 *     "decisions": [ { "key": "BLOCK:<template item id>", "choice": "MINE" | "TEMPLATE" }, ... ]
 *   }
 *
 * Every change that is a CONFLICT needs a decision. Clean changes need none: they are always applied.
 * If the template or her draft changed since the preview, the request is refused so nothing is
 * applied that she did not see.
 */
import { Type } from 'class-transformer';
import { ArrayMaxSize, IsArray, IsIn, IsInt, IsString, Matches, Min, ValidateNested } from 'class-validator';

export class TemplateDecisionDto {
  /** For example "BLOCK:4f1c...". */
  @IsString()
  @Matches(/^(WEEK|LESSON|BLOCK|ASSIGNMENT):[0-9a-f-]{36}$/i, { message: 'Each decision needs the key of a change from the preview.' })
  key!: string;

  @IsIn(['MINE', 'TEMPLATE'])
  choice!: 'MINE' | 'TEMPLATE';
}

export class ApplyTemplateUpdateDto {
  @IsInt()
  @Min(1)
  templateVersion!: number;

  @IsInt()
  @Min(0)
  draftRevision!: number;

  @IsArray()
  @ArrayMaxSize(1000)
  @ValidateNested({ each: true })
  @Type(() => TemplateDecisionDto)
  decisions!: TemplateDecisionDto[];
}
EOF

# ============================================================================
cat > src/course-content/template-update.service.ts <<'EOF'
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
 *
 * Who: the cohort's instructors and admins (the same rule as editing that copy). The template
 * itself has nothing to pull from.
 */
import { BadRequestException, ConflictException, Injectable, InternalServerErrorException, NotFoundException } from '@nestjs/common';
import { ContentKind } from '@prisma/client';

import type { AuthenticatedUser } from '../auth/auth.types';
import { AuditService } from '../common/audit/audit.service';
import type { DbClient } from '../common/types/db-client';
import { PrismaService } from '../prisma/prisma.service';
import { ContentEditor } from './content-editor.service';
import type { ApplyTemplateUpdateDto } from './dto/template-update.dto';
import { EMPTY_SNAPSHOT, loadDraft, parseSnapshot, Snapshot } from './snapshot';
import { Choice, mergeTemplate } from './template-merge';
import { clearDraft, writeSnapshot } from './write-snapshot';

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
  constructor(
    private readonly prisma: PrismaService,
    private readonly editor: ContentEditor,
    private readonly audit: AuditService,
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

  async apply(user: AuthenticatedUser, contentId: string, dto: ApplyTemplateUpdateDto) {
    return this.editor.edit(user, contentId, async (tx) => {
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
  }

  // ----------------------------------------------------------------- helpers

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
EOF

# ============================================================================
cat > src/course-content/template-update.controller.ts <<'EOF'
/**
 * template-update.controller.ts
 * ---------------------------------------------------------------------------
 * Pulling an update from the course template into a cohort's copy. Instructors of the cohort and
 * admins (the exact permission is checked on every request, as for editing the copy).
 *
 *   GET  /api/v1/course-content/:contentId/template-update         preview: what would change (clean / needs a decision)
 *   POST /api/v1/course-content/:contentId/template-update/apply   apply it to the DRAFT (never live by itself)
 */
import { Body, Controller, Get, HttpCode, Param, ParseUUIDPipe, Post } from '@nestjs/common';
import { Role } from '@prisma/client';

import type { AuthenticatedUser } from '../auth/auth.types';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { Roles } from '../auth/decorators/roles.decorator';
import { ApplyTemplateUpdateDto } from './dto/template-update.dto';
import { TemplateUpdateService } from './template-update.service';

@Roles(Role.ADMIN, Role.INSTRUCTOR)
@Controller('course-content')
export class TemplateUpdateController {
  constructor(private readonly updates: TemplateUpdateService) {}

  @Get(':contentId/template-update')
  preview(@CurrentUser() user: AuthenticatedUser, @Param('contentId', new ParseUUIDPipe()) contentId: string) {
    return this.updates.preview(user, contentId);
  }

  @Post(':contentId/template-update/apply')
  @HttpCode(200)
  apply(
    @CurrentUser() user: AuthenticatedUser,
    @Param('contentId', new ParseUUIDPipe()) contentId: string,
    @Body() dto: ApplyTemplateUpdateDto,
  ) {
    return this.updates.apply(user, contentId, dto);
  }
}
EOF

echo "Batch 6A files created. Now replace the module shown below the script."