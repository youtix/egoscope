import { inflateRawSync } from 'node:zlib';

import { asc, getTableName, is } from 'drizzle-orm';
import { PgTable } from 'drizzle-orm/pg-core';
import { beforeEach, describe, expect, expectTypeOf, it, onTestFinished } from 'vitest';

import { readResult } from '@/lib/ai-exchange';
import { exportAll } from '@/lib/backups';
import { createTestDatabase, serveTestDatabase } from '@/lib/db';
import * as schema from '@/lib/db';
import { saveDraft } from '@/lib/drafts';
import {
  DATABASE_TEST_TIMEOUT_MS,
  insertEventType,
  insertPlayer,
  insertRequest,
} from '@/lib/testing';
import { fixedClock, installFakeClock, now, toEpochMs } from '@/lib/time';
import everyOutcome from '@data/fixtures/imports/save/every-outcome.json';

import { check } from './preview';
import { save } from './save';
import { storedWarning, valuesAsRead } from './save-trace-values';

import type { ResultWarning } from '@/lib/ai-exchange';
import type { Database } from '@/lib/db';
import type { RequestRow } from '@/lib/testing';

// The keys of format 1.0 that object literals cannot spell.
const FORMAT_VERSION = 'format_version';
const COVERED_TYPES = 'covered_types';
const COVERED_PERIOD = 'covered_period';
const EVENT_TYPE = 'event_type';
const PUBLIC_DATE = 'public_date';
const PUBLICATION_DATE = 'publication_date';
const REQUEST_REFERENCE = 'request_reference';
const UNVERIFIED_LEADS = 'unverified_leads';
const UNVERIFIED_NOTE = 'unverified_note';
const APPROXIMATE_PERIOD = 'approximate_period';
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

// The made-up word that marks all that a save must not keep of a result.
const MARK = 'quillfeather';
const POINTS_KEY = `${MARK}_points`;
const POINTS = '31 points';
const UNKNOWN_FIELD = { [POINTS_KEY]: `${POINTS}, says ${MARK}` };
// The events of the fixture that a save adds, ignores for its date and refuses for its type.
const [ADDED] = everyOutcome.events;
const [IGNORED, REFUSED] = everyOutcome.events.slice(-2);
const LIMITATIONS = ['Subscriber-only articles were not consulted.'];
const NOTE = 'The hour of the conference is not confirmed.';
const AT = toEpochMs(Date.UTC(2026, 11, 1, 9));
// Every table of the database, whichever module owns it.
const EXPORTS: readonly unknown[] = Object.values(schema);
const TABLES = EXPORTS.filter((value): value is PgTable => is(value, PgTable));
// The parts of a ZIP archive that its reader goes through, and where they hold their fields.
const END_RECORD_SIZE = 22;
const CENTRAL_HEADER_SIZE = 46;
const LOCAL_HEADER_SIZE = 30;

/** An event of the fixture whose every text, but its type, carries the mark. */
function marked(event: (typeof everyOutcome.events)[number] | undefined) {
  return {
    ...event,
    description: `The ${MARK} story runs for a week.`,
    sources: [
      {
        url: `https://www.${MARK}.example/story`,
        outlet: `The ${MARK} daily`,
        title: `A ${MARK} story`,
        [PUBLICATION_DATE]: event?.[PUBLIC_DATE],
      },
    ],
    context: { ...event?.context, detail: `The ${MARK} game.` },
    [UNVERIFIED_NOTE]: `The ${MARK} hour is not confirmed.`,
  };
}

/** A lead of `type` whose every other text carries the mark. */
const lead = (type: string) => ({
  [EVENT_TYPE]: type,
  [APPROXIMATE_PERIOD]: `the ${MARK} winter`,
  description: `A ${MARK} rumor about the player.`,
  reason: `Only a ${MARK} forum mentions it.`,
});

/**
 * The pasted result of `request`: an event to add, one to ignore and one to refuse, two leads
 * and one limitation. The mark is in all that a save drops, and in nothing that it keeps.
 */
const markedResult = ({ reference, playerId }: RequestRow): string =>
  JSON.stringify({
    ...everyOutcome,
    ...UNKNOWN_FIELD,
    [REQUEST_REFERENCE]: reference,
    player: { id: playerId, name: `Corwin ${MARK}` },
    events: [
      {
        ...ADDED,
        context: { ...ADDED?.context, detail: `The ${MARK} opener.` },
        [UNVERIFIED_NOTE]: NOTE,
        ...UNKNOWN_FIELD,
      },
      marked(IGNORED),
      { ...marked(REFUSED), [EVENT_TYPE]: `A ${MARK} quarrel.`, [PUBLIC_DATE]: `${MARK} day` },
    ],
    [UNVERIFIED_LEADS]: [lead('media-storm'), lead('trade-rumor')],
    limitations: LIMITATIONS,
  });

/** The names of the texts of `contents` that hold `text`, in any letter case. */
const holding = (contents: ReadonlyMap<string, string>, text: string): readonly string[] =>
  [...contents].filter(([, held]) => held.toLowerCase().includes(text)).map(([name]) => name);

/** The files of the ZIP archive `archive`, by their names, read from its central directory. */
function filesOf(archive: Buffer): ReadonlyMap<string, string> {
  const end = archive.length - END_RECORD_SIZE;
  const files = new Map<string, string>();
  let at = archive.readUInt32LE(end + 16);
  for (let left = archive.readUInt16LE(end + 10); left > 0; left -= 1) {
    const nameAt = at + CENTRAL_HEADER_SIZE;
    const nameEnd = nameAt + archive.readUInt16LE(at + 28);
    const local = archive.readUInt32LE(at + 42);
    const start = local + LOCAL_HEADER_SIZE + archive.readUInt16LE(local + 26);
    const data = archive.subarray(start, start + archive.readUInt32LE(at + 20));
    files.set(archive.toString('utf8', nameAt, nameEnd), inflateRawSync(data).toString('utf8'));
    at = nameEnd;
  }
  return files;
}

/** The files of the archive that the owner downloads, which a backup also writes. */
async function archived(): Promise<ReadonlyMap<string, string>> {
  const download = await exportAll();
  if (!download.ok) {
    throw new Error(`The export is refused: ${JSON.stringify(download.error)}`);
  }
  return filesOf(Buffer.from(await new Response(download.value.body).arrayBuffer()));
}

describe(
  'what a whole save keeps of the pasted text',
  { timeout: DATABASE_TEST_TIMEOUT_MS },
  () => {
    let db: Database;
    let request: RequestRow;

    beforeEach(async () => {
      const database = await createTestDatabase();
      onTestFinished(database.close);
      onTestFinished(serveTestDatabase(database));
      onTestFinished(installFakeClock(fixedClock(AT)));
      db = database.db;
      await insertEventType(db);
      const { id: playerId } = await insertPlayer(db, { source: 'p04' });
      const types = [{ eventTypeId: 'media-storm', startOn: '2020-10-01', endOn: '2021-06-30' }];
      request = await insertRequest(db, { playerId, types });
    }, DATABASE_TEST_TIMEOUT_MS);

    /** The rows of every table, by its name. */
    async function rowsByTable(): Promise<ReadonlyMap<string, string>> {
      const rows = new Map<string, string>();
      for (const table of TABLES) {
        rows.set(getTableName(table), JSON.stringify(await db.select().from(table)));
      }
      return rows;
    }

    /** Keeps the marked result as the draft of its request, then gives its text. */
    async function pasted(): Promise<string> {
      const text = markedResult(request);
      const kept = await saveDraft(db, {
        target: { kind: 'research_result', requestId: request.id },
        text,
        updatedAt: now(),
        knownWithdrawnEventCount: null,
        originDevice: 'Phone',
      });
      if (!kept.ok) {
        throw new Error(`The draft is refused: ${JSON.stringify(kept)}`);
      }
      return text;
    }

    /** Saves the result `text`, its refused event left out, and gives its import. */
    async function saved(text: string): Promise<number> {
      const input = {
        requestId: request.id,
        text,
        decisions: { mode: undefined, splitChoices: [], answers: [], declined: [], verdicts: [] },
      };
      const checked = await check(db, input);
      if (!checked.ok) {
        throw new Error(`The result is refused: ${checked.error.kind}`);
      }
      const confirmations = {
        canceledRequest: false,
        attachment: false,
        replacement: null,
        refusedEvents: 1,
        flaggedEvents: null,
      };
      const { digest: shownDigest } = checked.value;
      const answer = await db.transaction(async (tx) =>
        save(tx, { ...input, shownDigest, confirmations }),
      );
      if (!answer.ok) {
        throw new Error(`The save is refused: ${answer.error.kind}`);
      }
      return answer.value.importId;
    }

    it('[CA-IMP-17] [IMP-16] stores neither the key nor the value of an unknown field that holds points', async () => {
      const text = await pasted();
      const before = await rowsByTable();
      expect([holding(before, POINTS_KEY), holding(before, POINTS)]).toStrictEqual([
        ['drafts'],
        ['drafts'],
      ]);

      await saved(text);

      const after = await rowsByTable();
      expect([holding(after, POINTS_KEY), holding(after, POINTS)]).toStrictEqual([[], []]);
    });

    it('[CA-DSN-17] [DSN-32] keeps the rest of the pasted text in no table, the trace and the journal included, and in no file of the archive, and of the leads their number per type', async () => {
      const text = await pasted();
      expect(holding(await rowsByTable(), MARK)).toStrictEqual(['drafts']);

      const importId = await saved(text);

      expect(holding(await rowsByTable(), MARK)).toStrictEqual([]);
      expect({
        trace: await db.select().from(schema.imports),
        outcomes: await db
          .select()
          .from(schema.importEventOutcomes)
          .orderBy(asc(schema.importEventOutcomes.id)),
        journal: await db.select().from(schema.journalEntries),
      }).toMatchObject({
        trace: [
          {
            id: importId,
            unverifiedLeadCounts: { 'media-storm': 1, none: 1 },
            declaredLimitations: LIMITATIONS,
            resultWarnings: [
              { kind: 'unknown_fields', detail: 2 },
              { kind: 'player_name_differs' },
            ],
          },
        ],
        outcomes: [
          {
            outcome: 'ignored',
            eventTypeAsRead: 'media-storm',
            dateAsRead: IGNORED?.[PUBLIC_DATE],
          },
          { outcome: 'refused', eventTypeAsRead: null, dateAsRead: null },
          { outcome: 'added' },
        ],
        journal: [{ messageKey: 'import_saved', importId, messageParams: {} }],
      });
      const files = await archived();
      expect(files.get('events.jsonl')).toContain(ADDED?.description);
      expect(holding(files, MARK)).toStrictEqual([]);
    });
  },
);
