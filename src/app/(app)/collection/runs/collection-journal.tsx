import { paths } from '@/lib/navigation';
import { formatZoneName, formatZoneStatement } from '@/lib/time';
import { EmptyState, PagedList, PageHeader, Pagination } from '@/lib/ui';
import { formatCount, sentence, valueLabel } from '@/lib/wording';

import { FIRST_PAGE, listHref, ORIGIN_CHOICES, PARAMS, WITH_CATCH_UP } from './address';
import { RunEntry } from './run-entry';

import type { OriginChoice } from './address';
import type { JournalScreen } from './queries';
import type { FilterField } from '@/lib/ui';
import type { ReactNode } from 'react';

type ScreenProps = Readonly<{ screen: JournalScreen }>;

/** The label of a choice of the origin filter: an origin, or the catch-up mark (CL-COL-07). */
function originLabel(choice: OriginChoice): string {
  return choice === WITH_CATCH_UP
    ? sentence('collection.journalWithCatchUp')
    : valueLabel('CollectionRunOrigin', choice);
}

/** The fields of the filter, as the address wrote them (COL-49, CL-COL-07, IHM-49). */
function filterFields({ screen }: ScreenProps): readonly FilterField[] {
  const { values } = screen.address;
  return [
    {
      kind: 'choice',
      name: PARAMS.source,
      label: sentence('collection.journalSource'),
      options: [
        { value: '', label: sentence('collection.journalAllSources') },
        ...screen.sources.map((source) => ({ value: String(source.id), label: source.outletName })),
      ],
      value: values.source,
    },
    {
      kind: 'choice',
      name: PARAMS.origin,
      label: sentence('collection.journalOrigin'),
      options: [
        { value: '', label: sentence('collection.journalAllOrigins') },
        ...ORIGIN_CHOICES.map((choice) => ({ value: choice, label: originLabel(choice) })),
      ],
      value: values.origin,
    },
    {
      kind: 'period',
      legend: sentence('interface.periodLegend'),
      hint: sentence('interface.periodDays', { zone: formatZoneName(screen.zone) }),
      from: { name: PARAMS.from, label: sentence('interface.periodFirstDay'), value: values.from },
      to: { name: PARAMS.to, label: sentence('interface.periodLastDay'), value: values.to },
    },
  ];
}

/** The move between the slices of the journal (IHM-18), with the number of the slice shown. */
function JournalPages({ screen }: ScreenProps): ReactNode {
  const { address, hasNextPage } = screen;
  const { page, values } = address;
  if (page === FIRST_PAGE && !hasNextPage) {
    return null;
  }
  return (
    <Pagination
      label={sentence('collection.journalPages')}
      status={sentence('interface.pageNumber', { n: formatCount(page) })}
      {...(page > FIRST_PAGE
        ? {
            previous: {
              href: listHref(values, page - 1),
              label: sentence('interface.previousPage'),
            },
          }
        : {})}
      {...(hasNextPage
        ? { next: { href: listHref(values, page + 1), label: sentence('interface.nextPage') } }
        : {})}
    />
  );
}

/**
 * The collection journal (COL-48, COL-49): its entries newest first, a slice at a time,
 * filtered by source, by origin or the catch-up mark and by the owner's days of a period,
 * their instants in the zone that the screen states once at its top (CL-IHM-04). A refused
 * filter says why beside its field; an empty journal says why and what fills it (IHM-56).
 */
export function CollectionJournal({ screen }: ScreenProps): ReactNode {
  const { address, zone } = screen;
  const { values } = address;
  const isFiltered =
    values.source !== '' ||
    values.origin !== '' ||
    values.from !== '' ||
    values.to !== '' ||
    address.page !== FIRST_PAGE;
  const names = new Map(screen.sources.map((source) => [source.id, source.outletName]));
  return (
    <>
      <PageHeader
        title={sentence('interface.collectionJournal')}
        description={formatZoneStatement(zone)}
      />
      <PagedList
        label={sentence('collection.journalRuns')}
        filter={{
          path: paths.collectionRuns(),
          fields: filterFields({ screen }),
          applyLabel: sentence('collection.journalShowRuns'),
          ...(isFiltered && { resetLabel: sentence('interface.clearFilters') }),
          ...(Object.keys(address.errors).length > 0 && {
            refusal: { title: sentence('interface.filtersNotApplied'), errors: address.errors },
          }),
        }}
        items={screen.entries.map((entry) => ({
          key: String(entry.taskRunId),
          content: <RunEntry entry={entry} zone={zone} names={names} />,
        }))}
        emptyState={
          <EmptyState
            title={sentence('collection.journalNoRun')}
            reason={sentence(
              isFiltered ? 'collection.journalNoRunMatches' : 'collection.journalNothingRun',
            )}
          />
        }
        pagination={<JournalPages screen={screen} />}
      />
    </>
  );
}
