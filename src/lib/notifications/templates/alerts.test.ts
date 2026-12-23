import { describe, expect, it } from 'vitest';

import { paths } from '@/lib/navigation';
import { MESSAGE_MAX_LENGTH } from '@/lib/telegram';
import { toEpochMs, toIsoDate } from '@/lib/time';
import { assertNoBettingWords } from '@/lib/wording';

import { alertMessage, alertUpdate } from './alerts';

import type {
  AlertData,
  AlertSection,
  AlertUpdateData,
  EventDesignation,
  MessageGame,
  MessageProfile,
} from './data';
import type { EpochMs } from '@/lib/time';

const PARIS = 'Europe/Paris';
const MINUS = '\u{2212}';
const BASE = 'https://egoscope.example';
const URGENT_REASON = 'The game starts before your quiet hours end.';
const CLOSING_LINE = 'A measure of the past, not a forecast.';
const SHEET_14_LINK = '<a href="https://egoscope.example/alerts/14">See sheet no. 14</a>';
const utc = (day: number, hour: number, minute = 0): EpochMs =>
  toEpochMs(Date.UTC(2026, 10, day, hour, minute));
const linesOf = (text: string): readonly string[] => text.split('\n');

const game = (scheduledStartAt: EpochMs, opponentName: string, usDate: string): MessageGame => ({
  gameId: 7,
  scheduledStartAt,
  isStartTimeTbd: false,
  usDate: toIsoDate(usDate),
  opponentName,
  isHome: null,
});
// Wednesday 18 November 2026, 01:30 in Paris: Tuesday evening in the US.
const WEDNESDAY_GAME = game(utc(18, 0, 30), 'Team X', '2026-11-17');
const WEDNESDAY_TEXT =
  'Wednesday 18 November 2026, 01:30 Paris time — Tuesday evening in the US, against Team X';
// Saturday 21 November 2026, 20:00 in Paris, the same date in the US.
const SATURDAY_GAME = game(utc(21, 19), 'Team X', '2026-11-21');
const SATURDAY_TEXT = 'Saturday 21 November 2026, 20:00 Paris time, against Team X';
// Monday 16 November 2026, 23:40 in Paris.
const detected = (
  typeName: string | null,
  publishedAt = utc(16, 22, 40),
  precision: 'exact' | 'approximate' = 'exact',
): EventDesignation => ({
  origin: 'detected',
  typeName,
  source: { outletName: 'A national outlet', publishedAt, precision },
});
const SOURCE_TEXT = 'reported by A national outlet on Monday 16 November 2026, 23:40 Paris time';
const EVENT = detected('Public humiliation');
const EVENT_LINE = `Event: Public humiliation, ${SOURCE_TEXT}`;
const EXPECTED_GAME_LINE = `Expected game: ${WEDNESDAY_TEXT}.`;
const CAVEATS_LINE = 'Caveats: Small sample; Direction of the effect.';
const PROFILE_LINES = [
  'Profile for Public humiliation: mean gap +0.83, range from +0.07 to +1.59.',
  '7 valid cases: 5 historical, 2 tracked',
  'Verdict: possible, increase.',
  'Profile confidence: low.',
];

const PROFILE: MessageProfile = {
  meanGap: 0.83,
  rangeLow: 0.07,
  rangeHigh: 1.59,
  validCount: 7,
  historicalCount: 5,
  trackedCount: 2,
  verdictLevel: 'possible',
  direction: 'increase',
  profileConfidence: 'low',
};
const SECTION: AlertSection = {
  typeName: 'Public humiliation',
  values: { kind: 'profile', profile: PROFILE },
};
const ALERT: AlertData = {
  kind: 'alert',
  sheetNumber: 14,
  playerName: 'Player A',
  events: [detected('Public humiliation')],
  sections: [SECTION],
  moreCount: 0,
  expectedGame: WEDNESDAY_GAME,
  caveatKinds: ['small_sample', 'effect_direction'],
  isLate: false,
  isUrgent: false,
  typeNotCovered: false,
  complementaryRequest: false,
  sheetUrl: `${BASE}${paths.alertSheet(14)}`,
};
const UPDATE: AlertUpdateData = {
  kind: 'alert_update',
  sheetNumber: 15,
  playerName: 'Player E',
  change: {
    kind: 'expected_game_changed',
    previousGame: SATURDAY_GAME,
    reason: 'postponed',
    expectedGame: game(utc(23, 0), 'Team W', '2026-11-22'),
  },
  sheetStatus: 'open',
  isUrgent: false,
  sheetUrl: `${BASE}${paths.alertSheet(15)}`,
};
const GAME_LEFT: Omit<
  Extract<AlertUpdateData['change'], { kind: 'expected_game_changed' }>,
  'reason'
> = { kind: 'expected_game_changed', previousGame: SATURDAY_GAME, expectedGame: null };

/** The lines of the profile of a one-section alert, after its title and event. */
const profileLines = (profile: MessageProfile): readonly string[] =>
  linesOf(
    alertMessage(
      { ...ALERT, sections: [{ typeName: null, values: { kind: 'profile', profile } }] },
      PARIS,
    ),
  ).slice(2, 6);
/** The lines of an alert whose one section is under the case threshold. */
const belowThreshold = (values: AlertSection['values']): readonly string[] =>
  linesOf(alertMessage({ ...ALERT, sections: [{ ...SECTION, values }] }, PARIS));
/** The lines of the alert after its caveats, with only the given flags of TEL-11 set. */
const flagLines = (
  flags: Pick<AlertData, 'isLate' | 'typeNotCovered' | 'complementaryRequest'>,
): readonly string[] => linesOf(alertMessage({ ...ALERT, ...flags }, PARIS)).slice(8);
/** The lines of an alert from its expected game to its end. */
const fromExpectedGame = (data: AlertData): readonly string[] => {
  const lines = linesOf(alertMessage(data, PARIS));
  return lines.slice(lines.indexOf(EXPECTED_GAME_LINE));
};
/** `count` copies of a value. */
const times = <T>(count: number, value: T): readonly T[] =>
  Array.from({ length: count }, () => value);
/** What an update says changed, between its title and its status. */
const changed = (change: AlertUpdateData['change']): readonly string[] =>
  linesOf(alertUpdate({ ...UPDATE, change }, PARIS)).slice(1, -2);

describe('the alert messages', () => {
  it('[TEL-11] [CA-TEL-04] [TEL-05] writes the alert: event, frozen profile, expected game, caveats, link and closing line', () => {
    const text = alertMessage(ALERT, PARIS);

    expect(linesOf(text)).toStrictEqual([
      '<b>Egoscope · Alert — Player A</b>',
      `Event: Public humiliation, ${SOURCE_TEXT}`,
      'Profile for Public humiliation: mean gap +0.83, range from +0.07 to +1.59.',
      '7 valid cases: 5 historical, 2 tracked',
      'Verdict: possible, increase.',
      'Profile confidence: low.',
      `Expected game: ${WEDNESDAY_TEXT}.`,
      'Caveats: Small sample; Direction of the effect.',
      SHEET_14_LINK,
      CLOSING_LINE,
    ]);
    expect(() => {
      assertNoBettingWords(text);
    }).not.toThrow();
  });

  it('[TEL-11] [TEL-21] starts an urgent alert with its first line and the sentence that follows it', () => {
    expect(linesOf(alertMessage({ ...ALERT, isUrgent: true }, PARIS)).slice(0, 3)).toStrictEqual([
      '<b>Egoscope · Urgent alert — Player A</b>',
      URGENT_REASON,
      `Event: Public humiliation, ${SOURCE_TEXT}`,
    ]);
  });

  it('[TEL-11] [CA-TEL-05] writes every event and every section, a sensitive one without its type', () => {
    const text = alertMessage(
      {
        ...ALERT,
        events: [detected(null), detected('Player conflict')],
        sections: [
          { ...SECTION, typeName: null },
          { ...SECTION, typeName: 'Player conflict' },
        ],
      },
      PARIS,
    );

    expect(linesOf(text).filter((line) => /^(?:Event|Profile for)/u.test(line))).toStrictEqual([
      `Event: sensitive event, ${SOURCE_TEXT}`,
      `Event: Player conflict, ${SOURCE_TEXT}`,
      'Profile for sensitive event: mean gap +0.83, range from +0.07 to +1.59.',
      'Profile for Player conflict: mean gap +0.83, range from +0.07 to +1.59.',
    ]);
    expect(text).not.toContain('Public humiliation');
  });

  it('[TEL-11] writes a section under the threshold with its label, then the general trend presented as such', () => {
    const trend = {
      ...PROFILE,
      meanGap: 0.21,
      rangeLow: -0.05,
      rangeHigh: 0.47,
      validCount: 38,
      playerCount: 12,
    };

    expect(
      belowThreshold({ kind: 'below_threshold', validCount: 4, threshold: 5, trend }).slice(2, 5),
    ).toStrictEqual([
      'Profile for Public humiliation: inconclusive for this player (4 valid cases of the 5 needed)',
      `General trend of the type, does not describe this player: mean gap +0.21 over 38 valid cases of 12 players, range from ${MINUS}0.05 to +0.47.`,
      'The general trend describes all observed players, not any one of them.',
    ]);
    expect(
      belowThreshold({
        kind: 'below_threshold',
        validCount: 1,
        threshold: 5,
        trend: { ...trend, validCount: 1, playerCount: 1 },
      })[3],
    ).toBe(
      `General trend of the type, does not describe this player: mean gap +0.21 over 1 valid case of 1 player, range from ${MINUS}0.05 to +0.47.`,
    );
    expect(
      belowThreshold({ kind: 'below_threshold', validCount: 1, threshold: 5, trend: null }).slice(
        2,
        4,
      ),
    ).toStrictEqual([
      'Profile for Public humiliation: inconclusive for this player (1 valid case of the 5 needed)',
      `Expected game: ${WEDNESDAY_TEXT}.`,
    ]);
  });

  it('[TEL-11] writes the late mark, the type not covered with its supplementary request, an unknown game, and no caveat line without caveats', () => {
    const text = alertMessage(
      {
        ...ALERT,
        expectedGame: null,
        caveatKinds: [],
        isLate: true,
        typeNotCovered: true,
        complementaryRequest: true,
      },
      PARIS,
    );

    expect(linesOf(text).slice(6)).toStrictEqual([
      'Expected game unknown',
      'Late sheet',
      'Type not covered by the backtest',
      'Supplementary request to do',
      SHEET_14_LINK,
      CLOSING_LINE,
    ]);
  });

  it('[TEL-11] writes each of the late mark, the type not covered and the supplementary request by its own flag alone', () => {
    const none = { isLate: false, typeNotCovered: false, complementaryRequest: false };

    expect(flagLines({ ...none, isLate: true })).toStrictEqual([
      'Late sheet',
      SHEET_14_LINK,
      CLOSING_LINE,
    ]);
    expect(flagLines({ ...none, typeNotCovered: true })).toStrictEqual([
      'Type not covered by the backtest',
      SHEET_14_LINK,
      CLOSING_LINE,
    ]);
    expect(flagLines({ ...none, complementaryRequest: true })).toStrictEqual([
      'Supplementary request to do',
      SHEET_14_LINK,
      CLOSING_LINE,
    ]);
  });

  it('[TEL-11] writes the title of every caveat but the late mark and the uncovered type, which have lines of their own', () => {
    const caveats = alertMessage(
      {
        ...ALERT,
        caveatKinds: [
          'small_sample',
          'effect_direction',
          'known_context',
          'several_events',
          'confidence_near_threshold',
          'dating_to_verify',
          'incomplete_or_earlier_version',
          'late_sheet',
          'type_not_covered',
          'confounder_not_separable',
        ],
      },
      PARIS,
    );

    expect(linesOf(caveats)[7]).toBe(
      'Caveats: Small sample; Direction of the effect; Known context; Several events; Detection confidence near the threshold; Dating to verify; Incomplete profile or earlier sheet version; Criterion switched off for this type.',
    );
  });

  it('[TEL-11] writes the level alone when inconclusive, the confidence in lowercase, and one origin of cases as such', () => {
    expect(
      profileLines({
        ...PROFILE,
        trackedCount: 0,
        historicalCount: 7,
        profileConfidence: 'medium',
      }),
    ).toStrictEqual([
      'Profile for sensitive event: mean gap +0.83, range from +0.07 to +1.59.',
      '7 valid cases: 7 historical',
      'Verdict: possible, increase.',
      'Profile confidence: medium.',
    ]);
    expect(
      profileLines({
        ...PROFILE,
        historicalCount: 0,
        trackedCount: 7,
        verdictLevel: 'inconclusive',
        profileConfidence: 'high',
      }).slice(1),
    ).toStrictEqual([
      '7 valid cases: 7 tracked',
      'Verdict: inconclusive.',
      'Profile confidence: high.',
    ]);
  });

  it("[TEL-06] [CL-TEL-03] writes an approximately dated event as a bound, no later than its day in the owner's zone", () => {
    // COL-21: a date-only publication of 16 November in New York, kept as the end of that day.
    const approximate = detected('Public humiliation', utc(17, 4, 59), 'approximate');

    expect(linesOf(alertMessage({ ...ALERT, events: [approximate] }, PARIS))[1]).toBe(
      'Event: Public humiliation, reported by A national outlet no later than Tuesday 17 November 2026',
    );
  });

  it('[TEL-08] [TEL-11] says a late sheet once, on its own line, the other caveats on theirs', () => {
    expect(
      fromExpectedGame({
        ...ALERT,
        caveatKinds: ['small_sample', 'effect_direction', 'late_sheet'],
        isLate: true,
      }),
    ).toStrictEqual([EXPECTED_GAME_LINE, CAVEATS_LINE, 'Late sheet', SHEET_14_LINK, CLOSING_LINE]);
  });

  it('[TEL-08] [TEL-11] writes no caveats line when the late mark and the uncovered type are the only caveats', () => {
    expect(
      fromExpectedGame({
        ...ALERT,
        caveatKinds: ['late_sheet', 'type_not_covered'],
        isLate: true,
        typeNotCovered: true,
      }),
    ).toStrictEqual([
      EXPECTED_GAME_LINE,
      'Late sheet',
      'Type not covered by the backtest',
      SHEET_14_LINK,
      CLOSING_LINE,
    ]);
  });

  it('[TEL-08] [TEL-11] [ALE-14] says an uncovered type once, with its supplementary request', () => {
    expect(
      fromExpectedGame({
        ...ALERT,
        caveatKinds: ['small_sample', 'effect_direction', 'type_not_covered'],
        typeNotCovered: true,
        complementaryRequest: true,
      }),
    ).toStrictEqual([
      EXPECTED_GAME_LINE,
      CAVEATS_LINE,
      'Type not covered by the backtest',
      'Supplementary request to do',
      SHEET_14_LINK,
      CLOSING_LINE,
    ]);
  });

  it('[TEL-12] [CL-TEL-21] writes an update: the game that moved, the new expected game, the status and the link', () => {
    expect(linesOf(alertUpdate(UPDATE, PARIS))).toStrictEqual([
      "<b>Egoscope · Update — Player E's alert</b>",
      `The game of ${SATURDAY_TEXT} is postponed.`,
      'Expected game: Monday 23 November 2026, 01:00 Paris time — Sunday evening in the US, against Team W.',
      'Sheet status: Open.',
      '<a href="https://egoscope.example/alerts/15">See sheet no. 15</a>',
    ]);
  });

  it('[TEL-12] [CL-TEL-21] says how the expected game changed, a new event, and a calendar event that no longer applies', () => {
    expect([
      changed({ ...GAME_LEFT, reason: 'brought_forward' }),
      changed({ ...GAME_LEFT, reason: 'canceled' }),
      changed({ ...GAME_LEFT, reason: 'player_did_not_play' }),
      changed({ ...GAME_LEFT, previousGame: null, reason: 'canceled' }),
    ]).toStrictEqual([
      [`The game of ${SATURDAY_TEXT} is brought forward.`, 'Expected game unknown'],
      [`The game of ${SATURDAY_TEXT} is canceled.`, 'Expected game unknown'],
      [`Player E did not play the game of ${SATURDAY_TEXT}.`, 'Expected game unknown'],
      ['Expected game unknown'],
    ]);
    expect([
      changed({ kind: 'new_event', event: detected('Player conflict') }),
      changed({
        kind: 'event_no_longer_applies',
        typeName: 'Birthday game',
        game: SATURDAY_GAME,
        reason: 'the birthday was corrected',
      }),
    ]).toStrictEqual([
      [`New event: Player conflict, ${SOURCE_TEXT}`],
      [
        `Event: Birthday game, from the calendar, for the game of ${SATURDAY_TEXT}`,
        'This event no longer applies: the birthday was corrected.',
      ],
    ]);
  });

  it('[TEL-12] [TEL-21] starts an urgent update with its first line and its reason, and writes the status', () => {
    const lines = linesOf(
      alertUpdate({ ...UPDATE, sheetStatus: 'canceled', isUrgent: true }, PARIS),
    );

    expect(lines.slice(0, 2)).toStrictEqual([
      "<b>Egoscope · Urgent update — Player E's alert</b>",
      URGENT_REASON,
    ]);
    expect(lines.slice(-2)).toStrictEqual([
      'Sheet status: Canceled.',
      '<a href="https://egoscope.example/alerts/15">See sheet no. 15</a>',
    ]);
  });
});

describe('the bounds of an alert', () => {
  it('[TEL-11] [CL-TEL-14] counts the facts that the composer left out just before the sheet link, and writes no count without one', () => {
    const tenEvents = times(10, EVENT);

    const lines = linesOf(alertMessage({ ...ALERT, events: tenEvents, moreCount: 2 }, PARIS));

    expect(lines.slice(1, 11)).toStrictEqual(times(10, EVENT_LINE));
    expect(lines.slice(-4)).toStrictEqual([
      CAVEATS_LINE,
      'and 2 more on the sheet',
      SHEET_14_LINK,
      CLOSING_LINE,
    ]);
    expect(fromExpectedGame({ ...ALERT, events: tenEvents })).toStrictEqual([
      EXPECTED_GAME_LINE,
      CAVEATS_LINE,
      SHEET_14_LINK,
      CLOSING_LINE,
    ]);
  });

  it('[TEL-11] [CL-TEL-14] keeps the most whole events that fit the limit as stored, the others counted', () => {
    const text = alertMessage({ ...ALERT, events: times(40, EVENT) }, PARIS);
    const lines = linesOf(text);

    expect(lines.filter((line) => line === EVENT_LINE)).toHaveLength(35);
    expect(lines.slice(-3)).toStrictEqual(['and 5 more on the sheet', SHEET_14_LINK, CLOSING_LINE]);
    expect(text).toHaveLength(4054);
    // One event more, on a line of its own, would pass the limit.
    expect(text.length + EVENT_LINE.length + 1).toBeGreaterThan(MESSAGE_MAX_LENGTH);
  });

  it('[TEL-11] [CL-TEL-14] drops sections from the end once the events are down to one, every dropped fact counted with the others', () => {
    const longType = 'T'.repeat(500);
    const section: AlertSection = { ...SECTION, typeName: longType };
    const data = { ...ALERT, events: times(2, EVENT), sections: times(10, section), moreCount: 3 };
    const text = alertMessage(data, PARIS);
    const lines = linesOf(text);
    // The four lines of one section, every section being the same.
    const sectionLength = lines.slice(2, 6).join('\n').length;

    expect(lines.filter((line) => line === EVENT_LINE)).toHaveLength(1);
    expect(lines.filter((line) => line.startsWith(`Profile for ${longType}:`))).toHaveLength(5);
    expect(lines.slice(-3)).toStrictEqual(['and 9 more on the sheet', SHEET_14_LINK, CLOSING_LINE]);
    expect(text).toHaveLength(3668);
    // One section more, on lines of its own, would pass the limit.
    expect(text.length + sectionLength + 1).toBeGreaterThan(MESSAGE_MAX_LENGTH);
  });

  it('[CL-TEL-14] keeps every fact of an alert that measures the limit exactly, and one character over drops one event, every section kept', () => {
    const events = times(2, EVENT);
    const sections = [SECTION, { ...SECTION, typeName: 'Player conflict' }];
    const conflictLine = PROFILE_LINES[0]?.replace('Public humiliation', 'Player conflict');
    const named = (playerName: string): readonly string[] =>
      linesOf(alertMessage({ ...ALERT, playerName, events, sections }, PARIS));
    const padding = MESSAGE_MAX_LENGTH - named('Player A').join('\n').length;
    const atTheLimit = named(`Player A${'a'.repeat(padding)}`);
    const overTheLimit = named(`Player A${'a'.repeat(padding + 1)}`);

    expect(atTheLimit.join('\n')).toHaveLength(MESSAGE_MAX_LENGTH);
    expect(atTheLimit.slice(1, 3)).toStrictEqual([EVENT_LINE, EVENT_LINE]);
    expect(atTheLimit.slice(-3)).toStrictEqual([CAVEATS_LINE, SHEET_14_LINK, CLOSING_LINE]);
    // One event less fits: it is dropped and counted, and both sections are kept.
    expect(overTheLimit.slice(1, 7)).toStrictEqual([EVENT_LINE, ...PROFILE_LINES, conflictLine]);
    expect(overTheLimit.slice(-3)).toStrictEqual([
      'and 1 more on the sheet',
      SHEET_14_LINK,
      CLOSING_LINE,
    ]);
  });

  it('[TEL-08] [CL-TEL-14] keeps one whole event and one whole section when even they pass the limit, never cutting a line', () => {
    const longType = 'x'.repeat(MESSAGE_MAX_LENGTH);
    const text = alertMessage(
      {
        ...ALERT,
        events: [detected(longType), detected('Public humiliation')],
        sections: [SECTION, { ...SECTION, typeName: 'Player conflict' }],
      },
      PARIS,
    );

    expect(text.length).toBeGreaterThan(MESSAGE_MAX_LENGTH);
    expect(linesOf(text)).toStrictEqual([
      '<b>Egoscope · Alert — Player A</b>',
      `Event: ${longType}, ${SOURCE_TEXT}`,
      ...PROFILE_LINES,
      EXPECTED_GAME_LINE,
      CAVEATS_LINE,
      'and 2 more on the sheet',
      SHEET_14_LINK,
      CLOSING_LINE,
    ]);
    const longEvent = detected(longType);
    const withoutSection = alertMessage(
      { ...ALERT, events: [longEvent, longEvent], sections: [] },
      PARIS,
    );

    expect(linesOf(withoutSection)).toStrictEqual([
      '<b>Egoscope · Alert — Player A</b>',
      `Event: ${longType}, ${SOURCE_TEXT}`,
      EXPECTED_GAME_LINE,
      CAVEATS_LINE,
      'and 1 more on the sheet',
      SHEET_14_LINK,
      CLOSING_LINE,
    ]);
  });

  it('[CL-TEL-14] counts nothing for an alert given no event and no section', () => {
    expect(linesOf(alertMessage({ ...ALERT, events: [], sections: [] }, PARIS))).toStrictEqual([
      '<b>Egoscope · Alert — Player A</b>',
      EXPECTED_GAME_LINE,
      CAVEATS_LINE,
      SHEET_14_LINK,
      CLOSING_LINE,
    ]);
  });
});
