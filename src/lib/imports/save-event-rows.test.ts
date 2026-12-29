import { describe, expect, expectTypeOf, it } from 'vitest';

import { leaguePlayerId, MEDIA_STORM } from '@/lib/testing';

import { newEventOf, newSourceOf } from './save-event-rows';

import type { EventToAdd } from './preview-events';
import type { EventRowContext } from './save-event-rows';
import type { AcceptedEvent, CheckedSource, ImportWarning } from '@/lib/ai-exchange';
import type { NewHistoricalEvent, NewImportWarning } from '@/lib/events';

const PLAYER = leaguePlayerId('p04');
const DISPUTE = 'public-dispute';
const RUMOR = 'trade-rumor';
// The versions of three sheets, all different, so that no test takes one for another.
const OWN_VERSION = 3;
const ABSORBED_VERSION = 5;
const SURVIVOR_VERSION = 7;
// 14 January 2021, 23:30 in UTC−5, which is the 15th in UTC.
const AT = Date.UTC(2021, 0, 15, 4, 30);
const UTC_MINUS_5 = -300;
const LINK = 'https://news.example.com/dispute';

const SOURCE: CheckedSource = {
  position: 2,
  url: `${LINK}?utm_source=feed`,
  cleanedUrl: LINK,
  outlet: 'Courtside Daily',
  title: undefined,
  publicationDate: { kind: 'instant', on: '2021-01-14', at: AT, offsetMinutes: UTC_MINUS_5 },
  dateWarning: undefined,
};

const EVENT: AcceptedEvent = {
  type: { kind: 'type', typeId: MEDIA_STORM, sheetVersion: OWN_VERSION, toRequalify: false },
  publicDate: { kind: 'date', on: '2021-01-14' },
  description: 'The press covers the player for two days.',
  sources: [SOURCE],
  context: { injuryReturn: 'no', gameStakes: 'unknown', detail: 'He came back from a trip.' },
  researchConfidence: 'medium',
  unverifiedNote: undefined,
};

const CONTEXT: EventRowContext = {
  playerId: PLAYER,
  typeAsRead: MEDIA_STORM,
  requestedIds: [MEDIA_STORM, DISPUTE],
  sources: [SOURCE],
  sharedWith: new Map(),
};

type Case = Readonly<{
  event?: Partial<AcceptedEvent>;
  warnings?: readonly ImportWarning[];
  context?: Partial<EventRowContext>;
}>;

/** The row of an event to add that the preview shows with an established precedence. */
function rowOf({ event = {}, warnings = [], context = {} }: Case = {}): NewHistoricalEvent {
  const toAdd: EventToAdd = {
    position: 1,
    outcome: 'added',
    eventTypeId: MEDIA_STORM,
    event: { ...EVENT, ...event },
    warnings,
    keptDistinctFrom: null,
    possibleDuplicates: [],
    flagged: false,
    precedence: 'established',
    season: { kind: 'season', season: '2020-21' },
  };
  return newEventOf(toAdd, { ...CONTEXT, ...context });
}

// The length and the maximum of a text too long, which no row stores.
const LENGTH = { length: 201, maxLength: 200 };

// Each kind of warning as the checks raise it, then as it is stored.
const STORED = [
  [
    { kind: 'attached_to_surviving_type', typeId: MEDIA_STORM },
    { kind: 'attached_to_surviving_type' },
  ],
  [{ kind: 'type_not_declared_covered' }, { kind: 'type_not_declared_covered' }],
  [{ kind: 'outside_declared_period' }, { kind: 'outside_declared_period' }],
  [{ kind: 'confidence_defaulted' }, { kind: 'confidence_defaulted' }],
  [{ kind: 'context_defaulted' }, { kind: 'context_defaulted' }],
  [
    { kind: 'source_dropped', position: 3, cause: 'home_page' },
    { kind: 'source_dropped', sourceDropCause: 'home_page', relatedPosition: 3 },
  ],
  [
    { kind: 'source_outlet_or_title_missing', position: 2 },
    { kind: 'source_outlet_or_title_missing', relatedPosition: 2 },
  ],
  [
    { kind: 'possible_statistics', field: 'description' },
    { kind: 'possible_statistics', field: 'description' },
  ],
  [
    { kind: 'possible_citation_marker', field: 'unverified_note' },
    { kind: 'possible_citation_marker', field: 'unverified_note' },
  ],
  [
    { kind: 'possible_citation_marker', field: 'title', sourcePosition: 2 },
    { kind: 'possible_citation_marker', field: 'title', relatedPosition: 2 },
  ],
  [
    { kind: 'text_too_long_ignored', field: 'detail', ...LENGTH },
    { kind: 'text_too_long_ignored', field: 'detail' },
  ],
  [
    { kind: 'text_quotation_mark_ignored', field: 'unverified_note', character: '"' },
    { kind: 'text_quotation_mark_ignored', field: 'unverified_note' },
  ],
  [{ kind: 'non_standard_date' }, { kind: 'non_standard_date' }],
  [
    { kind: 'non_standard_date', sourcePosition: 3 },
    { kind: 'non_standard_date', relatedPosition: 3 },
  ],
  [{ kind: 'time_ignored' }, { kind: 'time_ignored' }],
  [
    { kind: 'time_ignored', sourcePosition: 1 },
    { kind: 'time_ignored', relatedPosition: 1 },
  ],
  [
    { kind: 'shared_link', otherPosition: 4 },
    { kind: 'shared_link', sharedWith: { eventIndex: 2 } },
  ],
] as const satisfies readonly (readonly [ImportWarning, NewImportWarning])[];

describe('an event of the preview as the row to create', () => {
  it('[IMP-14] [IMP-19] [CL-IMP-09] keeps a date alone, the context without its detail, and a precedence to verify', () => {
    expect(rowOf()).toStrictEqual({
      playerId: PLAYER,
      eventTypeId: MEDIA_STORM,
      sheetEventTypeId: MEDIA_STORM,
      sheetVersionNumber: OWN_VERSION,
      referenceDate: { on: '2021-01-14', at: null },
      description: 'The press covers the player for two days.',
      context: {
        injuryReturn: { value: 'no', origin: 'research' },
        gameStakes: { value: 'unknown', origin: 'research' },
      },
      researchConfidence: 'medium',
      unverifiedNote: null,
      precedence: 'to_verify',
      sources: [newSourceOf(SOURCE)],
      warnings: [],
    });
  });

  it('[CL-IMP-09] keeps the date of a timed event as written, with its instant and its offset, and its note', () => {
    const event = { publicDate: SOURCE.publicationDate, unverifiedNote: 'He may have left.' };

    expect(rowOf({ event })).toMatchObject({
      referenceDate: { on: '2021-01-14', at: AT, offsetMinutes: UTC_MINUS_5 },
      unverifiedNote: 'He may have left.',
    });
  });

  it('[IMP-14] [CL-IMP-09] keeps a source with its link as given, its cleaned link, its texts or none, and its date', () => {
    const texts = { outlet: undefined, title: 'A day of wide coverage' };
    const publicationDate = { kind: 'date', on: '2021-01-13' } as const;

    expect(newSourceOf(SOURCE)).toStrictEqual({
      url: `${LINK}?utm_source=feed`,
      cleanedUrl: LINK,
      outlet: 'Courtside Daily',
      title: null,
      publicationDate: { on: '2021-01-14', at: AT, offsetMinutes: UTC_MINUS_5 },
    });
    expect(newSourceOf({ ...SOURCE, ...texts, publicationDate })).toMatchObject({
      outlet: null,
      title: 'A day of wide coverage',
      publicationDate: { on: '2021-01-13', at: null },
    });
  });

  it.each([
    [
      'its own type, even when the merge that covers the union absorbed the type read',
      { sheetVersion: OWN_VERSION, toRequalify: false, typeAsRead: ' Public-Dispute ' },
      { sheetEventTypeId: MEDIA_STORM, sheetVersionNumber: OWN_VERSION },
    ],
    [
      'the absorbed type that the request asked, in the spelling of the request',
      { sheetVersion: ABSORBED_VERSION, toRequalify: true, typeAsRead: ' Public-Dispute ' },
      { sheetEventTypeId: DISPUTE, sheetVersionNumber: ABSORBED_VERSION },
    ],
    [
      'the surviving type when the request did not ask the absorbed one',
      { sheetVersion: SURVIVOR_VERSION, toRequalify: true, typeAsRead: RUMOR },
      { sheetEventTypeId: MEDIA_STORM, sheetVersionNumber: SURVIVOR_VERSION },
    ],
  ])(
    '[IMP-30] [CL-IMP-21] takes the sheet version of %s',
    (_case, { typeAsRead, ...judged }, sheet) => {
      const type = { kind: 'type', typeId: MEDIA_STORM, ...judged } as const;

      expect(rowOf({ event: { type }, context: { typeAsRead } })).toMatchObject({
        eventTypeId: MEDIA_STORM,
        ...sheet,
      });
    },
  );

  it('[IMP-11] throws for an event that still awaits its split choice', () => {
    const type = { kind: 'split_choice', splitTypeId: DISPUTE, resultingTypeIds: [] } as const;

    expect(() => rowOf({ event: { type } })).toThrow('awaits its split choice');
  });

  it('[IMP-19] [CL-IMP-02] stores each kind of warning with what it names and nothing more', () => {
    const sharedWith = new Map([[4, { eventIndex: 2 }]]);
    const warnings = STORED.map(([raised]) => raised);

    const row = rowOf({ warnings, context: { sharedWith } });

    expect(row.warnings).toStrictEqual(STORED.map(([, stored]) => stored));
    // A new kind without its row above fails the type check here.
    expectTypeOf(warnings).items.toHaveProperty('kind').toEqualTypeOf<ImportWarning['kind']>();
  });

  it('[IMP-17] [IMP-37] stores no shared link that names no recorded event', () => {
    const warnings = [{ kind: 'shared_link', otherPosition: 5 }] as const;

    expect(rowOf({ warnings }).warnings).toStrictEqual([]);
  });
});
