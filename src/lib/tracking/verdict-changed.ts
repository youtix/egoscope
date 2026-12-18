// Whether a tracked-game result says that the player's verdict changed (SUI-19, TEL-13):
// the verdict the profile shows now, compared with the one it had when the measured game
// started, as its verdict history tells.

import { verdictHistory } from '@/lib/sensitivity';

import type { Database, Transaction } from '@/lib/db';
import type { ProfileDetail } from '@/lib/sensitivity';
import type { EpochMs } from '@/lib/time';

type Reader = Database | Transaction;

/**
 * Whether the verdict the profile shows is another than the one it had at `startAt`, the
 * scheduled start of the measured game (SUI-19, TEL-13): the earliest change of the verdict
 * history strictly after that start gives the verdict before in its `from`, and only its level
 * and its direction count, a change of confidence alone being none; without a measured game
 * (`startAt` null), or without such a change, the verdict did not change.
 */
export async function hasVerdictChanged(
  db: Reader,
  profile: ProfileDetail,
  startAt: EpochMs | null,
): Promise<boolean> {
  if (startAt === null) {
    return false;
  }
  const history = await verdictHistory(db, { profileId: profile.id });
  const before = history.find(({ changedAt }) => changedAt > startAt)?.from.verdict;
  if (before === undefined) {
    return false;
  }
  const { verdict } = profile.values;
  return before.level !== verdict.level || before.direction !== verdict.direction;
}
