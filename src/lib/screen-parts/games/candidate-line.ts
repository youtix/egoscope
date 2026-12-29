import { sentence } from '@/lib/wording';

import type { Candidate } from '@/lib/games';

/** The seasons of a candidate, one alone in the singular; none when the directory gives none. */
function seasonsOf({ firstSeason: first, lastSeason: last }: Candidate): string[] {
  if (first === null || last === null) {
    return [];
  }
  return [
    first === last
      ? sentence('interface.candidateSeason', { season: first })
      : sentence('interface.candidateSeasons', { first, last }),
  ];
}

/**
 * The line of a mapping candidate, wherever the owner chooses or reads one (JOU-10, IHM-66):
 * his name, his teams by their names in `teamNames`, a team it does not hold left out, his
 * seasons, and whom he is followed as already, which forbids confirming him (CL-JOU-04). A
 * string, so that a list item and the label of a choice can both hold it.
 */
export function candidateLine(
  candidate: Candidate,
  teamNames: ReadonlyMap<number, string>,
): string {
  const names = candidate.teamIds.flatMap((id) => teamNames.get(id) ?? []);
  const { followedAs } = candidate;
  return [
    candidate.displayName,
    ...names,
    ...seasonsOf(candidate),
    ...(followedAs === null
      ? []
      : [sentence('interface.alreadyFollowedAs', { name: followedAs.displayName })]),
  ].join(', ');
}
