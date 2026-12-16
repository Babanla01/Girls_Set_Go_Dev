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
export const canon = (value: unknown): string => JSON.stringify(sortKeys(value));

export const BLOCK_LABEL: Record<string, string> = {
  TEXT: 'Text',
  VIDEO: 'Video',
  ACTIVITY: 'Activity',
  STEPS: 'Steps',
  CALLOUT: 'Callout',
  RESOURCE: 'Resource',
};

/** The first piece of readable text inside a block's data, shortened. */
export function shortText(value: unknown): string {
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
export const weekContent = (week: SnapshotWeek) => ({ title: week.title, summary: week.summary });
export const lessonContent = (lesson: SnapshotLesson) => ({ title: lesson.title, summary: lesson.summary, estimatedMinutes: lesson.estimatedMinutes });
export const blockContent = (block: SnapshotBlock) => ({ type: block.type, instructorOnly: block.instructorOnly, data: block.data });
export const assignmentContent = (assignment: SnapshotAssignment) => ({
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