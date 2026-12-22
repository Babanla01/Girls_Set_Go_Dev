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
