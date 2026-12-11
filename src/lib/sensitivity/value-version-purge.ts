// The daily purge of the value versions of the historical-only view (sensitivity-and-profiles.md
// section 1.5, CL-SEN-18, CL-SUI-03): a pair's or a type's versions are kept only while a
// waiting tracked case may still read them. The purge task calls it (module map, section 4).
import 'server-only';

import { asc, eq, inArray } from 'drizzle-orm';

import { generalTrends, profileValueVersions, sensitivityProfiles } from '@/lib/db';
import { toEpochMs } from '@/lib/time';

import { isWaiting, trackedCaseTimings } from './tracked-case-timing';

import type { TrackedCaseTiming } from './profile-rows';
import type { Transaction } from '@/lib/db';
import type { EpochMs } from '@/lib/time';

/** A value version with the pair or the type of its profile or trend. */
type StoredVersion = Readonly<{
  id: number;
  effectiveAt: EpochMs;
  owner: string;
  playerId: string | null;
  eventTypeId: string;
}>;

// The order in which a pair's or a type's values took effect, two at one instant by id.
const IN_EFFECT_ORDER = [asc(profileValueVersions.effectiveAt), asc(profileValueVersions.id)];

/** Every version, each with its owner's pair or type, in the order the values took effect. */
async function versionsOf(tx: Transaction): Promise<readonly StoredVersion[]> {
  const { id, effectiveAt } = profileValueVersions;
  const ofProfiles = await tx
    .select({
      id,
      effectiveAt,
      ownerId: sensitivityProfiles.id,
      playerId: sensitivityProfiles.playerId,
      eventTypeId: sensitivityProfiles.eventTypeId,
    })
    .from(profileValueVersions)
    .innerJoin(
      sensitivityProfiles,
      eq(sensitivityProfiles.id, profileValueVersions.sensitivityProfileId),
    )
    .orderBy(...IN_EFFECT_ORDER);
  const ofTrends = await tx
    .select({ id, effectiveAt, ownerId: generalTrends.id, eventTypeId: generalTrends.eventTypeId })
    .from(profileValueVersions)
    .innerJoin(generalTrends, eq(generalTrends.id, profileValueVersions.generalTrendId))
    .orderBy(...IN_EFFECT_ORDER);
  const versionOf = (
    row: Readonly<{ id: number; effectiveAt: Date; eventTypeId: string }>,
    owner: string,
    playerId: string | null,
  ): StoredVersion => ({
    id: row.id,
    effectiveAt: toEpochMs(row.effectiveAt.getTime()),
    owner,
    playerId,
    eventTypeId: row.eventTypeId,
  });
  return [
    ...ofProfiles.map((row) => versionOf(row, `profile ${String(row.ownerId)}`, row.playerId)),
    ...ofTrends.map((row) => versionOf(row, `trend ${String(row.ownerId)}`, null)),
  ];
}

/**
 * The creation of the earliest waiting tracked case of the version's pair, or of its type
 * for a trend's, null when none waits.
 */
function earliestWaiting(
  version: StoredVersion,
  waiting: readonly TrackedCaseTiming[],
): EpochMs | null {
  let earliest: EpochMs | null = null;
  for (const { eventTypeId, playerId, createdAt } of waiting) {
    const isOfScope =
      eventTypeId === version.eventTypeId &&
      (version.playerId === null || playerId === version.playerId);
    if (isOfScope && (earliest === null || createdAt < earliest)) {
      earliest = createdAt;
    }
  }
  return earliest;
}

/**
 * The versions of one owner, in order, that the purge deletes: those before the last one in
 * force at the creation of its earliest waiting tracked case, effective at or before it, or,
 * when none waits, before its latest; none when no version was in force at that creation.
 */
function deletable(
  versions: readonly StoredVersion[],
  waiting: readonly TrackedCaseTiming[],
): readonly number[] {
  const kept = versions.findLastIndex((version) => {
    const cutoff = earliestWaiting(version, waiting);
    return cutoff === null || version.effectiveAt <= cutoff;
  });
  return versions.slice(0, Math.max(kept, 0)).map(({ id }) => id);
}

/**
 * Deletes, in the purge's transaction `tx`, the value versions of the historical-only
 * profiles and trends that no tracked case still needs at `at` (sensitivity-and-profiles.md
 * section 1.5, CL-SEN-18, CL-SUI-03; module map, section 4): for each pair, and each type's
 * trend, every version older than the last one in force at the creation of its earliest
 * tracked case still waiting for its measured game, which has not started at `at` or is
 * not known, and every version but the latest when no such case waits. Gives the number
 * of versions deleted, for the purge's journal entry.
 */
export async function purgeValueVersions(tx: Transaction, at: EpochMs): Promise<number> {
  const tracked = await trackedCaseTimings(tx, { every: true });
  const waiting = tracked.filter((timing) => isWaiting(timing, at));
  const byOwner = Map.groupBy(await versionsOf(tx), ({ owner }) => owner);
  const ids = [...byOwner.values()].flatMap((versions) => deletable(versions, waiting));
  const deleted = await tx
    .delete(profileValueVersions)
    .where(inArray(profileValueVersions.id, ids))
    .returning({ id: profileValueVersions.id });
  return deleted.length;
}
