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
