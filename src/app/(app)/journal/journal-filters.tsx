import { paths } from '@/lib/navigation';
import { formatZoneName, formatZoneStatement } from '@/lib/time';
import { Button, EmptyState, LinkButton, PagedList, PageHeader, Pagination } from '@/lib/ui';
import { formatCount, sentence, valueLabel } from '@/lib/wording';

import { JournalEntry, JournalPass, OneEntry } from './journal-entry';
import { exportHref, listHref, PARAMS } from './schema';

import type { JournalItem, JournalListScreen, JournalScreen } from './queries';
import type { FilterField, ListItem } from '@/lib/ui';
import type { ReactNode } from 'react';

type ListProps = Readonly<{ screen: JournalListScreen }>;

/** The fields of the filter, as the address wrote them (IHM-38, IHM-49). */
function filterFields(screen: JournalListScreen): readonly FilterField[] {
  const { values } = screen.address;
  return [
    {
      kind: 'choice',
      name: PARAMS.category,
      label: sentence('crossCutting.journalCategory'),
      options: [
        { value: '', label: sentence('crossCutting.journalAllCategories') },
        ...screen.categories.map((category) => ({
          value: category,
          label: valueLabel('JournalEntryCategory', category),
        })),
      ],
      value: values.category,
    },
    {
      kind: 'period',
      legend: sentence('interface.periodLegend'),
      hint: sentence('interface.periodDays', { zone: formatZoneName(screen.zone) }),
      from: { name: PARAMS.from, label: sentence('interface.periodFirstDay'), value: values.from },
      to: { name: PARAMS.to, label: sentence('interface.periodLastDay'), value: values.to },
    },
    {
      kind: 'flag',
      name: PARAMS.details,
      label: sentence('crossCutting.journalShowDetails'),
      checked: values.details,
    },
  ];
}

/** The items of the list: each entry, and each pass with its runs, the first pass's term opening its definition (IHM-15). */
function listItems(items: readonly JournalItem[], zone: string): readonly ListItem[] {
  const firstPass = items.findIndex((item) => item.kind === 'pass');
  return items.map((item, index) =>
    item.kind === 'entry'
      ? {
          key: `entry-${String(item.entry.id)}`,
          content: <JournalEntry entry={item.entry} zone={zone} />,
        }
      : {
          key: `pass-${item.passId}`,
          content: <JournalPass runs={item.runs} zone={zone} plainTerm={index !== firstPass} />,
        },
  );
}

/**
 * The export of the filtered period as a text file (TRV-49), with the technical details
 * when they are shown (TRV-44); unavailable, and saying why, until both days are chosen.
 */
function ExportControl({ screen }: ListProps): ReactNode {
  const { period, values } = screen.address;
  const href = exportHref(period, values.details);
  const label = sentence('crossCutting.journalExportPeriod');
  return href === null ? (
    <Button label={label} disabledReason={sentence('crossCutting.journalExportNeedsDays')} />
  ) : (
    <LinkButton href={href} label={label} />
  );
}

/**
 * The move between pages (IHM-18): the next page after the cursor of this one, and back to
 * the newest entries once the owner has moved, with the count of entries shown.
 */
function JournalPages({ screen }: ListProps): ReactNode {
  const { address, next, shownCount } = screen;
  if (next === null && address.after === null) {
    return null;
  }
  return (
    <Pagination
      label={sentence('crossCutting.journalPages')}
      status={sentence('crossCutting.journalEntriesShown', { n: formatCount(shownCount) })}
      {...(address.after === null
        ? {}
        : {
            previous: {
              href: listHref(address.values),
              label: sentence('crossCutting.journalNewestEntries'),
            },
          })}
      {...(next === null
        ? {}
        : {
            next: { href: listHref(address.values, next), label: sentence('interface.nextPage') },
          })}
    />
  );
}

/**
 * /journal, the activity journal (IHM-38): its entries newest first, a page at a time,
 * filtered by category and by the owner's days of a period, their instants in the zone
 * that the screen names once at its top (CL-TRV-02, TRV-24); each entry in plain words
 * with its level (TRV-42), the runs of one pass together (TRV-26), and the export of the
 * period (TRV-49). An empty list says why and which filter to clear (IHM-56).
 */
function JournalList({ screen }: ListProps): ReactNode {
  const { address, zone } = screen;
  const { values } = address;
  // A category, a day of the period or a later page narrows the list; the technical details
  // only add to each entry.
  const isFiltered =
    values.category !== '' || values.from !== '' || values.to !== '' || address.after !== null;
  return (
    <>
      <PageHeader
        title={sentence('interface.activityJournal')}
        description={formatZoneStatement(zone)}
        actions={<ExportControl screen={screen} />}
      />
      <PagedList
        label={sentence('crossCutting.journalEntries')}
        filter={{
          path: paths.journal(),
          fields: filterFields(screen),
          applyLabel: sentence('crossCutting.journalShowEntries'),
          ...(isFiltered && { resetLabel: sentence('interface.clearFilters') }),
          ...(Object.keys(address.errors).length > 0 && {
            refusal: {
              title: sentence('interface.filtersNotApplied'),
              errors: address.errors,
            },
          }),
        }}
        items={listItems(screen.items, zone)}
        emptyState={
          <EmptyState
            title={sentence('crossCutting.journalNoEntries')}
            reason={sentence(
              isFiltered
                ? 'crossCutting.journalNoEntryMatches'
                : 'crossCutting.journalNothingWritten',
            )}
          />
        }
        pagination={<JournalPages screen={screen} />}
      />
    </>
  );
}

/** What /journal shows: one entry when the address names it (IHM-51), the list otherwise. */
export function JournalScreenView({ screen }: Readonly<{ screen: JournalScreen }>): ReactNode {
  return screen.kind === 'entry' ? <OneEntry screen={screen} /> : <JournalList screen={screen} />;
}
