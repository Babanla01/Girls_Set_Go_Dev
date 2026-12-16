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
