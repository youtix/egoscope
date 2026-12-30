import { render, screen, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

import { toEpochMs, toIsoDate } from '@/lib/time';

import { CoverageSection, ImportsSection } from './backtest-block-sections';

import type { TypeCoverageEntry } from '@/lib/backtests';
import type { ImportHistoryEntry } from '@/lib/imports';

vi.mock(import('./backtest-block-actions'), () => ({
  acceptProposal: vi.fn(),
  requestBacktest: vi.fn(),
  updateRequest: vi.fn(),
}));

const IMPORTED_AT = toEpochMs(Date.UTC(2026, 10, 18, 12));

/** The coverage of a type: one period under its first sheet version, or none. */
function entryOf(eventTypeId: string, name: string, isIncluded: boolean): TypeCoverageEntry {
  const period = {
    startOn: toIsoDate('2023-10-24'),
    endOn: toIsoDate('2025-06-30'),
    sheetVersionNumber: 1,
    origin: 'import',
    importId: 7,
    recordedAt: IMPORTED_AT,
  } as const;
  return {
    eventTypeId,
    name,
    coveredPeriods: isIncluded ? [period] : [],
    isIncluded,
    isCoveredUnderEarlierVersion: false,
    firstUncoveredOn: null,
  };
}

/** A saved import, numbered `sequenceNumber` for its player, of the request `requestId`. */
function importOf(importId: number, sequenceNumber: number, requestId: number): ImportHistoryEntry {
  return {
    importId,
    sequenceNumber,
    importedAt: IMPORTED_AT,
    backtestRequestId: requestId,
    requestReference: `REQ-2026-000${String(requestId)}`,
    mode: 'first_import',
    tally: {
      added: 5,
      addedWithWarning: 0,
      duplicatesNotAdded: 2,
      sourcesAttached: 1,
      ignored: 3,
      refused: 2,
      deletedByReplacement: 0,
    },
    truncationRecovered: false,
    recoveredEventCount: null,
  };
}

/** The name and the address of each link of the section named `name`. */
const linksOf = (name: string) =>
  within(screen.getByRole('region', { name }))
    .getAllByRole('link')
    .map((link) => [link.textContent, link.getAttribute('href')]);

describe('the sections of the backtest block', () => {
  it('[IHM-17] [BKT-10] leads from each type of the coverage, covered or not, to its sheet', () => {
    render(
      <CoverageSection
        coverage={[
          entryOf('media-storm', 'Media storm', true),
          entryOf('public-feud', 'Public feud', false),
        ]}
      />,
    );

    expect(linksOf('Coverage')).toStrictEqual([
      ['Media storm', '/types/media-storm'],
      ['Public feud', '/types/public-feud'],
    ]);
  });

  it('[IHM-17] [IMP-31] leads from each import of the history to its own request', () => {
    render(<ImportsSection imports={[importOf(41, 2, 5), importOf(17, 1, 3)]} zone="UTC" />);

    expect(linksOf('Import history')).toStrictEqual([
      ['Import 2 of Wed 18 Nov 2026, request REQ-2026-0005', '/backtests/5'],
      ['Import 1 of Wed 18 Nov 2026, request REQ-2026-0003', '/backtests/3'],
    ]);
  });
});
