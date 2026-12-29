import { describe, expect, expectTypeOf, it } from 'vitest';

import { readResult } from '@/lib/ai-exchange';

import { storedWarning, valuesAsRead } from './save-trace-values';

import type { ResultWarning } from '@/lib/ai-exchange';

// The keys of format 1.0 that object literals cannot spell.
const FORMAT_VERSION = 'format_version';
const COVERED_TYPES = 'covered_types';
const COVERED_PERIOD = 'covered_period';
const EVENT_TYPE = 'event_type';
const PUBLIC_DATE = 'public_date';
// The longest identifier of an event type, then one character more.
const LONGEST_TYPE = 'a'.repeat(50);
const DAY = '2020-11-02';

/** The values as read of the one event of a result that gives it this type and date. */
function valuesOf(type: string | undefined, date: string | undefined): unknown {
  const text = JSON.stringify({
    format: 'egoscope-backtest',
    [FORMAT_VERSION]: '1.0',
    [COVERED_TYPES]: ['media-storm'],
    [COVERED_PERIOD]: { start: '2020-10-01', end: '2021-06-30' },
    events: [{ [EVENT_TYPE]: type, [PUBLIC_DATE]: date }],
  });
  const read = readResult(text, ['media-storm']);
  const [event] = read.ok ? read.result.events : [];
  return event && valuesAsRead(event);
}

describe('the type as read that the trace keeps', () => {
  it.each([
    ['surprise-party', 'surprise-party'],
    ['  surprise-party  ', 'surprise-party'],
    [LONGEST_TYPE, LONGEST_TYPE],
    [`${LONGEST_TYPE}a`, null],
    ['He missed a flight.', null],
    ['Surprise-Party', null],
    ['surprise_party', null],
    ['-surprise', null],
    [undefined, null],
  ])('[IMP-31] [CL-IMP-02] [DSN-18] keeps of the type %j %j', (type, kept) => {
    expect(valuesOf(type, DAY)).toStrictEqual({ eventTypeAsRead: kept, dateAsRead: DAY });
  });
});

describe('the date as read that the trace keeps', () => {
  it.each([
    [DAY, DAY],
    ['2020-11-02T10:00+01:00', '2020-11-02T10:00+01:00'],
    ['2020-11-02 10:00Z', '2020-11-02 10:00Z'],
    ['2021-02-30', '2021-02-30'],
    ['2021-02-30T10:00+01:00', '2021-02-30T10:00+01:00'],
    ['January 2021', null],
    ['2020-11-02 after the game', null],
    [undefined, null],
  ])('[IMP-31] [CL-IMP-02] [CL-IMP-08] [DSN-18] keeps of the date %j %j', (date, kept) => {
    expect(valuesOf('media-storm', date)).toStrictEqual({
      eventTypeAsRead: 'media-storm',
      dateAsRead: kept,
    });
  });
});

// Every kind of whole-result warning, as the preview gives it and as the row keeps it.
const WARNINGS = [
  [{ kind: 'player_name_differs' }, { kind: 'player_name_differs' }],
  [{ kind: 'format_or_version_missing' }, { kind: 'format_or_version_missing' }],
  [{ kind: 'version_normalized' }, { kind: 'version_normalized' }],
  [{ kind: 'lists_missing' }, { kind: 'lists_missing' }],
  [
    { kind: 'declared_type_not_requested', detail: [' trade-rumor ', 'He had a bad week.'] },
    { kind: 'declared_type_not_requested', detail: ['trade-rumor', null] },
  ],
  [{ kind: 'covered_period_clamped' }, { kind: 'covered_period_clamped' }],
  [{ kind: 'covered_period_time_ignored' }, { kind: 'covered_period_time_ignored' }],
  [{ kind: 'covered_type_repeated' }, { kind: 'covered_type_repeated' }],
  [
    { kind: 'unknown_fields', detail: 3 },
    { kind: 'unknown_fields', detail: 3 },
  ],
  [{ kind: 'events_not_sorted', detail: 4 }, { kind: 'events_not_sorted' }],
  [
    { kind: 'lead_ignored', detail: 2, length: 201, maxLength: 200 },
    { kind: 'lead_ignored', detail: 2 },
  ],
  [
    { kind: 'limitation_ignored', detail: 1 },
    { kind: 'limitation_ignored', detail: 1 },
  ],
  [
    { kind: 'limitation_citation_marker', detail: 2 },
    { kind: 'limitation_citation_marker', detail: 2 },
  ],
  [
    { kind: 'other_request_to_do', reference: 'REQ-2026-0002' },
    { kind: 'other_request_to_do', detail: 'REQ-2026-0002' },
  ],
] satisfies readonly (readonly [ResultWarning, Readonly<Record<string, unknown>>])[];

describe('a whole-result warning that the trace keeps', () => {
  it('[IMP-31] [IMP-10] [CL-IMP-02] [DSN-18] keeps what each warning names, never a free text nor a rank out of order', () => {
    // A kind of warning left out of the list above fails the type check.
    expectTypeOf<
      Exclude<ResultWarning['kind'], (typeof WARNINGS)[number][0]['kind']>
    >().toBeNever();

    expect(WARNINGS.map(([warning]) => storedWarning(warning))).toStrictEqual(
      WARNINGS.map(([, kept]) => kept),
    );
  });
});
