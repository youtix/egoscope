import { describe, expect, it } from 'vitest';

import { checkEventParts } from './check-event-parts';
import { checkEvents } from './check-events';
import { readDate } from './dates';

import type { EventPartChecks } from './check-event-parts';
import type { EventCheckContext } from './check-events';
import type { ResearchEvent, ResearchSource } from './format';

const REQUEST = { startOn: '2019-10-01', endOn: '2026-11-11' };
const ARTICLE = 'https://www.media-national.example/basket/2019/10/14/player-a-taunted';
const SOCIAL_POST = 'https://social.example/posts/1';
const DESCRIPTION = 'An opposing player publicly mocks player A at a press conference.';
const QUOTED = 'He said "never again" to the press.';
const OUTLET = 'A national outlet (fictitious)';
const TITLE = 'Player A taunted by an opponent';
// A day inside the requested period, before the player's first NBA game on 2019-10-23.
const BEFORE_FIRST_GAME = '2019-10-14';

// The record approach, withdrawn since the request, is not validated today; the trade
// request, validated, is not in the request.
const CONTEXT: EventCheckContext = {
  taxonomy: [
    { id: 'public-humiliation', standing: 'research', status: 'validated' },
    { id: 'record-approach', standing: 'research', status: 'withdrawn' },
    { id: 'trade-request', standing: 'research', status: 'validated' },
  ],
  requestedTypes: [
    { id: 'public-humiliation', period: REQUEST, sheetVersion: 2 },
    { id: 'record-approach', period: REQUEST, sheetVersion: 1 },
  ],
  coveredTypes: ['public-humiliation', 'record-approach'],
  declaredPeriod: REQUEST,
  firstNbaGameOn: '2019-10-23',
  splitChoices: [],
  maxDescriptionLength: 200,
  maxSourcesPerEvent: 2,
  maxSourceLeadDays: 1,
  sourceRules: {
    // The cleaning of COL-28 as these tests need it, which the engine owns: no fragment.
    cleanLink: (url) => url.split('#', 1)[0] ?? url,
    disallowedDomains: ['social.example'],
    checkedAt: Date.UTC(2026, 10, 20, 12),
  },
};

/** A source of the national outlet, published on `date`. */
const source = (date: string, changes: Partial<ResearchSource> = {}): ResearchSource => ({
  url: ARTICLE,
  outlet: OUTLET,
  title: TITLE,
  publicationDate: readDate(date),
  ...changes,
});

/** An event of a validated, requested type that every check accepts, changed as given. */
const event = (changes: Partial<ResearchEvent> = {}): ResearchEvent => ({
  eventType: 'public-humiliation',
  publicDate: readDate('2021-01-14'),
  description: DESCRIPTION,
  sources: [source('2021-01-14')],
  context: { injuryReturn: 'no', gameStakes: 'normal', detail: undefined },
  researchConfidence: 'high',
  unverifiedNote: undefined,
  ...changes,
});

/** The kept source of the national outlet at position 1, published on `on`, its link cleaned. */
const keptArticle = (on: string): EventPartChecks['keptSources'][number] => ({
  position: 1,
  url: `${ARTICLE}#comments`,
  cleanedUrl: ARTICLE,
  outlet: OUTLET,
  title: TITLE,
  publicationDate: { kind: 'date', on },
  dateWarning: undefined,
});

// An event of a type not validated today, dated before the first NBA game, whose
// description holds a quotation mark, with a source kept and one on a disallowed domain.
const EVERY_PROBLEM = event({
  eventType: 'record-approach',
  publicDate: readDate(BEFORE_FIRST_GAME),
  description: QUOTED,
  sources: [
    source(BEFORE_FIRST_GAME, { url: `${ARTICLE}#comments` }),
    source(BEFORE_FIRST_GAME, { url: SOCIAL_POST }),
  ],
});

/** The verdicts on the type and the date `on` of an event of a type the request does not hold. */
const notRequested = (on: string): Pick<EventPartChecks, 'type' | 'publicDate'> => {
  const { type, publicDate } = checkEventParts(
    event({ eventType: 'trade-request', publicDate: readDate(on), sources: [source(on)] }),
    1,
    CONTEXT,
  );
  return { type, publicDate };
};

const QUOTATION_MARK = { reason: 'description_quotation_mark', character: '"' } as const;
const DROPPED_POST = { kind: 'source_dropped', position: 2, cause: 'disallowed_domain' } as const;

describe('checkEventParts', () => {
  it('[IMP-11] [IMP-12] [IMP-13] [IMP-14] gives the ignore reasons of the type and of the date, the refusals and the dropped sources together, with the kept source and its cleaned link', () => {
    const expected: EventPartChecks = {
      ignoreReasons: ['type_not_validated', 'before_first_nba_game'],
      refusals: [QUOTATION_MARK],
      droppedSources: [DROPPED_POST],
      keptSources: [keptArticle(BEFORE_FIRST_GAME)],
      type: { kind: 'ignored', reason: 'type_not_validated' },
      publicDate: { kind: 'ignored', reason: 'before_first_nba_game' },
      description: { ok: false, refusals: [QUOTATION_MARK], warnings: [] },
      sourceWarnings: [DROPPED_POST],
      sourceRefusals: [],
    };

    expect(checkEventParts(EVERY_PROBLEM, 1, CONTEXT)).toStrictEqual(expected);
    // The import stops at the first reason, the type's.
    expect(checkEvents([EVERY_PROBLEM], CONTEXT)).toStrictEqual([
      { position: 1, outcome: 'ignored', reason: 'type_not_validated' },
    ]);
  });

  it('[IMP-12] [IMP-14] puts a refused date before the description refusal, and checks no lead without a date', () => {
    const malformed = {
      ...EVERY_PROBLEM,
      publicDate: readDate('14/10/2019'),
      sources: [source('2019-10-01', { url: `${ARTICLE}#comments` })],
    };

    expect(checkEventParts(malformed, 1, CONTEXT)).toMatchObject({
      ignoreReasons: ['type_not_validated'],
      refusals: [{ reason: 'public_date_malformed' }, QUOTATION_MARK],
      publicDate: { kind: 'refused', refusal: { reason: 'public_date_malformed' } },
      sourceRefusals: [],
    });
  });

  it('[IMP-11] [IMP-12] judges the date of a type that the request does not hold against the first NBA game alone', () => {
    // After the end of the request, which no requested period of the type bounds.
    expect(notRequested('2026-11-15')).toStrictEqual({
      type: { kind: 'ignored', reason: 'type_not_requested' },
      publicDate: {
        kind: 'dated',
        date: { kind: 'date', on: '2026-11-15' },
        warnings: [{ kind: 'outside_declared_period' }],
      },
    });
    expect(notRequested(BEFORE_FIRST_GAME).publicDate).toStrictEqual({
      kind: 'ignored',
      reason: 'before_first_nba_game',
    });
  });

  it('[IMP-14] [CL-IMP-16] keeps every source, oldest first, beyond the maximum that the import keeps', () => {
    const parts = checkEventParts(
      event({
        sources: [source('2021-01-14T18:00:00+00:00'), source('2021-01-13'), source('2021-01-14')],
      }),
      1,
      CONTEXT,
    );

    expect(parts.keptSources.map(({ position }) => position)).toStrictEqual([2, 1, 3]);
    expect(parts.refusals).toStrictEqual([]);
  });

  it('[IMP-12] [IMP-14] [CL-IMP-11] checks the lead of a source behind a date that puts the event outside the request', () => {
    const early = event({
      publicDate: readDate(BEFORE_FIRST_GAME),
      sources: [source('2019-10-10')],
    });

    expect(checkEventParts(early, 1, CONTEXT)).toMatchObject({
      ignoreReasons: ['before_first_nba_game'],
      refusals: [{ reason: 'source_before_public_date', sourcePosition: 1 }],
      sourceRefusals: [{ reason: 'source_before_public_date', sourcePosition: 1 }],
    });
  });

  it('[IMP-11] [IMP-13] [IMP-14] lists the refusals in the order of the import, and drops only the sources that the import drops', () => {
    const refused = event({
      eventType: 'no-such-type',
      description: undefined,
      sources: [source('2021-01-10'), source('2021-01-14', { outlet: undefined })],
    });
    const refusals = [
      { reason: 'type_unknown' },
      { reason: 'description_missing' },
      { reason: 'source_before_public_date', sourcePosition: 1 },
    ];

    expect(checkEventParts(refused, 1, CONTEXT)).toMatchObject({
      ignoreReasons: [],
      refusals,
      droppedSources: [],
      sourceWarnings: [{ kind: 'source_outlet_or_title_missing', position: 2 }],
    });
    expect(checkEvents([refused], CONTEXT)).toMatchObject([{ outcome: 'refused', refusals }]);
    expect(checkEventParts(event({ sources: [] }), 1, CONTEXT).refusals).toStrictEqual([
      { reason: 'no_valid_source' },
    ]);
  });

  it.each([
    [undefined, 'type_missing'],
    ['no-such-type', 'type_unknown'],
  ])(
    '[IMP-12] [IMP-19] ignores an event of type %s dated before the first NBA game, its %s refusal behind the date',
    (eventType, reason) => {
      const early = event({
        eventType,
        publicDate: readDate(BEFORE_FIRST_GAME),
        sources: [source(BEFORE_FIRST_GAME)],
      });

      expect(checkEventParts(early, 1, CONTEXT)).toMatchObject({
        ignoreReasons: ['before_first_nba_game'],
        refusals: [{ reason }],
      });
      expect(checkEvents([early], CONTEXT)).toStrictEqual([
        { position: 1, outcome: 'ignored', reason: 'before_first_nba_game' },
      ]);
    },
  );

  it('[IMP-11] [IMP-12] [IMP-13] [IMP-14] finds nothing on an event that every check accepts', () => {
    expect(checkEventParts(event(), 1, CONTEXT)).toStrictEqual({
      ignoreReasons: [],
      refusals: [],
      droppedSources: [],
      keptSources: [{ ...keptArticle('2021-01-14'), url: ARTICLE }],
      type: {
        kind: 'taken',
        type: { kind: 'type', typeId: 'public-humiliation', sheetVersion: 2, toRequalify: false },
        warnings: [],
      },
      publicDate: { kind: 'dated', date: { kind: 'date', on: '2021-01-14' }, warnings: [] },
      description: { ok: true, value: DESCRIPTION, warnings: [] },
      sourceWarnings: [],
      sourceRefusals: [],
    });
  });
});
