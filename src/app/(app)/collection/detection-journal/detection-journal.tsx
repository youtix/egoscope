import { paths } from '@/lib/navigation';
import { formatZoneName, formatZoneStatement } from '@/lib/time';
import { EmptyState, LinkButton, PagedList, PageHeader, Pagination } from '@/lib/ui';
import { formatCount, sentence } from '@/lib/wording';

import { FIRST_PAGE, pageHref, PARAMS } from './params';
import { QualityIndicators } from './quality-indicators';
import { RunEntry } from './run-entry';

import type { JournalAddress } from './params';
import type { DetectionJournalScreen } from './queries';
import type { FilterField } from '@/lib/ui';
import type { ReactNode } from 'react';

type ScreenProps = Readonly<{ screen: DetectionJournalScreen }>;

/** The period of the filter, as the address wrote it, its days the owner's in the zone it names (IHM-49, TRV-72). */
function periodField(screen: DetectionJournalScreen): FilterField {
  const { values } = screen.address;
  return {
    kind: 'period',
    legend: sentence('interface.periodLegend'),
    hint: sentence('interface.periodDays', { zone: formatZoneName(screen.zone) }),
    from: { name: PARAMS.from, label: sentence('interface.periodFirstDay'), value: values.from },
    to: { name: PARAMS.to, label: sentence('interface.periodLastDay'), value: values.to },
  };
}

/**
 * Why the list of runs is empty, and what fills it (IHM-56): past the last page, the list
 * says so and links to the first one, the period kept (IHM-18); on the first page, it
 * blames the days that apply, or says that detection has not run yet.
 */
function EmptyJournal({ address }: Readonly<{ address: JournalAddress }>): ReactNode {
  const { page, period, values } = address;
  if (page > FIRST_PAGE) {
    return (
      <EmptyState
        title={sentence('detection.journalPageWithoutRun')}
        reason={sentence('detection.journalPageWithoutRunReason')}
        action={
          <LinkButton
            href={pageHref(values, FIRST_PAGE)}
            label={sentence('backtests.goToFirstPage')}
          />
        }
      />
    );
  }
  const isFiltered = period.from !== null || period.to !== null;
  return (
    <EmptyState
      title={sentence('detection.journalNoRuns')}
      reason={sentence(
        isFiltered ? 'detection.journalNoRunMatches' : 'detection.journalNothingRun',
      )}
    />
  );
}

/** The move to the page before and the page after, where there are any, with the number of the page shown (IHM-18). */
function RunPages({ screen }: ScreenProps): ReactNode {
  const { address, hasNextPage } = screen;
  const { page, values } = address;
  return (
    <Pagination
      label={sentence('detection.journalPages')}
      status={sentence('interface.pageNumber', { n: formatCount(page) })}
      {...(page > FIRST_PAGE && {
        previous: { href: pageHref(values, page - 1), label: sentence('interface.previousPage') },
      })}
      {...(hasNextPage && {
        next: { href: pageHref(values, page + 1), label: sentence('interface.nextPage') },
      })}
    />
  );
}

/**
 * /collection/detection-journal, the detection journal (DET-55, DET-56, DET-25,
 * CA-DET-33): the entries of the runs newest first, a page at a time, filtered by the
 * owner's days of a period, their instants in the zone that the screen names once at its
 * top (CL-IHM-04); then the quality indicators of that period once both of its days are
 * chosen. An empty list says why and which filter to clear (IHM-56).
 */
export function DetectionJournal({ screen }: ScreenProps): ReactNode {
  const { address, entries, hasNextPage, zone } = screen;
  const { period, values } = address;
  // A day written in the address offers to clear it, even one that does not apply.
  const hasDays = values.from !== '' || values.to !== '';
  return (
    <>
      <PageHeader
        title={sentence('interface.detectionJournal')}
        description={formatZoneStatement(zone)}
      />
      <PagedList
        label={sentence('detection.journalRuns')}
        filter={{
          path: paths.detectionJournal(),
          fields: [periodField(screen)],
          applyLabel: sentence('detection.journalShowRuns'),
          ...(hasDays && { resetLabel: sentence('interface.clearFilters') }),
          ...(Object.keys(address.errors).length > 0 && {
            refusal: { title: sentence('interface.filtersNotApplied'), errors: address.errors },
          }),
        }}
        items={entries.map((entry) => ({
          key: String(entry.id),
          content: <RunEntry entry={entry} zone={zone} />,
        }))}
        emptyState={<EmptyJournal address={address} />}
        pagination={(address.page > FIRST_PAGE || hasNextPage) && <RunPages screen={screen} />}
      />
      <QualityIndicators indicators={screen.indicators} period={period} />
    </>
  );
}
