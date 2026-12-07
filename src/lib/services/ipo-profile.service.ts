import { fetchIpoDetail, type IgIpoDetail } from '@/lib/ingestion/investorgain';
import { IpoRepository, type IpoRecord } from '@/lib/repositories/ipo.repository';
import type { IpoProfile } from '@/types/ipoProfile';

/**
 * Offer profile (objects of the issue, lead managers, anchor book, restated financials) for any
 * stored IPO. Scheduled syncs keep it current for live issues; an IPO stored before profiles
 * were captured, or one whose copy is stale, is read from its InvestorGain page when opened.
 */

/** Issues not yet listed can still gain an anchor book or objects; re-read them after this. */
const ACTIVE_PROFILE_TTL_MS = 30 * 60 * 1000;
/** Listed issues do not change, but a profile captured empty is retried after this. */
const EMPTY_PROFILE_RETRY_MS = 24 * 60 * 60 * 1000;

export interface IpoProfileResult {
  profile: IpoProfile | null;
  leadManagers: string[];
  fetchedAt: string | null;
  /** True when this call read the source page. */
  refreshed: boolean;
}

const isEmpty = (p: IpoProfile | null | undefined) => !p || (!p.objects && !p.financials.length && !p.anchorBook);

export function profileIsStale(rec: Pick<IpoRecord, 'status' | 'extra'>, now = Date.now()): boolean {
  const at = rec.extra.profileFetchedAt ? Date.parse(rec.extra.profileFetchedAt) : NaN;
  if (!rec.extra.profile || Number.isNaN(at)) return true;
  // Saved before the partial-list flag existed.
  if (rec.extra.profile.anchorBook && rec.extra.profile.anchorBook.listComplete === undefined) return true;
  const age = now - at;
  if (rec.status !== 'Listed') return age > ACTIVE_PROFILE_TTL_MS;
  return isEmpty(rec.extra.profile) && age > EMPTY_PROFILE_RETRY_MS;
}

const inflight = new Map<string, Promise<IgIpoDetail | null>>();

export async function getIpoProfile(
  rec: IpoRecord,
  opts: { fetchDetail?: (igId: number) => Promise<IgIpoDetail>; now?: number } = {}
): Promise<IpoProfileResult> {
  const stored: IpoProfileResult = {
    profile: rec.extra.profile ?? null,
    leadManagers: rec.extra.leadManagers ?? [],
    fetchedAt: rec.extra.profileFetchedAt ?? null,
    refreshed: false,
  };
  const igId = rec.extra.igId;
  if (typeof igId !== 'number' || !profileIsStale(rec, opts.now)) return stored;

  const fetchDetail = opts.fetchDetail ?? fetchIpoDetail;
  let pending = inflight.get(rec.id);
  if (!pending) {
    pending = fetchDetail(igId)
      .catch(() => null)
      .finally(() => inflight.delete(rec.id));
    inflight.set(rec.id, pending);
  }
  const detail = await pending;
  if (!detail) return stored;

  const fetchedAt = new Date(opts.now ?? Date.now()).toISOString();
  await IpoRepository.patchExtra(rec.id, {
    profile: detail.profile,
    profileFetchedAt: fetchedAt,
    leadManagers: detail.leadManagers,
  }).catch(() => {});
  return { profile: detail.profile, leadManagers: detail.leadManagers, fetchedAt, refreshed: true };
}
