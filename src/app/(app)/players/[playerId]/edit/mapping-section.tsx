import 'server-only';

import { paths } from '@/lib/navigation';
import { candidateLine } from '@/lib/screen-parts';
import { Card, EmptyState, GlossaryTerm, Notice, StatusPill, TextLink } from '@/lib/ui';
import { label, sentence } from '@/lib/wording';

import { confirmIdentity } from './mapping-actions';
import { reopenMapping } from './mapping-change-actions';
import { MappingChange, MappingConfirmation } from './mapping-form';
import { playerMapping } from './mapping-queries';

import type { PlayerMapping } from './mapping-queries';
import type { ReactNode } from 'react';

type Established = Extract<PlayerMapping, { status: 'established' }>;
type ToEstablish = Extract<PlayerMapping, { status: 'to_establish' }>;

const FOLLOWED_TITLE_ID = 'mapping-candidates-followed';

/**
 * The identity in force, or that the stored directory does not list it, and the button that
 * changes the mapping (JOU-12).
 */
function Identity({
  playerId,
  mapping: { identity, teamNames },
}: Readonly<{ playerId: string; mapping: Established }>): ReactNode {
  return (
    <>
      <p>
        {identity === null
          ? sentence('players.identityNotListed')
          : candidateLine(identity, teamNames)}
      </p>
      <MappingChange action={reopenMapping.bind(null, playerId)} />
    </>
  );
}

/** The candidates that another followed player has already, each beside a link to that player's page (CL-JOU-04). */
function FollowedCandidates({ candidates, teamNames }: ToEstablish): ReactNode {
  return (
    <div className="flex flex-col gap-1.5">
      <p id={FOLLOWED_TITLE_ID} className="leading-snug font-medium">
        {sentence('players.candidatesFollowed')}
      </p>
      <ul aria-labelledby={FOLLOWED_TITLE_ID} className="flex list-disc flex-col gap-2 pl-5">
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

/**
 * The candidates found, in the order of the search: those that the owner can confirm, as the
 * choices of a form, then those that another followed player has already, never a choice
 * (JOU-10, CL-JOU-04); or why there is none and when the search runs again (IHM-56).
 */
function Candidates({
  playerId,
  mapping,
}: Readonly<{ playerId: string; mapping: ToEstablish }>): ReactNode {
  const { candidates, teamNames } = mapping;
  if (candidates.length === 0) {
    return (
      <EmptyState
        title={sentence('interface.noCandidateYet')}
        reason={sentence('players.noCandidateReason')}
        headingLevel="h3"
      />
    );
  }
  const choices = candidates.filter(({ followedAs }) => followedAs === null);
  const followed = candidates.filter(({ followedAs }) => followedAs !== null);
  return (
    <>
      {choices.length > 0 && (
        <MappingConfirmation
          action={confirmIdentity.bind(null, playerId)}
          candidates={choices.map((candidate) => ({
            value: candidate.sourcePlayerRef,
            label: candidateLine(candidate, teamNames),
          }))}
          preselected={choices.find(({ isPreselected }) => isPreselected)?.sourcePlayerRef}
        />
      )}
      {followed.length > 0 && <FollowedCandidates {...mapping} candidates={followed} />}
    </>
  );
}

/** What the section shows under its title, for each state of the mapping. */
function MappingState({
  playerId,
  mapping,
}: Readonly<{ playerId: string; mapping: PlayerMapping }>): ReactNode {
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
      {mapping.status === 'established' ? (
        <Identity playerId={playerId} mapping={mapping} />
      ) : (
        <Candidates playerId={playerId} mapping={mapping} />
      )}
    </>
  );
}

/**
 * The stats-source mapping of a followed player on the edit screen, where the to-do item of a
 * mapping to establish leads (JOU-10, JOU-12): its state in words, then the identity in force
 * with its teams and seasons, which the owner can change, or the candidates found, one of
 * which the owner confirms.
 */
export async function MappingSection({
  playerId,
}: Readonly<{ playerId: string }>): Promise<ReactNode> {
  return (
    <Card title={<GlossaryTerm term="statsSourceMapping" />}>
      <MappingState playerId={playerId} mapping={await playerMapping(playerId)} />
    </Card>
  );
}
