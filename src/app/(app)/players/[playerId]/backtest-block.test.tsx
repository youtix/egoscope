import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import axe from 'axe-core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { coverage, get, isProfiled, proposedSupplements, requestsOfPlayer } from '@/lib/backtests';
import { history, remainingRefusals } from '@/lib/imports';
import { getParam } from '@/lib/params';
import { get as getPlayer } from '@/lib/players';
import { noQueryDatabase } from '@/lib/testing';
import { fixedClock, installFakeClock, toEpochMs, toIsoDate } from '@/lib/time';

import { BacktestBlock } from './backtest-block';
import { acceptProposal, requestBacktest, updateRequest } from './backtest-block-actions';

import type { BlockActionState } from './backtest-block-actions';
import type {
  PlayerRequest,
  RequestDetail,
  SupplementProposal,
  TypeCoverageEntry,
} from '@/lib/backtests';
import type { getDb } from '@/lib/db';
import type { ImportHistoryEntry, RemainingRefusal } from '@/lib/imports';
import type { PlayerDetail, PlayerStatus } from '@/lib/players';

const harness = vi.hoisted(() => ({ getDb: vi.fn<typeof getDb>() }));

vi.mock(import('@/lib/db'), async (importOriginal) => ({
  ...(await importOriginal()),
  getDb: harness.getDb,
}));
vi.mock(import('@/lib/backtests'), () => ({
  coverage: vi.fn(),
  get: vi.fn(),
  isProfiled: vi.fn(),
  proposedSupplements: vi.fn(),
  requestsOfPlayer: vi.fn(),
}));
vi.mock(import('@/lib/imports'), () => ({ history: vi.fn(), remainingRefusals: vi.fn() }));
vi.mock(import('@/lib/params'), () => ({ getParam: vi.fn() }));
vi.mock(import('@/lib/players'), async (importOriginal) => ({
  ...(await importOriginal()),
  get: vi.fn(),
}));
vi.mock(import('./backtest-block-actions'), () => ({
  acceptProposal: vi.fn(),
  requestBacktest: vi.fn(),
  updateRequest: vi.fn(),
}));

// The WCAG 2.2 A and AA rules, as the end-to-end watch runs them (CL-IHM-08).
const WCAG_22_AA = { runOnly: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'] };
const { db: DB } = noQueryDatabase();
const PLAYER_ID = '5f0c6a3e-9b1d-4c2a-8e7f-1a2b3c4d5e6f';
// The read, Friday 20 November 2026 at 00:30 in Paris, still the 19th in UTC: the day that
// ends an incomplete import's supplement is the owner's (BKT-06).
const AT = toEpochMs(Date.UTC(2026, 10, 19, 23, 30));
// The import, Thursday 19 November 2026 at 00:30 in Paris, still the 18th in UTC.
const IMPORTED_AT = toEpochMs(Date.UTC(2026, 10, 18, 23, 30));
const OFFLINE = 'Unavailable offline: connect to the internet to do this.';
const NO_REQUEST_POSSIBLE =
  'To request a backtest, first validate an event type that research can look for. Types derived from the calendar need no backtest.';
const STORM = { id: 'media-storm', name: 'Media storm' };
const FEUD = { id: 'public-feud', name: 'Public feud' };
const INJURY = { id: 'injury-return', name: 'Return from injury' };

const IMPORTED: PlayerRequest = {
  id: 3,
  reference: 'REQ-2026-0003',
  kind: 'initial',
  trigger: 'manual_action',
  origin: 'manual',
  status: 'imported',
  createdAt: toEpochMs(Date.UTC(2026, 10, 2, 9)),
};
const TO_DO: PlayerRequest = {
  id: 5,
  reference: 'REQ-2026-0005',
  kind: 'supplement',
  trigger: 'incomplete_import',
  origin: 'supplementary',
  status: 'to_do',
  createdAt: toEpochMs(Date.UTC(2026, 10, 5, 23, 30)),
};
const CANCELED: PlayerRequest = {
  ...IMPORTED,
  id: 2,
  reference: 'REQ-2026-0002',
  status: 'canceled',
};

/** The coverage of a type, by its periods: none, or each with its sheet version. */
function covered(
  { id, name }: Readonly<{ id: string; name: string }>,
  periods: readonly (readonly [startOn: string, endOn: string, version: number])[],
  isCoveredUnderEarlierVersion = false,
): TypeCoverageEntry {
  return {
    eventTypeId: id,
    name,
    coveredPeriods: periods.map(([startOn, endOn, sheetVersionNumber]) => ({
      startOn: toIsoDate(startOn),
      endOn: toIsoDate(endOn),
      sheetVersionNumber,
      origin: 'import',
      importId: 7,
      recordedAt: IMPORTED_AT,
    })),
    isIncluded: periods.length > 0,
    isCoveredUnderEarlierVersion,
    firstUncoveredOn: null,
  };
}

const COVERAGE = [
  covered(STORM, [['2023-10-24', '2025-06-30', 1]]),
  covered(FEUD, []),
  covered(
    INJURY,
    [
      ['2024-01-02', '2024-06-30', 1],
      ['2024-07-01', '2025-06-30', 2],
    ],
    true,
  ),
];
const IMPORT: ImportHistoryEntry = {
  importId: 7,
  sequenceNumber: 2,
  importedAt: IMPORTED_AT,
  backtestRequestId: 3,
  requestReference: 'REQ-2026-0003',
  mode: 'first_import',
  tally: {
    added: 5,
    addedWithWarning: 2,
    duplicatesNotAdded: 2,
    sourcesAttached: 1,
    ignored: 3,
    refused: 2,
    deletedByReplacement: 6,
  },
  truncationRecovered: false,
  recoveredEventCount: null,
};
const REFUSALS: readonly RemainingRefusal[] = [
  {
    position: 4,
    eventTypeAsRead: 'media-storm',
    dateAsRead: '2024-02-30',
    reason: 'public_date_nonexistent',
  },
  { position: 9, eventTypeAsRead: null, dateAsRead: null, reason: 'type_missing' },
];
const PLAYER_REF = { id: PLAYER_ID, displayName: 'Tobin Ashgrove' };
const OPEN = { id: 5, reference: 'REQ-2026-0005', created: false };
const typeProposal = (offer: SupplementProposal['offer']): SupplementProposal => ({
  player: PLAYER_REF,
  offer,
  proposal: 'type',
  eventType: FEUD,
});
const IMPORT_PROPOSAL: SupplementProposal = {
  player: PLAYER_REF,
  offer: { action: 'create' },
  proposal: 'incomplete_import',
  importId: 7,
  types: [
    { eventType: STORM, firstUncoveredOn: toIsoDate('2025-07-01') },
    { eventType: INJURY, firstUncoveredOn: null },
  ],
};

/** The player of the page, followed in `status`. */
function playerIn(status: PlayerStatus): PlayerDetail {
  return {
    id: PLAYER_ID,
    displayName: 'Tobin Ashgrove',
    currentTeamId: null,
    status,
    birthday: null,
    birthdayOrigin: null,
    addedAt: IMPORTED_AT,
    pauseSuggestionDeclinedAt: null,
    rowVersion: 1,
    variants: [],
  };
}

/** The request to do as `get` reads it, at the version `rowVersion`. */
function detailOf(rowVersion: number): RequestDetail {
  return {
    ...TO_DO,
    player: PLAYER_REF,
    rank: 1,
    deadline: { kind: 'player_not_found' },
    nextGame: null,
    lastCopiedAt: null,
    isCopiedTextStale: false,
    triggerEventTypeId: null,
    triggerImportId: 7,
    createdOn: toIsoDate('2026-11-06'),
    importedAt: null,
    cancellation: null,
    types: [],
    period: null,
    prompt: { text: '', producedAt: TO_DO.createdAt },
    rowVersion,
  };
}

/** What the reads give: a profiled paused player with his requests, coverage, import and proposals, unless `given` says otherwise. */
type Reads = Readonly<{
  player?: PlayerDetail | null;
  profiled?: boolean;
  requests?: readonly PlayerRequest[];
  coverage?: readonly TypeCoverageEntry[];
  imports?: readonly ImportHistoryEntry[];
  proposals?: readonly SupplementProposal[];
}>;

function reads(given: Reads = {}): void {
  vi.mocked(getPlayer).mockResolvedValue(
    given.player === undefined ? playerIn('paused') : given.player,
  );
  vi.mocked(isProfiled).mockResolvedValue(given.profiled ?? true);
  vi.mocked(requestsOfPlayer).mockResolvedValue(given.requests ?? [TO_DO, IMPORTED, CANCELED]);
  vi.mocked(coverage).mockResolvedValue(given.coverage ?? COVERAGE);
  vi.mocked(history).mockResolvedValue(given.imports ?? [IMPORT]);
  vi.mocked(remainingRefusals).mockResolvedValue(REFUSALS);
  vi.mocked(proposedSupplements).mockResolvedValue(given.proposals ?? []);
  vi.mocked(get).mockResolvedValue(detailOf(3));
}

async function shown(given: Reads = {}, playerId = PLAYER_ID) {
  reads(given);
  return render(await BacktestBlock({ playerId }));
}

/** The device losing its connection, as the browser says it. */
function goOffline(): void {
  vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
  act(() => {
    globalThis.dispatchEvent(new Event('offline'));
  });
}

async function violations(element: Element): Promise<readonly unknown[]> {
  const results = await axe.run(element, WCAG_22_AA);
  return results.violations;
}

const refused = (message: string): BlockActionState => ({ status: 'refused', message });
/** The texts of the cells of a row of a table. */
const cellsOf = (row: HTMLElement) =>
  within(row)
    .getAllByRole('cell')
    .map((cell) => cell.textContent);
const WAITS = 'Available once the current request is imported or canceled.';

describe('the backtest block', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    harness.getDb.mockResolvedValue({ ok: true, db: DB });
    vi.mocked(getParam).mockResolvedValue('Europe/Paris');
    return installFakeClock(fixedClock(AT));
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  describe('its request', () => {
    it('[IHM-56] [BKT-01] shows "No backtest yet" with why and "Request a backtest", without a choice of kind', async () => {
      const { container } = await shown({
        profiled: false,
        requests: [],
        coverage: [covered(STORM, [])],
        imports: [],
      });

      expect(screen.getByRole('heading', { name: 'No backtest yet' })).toBeVisible();
      expect(
        screen.getByText(
          'No research result has been imported for him yet, so no past event counts in his profiles. Request a backtest to look for them.',
        ),
      ).toBeVisible();
      // No choice of kind, and no section without content.
      expect([
        screen.queryByRole('radiogroup'),
        screen.queryByRole('heading', { name: 'Import history' }),
        screen.queryByRole('table', { name: 'Backtest requests' }),
        screen.queryByRole('region', { name: 'Proposed supplements' }),
      ]).toStrictEqual([null, null, null, null]);
      expect(await violations(container)).toStrictEqual([]);
    });

    it('[IHM-56] [BKT-01] asks the action for the request of a player without a backtest and shows its refusal', async () => {
      const user = userEvent.setup();
      vi.mocked(requestBacktest).mockResolvedValue(refused('The app could not do this now.'));
      const { container } = await shown({ profiled: false, requests: [], imports: [] });

      await user.click(screen.getByRole('button', { name: 'Request a backtest' }));

      expect(await screen.findByText('The app could not do this now.')).toBeVisible();
      expect(requestBacktest).toHaveBeenCalledExactlyOnceWith(
        PLAYER_ID,
        { status: 'idle' },
        expect.any(FormData),
      );
      expect(await violations(container)).toStrictEqual([]);
    });

    it('[BKT-01] offers a profiled player "Fill gaps", checked, and "Redo"', async () => {
      const { container } = await shown();
      const kind = screen.getByRole('radiogroup', { name: 'Kind' });

      expect(within(kind).getByRole('radio', { name: 'Fill gaps' })).toBeChecked();
      expect(within(kind).getByRole('radio', { name: 'Redo' })).not.toBeChecked();
      expect(screen.getByRole('button', { name: 'Profiled' })).toBeVisible();
      expect(await violations(container)).toStrictEqual([]);
    });

    it('[CA-BKT-02] [BKT-02] leaves "Request a backtest" unavailable before any research type is validated, says why and leads to the types', async () => {
      const { container } = await shown({ coverage: [] });
      const button = screen.getByRole('button', { name: 'Request a backtest' });

      expect(button).toBeDisabled();
      expect(button).toHaveAccessibleDescription(NO_REQUEST_POSSIBLE);
      expect(screen.getByRole('link', { name: 'Open the types' })).toHaveAttribute(
        'href',
        '/types',
      );
      expect(screen.queryByRole('heading', { name: 'Coverage' })).not.toBeInTheDocument();
      expect(await violations(container)).toStrictEqual([]);
    });

    it('[BKT-01] [IHM-56] offers a withdrawn player no request, and says that reactivating him leads to one', async () => {
      await shown({ player: playerIn('withdrawn'), profiled: false });

      expect(
        screen.getByText(/in his profiles\. Reactivate him to request a backtest\.$/),
      ).toBeVisible();
      expect(screen.queryByText(/Request a backtest to look for them/)).not.toBeInTheDocument();
      expect(screen.queryByRole('button', { name: 'Request a backtest' })).not.toBeInTheDocument();
      expect(screen.queryByRole('link', { name: 'Open the types' })).not.toBeInTheDocument();
      expect(screen.getByRole('table', { name: 'Backtest requests' })).toBeVisible();
    });

    it('[BKT-01] offers an active player the request', async () => {
      await shown({ player: playerIn('active') });

      expect(screen.getByRole('button', { name: 'Request a backtest' })).toBeEnabled();
      expect(screen.queryByRole('link', { name: 'Open the types' })).not.toBeInTheDocument();
    });
  });

  describe('its history', () => {
    it('[BKT-10] [BKT-13] [IHM-15] lists the requests as the read gives them, with their kind, trigger, status and creation day, under the term that opens its definition', async () => {
      await shown();
      const table = screen.getByRole('table', { name: 'Backtest requests' });
      const rows = within(table).getAllByRole('row').slice(1);

      expect(screen.getByRole('button', { name: 'Backtest requests' })).toBeVisible();
      expect(rows.map((row) => cellsOf(row))).toStrictEqual([
        ['REQ-2026-0005', 'Supplementary request', 'Incomplete import', 'To do', 'Fri 6 Nov 2026'],
        ['REQ-2026-0003', 'Initial request', 'Requested by you', 'Imported', 'Mon 2 Nov 2026'],
        ['REQ-2026-0002', 'Initial request', 'Requested by you', 'Canceled', 'Mon 2 Nov 2026'],
      ]);
      expect(within(table).getByRole('link', { name: 'REQ-2026-0005' })).toHaveAttribute(
        'href',
        '/backtests/5',
      );
    });

    it('[BKT-10] [CL-BKT-05] shows the coverage by type and period with its versions, a type not covered and one covered only under an earlier version', async () => {
      await shown();
      const section = screen.getByRole('region', { name: 'Coverage' });

      expect(
        within(section)
          .getAllByRole('listitem')
          .map((item) => item.textContent),
      ).toStrictEqual([
        'Media stormFrom Tue 24 Oct 2023 to Mon 30 Jun 2025, sheet version 1',
        'From Tue 24 Oct 2023 to Mon 30 Jun 2025, sheet version 1',
        'Public feudNot covered',
        'Not covered',
        'Return from injuryCovered only under an earlier sheet versionFrom Tue 2 Jan 2024 to Sun 30 Jun 2024, sheet version 1From Mon 1 Jul 2024 to Mon 30 Jun 2025, sheet version 2',
        'Covered only under an earlier sheet version',
        'From Tue 2 Jan 2024 to Sun 30 Jun 2024, sheet version 1',
        'From Mon 1 Jul 2024 to Mon 30 Jun 2025, sheet version 2',
      ]);
    });

    it('[IMP-31] [IMP-24] gives the import history and the remaining refusals of each imported request only', async () => {
      await shown();
      const imports = screen.getByRole('region', { name: 'Import history' });
      const refusals = screen.getByRole('region', { name: 'Remaining refusals' });

      expect(imports).toHaveTextContent(
        'Import 2 of Thu 19 Nov 2026, request REQ-2026-0003' +
          '5 added, 2 recognized as duplicates, 3 ignored, 2 refused, 6 deleted by replacement',
      );
      expect(remainingRefusals).toHaveBeenCalledExactlyOnceWith(DB, 3);
      expect(within(refusals).getByRole('link', { name: 'REQ-2026-0003' })).toHaveAttribute(
        'href',
        '/backtests/3',
      );
      expect(
        within(refusals)
          .getAllByRole('listitem')
          .slice(1)
          .map((item) => item.textContent),
      ).toStrictEqual(['Event 4: media-storm, 2024-02-30', 'Event 9: not provided, not provided']);
    });

    it('[IMP-31] counts once the events added with a warning in each import', async () => {
      const tally = { ...IMPORT.tally, added: 4, addedWithWarning: 0 };
      await shown({ imports: [IMPORT, { ...IMPORT, importId: 8, tally }] });
      const region = screen.getByRole('region', { name: 'Import history' });
      const rest =
        'added, 2 recognized as duplicates, 3 ignored, 2 refused, 6 deleted by replacement';

      expect(region).toHaveTextContent(`REQ-2026-00035 ${rest}`);
      expect(region).toHaveTextContent(`REQ-2026-00034 ${rest}`);
    });

    it('[IMP-24] shows no remaining refusals when the last import refused nothing', async () => {
      reads();
      vi.mocked(remainingRefusals).mockResolvedValue([]);
      render(await BacktestBlock({ playerId: PLAYER_ID }));

      expect(screen.queryByRole('region', { name: 'Remaining refusals' })).not.toBeInTheDocument();
    });
  });

  describe('its proposed supplements', () => {
    it("[BKT-05] [BKT-06] [CL-BKT-07] [IHM-17] proposes a type over his whole career and the gaps of an import up to the owner's day of the read", async () => {
      const { container } = await shown({
        proposals: [typeProposal({ action: 'create' }), IMPORT_PROPOSAL],
      });
      const section = screen.getByRole('region', { name: 'Proposed supplements' });

      expect(
        [
          'Public feud over his whole career',
          'Media storm, uncovered from Tue 1 Jul 2025 to Fri 20 Nov 2026',
          'Return from injury, uncovered from his first NBA game to Fri 20 Nov 2026',
        ].map((name) => within(section).getByRole('link', { name }).getAttribute('href')),
      ).toStrictEqual(['/types/public-feud', '/types/media-storm', '/types/injury-return']);
      expect(get).not.toHaveBeenCalled();
      expect(await violations(container)).toStrictEqual([]);
    });

    it('[BKT-05] [BKT-06] accepts each proposal through the action, and shows its refusal', async () => {
      const user = userEvent.setup();
      const message =
        'This supplement is no longer proposed. Reload the page to see what is proposed now.';
      vi.mocked(acceptProposal).mockResolvedValue(refused(message));
      await shown({ proposals: [typeProposal({ action: 'create' }), IMPORT_PROPOSAL] });
      const section = screen.getByRole('region', { name: 'Proposed supplements' });

      const [type, gaps] = within(section).getAllByRole('button', {
        name: 'Accept the supplement',
      });
      await user.click(type ?? section);
      await user.click(gaps ?? section);

      await waitFor(() => {
        expect(within(section).getAllByText(message)).toHaveLength(2);
      });
      expect(vi.mocked(acceptProposal).mock.calls.map(([acceptance]) => acceptance)).toStrictEqual([
        { proposal: 'type', eventTypeId: 'public-feud', playerId: PLAYER_ID },
        { proposal: 'incomplete_import', playerId: PLAYER_ID },
      ]);
    });

    it('[BKT-05] [BKT-15] [CL-BKT-26] offers the update of the request to do, at the version read, on the proposal it adds and not on the one waiting for it', async () => {
      const user = userEvent.setup();
      vi.mocked(updateRequest).mockResolvedValue(refused('The app could not do this now.'));
      const { container } = await shown({
        proposals: [
          typeProposal({ action: 'update', request: OPEN }),
          { ...IMPORT_PROPOSAL, offer: { action: 'wait', request: OPEN } },
        ],
      });
      const section = screen.getByRole('region', { name: 'Proposed supplements' });
      // Each proposal, by its first line, with whether it offers the update or waits.
      const offered = within(section)
        .getAllByRole('listitem')
        .filter((item) => within(item).queryByRole('link', { name: 'REQ-2026-0005' }) !== null)
        .map((item) => [
          within(item).getAllByRole('listitem')[0]?.textContent,
          within(item).queryByRole('button', { name: 'Update the request' }) !== null,
          within(item).queryByText(WAITS) !== null,
        ]);

      expect(get).toHaveBeenCalledExactlyOnceWith(DB, 5, AT);
      expect(offered).toStrictEqual([
        ['Public feud over his whole career', true, false],
        ['Media storm, uncovered from Tue 1 Jul 2025 to Fri 20 Nov 2026', false, true],
      ]);
      expect(within(section).queryByRole('button', { name: /^Accept/ })).not.toBeInTheDocument();
      await user.click(
        within(section).getAllByRole('button', { name: 'Update the request' })[0] ?? section,
      );
      await waitFor(() => {
        expect(updateRequest).toHaveBeenCalledExactlyOnceWith(
          { playerId: PLAYER_ID, requestId: 5, expectedVersion: 3 },
          { status: 'idle' },
          expect.any(FormData),
        );
      });
      expect(await violations(container)).toStrictEqual([]);
    });

    it('[BKT-07] [CL-BKT-26] shows a proposal waiting for the request to do, with no action', async () => {
      const { container } = await shown({
        proposals: [typeProposal({ action: 'wait', request: OPEN })],
      });
      const section = screen.getByRole('region', { name: 'Proposed supplements' });

      expect(within(section).getByText(WAITS)).toBeVisible();
      expect(within(section).queryByRole('button')).not.toBeInTheDocument();
      expect(get).not.toHaveBeenCalled();
      expect(await violations(container)).toStrictEqual([]);
    });

    it('[BKT-07] shows an update whose request can no longer be read as waiting', async () => {
      reads({ proposals: [typeProposal({ action: 'update', request: OPEN })] });
      vi.mocked(get).mockResolvedValue(null);
      render(await BacktestBlock({ playerId: PLAYER_ID }));

      expect(screen.getByText(WAITS)).toBeVisible();
      expect(screen.queryByRole('button', { name: 'Update the request' })).not.toBeInTheDocument();
    });
  });

  it('[IHM-58] [IHM-57] leaves every action unavailable offline, saying why', async () => {
    const { container } = await shown({ proposals: [typeProposal({ action: 'create' })] });

    goOffline();
    const request = screen.getByRole('button', { name: 'Request a backtest' });
    const accept = screen.getByRole('button', { name: 'Accept the supplement' });

    expect(request).toBeDisabled();
    expect(request).toHaveAccessibleDescription(OFFLINE);
    expect(accept).toBeDisabled();
    expect(accept).toHaveAccessibleDescription(OFFLINE);
    expect(await violations(container)).toStrictEqual([]);
  });

  it('renders nothing for a malformed identifier, without reading the player', async () => {
    const { container } = await shown({}, 'not-a-player');

    expect(container).toBeEmptyDOMElement();
    expect(getPlayer).not.toHaveBeenCalled();
  });

  it('renders nothing for a player that no longer exists, and fails when the database cannot be reached', async () => {
    const { container } = await shown({ player: null });

    expect(container).toBeEmptyDOMElement();
    expect(requestsOfPlayer).not.toHaveBeenCalled();

    harness.getDb.mockResolvedValue({ ok: false, error: { kind: 'database-not-configured' } });
    await expect(BacktestBlock({ playerId: PLAYER_ID })).rejects.toThrow(
      'The backtest block cannot be read: database-not-configured.',
    );
  });
});
