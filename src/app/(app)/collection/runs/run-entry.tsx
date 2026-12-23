import { paths } from '@/lib/navigation';
import { formatDuration, formatInstant, toEpochMs } from '@/lib/time';
import { Card, DefinitionList, Table, TextLink } from '@/lib/ui';
import { formatCount, formatDaysDuration, sentence, valueLabel } from '@/lib/wording';

import type { CollectionCounters, CollectionRun, RunIncident, SourceRead } from '@/lib/collection';
import type { DefinitionItem, TableColumn, TableRow } from '@/lib/ui';
import type { SentenceKey } from '@/lib/wording';
import type { ReactNode } from 'react';

type EntryProps = Readonly<{
  entry: CollectionRun;
  zone: string;
  /** The outlet name of every source, by identifier. */
  names: ReadonlyMap<number, string>;
}>;

/** The counters of a source read or of a run, in the order of COL-48, with their column headers. */
const COUNTERS = [
  ['itemsRead', 'collection.journalItemsRead'],
  ['newArticles', 'collection.journalNewArticles'],
  ['duplicates', 'collection.journalDuplicates'],
  ['tooOld', 'collection.journalTooOld'],
  ['incomplete', 'collection.journalIncomplete'],
  ['unsupportedLanguage', 'collection.journalUnsupportedLanguage'],
  ['dateAnomalies', 'collection.journalDateAnomalies'],
] as const satisfies readonly (readonly [keyof CollectionCounters, SentenceKey])[];

const SOURCE_COLUMN = 'source';

/** A source read that failed, with its reason. */
type FailedRead = Extract<SourceRead, Readonly<{ outcome: 'failure' }>>;

const isFailed = (read: SourceRead): read is FailedRead => read.outcome === 'failure';

/** A stored instant in the short form, in the zone that the screen states once (CL-IHM-04). */
function shortInstant(date: Date, zone: string): string {
  return formatInstant(toEpochMs(date.getTime()), zone, 'short');
}

/** The outlet name of the source `id`; every source of an entry is a row of `press_sources`. */
function nameOf(names: ReadonlyMap<number, string>, id: number): string {
  const name = names.get(id);
  if (name === undefined) {
    throw new Error(
      `The collection journal names the source ${String(id)}, which it does not list.`,
    );
  }
  return name;
}

/** A list of lines, each a text. */
function Lines({ lines }: Readonly<{ lines: readonly string[] }>): ReactNode {
  return (
    <ul className="space-y-1">
      {lines.map((line) => (
        <li key={line}>{line}</li>
      ))}
    </ul>
  );
}

/** What the run did to an incident: opened it, closed it after how long, or both (COL-48, CL-COL-05). */
function incidentState({
  openedDuringRun,
  closedDuringRun,
  openedAt,
  closedAt,
}: RunIncident): string {
  if (closedAt === null || !closedDuringRun) {
    return sentence('collection.journalIncidentOpened');
  }
  return openedDuringRun
    ? sentence('collection.journalIncidentOpenedAndClosed')
    : sentence('collection.journalIncidentClosed', {
        duration: formatDuration(closedAt - openedAt),
      });
}

/** The incidents of the run, each named, with its source when it has one, and what the run did to it. */
function incidentItems(entry: CollectionRun, names: ReadonlyMap<number, string>): DefinitionItem[] {
  return entry.incidents.map((incident) => {
    const kind = valueLabel('IncidentKind', incident.kind);
    return {
      key: `incident-${String(incident.incidentId)}`,
      term:
        incident.pressSourceId === null
          ? kind
          : sentence('collection.journalSourceIncident', {
              incident: kind,
              outlet: nameOf(names, incident.pressSourceId),
            }),
      details: incidentState(incident),
    };
  });
}

/** The parts of an entry that only some runs have: catch-up, failures, gaps and incidents. */
function occasionalFacts(entry: CollectionRun, props: EntryProps): DefinitionItem[] {
  const { zone, names } = props;
  const failures = entry.reads.filter(isFailed).map((read) => ({
    key: `failure-${String(read.pressSourceId)}`,
    term: read.outletName,
    details: valueLabel('SourceReadFailureReason', read.failureReason),
  }));
  const gaps = entry.gaps.map((gap) => ({
    key: `gap-${String(gap.id)}`,
    term: nameOf(names, gap.pressSourceId),
    details: sentence('collection.journalFromTo', {
      start: shortInstant(gap.gapStartAt, zone),
      end: shortInstant(gap.gapEndAt, zone),
    }),
  }));
  const incidents = incidentItems(entry, names);
  const catchUp = entry.catchUp.map((read) =>
    sentence('collection.journalCatchUpSource', {
      outlet: read.outletName,
      // In days, hours and minutes: the age adds to the maximum age, in whole days, the time
      // before the run since the reference instant, which the entry must not drop (CL-COL-07).
      age: formatDaysDuration(read.admittedAgeMs),
    }),
  );
  return [
    ...(entry.withCatchUp
      ? [{ term: sentence('collection.journalWithCatchUp'), details: <Lines lines={catchUp} /> }]
      : []),
    ...(failures.length > 0
      ? [
          {
            term: sentence('collection.journalFailedSources'),
            details: <DefinitionList items={failures} />,
          },
        ]
      : []),
    ...(gaps.length > 0
      ? [{ term: sentence('collection.journalGaps'), details: <DefinitionList items={gaps} /> }]
      : []),
    ...(incidents.length > 0
      ? [
          {
            term: sentence('collection.journalIncidents'),
            details: <DefinitionList items={incidents} />,
          },
        ]
      : []),
  ];
}

/** The cells of the counters of a read or of the run's totals. */
function counterCells(counters: CollectionCounters): Record<string, string> {
  return Object.fromEntries(COUNTERS.map(([key]) => [key, formatCount(counters[key])]));
}

/** The counters of each source the run read, then the run's totals (COL-48). */
function CountersTable({ entry }: Readonly<{ entry: CollectionRun }>): ReactNode {
  const columns: TableColumn[] = [
    { key: SOURCE_COLUMN, header: sentence('collection.journalSource') },
    ...COUNTERS.map(([key, header]) => ({ key, header: sentence(header), numeric: true })),
  ];
  const rows: TableRow[] = [
    ...entry.reads.map((read) => ({
      key: `read-${String(read.pressSourceId)}`,
      cells: { [SOURCE_COLUMN]: read.outletName, ...counterCells(read.counters) },
    })),
    {
      key: 'total',
      cells: {
        [SOURCE_COLUMN]: sentence('collection.journalTotal'),
        ...counterCells(entry.totals),
      },
    },
  ];
  return <Table caption={sentence('collection.journalCounters')} columns={columns} rows={rows} />;
}

/**
 * One entry of the collection journal, written for a non-specialist (COL-48, COL-49): its
 * start, which opens the run's detail, its end, its origin and the catch-up mark with the
 * sources and the age it admitted (CL-COL-07), each failed source with its reason in plain
 * words (CA-COL-25), the possible gaps it found (COL-46), the incidents it opened or closed,
 * and the counters of each source with the run's totals. Instants in the short form, in the
 * zone that the screen states once.
 */
export function RunEntry(props: EntryProps): ReactNode {
  const { entry, zone } = props;
  const title = sentence('collection.journalRunOf', {
    start: formatInstant(entry.startedAt, zone, 'short'),
  });
  return (
    <Card title={<TextLink href={paths.collectionRun(entry.taskRunId)} label={title} />}>
      <DefinitionList
        items={[
          {
            term: sentence('collection.journalEnded'),
            details:
              entry.finishedAt === null
                ? sentence('collection.journalStillRunning')
                : formatInstant(entry.finishedAt, zone, 'short'),
          },
          {
            term: sentence('collection.journalOrigin'),
            details: valueLabel('CollectionRunOrigin', entry.origin),
          },
          ...occasionalFacts(entry, props),
        ]}
      />
      <CountersTable entry={entry} />
    </Card>
  );
}
