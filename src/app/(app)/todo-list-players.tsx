import { paths } from '@/lib/navigation';
import { formatCount, label, sentence } from '@/lib/wording';

import { declinePause } from './todo-list-actions';
import { DeclineForm } from './todo-list-forms';
import { ItemLink } from './todo-list-item';

import type { ItemProps } from './todo-list-item';
import type { StoredCandidate } from '@/lib/games';
import type { MappingTodoItem, PlayersTodoItem } from '@/lib/todo';
import type { ReactNode } from 'react';

/** The seasons of a candidate, one alone in the singular; none when the directory gives none. */
function seasonsOf({ firstSeason: first, lastSeason: last }: StoredCandidate): string[] {
  if (first === null || last === null) {
    return [];
  }
  return [
    first === last
      ? sentence('interface.candidateSeason', { season: first })
      : sentence('interface.candidateSeasons', { first, last }),
  ];
}

/** A candidate of a mapping: his name, his teams by their names, his seasons, and whom he is followed as already (IHM-66). */
function candidateLine(candidate: StoredCandidate, teamNames: ReadonlyMap<number, string>): string {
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

/** A mapping to establish, with its candidates, which the player's edit screen confirms (JOU-10, STA-03). */
function MappingItem({ item, context }: ItemProps<MappingTodoItem>): ReactNode {
  return (
    <>
      <ItemLink href={paths.editPlayer(item.ref.id)} text={item.displayName} />
      <p>{label('StatsSourceMappingStatus', 'to_establish')}</p>
      {item.candidates.length === 0 ? (
        <p className="text-ink-muted">{sentence('interface.noCandidateYet')}</p>
      ) : (
        <ul className="list-disc pl-6">
          {item.candidates.map((candidate) => (
            <li key={candidate.sourcePlayerRef}>{candidateLine(candidate, context.teamNames)}</li>
          ))}
        </ul>
      )}
    </>
  );
}

/** An item of the players section (JOU-04, JOU-06, JOU-10, JOU-22). */
export function PlayersItem({ item, context }: ItemProps<PlayersTodoItem>): ReactNode {
  if ('candidates' in item) {
    return <MappingItem item={item} context={context} />;
  }
  if ('rowVersion' in item) {
    return (
      <>
        <ItemLink
          href={paths.player(item.ref.id)}
          text={label('PauseSuggestionStatus', 'suggested', { player: item.displayName })}
        />
        <DeclineForm action={declinePause.bind(null, item.ref.id)} version={item.rowVersion} />
      </>
    );
  }
  return (
    <>
      <p>
        {'activeCount' in item
          ? sentence('interface.belowIndicativeMinimum', {
              n: formatCount(item.activeCount),
              min: formatCount(item.indicativeMin),
              max: formatCount(item.maxActive),
            })
          : sentence('interface.noPlayerFollowed')}
      </p>
      <ItemLink href={paths.newPlayer()} text={sentence('interface.addPlayer')} />
    </>
  );
}
