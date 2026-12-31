import { render, screen, within } from '@testing-library/react';
import axe from 'axe-core';
import { describe, expect, it } from 'vitest';

import { paths } from '@/lib/navigation';
import { toEpochMs } from '@/lib/time';

import { AlertLine } from './alert-line';

import type {
  AlertSheetLine,
  ExpectedGameEntry,
  OutcomeSummary,
  SheetSnapshot,
} from '@/lib/alerts';
import type { ComponentProps } from 'react';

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
const VERDICT_TEXT = 'Verdictpossible, increaseProfile confidenceMedium9 valid cases';

// The frozen profile at issue: a possible increase of medium confidence on nine valid cases.
// Each count has its own value, so that the line can show none but that of the valid cases.
const ISSUED: SheetSnapshot = {
  meanGap: 0.42,
  rangeLow: 0.1,
  rangeHigh: 0.74,
  validCount: 9,
  historicalCount: 7,
  trackedCount: 2,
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
      { id: 'trade-request', name: 'Trade request' },
      { id: 'media-storm', name: 'Media storm' },
    ],
    issuedProfile: ISSUED,
    isProfilePending: false,
    expectedGame: CURRENT_GAME,
    status: 'open',
    cancellationReason: null,
    isLate: false,
    outcomes: [],
    ...overrides,
  };
}

/** A measured outcome of a closed sheet, its gap final and its category refuted. */
function outcome(eventId: number, overrides: Partial<OutcomeSummary> = {}): OutcomeSummary {
  return {
    eventId,
    caseId: eventId + 100,
    gap: -0.8,
    gapStatus: 'final',
    category: 'refuted',
    ...overrides,
  };
}

/** The full line of a sheet, as the history shows it, its terms plain unless `plain` opens them. */
function renderFull(
  overrides: Partial<AlertSheetLine>,
  plain: Partial<ComponentProps<typeof AlertLine>['plain']> = {},
) {
  const allPlain = { ...PLAIN, followedPlayer: true, normalizedGap: true, caseCategory: true };
  return render(
    <AlertLine
      line={sheetLine(overrides)}
      zone={ZONE}
      sheetPath={paths.alertSheet}
      plain={{ ...allPlain, ...plain }}
      isFull
    />,
  );
}

/** The labels of the terms that open their definition, in their order. */
const openTerms = () => screen.queryAllByRole('button').map((button) => button.textContent);

/** The facts of the line in their order: each label and the text of its value. */
function factsOf(view: HTMLElement): readonly (readonly [string | null, string | null])[] {
  const values = within(view).getAllByRole('definition');
  return within(view)
    .getAllByRole('term')
    .map((term, index) => [term.textContent, values[index]?.textContent ?? null] as const);
}

/** The text of each list of facts, an empty one included, which no role finds. */
function listTexts(container: HTMLElement): readonly (string | null)[] {
  return Array.from(container.querySelectorAll('dl'), (list) => list.textContent);
}

/** Another address than the sheet's own, which only the prop can have given. */
const elsewhere: typeof paths.alertSheet = (sheetNumber) => paths.alertSheet(sheetNumber + 100);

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
      ['Type', 'Trade request, Media storm'],
      ['Expected game', 'Wednesday 11 November 2026, 01:30 Paris time — Tuesday evening in the US'],
    ]);
    expect(container).toHaveTextContent(
      `Sheet no. 12OpenTypeTrade request, Media stormExpected game${GAME_IN_FULL}${VERDICT_TEXT}`,
    );
  });

  it('[IHM-22] links the number to the address that the route gives for the sheet', () => {
    const line = sheetLine({ number: 1204 });
    render(<AlertLine line={line} zone={ZONE} sheetPath={elsewhere} plain={PLAIN} />);

    expect(screen.getByRole('link', { name: 'Sheet no. 1,204' })).toHaveAttribute(
      'href',
      '/alerts/1304',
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

    expect(factsOf(container)).toStrictEqual([['Type', 'Trade request, Media storm']]);
  });

  it('[ALE-05] says that the profile is being computed while the sheet has no values at issue', () => {
    render(
      <AlertLine
        line={sheetLine({ issuedProfile: null, isProfilePending: true })}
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

  it('[CL-ALE-27] [IHM-33] says of a sheet without a profile whether it is being computed or its type has no measured case yet, and shows a profile that exists whatever the state', () => {
    const shown = [
      { issuedProfile: null, isProfilePending: true },
      { issuedProfile: null, isProfilePending: false },
      { issuedProfile: ISSUED, isProfilePending: false },
      { issuedProfile: ISSUED, isProfilePending: true },
    ].map((state) => {
      const { container, unmount } = render(
        <AlertLine
          line={sheetLine({ ...state, expectedGame: null })}
          zone={ZONE}
          sheetPath={paths.alertSheet}
          plain={PLAIN}
        />,
      );
      const text = container.textContent;
      unmount();
      return text;
    });

    const head = 'Sheet no. 12OpenTypeTrade request, Media storm';
    expect(shown).toStrictEqual([
      `${head}Profile being computed`,
      `${head}No measured case for this type yet`,
      `${head}${VERDICT_TEXT}`,
      `${head}${VERDICT_TEXT}`,
    ]);
  });

  it('[ALE-15] [CL-ALE-23] writes the time remaining that it is given right after the game, and none otherwise', () => {
    const shown = [
      { timeRemaining: 'in 3 h 20', isFull: true },
      { timeRemaining: null, isFull: true },
      { isFull: true },
    ].map((props) => {
      const { container, unmount } = render(
        <AlertLine
          line={sheetLine({ status: 'canceled', cancellationReason: 'all_events_dismissed' })}
          zone={ZONE}
          sheetPath={paths.alertSheet}
          plain={PLAIN}
          {...props}
        />,
      );
      const facts = factsOf(container).slice(2);
      unmount();
      return facts;
    });

    const game = ['Expected game', GAME_IN_FULL];
    const reason = ['Reason', 'All events dismissed'];
    expect(shown).toStrictEqual([
      [game, ['Time remaining', 'in 3 h 20'], reason],
      [game, reason],
      [game, reason],
    ]);
  });

  it('[IHM-33] writes the player of a full line before its types', () => {
    const { container } = renderFull({});

    expect(factsOf(container)).toStrictEqual([
      ['Player', 'Rowan Quill'],
      ['Type', 'Trade request, Media storm'],
      ['Expected game', GAME_IN_FULL],
    ]);
  });

  it('[IHM-33] [ALE-22] [CL-ALE-13] says on a full line why its sheet was canceled', () => {
    const reasons = (
      ['all_events_dismissed', 'attachment_corrected', 'event_no_longer_applies'] as const
    ).map((cancellationReason) => {
      const { container, unmount } = renderFull({ status: 'canceled', cancellationReason });
      const facts = factsOf(container);
      unmount();
      return facts.at(-1);
    });

    expect(reasons).toStrictEqual([
      ['Reason', 'All events dismissed'],
      ['Reason', 'Attachment corrected'],
      ['Reason', 'Event no longer applies'],
    ]);
  });

  it('[IHM-33] [CA-ALE-16] [SUI-22] [CL-ALE-12] writes on a full line the gap and the category of each outcome, provisional while they are, and nothing for a case that has neither', () => {
    const { container } = renderFull({
      status: 'closed',
      expectedGame: null,
      outcomes: [
        outcome(1, { gap: null, gapStatus: null, category: null }),
        outcome(4),
        outcome(3, { gap: 0.42, gapStatus: 'provisional', category: 'confirmed' }),
        outcome(2, { gap: 0.1, category: null }),
        outcome(5, { gap: null, gapStatus: null, category: 'no_forecast' }),
      ],
    });

    // One list for the facts of the sheet, then one per outcome that has something to show.
    expect(listTexts(container).slice(1)).toStrictEqual([
      'Gap−0.80CategoryRefuted',
      'Gap+0.42ProvisionalCategoryConfirmedProvisional',
      'Gap+0.10',
      'CategoryNo forecast',
    ]);
  });

  it('[IHM-22] leaves the player, the cancellation reason and the outcomes out of a line that is not full', () => {
    const { container } = render(
      <AlertLine
        line={sheetLine({
          status: 'canceled',
          cancellationReason: 'all_events_dismissed',
          outcomes: [outcome(1)],
        })}
        zone={ZONE}
        sheetPath={paths.alertSheet}
        plain={PLAIN}
      />,
    );

    expect(factsOf(container)).toStrictEqual([
      ['Type', 'Trade request, Media storm'],
      ['Expected game', GAME_IN_FULL],
    ]);
  });

  it('[IHM-15] [CL-IHM-26] opens on a full line the definition of the player, and of the gap and the category at their first outcome', () => {
    const withoutGap = outcome(1, { gap: null, gapStatus: null });
    const withoutCategory = outcome(2, { category: null });
    const outcomes = [withoutGap, withoutCategory, outcome(3)];
    const opened = (['followedPlayer', 'normalizedGap', 'caseCategory'] as const).map((term) => {
      const { unmount } = renderFull({ status: 'closed', outcomes }, { [term]: false });
      const terms = openTerms();
      unmount();
      return terms;
    });
    expect(opened).toStrictEqual([['Player'], ['Gap'], ['Category']]);

    // An outcome without a gap, then one without a category, before the one that has both; and the reverse.
    const openedAmong = [outcomes, [withoutCategory, withoutGap, outcome(3)]].map((shown) => {
      const { container, unmount } = renderFull(
        { status: 'closed', expectedGame: null, outcomes: shown },
        { normalizedGap: false, caseCategory: false },
      );
      const labels = within(container).getAllByRole('term').slice(2);
      const buttons = labels.map((term) => within(term).queryByRole('button')?.textContent ?? null);
      unmount();
      return buttons;
    });
    expect(openedAmong).toStrictEqual([
      ['Category', 'Gap', null, null],
      ['Gap', 'Category', null, null],
    ]);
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
            line={sheetLine({
              number: 13,
              issuedProfile: null,
              isProfilePending: true,
              expectedGame: UNKNOWN_GAME,
            })}
            zone={ZONE}
            sheetPath={paths.alertSheet}
            plain={PLAIN}
          />
        </li>
        <li>
          <AlertLine
            line={sheetLine({
              number: 14,
              status: 'closed',
              outcomes: [outcome(1), outcome(2, { gapStatus: 'provisional' })],
            })}
            zone={ZONE}
            sheetPath={paths.alertSheet}
            plain={PLAIN}
            isFull
          />
        </li>
      </ul>,
    );

    await expect(axe.run(container, WCAG_22_AA)).resolves.toHaveProperty('violations', []);
  });
});
