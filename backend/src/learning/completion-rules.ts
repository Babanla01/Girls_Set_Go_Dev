/**
 * completion-rules.ts
 * ---------------------------------------------------------------------------
 * WHEN IS A COURSE FINISHED? One pure function (no database).
 *
 * A student has finished the course when:
 *   1. every lesson of the live course is complete (a course with no lessons never "finishes"), AND
 *   2. her CAPSTONE - the assignment of the LAST week - has been marked COMPLETED by an instructor.
 *
 * If the last week has no assignment (so there is no capstone), the course is finished when every
 * lesson is complete and EVERY assignment in the course has been reviewed (in any outcome).
 */
export type SubmissionStatusValue = 'SUBMITTED' | 'REVIEWED' | 'NEEDS_REVISION' | 'COMPLETED';

/** The shape of the live course: for each week, its lessons and its assignment (if any). */
export interface CourseOutline {
  weeks: { lessonIds: readonly string[]; assignmentId: string | null }[];
}

export type CompletionReason =
  | 'COMPLETE'
  | 'NO_LESSONS'
  | 'LESSONS_REMAINING'
  | 'CAPSTONE_NOT_COMPLETED'
  | 'ASSIGNMENTS_NOT_REVIEWED';

export interface CompletionResult {
  complete: boolean;
  reason: CompletionReason;
}

export function courseCompletion(
  outline: CourseOutline,
  completedLessons: ReadonlySet<string>,
  statusByAssignment: ReadonlyMap<string, SubmissionStatusValue>,
): CompletionResult {
  const lessonIds = outline.weeks.flatMap((week) => week.lessonIds);
  if (lessonIds.length === 0) return { complete: false, reason: 'NO_LESSONS' };
  if (lessonIds.some((id) => !completedLessons.has(id))) return { complete: false, reason: 'LESSONS_REMAINING' };

  const capstone = outline.weeks[outline.weeks.length - 1]?.assignmentId ?? null;
  if (capstone) {
    return statusByAssignment.get(capstone) === 'COMPLETED'
      ? { complete: true, reason: 'COMPLETE' }
      : { complete: false, reason: 'CAPSTONE_NOT_COMPLETED' };
  }

  // No capstone: every assignment must have been reviewed (it exists and is no longer waiting).
  const assignmentIds = outline.weeks.flatMap((week) => (week.assignmentId ? [week.assignmentId] : []));
  const allReviewed = assignmentIds.every((id) => {
    const status = statusByAssignment.get(id);
    return status !== undefined && status !== 'SUBMITTED';
  });
  return allReviewed ? { complete: true, reason: 'COMPLETE' } : { complete: false, reason: 'ASSIGNMENTS_NOT_REVIEWED' };
}
