/**
 * When an IPO's allotment is "live": from the day after bidding closes (results are usually
 * published on the allotment date) until 10 days after listing. Client-safe, pure.
 * Dates are YYYY-MM-DD strings in IST.
 */

const DAY_MS = 24 * 3600 * 1000;

function addDays(date: string, days: number): string {
  return new Date(new Date(`${date}T00:00:00Z`).getTime() + days * DAY_MS).toISOString().slice(0, 10);
}

export interface AllotmentCalendar {
  closeDate?: string | null;
  allotmentDate?: string | null;
  listingDate?: string | null;
}

/** Only real YYYY-MM-DD dates count; placeholders such as 'TBD' are treated as unknown. */
const iso = (d: string | null | undefined): string | null => (d && /^\d{4}-\d{2}-\d{2}$/.test(d) ? d : null);

export function isInAllotmentWindow(ipo: AllotmentCalendar, todayIst: string): boolean {
  const close = iso(ipo.closeDate);
  const allotment = iso(ipo.allotmentDate);
  const listing = iso(ipo.listingDate);
  const start = close ? addDays(close, 1) : allotment;
  if (!start || todayIst < start) return false;
  const end = listing ? addDays(listing, 10) : allotment ? addDays(allotment, 14) : addDays(start, 14);
  return todayIst <= end;
}

/** True once results are expected (on or after the allotment date). */
export function isAllotmentPublished(ipo: AllotmentCalendar, todayIst: string): boolean {
  const allotment = iso(ipo.allotmentDate);
  return Boolean(allotment && todayIst >= allotment);
}

/** Today's date in IST (client-safe duplicate of the repository helper). */
export function todayInIst(now = new Date()): string {
  return new Date(now.getTime() + 5.5 * 3600 * 1000).toISOString().slice(0, 10);
}

/**
 * Where an IPO is in the allotment cycle, for the status line and alerts:
 *  - unknown:  no real allotment date yet
 *  - upcoming: allotment date is in the future
 *  - due:      allotment date has arrived, but the registrar link has not been seen open
 *  - live:     the registrar's company list shows the IPO (its allotment link is open)
 *  - past:     more than two days after the allotment date and never seen open (alerts no longer go out)
 */
export type AllotmentPhase = 'unknown' | 'upcoming' | 'due' | 'live' | 'past';

/** Days after the allotment date during which allotment alerts still go out. */
export const ALERT_GRACE_DAYS = 2;

export function allotmentPhase(ipo: AllotmentCalendar & { linkLiveAt?: string | Date | null }, todayIst: string): AllotmentPhase {
  if (ipo.linkLiveAt) return 'live';
  const allotment = iso(ipo.allotmentDate);
  if (!allotment) return 'unknown';
  if (todayIst < allotment) return 'upcoming';
  return todayIst <= addDays(allotment, ALERT_GRACE_DAYS) ? 'due' : 'past';
}

/** True while following an IPO can still lead to an alert (no date yet, or not past the grace days). */
export function canStillAlert(ipo: AllotmentCalendar, todayIst: string): boolean {
  const allotment = iso(ipo.allotmentDate);
  return !allotment || todayIst <= addDays(allotment, ALERT_GRACE_DAYS);
}
