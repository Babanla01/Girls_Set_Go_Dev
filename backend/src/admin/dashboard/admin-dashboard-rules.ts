/**
 * admin-dashboard-rules.ts
 * ---------------------------------------------------------------------------
 * Small pure rules for the admin dashboard (no database).
 */

/** A cohort is "nearly full" at this share of its seats. */
export const NEARLY_FULL_RATIO = 0.9;

/** How many cohorts the capacity panel lists (the ones with the fewest open seats). */
export const CAPACITY_LIST_SIZE = 3;

/** How many recent applications the dashboard shows. */
export const RECENT_APPLICATIONS = 5;

/** How many failed-email applications the warning lists. */
export const FAILED_EMAIL_LIST = 5;

export interface Seats {
  enrolled: number;
  capacity: number;
  openSeats: number;
  percentFull: number;
  nearlyFull: boolean;
  full: boolean;
}

/** Seats taken and left. Open seats never go below 0, even if a cohort was over-filled by hand. */
export function seats(enrolled: number, capacity: number): Seats {
  return {
    enrolled,
    capacity,
    openSeats: Math.max(0, capacity - enrolled),
    percentFull: capacity > 0 ? Math.round((enrolled * 100) / capacity) : 0,
    nearlyFull: capacity > 0 && enrolled / capacity >= NEARLY_FULL_RATIO,
    full: capacity > 0 && enrolled >= capacity,
  };
}

/** The cohorts with the fewest open seats first (then the fullest, then by name). */
export function tightest<T extends { name: string; seats: Seats }>(cohorts: readonly T[], limit: number = CAPACITY_LIST_SIZE): T[] {
  return [...cohorts]
    .sort(
      (a, b) =>
        a.seats.openSeats - b.seats.openSeats || b.seats.percentFull - a.seats.percentFull || a.name.localeCompare(b.name),
    )
    .slice(0, limit);
}
