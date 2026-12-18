import { render, screen } from '@testing-library/react';
import axe from 'axe-core';
import { describe, expect, it } from 'vitest';

import { toEpochMs } from '@/lib/time';
import { assertNoBettingWords } from '@/lib/wording';

import { SheetCaveats } from './sheet-caveats';

import type { CaveatSection } from './sheet-caveats';
import type { AlertSheetDetail, SheetSnapshot } from '@/lib/alerts';

const WCAG_22_AA = { runOnly: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'] };
const TYPE_ID = 'public-humiliation';
const TYPE = 'Public humiliation';
const EVENT_ID = 31;
const EVENT = 'An opposing coach says in a press conference that player A cannot close a game.';
const COMPUTED_AT = toEpochMs(Date.UTC(2026, 10, 17, 21, 10));

type Caveat = AlertSheetDetail['caveats'][number];

const PROFILE: SheetSnapshot = {
  meanGap: 0.83,
  rangeLow: 0.07,
  rangeHigh: 1.59,
  validCount: 7,
  historicalCount: 5,
  trackedCount: 2,
  excludedCount: 0,
  playerCount: null,
  verdictLevel: 'possible',
  verdictDirection: 'increase',
  profileConfidence: 'low',
  fragile: false,
  validCaseThreshold: 5,
  computedAt: COMPUTED_AT,
  detail: null,
};

/** The section of the type, with its frozen profile and its one event. */
const sectionOf = (profile: SheetSnapshot | null = PROFILE): CaveatSection => ({
  eventTypeId: TYPE_ID,
  eventTypeName: TYPE,
  profile,
  events: [{ eventId: EVENT_ID, description: EVENT }],
});

/** A caveat of the kind: one of the section's type, of its event, or of the whole sheet. */
function caveatOf(kind: Caveat['kind'], id = 1): Caveat {
  const isOfEvent = kind === 'confidence_near_threshold' || kind === 'dating_to_verify';
  const isOfSheet = kind === 'known_context' || kind === 'several_events' || kind === 'late_sheet';
  return {
    id,
    kind,
    eventTypeId: isOfEvent || isOfSheet ? null : TYPE_ID,
    playerEventId: isOfEvent ? EVENT_ID : null,
    knownContextReasons: kind === 'known_context' ? ['high_stakes', 'injury_return_flagged'] : null,
    computedAt: COMPUTED_AT,
  };
}

const shown = (caveats: readonly Caveat[], section: CaveatSection = sectionOf()) =>
  render(<SheetCaveats caveats={caveats} sections={[section]} />).container;

/** Each caveat as its lines: its name, what it names, its sentence and the context it lists. */
function caveatsShown(): readonly (readonly string[])[] {
  const [caveats] = screen.getAllByRole('list');
  return Array.from(caveats?.children ?? [], (item) =>
    Array.from(item.querySelectorAll('p, li'), (line) => line.textContent),
  );
}

const OPPOSITE =
  'an opposite effect remains possible and would be measured and counted the same way';
const EITHER_WAY = 'the effect, if any, can go either way';

describe('the caveats block of an alert sheet', () => {
  it('[ALE-16] lists the caveats of the example of 09: the small sample and the direction of the effect for a possible increase', () => {
    shown([caveatOf('small_sample', 1), caveatOf('effect_direction', 2)]);

    expect(screen.getByRole('heading', { level: 2 })).toHaveTextContent('Caveats');
    expect(caveatsShown()).toStrictEqual([
      [
        'Small sample',
        TYPE,
        "The measure that applies, the player's profile or the general trend, rests on fewer cases than the threshold or has a low profile confidence.",
      ],
      ['Direction of the effect', TYPE, OPPOSITE],
    ]);
  });

  it('[ALE-10] gives a decrease the same direction caveat as an increase, never a tendency to play worse', () => {
    shown(
      [caveatOf('effect_direction')],
      sectionOf({ ...PROFILE, meanGap: -0.62, verdictDirection: 'decrease' }),
    );

    expect(caveatsShown()).toStrictEqual([['Direction of the effect', TYPE, OPPOSITE]]);
  });

  it('[ALE-12] [ALE-16] says the effect can go either way for an inconclusive profile, below the threshold too, and for a profile not yet computed', () => {
    const inconclusive = {
      ...PROFILE,
      verdictLevel: 'inconclusive',
      verdictDirection: null,
    } as const;
    const { unmount } = render(
      <SheetCaveats
        caveats={[caveatOf('effect_direction')]}
        sections={[sectionOf(inconclusive)]}
      />,
    );

    expect(caveatsShown()).toStrictEqual([['Direction of the effect', TYPE, EITHER_WAY]]);
    unmount();
    shown([caveatOf('effect_direction')], sectionOf(null));

    expect(caveatsShown()).toStrictEqual([['Direction of the effect', TYPE, EITHER_WAY]]);
  });

  it('[ALE-16] writes every other caveat in a plain sentence, with the type or the event it names and the known context it lists', () => {
    const kinds = [
      'known_context',
      'several_events',
      'confidence_near_threshold',
      'dating_to_verify',
      'incomplete_or_earlier_version',
      'late_sheet',
      'type_not_covered',
      'confounder_not_separable',
    ] as const;
    shown(kinds.map((kind, index) => caveatOf(kind, index + 1)));

    expect(caveatsShown()).toStrictEqual([
      [
        'Known context',
        'Context known before the game could make the case doubtful.',
        'High-stakes game',
        'Return from injury flagged',
      ],
      [
        'Several events',
        'Several events come before the same game, so their effects cannot be separated.',
      ],
      [
        'Detection confidence near the threshold',
        EVENT,
        'The detection confidence of this event is below the detection threshold plus the vigilance margin, so the event deserves a check and can be dismissed.',
      ],
      [
        'Dating to verify',
        EVENT,
        'The article places the fact before its own publication, and a game may have been played in between: while the mark stays, the case is not counted.',
      ],
      [
        'Incomplete profile or earlier sheet version',
        TYPE,
        'The profile is incomplete, or rests in part on an earlier version of the type sheet.',
      ],
      ['Late sheet', 'known after tip-off: this sheet could not be read before the game'],
      [
        'Type not covered',
        TYPE,
        "The player's backtest does not cover this type, so the sheet shows the general trend of the type and a supplementary request asks for it.",
      ],
      [
        'Criterion switched off for this type',
        TYPE,
        'A doubtful-case criterion is switched off for this type, so the effect cannot be separated from the confounder it covers.',
      ],
    ]);
    // Line by line, as a person reads them, so that two lines never make one word.
    assertNoBettingWords(caveatsShown().flat().join('\n'));
  });

  it('[ALE-16] shows nothing for a sheet without caveats', () => {
    const container = shown([]);

    expect(container).toBeEmptyDOMElement();
  });

  it('[IHM-61] passes axe in each state', async () => {
    const container = shown([
      caveatOf('small_sample', 1),
      caveatOf('effect_direction', 2),
      caveatOf('known_context', 3),
      caveatOf('dating_to_verify', 4),
      caveatOf('late_sheet', 5),
    ]);

    await expect(axe.run(container, WCAG_22_AA)).resolves.toHaveProperty('violations', []);
  });
});
