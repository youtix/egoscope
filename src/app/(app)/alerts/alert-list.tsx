import { paths } from '@/lib/navigation';
import { AlertLine } from '@/lib/screen-parts';
import { formatZoneName, formatZoneStatement } from '@/lib/time';
import { Card, EmptyState, FilterForm, PageHeader } from '@/lib/ui';
import { definition, formatCount, label, sentence, valueLabel } from '@/lib/wording';

import { PARAMS, VERDICT_LEVELS } from './schema';

import type { AlertsScreen, FilterOption } from './queries';
import type { AlertSheetLine } from '@/lib/alerts';
import type { FilterField } from '@/lib/ui';
import type { ComponentProps, ReactNode } from 'react';

type ScreenProps = Readonly<{ screen: AlertsScreen }>;

/** A choice of the filter: its parameter, its label, the label of the option that applies none, its options and the value applied, null for none. */
type Choice = Readonly<{
  name: string;
  label: string;
  every: string;
  options: readonly FilterOption[];
  value: string | null;
}>;

/** The field of a choice: the option that applies none first, then one per option, the value that the address applies selected. */
function choiceField({ name, label: words, every, options, value }: Choice): FilterField {
  return {
    kind: 'choice',
    name,
    label: words,
    options: [
      { value: '', label: every },
      ...options.map((option) => ({ value: option.id, label: option.name })),
    ],
    value: value ?? '',
  };
}

/** The fields of the filter, as the address applies them: player, type, verdict at issue, period and late sheets (IHM-33, IHM-49). */
function filterFields({ address, players, types, zone }: AlertsScreen): readonly FilterField[] {
  const { query, days } = address;
  return [
    choiceField({
      name: PARAMS.player,
      label: definition('followedPlayer').label,
      every: sentence('sensitivity.allPlayers'),
      options: players,
      value: query.playerId,
    }),
    choiceField({
      name: PARAMS.type,
      label: definition('eventType').label,
      every: sentence('sensitivity.allTypes'),
      options: types,
      value: query.eventTypeId,
    }),
    choiceField({
      name: PARAMS.verdict,
      label: definition('verdict').label,
      every: sentence('sensitivity.allVerdicts'),
      options: VERDICT_LEVELS.map((level) => ({
        id: level,
        name: valueLabel('VerdictLevel', level),
      })),
      value: query.verdict,
    }),
    {
      kind: 'period',
      legend: sentence('interface.periodLegend'),
      hint: sentence('interface.periodDays', { zone: formatZoneName(zone) }),
      from: { name: PARAMS.from, label: sentence('interface.periodFirstDay'), value: days.from },
      to: { name: PARAMS.to, label: sentence('interface.periodLastDay'), value: days.to },
    },
    {
      kind: 'flag',
      name: PARAMS.late,
      label: sentence('alerts.lateSheetsOnly'),
      checked: query.lateOnly,
    },
  ];
}

/** The filter of the history, with the link that clears it while it applies, and the days of the address that were refused. */
function HistoryFilter({ screen }: ScreenProps): ReactNode {
  const { errors } = screen.address;
  return (
    <FilterForm
      label={sentence('interface.alerts')}
      path={paths.alerts()}
      fields={filterFields(screen)}
      applyLabel={sentence('alerts.showSheets')}
      {...(screen.isFiltered && { resetLabel: sentence('interface.clearFilters') })}
      {...(Object.keys(errors).length > 0 && {
        refusal: { title: sentence('interface.filtersNotApplied'), errors },
      })}
    />
  );
}

/**
 * For each line, whether it writes the label of each term plain: the first line of the
 * screen that shows a term, whatever its section, opens its definition (IHM-15, CL-IHM-26).
 */
function plainTerms(
  lines: readonly AlertSheetLine[],
): (line: AlertSheetLine) => ComponentProps<typeof AlertLine>['plain'] {
  const [first] = lines;
  const verdict = lines.find(({ issuedProfile }) => issuedProfile !== null);
  const gap = lines.find(({ outcomes }) => outcomes.some((outcome) => outcome.gap !== null));
  const category = lines.find(({ outcomes }) =>
    outcomes.some((outcome) => outcome.category !== null),
  );
  return (line) => ({
    followedPlayer: line !== first,
    eventType: line !== first,
    verdict: line !== verdict,
    normalizedGap: line !== gap,
    caseCategory: line !== category,
  });
}

/** The three sections of the history: open, closed and canceled, each in the order that the read gives (CL-IHM-22, CL-IHM-27). */
function Sections({ screen }: ScreenProps): ReactNode {
  const { history, zone } = screen;
  const sections = [
    { status: 'open', lines: history.open, empty: 'alerts.noOpenSheet' },
    { status: 'closed', lines: history.closed, empty: 'alerts.noClosedSheet' },
    { status: 'canceled', lines: history.canceled, empty: 'alerts.noCanceledSheet' },
  ] as const;
  const plainOf = plainTerms(sections.flatMap(({ lines }) => lines));
  return sections.map(({ status, lines, empty }) => (
    <Card key={status} title={label('AlertSheetStatus', status)}>
      {lines.length === 0 ? (
        <p className="text-ink-muted">{sentence(empty)}</p>
      ) : (
        <ol aria-label={label('AlertSheetStatus', status)} className="flex flex-col gap-4">
          {lines.map((line) => (
            <li key={line.number} className="border-t border-line pt-4 first:border-t-0 first:pt-0">
              <AlertLine
                line={line}
                zone={zone}
                plain={plainOf(line)}
                sheetPath={paths.alertSheet}
                isFull
              />
            </li>
          ))}
        </ol>
      )}
    </Card>
  ));
}

/** The sheets shown over the total of the history, or the total alone while no filter applies (IHM-49). */
function Count({ shown, screen }: ScreenProps & Readonly<{ shown: number }>): ReactNode {
  const total = formatCount(screen.total);
  return (
    <p className="font-medium">
      {screen.isFiltered
        ? sentence('alerts.sheetsShown', { k: formatCount(shown), total })
        : sentence('alerts.sheetTotal', { total })}
    </p>
  );
}

/** Why no sheet shows: the history holds none yet, or the filters keep none of its sheets (IHM-56). */
function NoSheet({ hasSheets }: Readonly<{ hasSheets: boolean }>): ReactNode {
  return hasSheets ? (
    <EmptyState
      title={sentence('alerts.noSheetToShow')}
      reason={sentence('alerts.noSheetMatches')}
    />
  ) : (
    <EmptyState
      title={sentence('tracking.noAlertSheetYet')}
      reason={sentence('interface.noAlertYet')}
    />
  );
}

/**
 * /alerts, the alert history (IHM-33, ALE-28): its filters by player, type, verdict at
 * issue, period and late mark, the sheets they keep over the total (IHM-49), then those
 * sheets in three sections, open, closed and canceled, each line leading to its sheet; or
 * why there is none (IHM-56). The dates are in the zone that the screen names once at its
 * top (CL-TRV-02). It offers no action on a sheet but to open it (CA-ALE-16).
 */
export function AlertList({ screen }: ScreenProps): ReactNode {
  const { open, closed, canceled } = screen.history;
  const shown = open.length + closed.length + canceled.length;
  return (
    <>
      <PageHeader
        title={sentence('interface.alerts')}
        description={formatZoneStatement(screen.zone)}
      />
      <HistoryFilter screen={screen} />
      <Count shown={shown} screen={screen} />
      {shown === 0 ? <NoSheet hasSheets={screen.total > 0} /> : <Sections screen={screen} />}
    </>
  );
}
