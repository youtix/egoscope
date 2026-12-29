import { render, screen, within } from '@testing-library/react';
import axe from 'axe-core';
import { describe, expect, it, onTestFinished } from 'vitest';

import { createTestDatabase, eventImportWarnings } from '@/lib/db';
import { getEvent } from '@/lib/events';
import {
  DATABASE_TEST_TIMEOUT_MS,
  insertEventType,
  insertHistoricalEvent,
  insertImport,
  insertPlayer,
  insertRequest,
} from '@/lib/testing';
import { DefinitionList } from '@/lib/ui';
import { definition } from '@/lib/wording';

import { historicalFacts } from './historical-block-facts';

import type { HistoricalFactsInput } from './historical-block-facts';
import type { Database } from '@/lib/db';
import type { ImportWarning } from '@/lib/events';

// The WCAG 2.2 A and AA rules, as the end-to-end watch runs them (CL-IHM-08).
const WCAG_22_AA = { runOnly: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'] };
// The other event that a shared link names, by its identifier.
const OTHER_EVENT_ID = 42;
// Fourteen kinds, no field or one of five, then three columns that are empty or not.
const COMBINATIONS = 14 * 6 * 2 * 2 * 2;
// Those that the checks of `event_import_warnings` take: 25 of the four kinds that name a
// text, 4 of the two that a date raises and 8 of the eight others.
const STORABLE_WARNINGS = 37;
// What PostgreSQL answers to a row that a CHECK refuses.
const CHECK_VIOLATION = '23514';

/** A warning of the import, of `kind`, with the values that `values` give. */
function warning(
  kind: ImportWarning['kind'],
  values: Partial<Omit<ImportWarning, 'kind'>> = {},
): ImportWarning {
  return {
    importId: 3,
    kind,
    field: null,
    sourceDropCause: null,
    relatedPosition: null,
    relatedPlayerEventId: null,
    ...values,
  };
}

// A historical event with nothing beyond its confidence and precedence, brought by import 7.
const BARE: HistoricalFactsInput = {
  event: {
    researchConfidence: 'high',
    unverifiedNote: null,
    precedence: 'established',
    importWarnings: [],
  },
  trace: {
    originImportNumber: 7,
    sourceImportNumbers: [],
    sources: [
      { sourceId: 11, position: 1, linkStatus: null, spotCheckVerdict: null },
      { sourceId: 12, position: 2, linkStatus: null, spotCheckVerdict: null },
    ],
  },
  type: null,
};

/** The facts of the block for `input`, rendered. */
function shown(input: HistoricalFactsInput) {
  return render(<DefinitionList items={historicalFacts(input)} />);
}

/** The facts, each its label and its value as read, in their order. */
function factsShown(): readonly (readonly [string, string])[] {
  const values = screen.getAllByRole('definition');
  return screen
    .getAllByRole('term')
    .map((term, index) => [term.firstChild?.textContent ?? '', values[index]?.textContent ?? '']);
}

/** The lines of the list fact `label`. */
function lines(label: string): readonly string[] {
  const index = factsShown().findIndex(([term]) => term === label);
  const value = screen.getAllByRole('definition')[index];
  if (value === undefined) {
    throw new Error(`No fact ${label} is shown.`);
  }
  return within(value)
    .getAllByRole('listitem')
    .map((item) => item.textContent);
}

/** The labels of `warnings`, as the block lists them. */
function warningLabels(...warnings: readonly ImportWarning[]): readonly string[] {
  shown({
    ...BARE,
    event: { ...BARE.event, importWarnings: warnings },
    type: { sheet: { name: 'Media storm' } },
  });
  return lines('Import warnings');
}

/** A warning as its columns take it. */
type WarningValues = typeof eventImportWarnings.$inferInsert;

/** Each of `rows` once with each of the `choices` of one more column. */
function crossed(
  rows: readonly WarningValues[],
  choices: readonly Partial<WarningValues>[],
): readonly WarningValues[] {
  return rows.flatMap((row) => choices.map((choice) => ({ ...row, ...choice })));
}

/**
 * Every combination that the columns of a warning of the event `playerEventId` allow: each
 * kind, no field or one of them, no cause or one, no position or 1, and no other event or
 * `otherEventId`.
 */
function everyWarning(
  { playerEventId, importId }: Pick<WarningValues, 'playerEventId' | 'importId'>,
  otherEventId: number,
): readonly WarningValues[] {
  const { kind, field, sourceDropCause } = eventImportWarnings;
  let rows: readonly WarningValues[] = kind.enumValues.map((value) => ({
    playerEventId,
    importId,
    kind: value,
  }));
  const columns: readonly (readonly Partial<WarningValues>[])[] = [
    [null, ...field.enumValues].map((value) => ({ field: value })),
    [null, sourceDropCause.enumValues[0]].map((value) => ({ sourceDropCause: value })),
    [null, 1].map((value) => ({ relatedPosition: value })),
    [null, otherEventId].map((value) => ({ relatedPlayerEventId: value })),
  ];
  for (const choices of columns) {
    rows = crossed(rows, choices);
  }
  return rows;
}

/** Whether the database stores the warning: false when one of its checks refuses it, any other error failing the test. */
async function isStored(db: Database, values: WarningValues): Promise<boolean> {
  try {
    await db.insert(eventImportWarnings).values(values);
    return true;
  } catch (error) {
    expect(error).toMatchObject({ cause: { code: CHECK_VIOLATION } });
    return false;
  }
}

/** The warnings of the historical event `eventId`, read back as the event page reads them. */
async function warningsRead(db: Database, eventId: number): Promise<readonly ImportWarning[]> {
  const event = await getEvent(db, eventId);
  if (event?.origin !== 'historical') {
    throw new Error('The historical event written is not read back.');
  }
  return event.importWarnings;
}

/** Two historical events of one import, on a database of the test's own. */
async function twoHistoricalEvents() {
  const database = await createTestDatabase();
  onTestFinished(database.close);
  const { db } = database;
  const player = await insertPlayer(db);
  await insertEventType(db);
  const origin = await insertImport(db, {
    request: await insertRequest(db, { playerId: player.id }),
  });
  const written = { playerId: player.id, originImportId: origin.id };
  const event = await insertHistoricalEvent(db, written);
  const other = await insertHistoricalEvent(db, written);
  return { db, origin, event, other };
}

describe('the facts of the historical block', () => {
  it('[IMP-19] [IMP-31] [IMP-15] [IMP-18] [IMP-17] [IMP-23] shows the confidence, the note, the precedence, the warnings, the imports and the marks of the sources, in that order', () => {
    shown({
      event: {
        researchConfidence: 'medium',
        unverifiedNote: 'The date of the first report could not be checked.',
        precedence: 'uncertain',
        importWarnings: [warning('time_ignored'), warning('confidence_defaulted')],
      },
      trace: {
        originImportNumber: 7,
        sourceImportNumbers: [9, 12],
        sources: [
          { sourceId: 11, position: 1, linkStatus: null, spotCheckVerdict: 'inconsistent' },
          { sourceId: 12, position: 2, linkStatus: 'not_found', spotCheckVerdict: 'consistent' },
          { sourceId: 13, position: 3, linkStatus: null, spotCheckVerdict: null },
        ],
      },
      type: null,
    });

    expect(factsShown()).toStrictEqual([
      ['Research confidence', 'Medium'],
      ['Not verified', 'The date of the first report could not be checked.'],
      ['Precedence', 'Uncertain'],
      ['Import warnings', 'Time ignoredResearch confidence set to low'],
      ['Origin import', 'Import no. 7'],
      ['Imports that added sources', 'Import no. 9Import no. 12'],
      ['Link check', 'Source 2: Not found'],
      ['Spot check', 'Source 1: InconsistentSource 2: Consistent'],
    ]);
    expect(lines('Import warnings')).toStrictEqual([
      'Time ignored',
      'Research confidence set to low',
    ]);
    expect(lines('Imports that added sources')).toStrictEqual(['Import no. 9', 'Import no. 12']);
    expect(lines('Spot check')).toStrictEqual(['Source 1: Inconsistent', 'Source 2: Consistent']);
  });

  it('[IMP-19] [IMP-31] leaves out each part that holds nothing: no note, no warning, no other import and no marked source', () => {
    shown(BARE);

    expect(factsShown()).toStrictEqual([
      ['Research confidence', 'High'],
      ['Precedence', 'Established'],
      ['Origin import', 'Import no. 7'],
    ]);
  });

  it('[IMP-18] writes each precedence, the two that give no counted case included', () => {
    const precedences = (['not_established', 'to_verify'] as const).map((precedence) => {
      const { unmount } = shown({ ...BARE, event: { ...BARE.event, precedence } });
      const value = factsShown()[1]?.[1];
      unmount();
      return value;
    });

    expect(precedences).toStrictEqual(['Not established', 'To verify']);
  });

  it('[IMP-19] [CL-IMP-02] labels each warning of an event with the values it names, a placeholder that starts a label written with a capital', () => {
    expect(
      warningLabels(
        warning('attached_to_surviving_type'),
        warning('type_not_declared_covered'),
        warning('outside_declared_period'),
        warning('possible_statistics', { field: 'description' }),
        warning('source_dropped', { relatedPosition: 3, sourceDropCause: 'home_page' }),
        warning('source_outlet_or_title_missing', { relatedPosition: 2 }),
        warning('confidence_defaulted'),
        warning('context_defaulted'),
        warning('text_too_long_ignored', { field: 'description' }),
        warning('text_quotation_mark_ignored', { field: 'unverified_note' }),
        warning('non_standard_date'),
        warning('time_ignored'),
        warning('possible_citation_marker', { field: 'detail' }),
      ),
    ).toStrictEqual([
      'Attached to the surviving type Media storm',
      'Type not declared as covered',
      'Outside the declared period',
      'May contain statistics or a score',
      'Source 3 dropped: Home page',
      'Outlet or title missing in source 2',
      'Research confidence set to low',
      'Context set to unknown',
      'Description too long, ignored',
      'Quotation mark in unverified note, ignored',
      'Date written in a non-standard form',
      'Time ignored',
      'Possible citation marker in context detail',
    ]);
  });

  it('[IMP-19] names each text that a text warning concerns in its own words, never by its stored key', () => {
    expect(
      warningLabels(
        warning('text_too_long_ignored', { field: 'unverified_note' }),
        warning('text_too_long_ignored', { field: 'detail' }),
        warning('possible_citation_marker', { field: 'description' }),
      ),
    ).toStrictEqual([
      'Unverified note too long, ignored',
      'Context detail too long, ignored',
      'Possible citation marker in description',
    ]);
  });

  it.each([
    [
      'Possible citation marker in outlet (source 2 as pasted)',
      warning('possible_citation_marker', { field: 'outlet', relatedPosition: 2 }),
    ],
    [
      'Possible citation marker in title (source 3 as pasted)',
      warning('possible_citation_marker', { field: 'title', relatedPosition: 3 }),
    ],
    [
      'Possible citation marker in unverified note',
      warning('possible_citation_marker', { field: 'unverified_note' }),
    ],
    [
      'Date written in a non-standard form (source 3 as pasted)',
      warning('non_standard_date', { relatedPosition: 3 }),
    ],
    ['Time ignored (source 1 as pasted)', warning('time_ignored', { relatedPosition: 1 })],
    [
      'May contain statistics or a score',
      warning('possible_statistics', { field: 'unverified_note' }),
    ],
  ])(
    '[IMP-19] [CL-IMP-02] writes "%s", naming the source that raised the warning when one did',
    (line, raised) => {
      expect(warningLabels(raised)).toStrictEqual([line]);
    },
  );

  it(
    '[IMP-19] [CL-IMP-02] words every warning that the database can hold, none empty and none by a stored key',
    async () => {
      const { db, origin, event, other } = await twoHistoricalEvents();
      const tried = everyWarning({ playerEventId: event.id, importId: origin.id }, other.id);

      const stored = await Promise.all(tried.map(async (values) => isStored(db, values)));
      const labels = warningLabels(...(await warningsRead(db, event.id)));

      expect(tried).toHaveLength(COMBINATIONS);
      expect(stored.filter(Boolean)).toHaveLength(STORABLE_WARNINGS);
      expect(labels).toHaveLength(STORABLE_WARNINGS);
      // Only a stored key holds an underscore.
      expect(labels.filter((line) => line === '' || line.includes('_'))).toStrictEqual([]);
    },
    DATABASE_TEST_TIMEOUT_MS,
  );

  it('[IMP-14] [IMP-19] writes the cause of each dropped source', () => {
    const causes = [
      'incomplete_address',
      'disallowed_domain',
      'publication_date_missing',
      'publication_date_malformed',
      'publication_date_in_future',
    ] as const;

    expect(
      warningLabels(
        ...causes.map((sourceDropCause, index) =>
          warning('source_dropped', { relatedPosition: index + 1, sourceDropCause }),
        ),
      ),
    ).toStrictEqual([
      'Source 1 dropped: Not a complete article address',
      'Source 2 dropped: Disallowed domain',
      'Source 3 dropped: Publication date missing',
      'Source 4 dropped: Publication date malformed',
      'Source 5 dropped: Published after the import day',
    ]);
  });

  it('[IMP-17] [IMP-37] writes a shared link as a link to the other event, by reference, around the words of its label', () => {
    // The words before the link and the link itself, in the order of the label.
    expect(
      warningLabels(warning('shared_link', { relatedPlayerEventId: OTHER_EVENT_ID })),
    ).toStrictEqual(['Same link as another event']);
    expect(
      within(screen.getByRole('listitem')).getByRole('link', { name: 'another event' }),
    ).toHaveAttribute('href', `/events/${String(OTHER_EVENT_ID)}`);
  });

  it('[IHM-15] opens the definition of the research confidence and of the precedence from their first label', () => {
    shown(BARE);

    const opened = [
      [
        screen.getByRole('button', { name: 'Research confidence' }),
        definition('researchConfidence'),
      ],
      [screen.getByRole('button', { name: 'Precedence' }), definition('precedence')],
    ] as const;

    for (const [button, { text }] of opened) {
      expect(button).toHaveAttribute('popovertarget', screen.getByText(text, { exact: true }).id);
    }
  });

  it('[IHM-61] passes the WCAG 2.2 AA rules with every part shown', async () => {
    const { container } = shown({
      ...BARE,
      event: {
        ...BARE.event,
        unverifiedNote: 'Not checked.',
        importWarnings: [
          warning('shared_link', { relatedPlayerEventId: OTHER_EVENT_ID }),
          warning('possible_citation_marker', { field: 'outlet', relatedPosition: 2 }),
        ],
      },
      trace: { ...BARE.trace, sourceImportNumbers: [8] },
    });

    const results = await axe.run(container, WCAG_22_AA);

    expect(results.violations).toStrictEqual([]);
  });

  describe('a warning that lacks what the database guarantees, a bug', () => {
    it.each([
      ['its type', warning('attached_to_surviving_type'), 'its type'],
      ['its cause', warning('source_dropped', { relatedPosition: 1 }), 'its cause'],
      ['its position', warning('source_outlet_or_title_missing'), 'the position of its source'],
      ['its text', warning('text_too_long_ignored'), 'the text it names'],
      ['the other event', warning('shared_link'), 'the other event'],
    ])('is refused without %s', (_what, lacking, named) => {
      expect(() =>
        historicalFacts({ ...BARE, event: { ...BARE.event, importWarnings: [lacking] } }),
      ).toThrow(`A warning or a historical event lacks ${named}, which the database guarantees.`);
    });

    it('is refused for an event without its origin import', () => {
      expect(() =>
        historicalFacts({ ...BARE, trace: { ...BARE.trace, originImportNumber: null } }),
      ).toThrow(
        'A warning or a historical event lacks its origin import, which the database guarantees.',
      );
    });
  });
});
