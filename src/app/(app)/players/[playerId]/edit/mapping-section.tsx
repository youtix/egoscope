import 'server-only';

import { paths } from '@/lib/navigation';
import { candidateLine } from '@/lib/screen-parts';
import { Card, EmptyState, GlossaryTerm, Notice, StatusPill, TextLink } from '@/lib/ui';
import { label, sentence } from '@/lib/wording';

import { playerMapping } from './mapping-queries';

import type { PlayerMapping } from './mapping-queries';
import type { ReactNode } from 'react';

type Established = Extract<PlayerMapping, { status: 'established' }>;
type ToEstablish = Extract<PlayerMapping, { status: 'to_establish' }>;

const CANDIDATES_TITLE_ID = 'mapping-candidates';

/** The identity in force, or that the stored directory does not list it (JOU-12). */
function Identity({ identity, teamNames }: Established): ReactNode {
  return (
    <p>
      {identity === null
        ? sentence('players.identityNotListed')
        : candidateLine(identity, teamNames)}
    </p>
  );
}

/**
 * The candidates found, in the order of the search, one that another followed player has
 * already beside a link to that player's page (JOU-10, CL-JOU-04), or why there is none and
 * when the search runs again (IHM-56).
 */
function Candidates({ candidates, teamNames }: ToEstablish): ReactNode {
  if (candidates.length === 0) {
    return (
      <EmptyState
        title={sentence('interface.noCandidateYet')}
        reason={sentence('players.noCandidateReason')}
        headingLevel="h3"
      />
    );
  }
  return (
    <div className="flex flex-col gap-1.5">
      <p id={CANDIDATES_TITLE_ID} className="leading-snug font-medium">
        {sentence('players.candidatesInSource')}
      </p>
      <ul aria-labelledby={CANDIDATES_TITLE_ID} className="flex list-disc flex-col gap-2 pl-5">
        {candidates.map((candidate) => (
          <li key={candidate.sourcePlayerRef}>
            {candidateLine(candidate, teamNames)}
            {candidate.followedAs !== null && (
              <>
                {' '}
                <TextLink
                  href={paths.player(candidate.followedAs.playerId)}
                  label={sentence('players.openPlayerPage')}
                />
              </>
            )}
          </li>
        ))}
      </ul>
    </div>
  );
}

/** What the section shows under its title, for each state of the mapping. */
function MappingState({ mapping }: Readonly<{ mapping: PlayerMapping }>): ReactNode {
  if (mapping.status === 'unavailable') {
    return <Notice tone="danger" message={sentence('players.mappingNotRead')} />;
  }
  if (mapping.status === 'not_recorded') {
    return <p>{sentence('players.noMappingRecorded')}</p>;
  }
  return (
    <>
      <p>
        <StatusPill label={label('StatsSourceMappingStatus', mapping.status)} />
      </p>
      {mapping.status === 'established' ? <Identity {...mapping} /> : <Candidates {...mapping} />}
    </>
  );
}

/**
 * The stats-source mapping of a followed player on the edit screen, where the to-do item of a
 * mapping to establish leads (JOU-10, JOU-12): its state in words, then the identity in force
 * with its teams and seasons, or the candidates found. It only reads.
 */
export async function MappingSection({
  playerId,
}: Readonly<{ playerId: string }>): Promise<ReactNode> {
  return (
    <Card title={<GlossaryTerm term="statsSourceMapping" />}>
      <MappingState mapping={await playerMapping(playerId)} />
    </Card>
  );
}
