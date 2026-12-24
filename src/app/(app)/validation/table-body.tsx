import { paths } from '@/lib/navigation';
import { EmptyState, FilterForm, GlossaryTerm, LinkButton } from '@/lib/ui';
import { definition, formatCount, sentence, valueLabel } from '@/lib/wording';

import { Group } from './case-set-figures';
import { PARAMS } from './schema';
import { ValidationRowBlock } from './validation-row';

import type { RowDisplayParams } from './case-set-figures';
import type { NamedItem, RowSubject, ScreenRow, ValidationScreen } from './queries';
import type { CaseSetValues } from '@/lib/stats-engine';
import type { FilterField } from '@/lib/ui';
import type { ReactNode } from 'react';

type TableBodyProps = Pick<
  ValidationScreen,
  'query' | 'rows' | 'total' | 'players' | 'types' | 'display'
>;

/** The options of a choice of the filter: the one that applies none first, then one per item. */
const optionsOf = (every: string, items: readonly NamedItem[]) => [
  { value: '', label: every },
  ...items.map(({ id, name }) => ({ value: id, label: name })),
];

/** The fields of the filter, the player and the type, each label opening its term's definition (IHM-15, CL-IHM-26). */
function filterFields({ query, players, types }: TableBodyProps): readonly FilterField[] {
  return [
    {
      kind: 'choice',
      name: PARAMS.player,
      label: definition('followedPlayer').label,
      term: 'followedPlayer',
      options: optionsOf(sentence('sensitivity.allPlayers'), players),
      value: query.playerId ?? '',
    },
    {
      kind: 'choice',
      name: PARAMS.type,
      label: definition('eventType').label,
      term: 'eventType',
      options: optionsOf(sentence('sensitivity.allTypes'), types),
      value: query.eventTypeId ?? '',
    },
  ];
}

/** The name of the item of `items` whose identifier is `id`, null for none. */
const nameIn = (items: readonly NamedItem[], id: string | null): string | null =>
  items.find((item) => item.id === id)?.name ?? null;

/**
 * The active filter, the rows it shows and the total they are taken from (IHM-35), both
 * counted with the overall row and its sub-rows; and, when the player and the type chosen
 * have no row together, the sentence that says so.
 */
function ActiveFilter({ query, rows, total, players, types }: TableBodyProps): ReactNode {
  const player = nameIn(players, query.playerId);
  const type = nameIn(types, query.eventTypeId);
  const isPair = player !== null && type !== null;
  const filter = isPair
    ? sentence('sensitivity.activeFilters', { filters: player, filter: type })
    : (player ?? type);
  return (
    filter !== null && (
      <>
        <p className="font-medium">
          {sentence('tracking.filteredRows', {
            filter,
            k: formatCount(rows.length),
            total: formatCount(total),
          })}
        </p>
        {isPair && rows.every(({ subject }) => subject.scope !== 'player_type_pair') && (
          <p>{sentence('tracking.noPairRow', { player, type })}</p>
        )}
      </>
    )
  );
}

const caseCount = ({ categoryCounts }: CaseSetValues): number =>
  categoryCounts.withForecast + categoryCounts.noForecast;

/** Whether the overall row, which holds every case of the table, counts none but cases that await their game or cannot be measured (CL-SUI-02, CL-SUI-20). */
function isWithoutMeasuredCase({ row }: ScreenRow): boolean {
  const { recordedAfterTipOff, excluded, exit, entry, measuredGameChange } = row.separateCounts;
  const counted = [
    caseCount(row),
    caseCount(row.latePart),
    recordedAfterTipOff,
    excluded,
    exit.count,
    entry.count,
    measuredGameChange.count,
  ];
  return row.scope === 'overall' && counted.every((count) => count === 0);
}

/** The name of a row, as the screen writes it. */
function rowName(subject: RowSubject): string {
  switch (subject.scope) {
    case 'overall': {
      return valueLabel('ValidationRowScope', 'overall');
    }
    case 'overall_subrow': {
      return valueLabel('OverallSubrowKind', subject.subrowKind);
    }
    case 'type': {
      return subject.type.name;
    }
    case 'player': {
      return subject.player.name;
    }
    case 'player_type_pair': {
      return sentence('tracking.pairName', {
        player: subject.player.name,
        type: subject.type.name,
      });
    }
  }
}

/** The link of a row (IHM-35): a type's to its general trend, a player's to his page, a pair's to its profile once it is stored; the overall row and its sub-rows open nothing. */
function RowLink({ subject }: Readonly<{ subject: RowSubject }>): ReactNode {
  switch (subject.scope) {
    case 'overall':
    case 'overall_subrow': {
      return null;
    }
    case 'type': {
      return (
        <LinkButton
          href={paths.generalTrend(subject.type.id)}
          label={sentence('sensitivity.openGeneralTrend')}
        />
      );
    }
    case 'player': {
      return (
        <LinkButton
          href={paths.player(subject.player.id)}
          label={sentence('interface.playerPage')}
        />
      );
    }
    case 'player_type_pair': {
      return (
        subject.hasProfile && (
          <LinkButton
            href={paths.profile(subject.player.id, subject.type.id)}
            label={sentence('sensitivity.openProfile', { type: subject.type.name })}
          />
        )
      );
    }
  }
}

/** The late sheets that correspond to the cases of a row, each a link to its sheet, nothing without one (IHM-35, ALE-24). */
function LateSheets({
  numbers,
  plain,
}: Readonly<{ numbers: readonly number[]; plain: boolean }>): ReactNode {
  return (
    numbers.length > 0 && (
      <Group
        level="h3"
        title={
          <GlossaryTerm term="lateSheet" label={sentence('tracking.lateSheets')} plain={plain} />
        }
      >
        <ul className="flex flex-wrap gap-2">
          {numbers.map((number) => (
            <li key={number}>
              <LinkButton
                href={paths.alertSheet(number)}
                label={sentence('tracking.sheetNumber', { n: formatCount(number) })}
              />
            </li>
          ))}
        </ul>
      </Group>
    )
  );
}

/**
 * The rows of one part of the table under its heading, nothing without a row. The overall
 * row, which is first and which no filter leaves out, opens the definitions of the rows'
 * terms, and every other row writes them plain (IHM-15, CL-IHM-26).
 */
function RowsPart({
  id,
  title,
  rows,
  display,
}: Readonly<{
  id: string;
  title: string;
  rows: readonly ScreenRow[];
  display: RowDisplayParams;
}>): ReactNode {
  return (
    rows.length > 0 && (
      <section aria-labelledby={id} className="flex flex-col gap-2">
        <h2 id={id} className="text-lg font-semibold">
          {title}
        </h2>
        <ul className="flex flex-col">
          {rows.map(({ row, subject, lateSheetNumbers }) => {
            const name = rowName(subject);
            const isPlain = subject.scope !== 'overall';
            return (
              <li key={JSON.stringify(subject)} className="border-t border-line py-2">
                <ValidationRowBlock row={row} name={name} plain={isPlain} {...display}>
                  <RowLink subject={subject} />
                  <LateSheets numbers={lateSheetNumbers} plain={isPlain} />
                </ValidationRowBlock>
              </li>
            );
          })}
        </ul>
      </section>
    )
  );
}

/**
 * The validation table under its head (IHM-35, SUI-23 to SUI-28): the filter by player and
 * type, and while one applies the active filter with the total; why the table is empty while
 * it holds no measured tracked case (IHM-56); the rows as expandable blocks, in the order of
 * the table; then the archived part, the rows of the withdrawn types and players (CL-SUI-11).
 * It concludes nothing beyond the assessments of the rows and proposes no stop (SUI-29).
 */
export function TableBody(props: TableBodyProps): ReactNode {
  const { query, rows, display } = props;
  const isFiltered = query.playerId !== null || query.eventTypeId !== null;
  return (
    <>
      <FilterForm
        label={sentence('interface.validationTable')}
        path={paths.validationTable()}
        fields={filterFields(props)}
        applyLabel={sentence('tracking.showRows')}
        {...(isFiltered && { resetLabel: sentence('interface.clearFilters') })}
      />
      <ActiveFilter {...props} />
      {rows.some((line) => isWithoutMeasuredCase(line)) && (
        <EmptyState
          title={sentence('tracking.noMeasuredCaseYet')}
          reason={sentence('tracking.noMeasuredCaseReason')}
        />
      )}
      <RowsPart
        id="validation-current-rows"
        title={sentence('tracking.currentRows')}
        rows={rows.filter(({ row }) => !row.archived)}
        display={display}
      />
      <RowsPart
        id="validation-archived-rows"
        title={sentence('sensitivity.archived')}
        rows={rows.filter(({ row }) => row.archived)}
        display={display}
      />
    </>
  );
}
