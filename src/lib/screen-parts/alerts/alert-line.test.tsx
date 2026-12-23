import { render, screen, within } from '@testing-library/react';
import axe from 'axe-core';
import { describe, expect, it } from 'vitest';

import { paths } from '@/lib/navigation';
import { toEpochMs } from '@/lib/time';

import { AlertLine } from './alert-line';

import type { AlertSheetLine, ExpectedGameEntry, SheetSnapshot } from '@/lib/alerts';
import type { Route } from 'next';

// The WCAG 2.2 A and AA rules, as the end-to-end watch runs them (CL-IHM-08).
const WCAG_22_AA = { runOnly: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'] };
const ZONE = 'Europe/Paris';
// Team 1's game of Tuesday 10 November 2026, 19:30 in New York: 01:30 on the 11th in Paris.
const TIP_OFF = toEpochMs(Date.UTC(2026, 10, 11, 0, 30));
const PRODUCED = toEpochMs(Date.UTC(2026, 10, 9, 8));
const SHEET_NUMBER = 12;
const PLAIN = { eventType: true, verdict: true } as const;
const GAME_IN_FULL = 'Wednesday 11 November 2026, 01:30 Paris time — Tuesday evening in the US';
// The verdict at issue as a plain line writes it, with its confidence and its valid cases.
const VERDICT_TEXT = 'Verdictpossible, increaseProfile confidenceMedium7 valid cases';

// The frozen profile at issue: a possible increase of medium confidence on seven valid cases.
const ISSUED: SheetSnapshot = {
  meanGap: 0.42,
  rangeLow: 0.1,
  rangeHigh: 0.74,
  validCount: 7,
  historicalCount: 7,
  trackedCount: 0,
  excludedCount: 1,
  playerCount: null,
  verdictLevel: 'possible',
  verdictDirection: 'increase',
  profileConfidence: 'medium',
  fragile: false,
  validCaseThreshold: 5,
  computedAt: PRODUCED,
  detail: null,
};

const CURRENT_GAME: ExpectedGameEntry = {
  id: 3,
  state: 'current',
  gameId: 41,
  scheduledStartAt: TIP_OFF,
  isStartTimeTbd: false,
  opponent: { id: 2, abbreviation: 'TWO', name: 'Team Two' },
  isHome: true,
  passedGameId: null,
  unknownReason: null,
  recordedAt: PRODUCED,
  supersededAt: null,
  supersessionReason: null,
};

const UNKNOWN_GAME: ExpectedGameEntry = {
  ...CURRENT_GAME,
  state: 'unknown',
  gameId: null,
  scheduledStartAt: null,
  opponent: null,
  isHome: null,
  unknownReason: 'offseason',
};

/** An open sheet of an invented player, of two types, read in time, with its game and its profile at issue. */
function sheetLine(overrides: Partial<AlertSheetLine> = {}): AlertSheetLine {
  return {
    number: SHEET_NUMBER,
    player: { id: '3f2b8c1e-5d4a-4e6f-9a7b-1c2d3e4f5a6b', displayName: 'Rowan Quill' },
    producedAt: PRODUCED,
    eventTypes: [
      { id: 'media-storm', name: 'Media storm' },
      { id: 'trade-request', name: 'Trade request' },
    ],
    issuedProfile: ISSUED,
    expectedGame: CURRENT_GAME,
    status: 'open',
    cancellationReason: null,
    isLate: false,
    outcomes: [],
    ...overrides,
  };
}

/** The facts of the line in their order: each label and the text of its value. */
function factsOf(view: HTMLElement): readonly (readonly [string | null, string | null])[] {
  const values = within(view).getAllByRole('definition');
  return within(view)
    .getAllByRole('term')
    .map((term, index) => [term.textContent, values[index]?.textContent ?? null] as const);
}

/** Another address than the application's own, which only the route can have given. */
const elsewhere = (sheetNumber: number): Route => `/elsewhere/${String(sheetNumber)}` as Route;

describe('AlertLine', () => {
  it('[IHM-22] [IHM-33] shows the number linking to its sheet, its status, its types, its game in the owner zone and the verdict with its valid cases at issue', () => {
    const { container } = render(
      <AlertLine line={sheetLine()} zone={ZONE} sheetPath={paths.alertSheet} plain={PLAIN} />,
    );

    expect(screen.getByRole('link', { name: 'Sheet no. 12' })).toHaveAttribute(
      'href',
      '/alerts/12',
    );
    expect(factsOf(container)).toStrictEqual([
      ['Type', 'Media storm, Trade request'],
      ['Expected game', 'Wednesday 11 November 2026, 01:30 Paris time — Tuesday evening in the US'],
    ]);
    expect(container).toHaveTextContent(
      `Sheet no. 12OpenTypeMedia storm, Trade requestExpected game${GAME_IN_FULL}${VERDICT_TEXT}`,
    );
  });

  it('[IHM-22] links the number to the address that the route gives for the sheet', () => {
    render(<AlertLine line={sheetLine()} zone={ZONE} sheetPath={elsewhere} plain={PLAIN} />);

    expect(screen.getByRole('link', { name: 'Sheet no. 12' })).toHaveAttribute(
      'href',
      '/elsewhere/12',
    );
  });

  it('[ALE-24] [ALE-26] marks a late sheet whatever its status, and writes each status', () => {
    const heads = (['open', 'closed', 'canceled'] as const).flatMap((status) =>
      [true, false].map((isLate) => {
        const cancellationReason = status === 'canceled' ? 'all_events_dismissed' : null;
        const line = sheetLine({ status, cancellationReason, isLate });
        const { container, unmount } = render(
          <AlertLine line={line} zone={ZONE} sheetPath={paths.alertSheet} plain={PLAIN} />,
        );
        const head = within(container).getAllByRole('paragraph')[0]?.textContent;
        unmount();
        return head;
      }),
    );

    expect(heads).toStrictEqual([
      'Sheet no. 12OpenLate',
      'Sheet no. 12Open',
      'Sheet no. 12ClosedLate',
      'Sheet no. 12Closed',
      'Sheet no. 12CanceledLate',
      'Sheet no. 12Canceled',
    ]);
  });

  it('[ALE-15] [CL-STA-14] writes a game whose time is to be determined as its US day, and an unknown game with its reason', () => {
    const tbd = { ...CURRENT_GAME, isStartTimeTbd: true };
    const { container, rerender } = render(
      <AlertLine
        line={sheetLine({ expectedGame: tbd })}
        zone={ZONE}
        sheetPath={paths.alertSheet}
        plain={PLAIN}
      />,
    );

    expect(factsOf(container)[1]).toStrictEqual([
      'Expected game',
      'Tuesday 10 November 2026, time TBD',
    ]);

    rerender(
      <AlertLine
        line={sheetLine({ expectedGame: UNKNOWN_GAME })}
        zone={ZONE}
        sheetPath={paths.alertSheet}
        plain={PLAIN}
      />,
    );

    expect(factsOf(container)[1]).toStrictEqual(['Expected game unknown', 'Offseason']);

    rerender(
      <AlertLine
        line={sheetLine({ expectedGame: null })}
        zone={ZONE}
        sheetPath={paths.alertSheet}
        plain={PLAIN}
      />,
    );

    expect(factsOf(container)).toStrictEqual([['Type', 'Media storm, Trade request']]);
  });

  it('[ALE-05] says that the profile is being computed while the sheet has no values at issue', () => {
    render(
      <AlertLine
        line={sheetLine({ issuedProfile: null })}
        zone={ZONE}
        sheetPath={paths.alertSheet}
        plain={PLAIN}
      />,
    );

    expect(screen.getByText('Profile being computed')).toBeVisible();
    expect(screen.queryByText('Verdict')).not.toBeInTheDocument();
    expect(screen.queryByText(/valid case/u)).not.toBeInTheDocument();
  });

  it('[SEN-23] writes an inconclusive verdict without a direction, and a probable decrease with it', () => {
    const inconclusive = {
      ...ISSUED,
      verdictLevel: 'inconclusive',
      verdictDirection: null,
    } as const;
    const { rerender } = render(
      <AlertLine
        line={sheetLine({ issuedProfile: inconclusive })}
        zone={ZONE}
        sheetPath={paths.alertSheet}
        plain={PLAIN}
      />,
    );

    expect(screen.getByText('inconclusive')).toBeVisible();

    const probable = { ...ISSUED, verdictLevel: 'probable', verdictDirection: 'decrease' } as const;
    rerender(
      <AlertLine
        line={sheetLine({ issuedProfile: probable })}
        zone={ZONE}
        sheetPath={paths.alertSheet}
        plain={PLAIN}
      />,
    );

    expect(screen.getByText('probable, decrease')).toBeVisible();
  });

  it('[IHM-15] [CL-IHM-26] opens the definitions of its terms unless it writes them plain', () => {
    const { rerender } = render(
      <AlertLine
        line={sheetLine()}
        zone={ZONE}
        sheetPath={paths.alertSheet}
        plain={{ eventType: false, verdict: true }}
      />,
    );

    expect(screen.getByRole('button', { name: 'Type' })).toBeVisible();
    expect(screen.queryByRole('button', { name: 'Verdict' })).not.toBeInTheDocument();

    rerender(
      <AlertLine
        line={sheetLine()}
        zone={ZONE}
        sheetPath={paths.alertSheet}
        plain={{ eventType: true, verdict: false }}
      />,
    );

    expect(screen.queryByRole('button', { name: 'Type' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Verdict' })).toBeVisible();
  });

  it('throws on a stored verdict or game that its row checks refuse', () => {
    const noDirection = { ...ISSUED, verdictDirection: null };
    const noReason = { ...UNKNOWN_GAME, unknownReason: null };

    expect(() =>
      render(
        <AlertLine
          line={sheetLine({ issuedProfile: noDirection })}
          zone={ZONE}
          sheetPath={paths.alertSheet}
          plain={PLAIN}
        />,
      ),
    ).toThrow('A possible verdict holds no direction, which its row check refuses.');
    expect(() =>
      render(
        <AlertLine
          line={sheetLine({ expectedGame: noReason })}
          zone={ZONE}
          sheetPath={paths.alertSheet}
          plain={PLAIN}
        />,
      ),
    ).toThrow('The expected-game entry 3 holds neither a game nor a reason.');
  });

  it('[IHM-61] passes the WCAG 2.2 AA rules in each state', async () => {
    const { container } = render(
      <ul>
        <li>
          <AlertLine
            line={sheetLine({ isLate: true })}
            zone={ZONE}
            sheetPath={paths.alertSheet}
            plain={{ eventType: false, verdict: false }}
          />
        </li>
        <li>
          <AlertLine
            line={sheetLine({ number: 13, issuedProfile: null, expectedGame: UNKNOWN_GAME })}
            zone={ZONE}
            sheetPath={paths.alertSheet}
            plain={PLAIN}
          />
        </li>
      </ul>,
    );

    await expect(axe.run(container, WCAG_22_AA)).resolves.toHaveProperty('violations', []);
  });
});
