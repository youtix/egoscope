import { Notice, RadioGroup, TextLink } from '@/lib/ui';
import { formatCount, sentence } from '@/lib/wording';

import type { SelectOption } from '@/lib/ui';
import type { Route } from 'next';
import type { ReactNode } from 'react';

/** An identity that a followed player already has: its line, and the address of his page (CL-JOU-04). */
type FollowedIdentity = Readonly<{ line: string; page: Route<`/players/${string}`> }>;

/**
 * What the search for the candidates gave (JOU-10): nothing yet; nothing while the player
 * directory is not read (CL-STA-29); or the identities found, those to choose from, each a
 * source identity and its line, apart from those already followed.
 */
export type CandidateSearch =
  | Readonly<{ status: 'not_searched' }>
  | Readonly<{ status: 'loading' }>
  | Readonly<{
      status: 'searched';
      choices: readonly SelectOption[];
      followed: readonly FollowedIdentity[];
    }>;

// The value sent when no candidate fits: no identity is chosen.
const NO_IDENTITY = '';
const FOLLOWED_TITLE_ID = 'candidates-followed';

/** What the search says in one sentence, or nothing before a search. */
function searchMessage(search: CandidateSearch): string | undefined {
  if (search.status === 'not_searched') {
    return undefined;
  }
  if (search.status === 'loading') {
    return sentence('players.directoryLoading');
  }
  const found = search.choices.length + search.followed.length;
  return found === 0
    ? sentence('players.noCandidateFound')
    : sentence('players.candidatesFound', { n: formatCount(found) });
}

/** One choice per identity that nobody follows, then that none fits, chosen at first (JOU-10). */
function Choices({
  name,
  choices,
}: Readonly<{ name: string; choices: readonly SelectOption[] }>): ReactNode {
  return (
    <RadioGroup
      // Another search that finds other identities starts again from no identity chosen,
      // rather than from a group whose chosen line may be gone.
      key={choices.map(({ value }) => value).join(' ')}
      name={name}
      legend={sentence('players.candidatesInSource')}
      options={[...choices, { value: NO_IDENTITY, label: sentence('players.noCandidateFits') }]}
      defaultValue={NO_IDENTITY}
    />
  );
}

/** The identities already followed, each a link to that player's page and never a choice (CL-JOU-04). */
function FollowedIdentities({
  followed,
}: Readonly<{ followed: readonly FollowedIdentity[] }>): ReactNode {
  return (
    <div className="flex flex-col gap-1.5">
      <p id={FOLLOWED_TITLE_ID} className="leading-snug font-medium">
        {sentence('players.candidatesFollowed')}
      </p>
      <ul aria-labelledby={FOLLOWED_TITLE_ID} className="flex list-disc flex-col gap-2 pl-5">
        {followed.map(({ line, page }) => (
          <li key={page}>
            <TextLink href={page} label={line} />
          </li>
        ))}
      </ul>
    </div>
  );
}

/**
 * The candidates of the stats source for the player being added (IHM-66, JOU-10, STA-03),
 * inside the form that sends the identity chosen under `name`, empty when none fits. A
 * notice, there in every state so that screen readers announce it, says what the search
 * gave; while the player directory loads, it says so and no candidate shows (CL-STA-29).
 */
export function CandidateList({
  name,
  search,
}: Readonly<{ name: string; search: CandidateSearch }>): ReactNode {
  const { choices, followed } =
    search.status === 'searched' ? search : { choices: [], followed: [] };
  return (
    <div className="flex flex-col gap-4">
      <Notice tone="info" message={searchMessage(search)} />
      {choices.length > 0 ? <Choices name={name} choices={choices} /> : null}
      {followed.length > 0 ? <FollowedIdentities followed={followed} /> : null}
    </div>
  );
}
