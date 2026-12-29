import { createHash } from 'node:crypto';
import { inspect } from 'node:util';

import { eq, getTableName, is } from 'drizzle-orm';
import { PgTable } from 'drizzle-orm/pg-core';
import { beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';

import * as schema from '@/lib/db';
import { check } from '@/lib/imports';
import { logger } from '@/lib/log';
import { err, ok } from '@/lib/result';
import {
  DATABASE_TEST_TIMEOUT_MS,
  insertEventType,
  insertHistoricalEvent,
  insertImport,
  insertPlayer,
  insertRequest,
  leaguePlayerId,
  MEDIA_STORM,
} from '@/lib/testing';
import { fixedClock, installFakeClock, toEpochMs } from '@/lib/time';
import requestToDo from '@data/fixtures/testing/research-results/request-to-do.json';

import { checkResult, updatePreview } from './check-actions';
import { PREVIEW_FIELDS } from './preview-fields';

import type { ShownPreview } from './queries';
import type { CheckAnswer, ImportActions, ImportTarget } from './use-import-flow';
import type { requireSession as RequireSession } from '@/lib/auth';
import type { Database } from '@/lib/db';
import type { CheckDecisions, Preview } from '@/lib/imports';
import type * as Imports from '@/lib/imports';

const { requireSession } = vi.hoisted(() => ({ requireSession: vi.fn<typeof RequireSession>() }));

/** What `redirect()` throws in these tests: the address it sends the device to. */
class Redirected extends Error {
  readonly to: string;

  constructor(to: string) {
    super(`Redirected to ${to}`);
    this.to = to;
  }
}

vi.mock(import('next/navigation'), async (importOriginal) => ({
  ...(await importOriginal()),
  redirect: (to: string) => {
    throw new Redirected(to);
  },
}));
vi.mock(import('@/lib/auth'), () => ({ requireSession }));
// The real database and the real check, watched, so that a test sees whether an action
// reached them and can change the data between the check and what follows it.
vi.mock(import('@/lib/db'), async (importOriginal) => {
  const actual = await importOriginal();
  return { ...actual, getDb: vi.fn(actual.getDb) };
});
vi.mock(import('@/lib/imports'), async (importOriginal) => {
  const actual = await importOriginal();
  return { ...actual, check: vi.fn(actual.check) };
});

const AT = toEpochMs(Date.UTC(2026, 11, 1, 9));
const PLAYER = leaguePlayerId('p09');
const FEUD = 'public-feud';
const DISPUTE = 'public-dispute';
// The type that the dispute type is split into.
const ON_COURT = 'dispute-on-court';
const PERIOD = { startOn: '2023-10-24', endOn: '2026-11-08' };
const UNKNOWN_ID = 9999;
// The first number that a Postgres integer cannot hold.
const TOO_LARGE_ID = 2_147_483_648;
// The words that no refusal, no log line and no journal entry may hold.
const WORDS = 'vermilion-heron';
// A text without a result, which a check refuses whole and journals.
const UNREADABLE = `Désolé, no result: ${WORDS}.`;
// The keys of format 1.0 that object literals cannot spell.
const COVERED_TYPES = 'covered_types';
const EVENT_TYPE = 'event_type';
const PUBLIC_DATE = 'public_date';
const PUBLICATION_DATE = 'publication_date';
// Every table of the database, whichever module owns it.
const EXPORTS: readonly unknown[] = Object.values(schema);
const TABLES = EXPORTS.filter((value): value is PgTable => is(value, PgTable));

const REQUEST_GONE =
  'This request no longer exists: open the to-do list to find the requests left.';
const UNAVAILABLE = 'The app could not do this now. Try again, and if it fails again, try later.';
const FORM_UNREADABLE =
  'Your choices could not be read: check the result again, then make them again.';

const NO_DECISION: CheckDecisions = {
  mode: undefined,
  splitChoices: [],
  answers: [],
  declined: [],
  verdicts: [],
};

type Actions = Pick<ImportActions<ShownPreview>, 'check' | 'update'>;

const ACTIONS: Actions = { check: checkResult, update: updatePreview };

// Each action, on a form without any decision.
const EACH_ACTION = [
  ['the check', async (target: ImportTarget) => ACTIONS.check(target)],
  ['the update', async (target: ImportTarget) => ACTIONS.update(target, new FormData())],
] as const;

const refused = (message: string) => ({ kind: 'refused', message });

/** A form that holds these fields. */
function formOf(fields: Readonly<Record<string, string>>): FormData {
  const formData = new FormData();
  for (const [name, value] of Object.entries(fields)) {
    formData.set(name, value);
  }
  return formData;
}

/** Every method of the logger, silenced, with what it is called with, for the time of the test. */
function silencedLog() {
  const lines = (['debug', 'info', 'warn', 'error'] as const).map((level) =>
    vi.spyOn(logger, level).mockImplementation(() => undefined),
  );
  onTestFinished(() => {
    for (const line of lines) {
      line.mockRestore();
    }
  });
  return lines;
}

type Fact = readonly [on: string, typeId: string];

/** The result of the fixture with one event of each fact, its one source published that day. */
function resultText(facts: readonly Fact[]): string {
  return JSON.stringify({
    ...requestToDo,
    [COVERED_TYPES]: [MEDIA_STORM, DISPUTE],
    events: facts.map(([on, typeId]) => ({
      [EVENT_TYPE]: typeId,
      [PUBLIC_DATE]: on,
      description: 'The press covers the player for two days.',
      sources: [
        {
          url: `https://www.national-sports.example/news/${on}`,
          outlet: 'A national sports outlet (fictitious)',
          title: 'A day of wide coverage',
          [PUBLICATION_DATE]: on,
        },
      ],
      context: requestToDo.events[0]?.context,
      confidence: 'high',
    })),
  });
}

/** What the preview shows of an answer that shows one. */
function shownOf(answer: CheckAnswer<ShownPreview>): ShownPreview {
  if (answer.kind === 'refused') {
    throw new Error(`Refused: ${answer.message}`);
  }
  return answer.shown;
}

/** The preview of an answer that shows one, of a result not refused whole. */
function previewOf(answer: CheckAnswer<ShownPreview>): Preview {
  const { checked } = shownOf(answer);
  if (!checked.ok) {
    throw new Error(`Refused whole: ${JSON.stringify(checked.error)}`);
  }
  return checked.value;
}

describe('checkResult and updatePreview', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  let db: Database;
  let requestId: number;

  beforeEach(async () => {
    onTestFinished(installFakeClock(fixedClock(AT)));
    const database = await schema.createTestDatabase();
    onTestFinished(database.close);
    onTestFinished(schema.serveTestDatabase(database));
    ({ db } = database);
    await insertEventType(db);
    await insertEventType(db, { id: FEUD, name: 'Public feud' });
    await insertEventType(db, { id: DISPUTE, name: 'Public dispute' });
    await insertPlayer(db, { source: 'p09' });
    // The first request of its year takes the reference that the fixture answers.
    const request = await insertRequest(db, {
      playerId: PLAYER,
      types: [MEDIA_STORM, DISPUTE].map((eventTypeId) => ({ eventTypeId, ...PERIOD })),
    });
    requestId = request.id;
    vi.mocked(schema.getDb).mockClear();
    vi.mocked(check).mockClear();
    requireSession
      .mockReset()
      .mockResolvedValue(ok({ id: 4, device: 'Phone', openedAt: AT, passwordStatus: 'chosen' }));
  }, DATABASE_TEST_TIMEOUT_MS);

  /** Every row of every table. */
  async function everyRow(): Promise<Readonly<Record<string, readonly unknown[]>>> {
    const tables = [];
    for (const table of TABLES) {
      tables.push([getTableName(table), await db.select().from(table)] as const);
    }
    return Object.fromEntries(tables);
  }

  /** Saves a historical event of the player of each fact, of an earlier import, and gives their identifiers. */
  async function saved(...facts: readonly Fact[]): Promise<readonly number[]> {
    // Imported already, since a player has one request to do at most.
    const request = await insertRequest(db, {
      playerId: PLAYER,
      overrides: { status: 'imported', importedAt: new Date(AT) },
    });
    const { id: originImportId } = await insertImport(db, { request, covered: [] });
    const ids = [];
    for (const [on, eventTypeId] of facts) {
      const overrides = { eventTypeId, sheetEventTypeId: eventTypeId, referenceDateOn: on };
      const event = await insertHistoricalEvent(db, {
        playerId: PLAYER,
        originImportId,
        overrides,
      });
      ids.push(event.id);
    }
    return ids;
  }

  it('[IMP-03] leave every table as it was, with no import, no event and no text', async () => {
    await saved(['2024-11-20', MEDIA_STORM]);
    const target = { requestId, text: JSON.stringify(requestToDo) };
    const before = await everyRow();

    const checked = previewOf(await ACTIONS.check(target));
    const declined = formOf({ [PREVIEW_FIELDS.declined(2)]: 'on' });
    const updated = previewOf(await ACTIONS.update(target, declined));

    expect(checked.tally).toMatchObject({ added: 1, duplicates: 1, notRecorded: 0 });
    expect(updated.tally).toMatchObject({ added: 0, duplicates: 1, notRecorded: 1 });
    await expect(everyRow()).resolves.toStrictEqual(before);
    expect(requireSession.mock.calls).toStrictEqual([
      [`/backtests/${String(requestId)}/import`],
      [`/backtests/${String(requestId)}/import`],
    ]);
  });

  it.each(EACH_ACTION)(
    '[IMP-03] [IMP-09] shows a result refused whole by %s, which adds its one journal entry and nothing of the text',
    async (_name, act) => {
      const before = await everyRow();

      const answer = await act({ requestId, text: UNREADABLE });

      expect(shownOf(answer)).toMatchObject({
        checked: {
          ok: false,
          error: { kind: 'result_refused', errors: [{ kind: 'no_result_found' }] },
        },
        decisions: NO_DECISION,
      });
      const { journal_entries: entries = [], ...others } = await everyRow();
      const { journal_entries: earlier = [], ...unchanged } = before;
      expect(others).toStrictEqual(unchanged);
      expect(entries).toStrictEqual([
        ...earlier,
        expect.objectContaining({
          messageKey: 'import_refused',
          backtestRequestId: requestId,
          messageParams: {
            refusal: 'no_result_found',
            sizeBytes: Buffer.byteLength(UNREADABLE, 'utf8'),
          },
        }),
      ]);
      expect(inspect(entries, { depth: null })).not.toContain(WORDS);
    },
  );

  it('[IMP-03] [CL-IHM-18] give one digest for a text of several lines checked, then updated without a change, and take the text as received', async () => {
    const lines = JSON.stringify(requestToDo, null, 2).split('\n');
    const text = ` \t${lines.slice(0, 5).join('\n')}\r\n${lines.slice(5).join('\n')}\r\n  `;

    const checked = previewOf(await ACTIONS.check({ requestId, text }));
    const updated = previewOf(await ACTIONS.update({ requestId, text }, new FormData()));

    expect(updated.digest).toBe(checked.digest);
    expect(checked.textDigest).toBe(createHash('sha256').update(text).digest('hex'));
  });

  it('[IMP-03] [IMP-11] [IMP-23] [IMP-25] [IMP-26] [IMP-28] [IMP-37] checks again with every decision of the form, and first with none', async () => {
    await db
      .update(schema.eventTypes)
      .set({ status: 'withdrawn', withdrawalReasonKind: 'split_into' })
      .where(eq(schema.eventTypes.id, DISPUTE));
    await insertEventType(db, { id: ON_COURT, name: 'On court', splitFromTypeId: DISPUTE });
    const [distinctFact = 0, sameFact = 0, dayBefore = 0] = await saved(
      ['2024-02-10', FEUD],
      ['2024-03-10', FEUD],
      // The day before the covered period, which a replacement leaves in place.
      ['2023-10-23', MEDIA_STORM],
      ['2024-06-10', MEDIA_STORM],
    );
    const text = resultText([
      ['2024-01-10', DISPUTE],
      ['2024-02-10', MEDIA_STORM],
      ['2024-03-10', MEDIA_STORM],
      ['2023-10-24', MEDIA_STORM],
      ['2024-05-10', MEDIA_STORM],
    ]);

    const first = await ACTIONS.check({ requestId, text });
    const updated = await ACTIONS.update(
      { requestId, text },
      formOf({
        [PREVIEW_FIELDS.mode]: 'replacement',
        [PREVIEW_FIELDS.splitChoice(1)]: `type:${ON_COURT}`,
        [PREVIEW_FIELDS.answer(2, distinctFact)]: 'distinct_facts',
        [PREVIEW_FIELDS.answer(3, sameFact)]: 'same_fact',
        [PREVIEW_FIELDS.keepAsDistinct(4, dayBefore)]: 'on',
        [PREVIEW_FIELDS.declined(5)]: 'on',
        [PREVIEW_FIELDS.verdict(2, 1)]: 'inconsistent',
        // A confirmation of the save, which is no decision.
        [PREVIEW_FIELDS.attachment]: 'on',
      }),
    );

    expect(shownOf(first).decisions).toStrictEqual(NO_DECISION);
    expect(previewOf(first)).toMatchObject({
      mode: 'addition',
      events: [
        { outcome: 'awaiting_split_choice' },
        { possibleDuplicates: [{ playerEventId: distinctFact, answer: null }] },
        { possibleDuplicates: [{ playerEventId: sameFact, answer: null }] },
        { outcome: 'duplicate_not_added', of: { playerEventId: dayBefore } },
        { outcome: 'added' },
      ],
      spotCheck: { verdicts: [] },
    });
    expect(shownOf(updated).decisions).toStrictEqual<CheckDecisions>({
      mode: 'replacement',
      splitChoices: [{ position: 1, choice: { typeId: ON_COURT } }],
      answers: [
        { position: 2, playerEventId: distinctFact, answer: 'distinct_facts' },
        { position: 3, playerEventId: sameFact, answer: 'same_fact' },
        { position: 4, playerEventId: dayBefore, answer: 'keep_as_distinct' },
      ],
      declined: [5],
      verdicts: [{ position: 2, sourcePosition: 1, verdict: 'inconsistent' }],
    });
    expect(previewOf(updated)).toMatchObject({
      mode: 'replacement',
      replacement: { deletedCount: 1 },
      events: [
        { eventTypeId: ON_COURT },
        { possibleDuplicates: [{ playerEventId: distinctFact, answer: 'distinct_facts' }] },
        { outcome: 'duplicate_not_added', of: { playerEventId: sameFact } },
        { keptDistinctFrom: dayBefore },
        { outcome: 'not_recorded_sensitive_data' },
      ],
      spotCheck: { inconsistentPositions: [2] },
    });
  });

  it('[IMP-03] refuses a form that the preview cannot have sent, and checks nothing', async () => {
    const before = await everyRow();

    await expect(
      ACTIONS.update(
        { requestId, text: UNREADABLE },
        formOf({ [PREVIEW_FIELDS.mode]: 'first_import' }),
      ),
    ).resolves.toStrictEqual(refused(FORM_UNREADABLE));

    expect(check).not.toHaveBeenCalled();
    await expect(everyRow()).resolves.toStrictEqual(before);
  });

  describe.each(EACH_ACTION)('%s', (_name, act) => {
    it.each([
      ['log-in', { kind: 'log-in', redirect: '/log-in?next=%2Fbacktests', ended: null }],
      ['choose-password', { kind: 'choose-password', redirect: '/choose-password' }],
    ] as const)(
      '[TRV-58] sends a device to %s without an open session, before the database is asked',
      async (_page, refusal) => {
        const before = await everyRow();
        requireSession.mockResolvedValue(err(refusal));

        await expect(act({ requestId, text: UNREADABLE })).rejects.toHaveProperty(
          'to',
          refusal.redirect,
        );

        expect(schema.getDb).not.toHaveBeenCalled();
        await expect(everyRow()).resolves.toStrictEqual(before);
      },
    );

    it('[TRV-58] checks nothing when the server cannot check the session', async () => {
      const before = await everyRow();
      requireSession.mockResolvedValue(err({ kind: 'database-not-configured' }));

      await expect(act({ requestId, text: UNREADABLE })).resolves.toStrictEqual(
        refused(UNAVAILABLE),
      );

      expect(schema.getDb).not.toHaveBeenCalled();
      await expect(everyRow()).resolves.toStrictEqual(before);
    });

    it('[IMP-03] says that the app cannot do it now without a database', async () => {
      vi.mocked(schema.getDb).mockResolvedValueOnce(err({ kind: 'database-not-configured' }));

      await expect(act({ requestId, text: UNREADABLE })).resolves.toStrictEqual(
        refused(UNAVAILABLE),
      );
      expect(check).not.toHaveBeenCalled();
    });

    it.each([
      ['a request number of zero', { requestId: 0, text: UNREADABLE }],
      ['a request number with decimals', { requestId: 1.5, text: UNREADABLE }],
      ['a request number that no row can have', { requestId: TOO_LARGE_ID, text: UNREADABLE }],
      ['another field', { requestId: 1, text: UNREADABLE, decisions: UNREADABLE }],
    ])('[IMP-03] refuses %s before the session is asked', async (_target, target) => {
      const before = await everyRow();

      await expect(act(target)).resolves.toStrictEqual(refused(REQUEST_GONE));

      expect(requireSession).not.toHaveBeenCalled();
      await expect(everyRow()).resolves.toStrictEqual(before);
    });

    it('[IMP-03] refuses a text that is none before the session is asked', async () => {
      // @ts-expect-error -- a device may send any value in the place of the text
      const target: ImportTarget = { requestId: 1, text: 7 };

      await expect(act(target)).resolves.toStrictEqual(refused(REQUEST_GONE));
      expect(requireSession).not.toHaveBeenCalled();
    });

    it('[IMP-03] says that a request that no longer exists is gone, with nothing written', async () => {
      const before = await everyRow();

      await expect(act({ requestId: UNKNOWN_ID, text: UNREADABLE })).resolves.toStrictEqual(
        refused(REQUEST_GONE),
      );
      await expect(everyRow()).resolves.toStrictEqual(before);
    });

    it('[CL-IMP-04] says that the app cannot do it now when a saved event of the preview goes after its check', async () => {
      const [id = 0] = await saved(['2024-11-20', MEDIA_STORM]);
      const actual = await vi.importActual<typeof Imports>('@/lib/imports');
      vi.mocked(check).mockImplementationOnce(async (checkedDb, input) => {
        const checked = await actual.check(checkedDb, input);
        await db.delete(schema.events).where(eq(schema.events.id, id));
        return checked;
      });

      await expect(act({ requestId, text: JSON.stringify(requestToDo) })).resolves.toStrictEqual(
        refused(UNAVAILABLE),
      );
    });

    it('[IMP-03] writes no log line that holds the text', async () => {
      const lines = silencedLog();

      const answers = [
        await act({ requestId, text: UNREADABLE }),
        await act({ requestId: UNKNOWN_ID, text: UNREADABLE }),
      ];

      const logged = lines.flatMap((line) => line.mock.calls);
      expect(inspect([answers, logged], { depth: null })).not.toContain(WORDS);
    });
  });
});
