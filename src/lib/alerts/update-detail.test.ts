import { describe, expect, expectTypeOf, it } from 'vitest';

import { alertSheetExpectedGames, alertSheets, cases, trackedCases } from '@/lib/db';
import { toEpochMs } from '@/lib/time';

import { readUpdateDetail } from './update-detail';

import type { SheetUpdate } from './sheet-detail';
import type { ExpectedGameChange } from './update-detail';
import type { DerivationDropReason } from '@/lib/calendar-events';
import type { EpochMs } from '@/lib/time';

const LAST_INSTANT = 8.64e15;
const GAMES = { fromEntryId: 4, toEntryId: 9 };

/** The detail of a start that moved, as its writer stores it. */
const moved = (scheduledStartAt: number) => ({
  entryId: 4,
  previous: { scheduledStartAt, isStartTimeTbd: false },
});

const MOVED: ExpectedGameChange = {
  entryId: 4,
  previous: { scheduledStartAt: toEpochMs(Date.UTC(2026, 10, 20, 0, 30)), isStartTimeTbd: true },
};

/** A status change from open to canceled. */
const canceled = (cancellationReason: unknown) => ({
  from: 'open',
  to: 'canceled',
  cancellationReason,
});

const gap = (previous: unknown) => ({ field: 'gap', previous });
const baseline = (previous: unknown) => ({ field: 'baseline', previous });
const category = (previous: unknown) => ({ field: 'category', previous });
const BASELINE = { mean: 12.4, deviation: 3.1, status: 'final' };
const DROPPED = { eventTypeId: 'trade-request', gameId: 7, reason: 'game_canceled' };

describe('the detail of an alert sheet update, read by its kind', () => {
  type Kind = SheetUpdate['kind'];
  type Row = readonly [kind: Kind, stored: unknown];

  it.each<Row>([['source_added', { articleId: 12 }]])(
    '[ALE-21] reads the article of an added source (%s)',
    (kind, stored) => {
      expect(readUpdateDetail(kind, stored)).toStrictEqual({ kind, detail: stored });
    },
  );

  it.each<Row>([
    ['status_changed', canceled('all_events_dismissed')],
    ['status_changed', { from: 'open', to: 'closed' }],
    ['status_changed', { from: 'canceled', to: 'open' }],
  ])('[ALE-22] reads a change of status, with its reason or without (%s %o)', (kind, stored) => {
    expect(readUpdateDetail(kind, stored)).toStrictEqual({ kind, detail: stored });
  });

  it.each<Row>([
    ['expected_game_changed', { ...GAMES, reason: 'postponed' }],
    ['expected_game_changed', { ...GAMES, unknownReason: 'offseason' }],
    [
      'expected_game_changed',
      { ...GAMES, unknownReason: 'player_without_team', reason: 'reference_date_moved' },
    ],
    ['expected_game_changed', MOVED],
  ])(
    '[ALE-23] [CL-ALE-20] reads each form of a change of expected game (%s %o)',
    (kind, stored) => {
      expect(readUpdateDetail(kind, stored)).toStrictEqual({ kind, detail: stored });
    },
  );

  it.each<Row>([
    ['late_mark_changed', { isLate: true }],
    ['late_mark_changed', { isLate: false }],
  ])('[ALE-24] reads the late mark (%s %o)', (kind, stored) => {
    expect(readUpdateDetail(kind, stored)).toStrictEqual({ kind, detail: stored });
  });

  it.each<Row>([
    ['outcome_value_changed', gap({ value: -0.43, status: 'final' })],
    ['outcome_value_changed', gap(null)],
    ['outcome_value_changed', baseline(BASELINE)],
    ['outcome_value_changed', baseline({ mean: null, deviation: null, status: null })],
    ['outcome_value_changed', category('confirmed')],
    ['outcome_value_changed', category(null)],
  ])('[ALE-27] [CL-ALE-12] reads the earlier value of an outcome (%s %o)', (kind, stored) => {
    expect(readUpdateDetail(kind, stored)).toStrictEqual({ kind, detail: stored });
  });

  it.each<Row>([
    ['attachment_corrected', { correction: 'player', newSheetId: 3 }],
    ['attachment_corrected', { correction: 'type' }],
    ['status_changed', canceled('attachment_corrected')],
  ])('[ALE-31] reads a correction of an attachment (%s %o)', (kind, stored) => {
    expect(readUpdateDetail(kind, stored)).toStrictEqual({ kind, detail: stored });
  });

  it.each<Row>([['event_no_longer_applies', DROPPED]])(
    'reads a calendar-derived event that no longer applies (%s)',
    (kind, stored) => {
      expect(readUpdateDetail(kind, stored)).toStrictEqual({ kind, detail: stored });
    },
  );

  it.each<Row>([
    ...alertSheets.status.enumValues.map((from): Row => ['status_changed', { from, to: 'open' }]),
    ...alertSheets.status.enumValues.map((to): Row => ['status_changed', { from: 'open', to }]),
    ...alertSheets.cancellationReason.enumValues.map((reason): Row => [
      'status_changed',
      canceled(reason),
    ]),
    ...alertSheetExpectedGames.supersessionReason.enumValues.flatMap((reason): Row[] => [
      ['expected_game_changed', { ...GAMES, reason }],
      ['expected_game_changed', { ...GAMES, unknownReason: 'offseason', reason }],
    ]),
    ...alertSheetExpectedGames.unknownReason.enumValues.map((unknownReason): Row => [
      'expected_game_changed',
      { ...GAMES, unknownReason },
    ]),
    ...cases.gapStatus.enumValues.map((status): Row => [
      'outcome_value_changed',
      gap({ value: 1, status }),
    ]),
    ...cases.baselineStatus.enumValues.map((status): Row => [
      'outcome_value_changed',
      baseline({ ...BASELINE, status }),
    ]),
    ...trackedCases.category.enumValues.map((value): Row => [
      'outcome_value_changed',
      category(value),
    ]),
    ...['player', 'type', 'merge'].map((correction): Row => [
      'attachment_corrected',
      { correction },
    ]),
    ...[
      'date_changed',
      'opponent_changed',
      'game_canceled',
      'player_left_team',
      'birthday_corrected',
      'team_history_corrected',
      'mapping_changed',
    ].map((reason): Row => ['event_no_longer_applies', { ...DROPPED, reason }]),
  ])('reads each value of each closed list (%s %o)', (kind, stored) => {
    expect(readUpdateDetail(kind, stored)).toStrictEqual({ kind, detail: stored });
  });

  it.each<Kind>([
    'source_added',
    'expected_game_changed',
    'late_mark_changed',
    'attachment_corrected',
    'status_changed',
    'outcome_value_changed',
    'event_no_longer_applies',
  ])('reads nothing from a %s without the shape of one', (kind) => {
    for (const stored of [{}, null, [], [{ articleId: 12 }], 'text']) {
      expect(readUpdateDetail(kind, stored)).toStrictEqual({ kind, detail: null });
    }
  });

  it.each<Row>([
    ['source_added', { article: 12 }],
    ['source_added', { articleId: '12' }],
    ['source_added', { articleId: 0 }],
    ['source_added', { articleId: 1.5 }],
    ['late_mark_changed', { late: true }],
    ['late_mark_changed', { isLate: 'true' }],
    ['expected_game_changed', { fromEntryId: 4, reason: 'postponed' }],
    ['expected_game_changed', { toEntryId: 9, reason: 'postponed' }],
    ['expected_game_changed', { ...GAMES, fromEntryId: '4', reason: 'postponed' }],
    ['expected_game_changed', GAMES],
    ['expected_game_changed', { ...GAMES, reason: 'rained_out' }],
    ['expected_game_changed', { ...GAMES, unknownReason: 'no_idea' }],
    ['expected_game_changed', { ...GAMES, unknownReason: 'no_idea', reason: 'postponed' }],
    ['expected_game_changed', { ...GAMES, unknownReason: 'offseason', reason: 'rained_out' }],
    ['expected_game_changed', { entryId: 4 }],
    ['expected_game_changed', { ...moved(0), entryId: 0 }],
    ['expected_game_changed', { entryId: 4, previous: { scheduledStartAt: 0 } }],
    ['expected_game_changed', { entryId: 4, previous: { isStartTimeTbd: false } }],
    [
      'expected_game_changed',
      { entryId: 4, previous: { scheduledStartAt: 0, isStartTimeTbd: 'false' } },
    ],
    ['attachment_corrected', { newSheetId: 3 }],
    ['attachment_corrected', { correction: 'team' }],
    ['attachment_corrected', { correction: 'player', newSheetId: '3' }],
    ['attachment_corrected', { correction: 'player', newSheetId: null }],
    ['status_changed', { from: 'open' }],
    ['status_changed', { to: 'open' }],
    ['status_changed', { from: 'pending', to: 'open' }],
    ['status_changed', { from: 'open', to: 'pending' }],
    ['status_changed', canceled('bored')],
    ['status_changed', canceled(null)],
    ['outcome_value_changed', { field: 'index', previous: null }],
    ['outcome_value_changed', { field: 'gap' }],
    ['outcome_value_changed', gap({ value: -0.43 })],
    ['outcome_value_changed', gap({ status: 'final' })],
    ['outcome_value_changed', gap({ value: '-0.43', status: 'final' })],
    ['outcome_value_changed', gap({ value: -0.43, status: 'building' })],
    ['outcome_value_changed', { field: 'baseline' }],
    ['outcome_value_changed', baseline(null)],
    ['outcome_value_changed', baseline({ deviation: 3.1, status: 'final' })],
    ['outcome_value_changed', baseline({ mean: 12.4, status: 'final' })],
    ['outcome_value_changed', baseline({ mean: 12.4, deviation: 3.1 })],
    ['outcome_value_changed', baseline({ ...BASELINE, mean: '12.4' })],
    ['outcome_value_changed', baseline({ ...BASELINE, deviation: '3.1' })],
    ['outcome_value_changed', baseline({ ...BASELINE, status: 'guessed' })],
    ['outcome_value_changed', { field: 'category' }],
    ['outcome_value_changed', category('likely')],
    ['event_no_longer_applies', { gameId: 7, reason: 'game_canceled' }],
    ['event_no_longer_applies', { ...DROPPED, eventTypeId: 7 }],
    ['event_no_longer_applies', { ...DROPPED, gameId: 0 }],
    ['event_no_longer_applies', { ...DROPPED, reason: 'snowed_in' }],
  ])('reads nothing from a missing or a wrong value (%s %o)', (kind, stored) => {
    expect(readUpdateDetail(kind, stored)).toStrictEqual({ kind, detail: null });
  });

  it('[CL-ALE-20] reads an instant up to the last one a date holds', () => {
    for (const scheduledStartAt of [LAST_INSTANT, -LAST_INSTANT]) {
      const read = readUpdateDetail('expected_game_changed', moved(scheduledStartAt));
      expect(read.detail).toStrictEqual(moved(scheduledStartAt));
    }
  });

  it.each([LAST_INSTANT + 1, -LAST_INSTANT - 1, 1.5, '2026-11-20T00:30:00Z'])(
    '[CL-ALE-20] reads nothing from a start of %s, which is no instant',
    (scheduledStartAt) => {
      const read = readUpdateDetail('expected_game_changed', {
        entryId: 4,
        previous: { scheduledStartAt, isStartTimeTbd: false },
      });
      expect(read.detail).toBeNull();
    },
  );

  it.each<Kind>([
    'event_added',
    'event_dismissed',
    'event_reinstated',
    'context_corrected',
    'profile_values_entered',
    'profile_changed_since_issue',
    'caveats_changed',
    'outcome_recorded',
  ])('reads no detail for %s, whatever its row holds', (kind) => {
    for (const stored of [{}, { articleId: 12 }, { added: ['small_sample'] }]) {
      expect(readUpdateDetail(kind, stored)).toStrictEqual({ kind, detail: null });
    }
  });

  it('drops the keys that the shape does not name', () => {
    const read = readUpdateDetail('expected_game_changed', {
      ...GAMES,
      reason: 'canceled',
      note: 'kept nowhere',
    });
    expect(read.detail).toStrictEqual({ ...GAMES, reason: 'canceled' });
    const start = readUpdateDetail('expected_game_changed', {
      entryId: 4,
      previous: { scheduledStartAt: 0, isStartTimeTbd: false, note: 'kept nowhere' },
    });
    expect(start.detail).toStrictEqual(moved(0));
  });

  it('gives the type of the detail to a reader that tests the kind', () => {
    type DetailOf<K extends Kind> = Extract<SheetUpdate, { kind: K }>['detail'];
    expectTypeOf<DetailOf<'late_mark_changed'>>().toEqualTypeOf<{ isLate: boolean } | null>();
    expectTypeOf<DetailOf<'source_added'>>().toEqualTypeOf<{ articleId: number } | null>();
    expectTypeOf<DetailOf<'caveats_changed'>>().toEqualTypeOf<null>();
    expectTypeOf<DetailOf<'expected_game_changed'>>().toEqualTypeOf<ExpectedGameChange | null>();
    type Start = Extract<ExpectedGameChange, { entryId: number }>['previous']['scheduledStartAt'];
    expectTypeOf<Start>().toEqualTypeOf<EpochMs>();
    type Dropped = NonNullable<DetailOf<'event_no_longer_applies'>>;
    expectTypeOf<Dropped['reason']>().toEqualTypeOf<DerivationDropReason>();
  });
});
