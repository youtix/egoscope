import { paths } from '@/lib/navigation';
import { ChanceVerdicts, ParameterChange } from '@/lib/screen-parts';
import {
  DefinitionList,
  EmptyState,
  FilterSummary,
  GlossaryTerm,
  LinkButton,
  MethodNotice,
  PagedList,
  PageHeader,
  Pagination,
  StatusPill,
  Verdict,
} from '@/lib/ui';
import { definition, formatChanceShare, formatCount, sentence, valueLabel } from '@/lib/wording';

import { FIRST_PAGE, PARAMS, VERDICT_LEVELS } from './schema';

import type { FilterOption, ProfilesScreen } from './queries';
import type { ProfilesQuery } from './schema';
import type { ProfileLine } from '@/lib/sensitivity';
import type { VerdictLevel } from '@/lib/stats-engine';
import type { FilterField, ListItem } from '@/lib/ui';
import type { DefinedTerm, SentenceKey } from '@/lib/wording';
import type { Route } from 'next';
import type { ReactNode } from 'react';

type ScreenProps = Readonly<{ screen: ProfilesScreen }>;

// The word of each verdict level inside a sentence, as the summary writes it: '3 "probable"
// profiles of 41' (glossary section 7.2).
const LEVEL_WORDS = {
  inconclusive: 'sensitivity.inconclusive',
  possible: 'sensitivity.possible',
  probable: 'sensitivity.probable',
} as const satisfies Record<VerdictLevel, SentenceKey>;

/** A choice of the filter: its parameter, the glossary term that labels it, the label of the option that applies none, its options and the value applied, null for none. */
type Choice = Readonly<{
  name: string;
  term: DefinedTerm;
  every: string;
  options: readonly FilterOption[];
  value: string | null;
}>;

/**
 * The field of a choice: its term's label, the first one of the screen, which opens the term's
 * definition (IHM-15, CL-IHM-26), the option that applies none first, then one per option, the
 * value that the address applies selected.
 */
function choiceField({ name, term, every, options, value }: Choice): FilterField {
  return {
    kind: 'choice',
    name,
    label: definition(term).label,
    term,
    options: [
      { value: '', label: every },
      ...options.map((option) => ({ value: option.id, label: option.name })),
    ],
    value: value ?? '',
  };
}

/** The fields of the filter, verdict, player and type, as the screen applies them (IHM-49, CA-IHM-12). */
function filterFields({ query, players, types }: ProfilesScreen): readonly FilterField[] {
  const levels = VERDICT_LEVELS.map((level) => ({
    id: level,
    name: valueLabel('VerdictLevel', level),
  }));
  return [
    choiceField({
      name: PARAMS.verdict,
      term: 'verdict',
      every: sentence('sensitivity.allVerdicts'),
      options: levels,
      value: query.verdict,
    }),
    choiceField({
      name: PARAMS.player,
      term: 'followedPlayer',
      every: sentence('sensitivity.allPlayers'),
      options: players,
      value: query.playerId,
    }),
    choiceField({
      name: PARAMS.type,
      term: 'eventType',
      every: sentence('sensitivity.allTypes'),
      options: types,
      value: query.eventTypeId,
    }),
  ];
}

/** The name of the option whose identifier is `id`, null for none. */
const nameOf = (options: readonly FilterOption[], id: string | null): string | null =>
  options.find((option) => option.id === id)?.name ?? null;

/** The labels of the active filters in the order verdict, player, type, joined two by two; null while none applies. */
function activeFilters({ query, players, types }: ProfilesScreen): string | null {
  const labels = [
    query.verdict === null ? null : sentence(LEVEL_WORDS[query.verdict]),
    nameOf(players, query.playerId),
    nameOf(types, query.eventTypeId),
  ].filter((text) => text !== null);
  let joined: string | null = null;
  for (const text of labels) {
    joined =
      joined === null
        ? text
        : sentence('sensitivity.activeFilters', { filters: joined, filter: text });
  }
  return joined;
}

/**
 * The active filter and the total it is taken from, '3 "probable" profiles of 41', or the
 * total alone while no filter applies, so that the list never shows only the profiles a
 * filter keeps (IHM-49, CA-IHM-12).
 */
function Summary({ screen }: ScreenProps): ReactNode {
  const { listing } = screen;
  const filter = activeFilters(screen);
  return filter === null ? (
    <p className="font-medium">
      {sentence('sensitivity.profileTotal', { total: formatCount(listing.total) })}
    </p>
  ) : (
    <FilterSummary filter={filter} count={listing.profiles.length} total={listing.total} />
  );
}

/**
 * The evaluated pairs, the verdicts chance alone would produce among them, their shares
 * with two significant digits, and the date of the last parameter change (SEN-37, SEN-41,
 * CL-SEN-20).
 */
function CalculationFacts({ screen }: ScreenProps): ReactNode {
  const { expectedFalseSignals: chance, lastCalculationChange: change } = screen.listing;
  return (
    <div className="flex flex-col gap-2">
      <ChanceVerdicts chance={chance} />
      <p>
        {sentence('sensitivity.chanceShares', {
          n: formatChanceShare(chance.atLeastPossibleShare),
          m: formatChanceShare(chance.probableShare),
        })}
      </p>
      {change !== null && (
        <DefinitionList
          items={[
            {
              term: sentence('sensitivity.lastParameterChange'),
              details: (
                <ParameterChange change={change} zone={screen.zone} journalPath={paths.journal} />
              ),
            },
          ]}
        />
      )}
    </div>
  );
}

/**
 * A profile of the list: its player and type, its archived mark, its verdict with its
 * profile confidence and valid cases, or, below the case threshold of its own
 * calculation, "inconclusive for this player" with its valid cases and the threshold
 * (SEN-19, SEN-31, SEN-38), and the link to its detail. The label of the verdict is text,
 * since the filter above opens its definition; `isPlain` writes that of the profile
 * confidence as text too, once an earlier line opened its definition (IHM-15, CL-IHM-26).
 */
function ProfileItem({
  line,
  isPlain,
}: Readonly<{ line: ProfileLine; isPlain: boolean }>): ReactNode {
  const { values } = line;
  const id = `profile-${String(line.id)}`;
  const validCount = values.tally.validCount;
  return (
    <article aria-labelledby={id} className="flex flex-col gap-2 border-t border-line pt-3">
      <h2 id={id} className="text-base font-semibold">
        {line.playerName}
      </h2>
      <p className="font-medium">{line.typeName}</p>
      {line.isArchived && <StatusPill label={sentence('sensitivity.archived')} />}
      {validCount < values.validCaseThreshold ? (
        <p className="first-letter:uppercase">
          {sentence('sensitivity.inconclusiveForPlayer', {
            k: formatCount(validCount),
            n: formatCount(values.validCaseThreshold),
          })}
        </p>
      ) : (
        <Verdict
          verdict={values.verdict}
          confidence={values.profileConfidence}
          validCount={validCount}
          plain={{ verdict: true, profileConfidence: isPlain }}
        />
      )}
      <LinkButton
        href={paths.profile(line.playerId, line.eventTypeId)}
        label={sentence('sensitivity.openProfile', { type: line.typeName })}
      />
    </article>
  );
}

/** The items of the list, the first verdict shown opening the definition of its profile confidence. */
function listItems(lines: readonly ProfileLine[]): readonly ListItem[] {
  const firstVerdict = lines.findIndex(
    ({ values }) => values.tally.validCount >= values.validCaseThreshold,
  );
  return lines.map((line, index) => ({
    key: String(line.id),
    content: <ProfileItem line={line} isPlain={index !== firstVerdict} />,
  }));
}

/** The address of the page `page` of the list, with the filters that apply. */
function pageHref({ verdict, playerId, eventTypeId }: ProfilesQuery, page: number): Route {
  const params = new URLSearchParams();
  for (const [name, value] of [
    [PARAMS.verdict, verdict],
    [PARAMS.player, playerId],
    [PARAMS.type, eventTypeId],
  ] as const) {
    if (value !== null) {
      params.set(name, value);
    }
  }
  params.set(PARAMS.page, String(page));
  return `/profiles?${params.toString()}`;
}

/** The move to the page before and the page after, where there are any (IHM-18). */
function ProfilePages({ screen }: ScreenProps): ReactNode {
  const { query, hasNextPage } = screen;
  return (
    <Pagination
      label={sentence('sensitivity.profilePages')}
      status={sentence('interface.pageNumber', { n: formatCount(query.page) })}
      {...(query.page > FIRST_PAGE && {
        previous: {
          href: pageHref(query, query.page - 1),
          label: sentence('interface.previousPage'),
        },
      })}
      {...(hasNextPage && {
        next: { href: pageHref(query, query.page + 1), label: sentence('interface.nextPage') },
      })}
    />
  );
}

/**
 * /profiles, the profile list (IHM-49, IHM-50, SEN-37, SEN-41, CA-IHM-12, CL-IHM-25): the evaluated
 * pairs and the verdicts chance alone would produce, the last parameter change, the active
 * filter with the total, then the profiles that the filter keeps, a page at a time
 * (IHM-18), by player then type, whatever their verdict, each linked to its detail. An
 * empty list says why and how to fill it (IHM-56). The method notice closes the screen.
 */
export function ProfileList({ screen }: ScreenProps): ReactNode {
  const { query } = screen;
  const isFiltered =
    query.verdict !== null || query.playerId !== null || query.eventTypeId !== null;
  return (
    <>
      <PageHeader
        title={<GlossaryTerm term="sensitivityProfile" label={sentence('interface.profiles')} />}
      />
      <CalculationFacts screen={screen} />
      <Summary screen={screen} />
      <PagedList
        label={sentence('interface.profiles')}
        filter={{
          path: paths.profiles(),
          fields: filterFields(screen),
          applyLabel: sentence('sensitivity.showProfiles'),
          ...(isFiltered && { resetLabel: sentence('interface.clearFilters') }),
        }}
        items={listItems(screen.lines)}
        emptyState={
          <EmptyState
            title={sentence('sensitivity.noProfileToShow')}
            reason={sentence(
              isFiltered ? 'sensitivity.noProfileMatches' : 'sensitivity.noProfileYet',
            )}
          />
        }
        pagination={
          (query.page > FIRST_PAGE || screen.hasNextPage) && <ProfilePages screen={screen} />
        }
      />
      <MethodNotice href={paths.method()} />
    </>
  );
}
