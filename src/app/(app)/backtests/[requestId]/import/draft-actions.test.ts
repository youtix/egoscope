import { inspect } from 'node:util';

import { beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';

import { requireSession } from '@/lib/auth';
import { createTestDatabase, drafts, getDb, serveTestDatabase } from '@/lib/db';
import { logger } from '@/lib/log';
import {
  DATABASE_TEST_TIMEOUT_MS,
  draftServerOf,
  insertEventType,
  insertImport,
  insertPlayer,
  insertRequest,
  MEDIA_STORM,
  withdrawDrafts,
} from '@/lib/testing';
import { fixedClock, installFakeClock, toEpochMs } from '@/lib/time';

import {
  checkImportDrafts,
  discardImportDraft,
  loadImportDraft,
  saveImportDraft,
} from './draft-actions';

import type { Database } from '@/lib/db';
import type { DraftServer, DraftTarget, DraftUpload } from '@/lib/device-drafts';
import type { RequestRow } from '@/lib/testing';

// The session check alone is replaced; the read of the database is the real one, watched.
vi.mock(import('@/lib/auth'), () => ({ requireSession: vi.fn() }));
vi.mock(import('@/lib/db'), async (importOriginal) => {
  const actual = await importOriginal();
  return { ...actual, getDb: vi.fn(actual.getDb) };
});

const NOW = toEpochMs(Date.UTC(2026, 10, 23, 9));
const TYPED_AT = toEpochMs(Date.UTC(2026, 10, 23, 8, 30));
const SESSION = { id: 4, device: 'Phone', openedAt: NOW, passwordStatus: 'chosen' } as const;
// The first request that a test's own database writes, and one that it does not hold.
const REQUEST_ID = 1;
const MISSING_ID = 2;
const IMPORT = { kind: 'research_result', requestId: REQUEST_ID } as const satisfies DraftTarget;
const EXPLORATION = {
  kind: 'exploration_response',
  eventTypeId: MEDIA_STORM,
} as const satisfies DraftTarget;
const GENERAL = {
  kind: 'exploration_response',
  eventTypeId: null,
} as const satisfies DraftTarget;
// The words that no error, no log line and no other answer may hold.
const WORDS = 'vermilion-heron';
const TEXT = `  \n{"summary": "${WORDS} l’été 😀"}\r\n\tend \n `;
const UPLOAD: DraftUpload = {
  target: IMPORT,
  text: TEXT,
  updatedAt: TYPED_AT,
  knownWithdrawnEventCount: null,
};
const MEGABYTES_OVER = 'é'.repeat(1_000_001);

const actions = {
  check: checkImportDrafts,
  load: loadImportDraft,
  save: saveImportDraft,
  discard: discardImportDraft,
} satisfies DraftServer;

// Each action on a well-formed argument, with the address it gives the session check.
const CALLS: readonly (readonly [string, () => Promise<unknown>, string])[] = [
  ['the contact', async () => actions.check([IMPORT, EXPLORATION]), '/backtests'],
  ['the load', async () => actions.load(IMPORT), '/backtests/1/import'],
  ['the save', async () => actions.save(UPLOAD), '/backtests/1/import'],
  ['the discard', async () => actions.discard(IMPORT), '/backtests/1/import'],
];

const MALFORMED: readonly (readonly [string, () => Promise<unknown>])[] = [
  ['a contact without a list', async () => actions.check(IMPORT)],
  ['a contact about an unknown kind', async () => actions.check([IMPORT, { kind: 'journal' }])],
  ['a contact about request 0', async () => actions.check([{ ...IMPORT, requestId: 0 }])],
  ['a contact about an empty type', async () => actions.check([{ ...GENERAL, eventTypeId: '' }])],
  ['a load of nothing', async () => actions.load(undefined)],
  ['a load of request 0', async () => actions.load({ ...IMPORT, requestId: 0 })],
  ['a load of half a request', async () => actions.load({ ...IMPORT, requestId: 1.5 })],
  ['a load of a request written as text', async () => actions.load({ ...IMPORT, requestId: '1' })],
  ['a load beyond the column', async () => actions.load({ ...IMPORT, requestId: 2_147_483_648 })],
  ['a load of an exploration draft', async () => actions.load(EXPLORATION)],
  ['a discard of nothing', async () => actions.discard(null)],
  ['a discard of a negative request', async () => actions.discard({ ...IMPORT, requestId: -1 })],
  ['a discard of an exploration draft', async () => actions.discard(GENERAL)],
  ['a save of the text alone', async () => actions.save(TEXT)],
  ['a save of an exploration draft', async () => actions.save({ ...UPLOAD, target: GENERAL })],
  ['a save of a list of texts', async () => actions.save({ ...UPLOAD, text: [TEXT] })],
  ['a save at no instant', async () => actions.save({ ...UPLOAD, updatedAt: TEXT })],
  ['a save before 1970', async () => actions.save({ ...UPLOAD, updatedAt: -1 })],
  ['a save after any date', async () => actions.save({ ...UPLOAD, updatedAt: 8.64e15 + 1 })],
  [
    'a save at a negative counter',
    async () => actions.save({ ...UPLOAD, knownWithdrawnEventCount: -1 }),
  ],
  [
    'a save without a counter',
    async () => actions.save({ target: IMPORT, text: TEXT, updatedAt: 1 }),
  ],
];

function notServed(reason: string): Error {
  return new Error(`A draft of the import screen could not be served: ${reason}.`);
}

/** The error that `call` rejects with, all it carries written out. */
async function rejectionOf(call: () => Promise<unknown>): Promise<string> {
  try {
    return `served: ${inspect(await call())}`;
  } catch (error) {
    return inspect(error, { depth: null, showHidden: true });
  }
}

describe('the draft actions of the import screen', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  let db: Database;
  let request: RequestRow;

  beforeEach(async () => {
    vi.clearAllMocks();
    onTestFinished(installFakeClock(fixedClock(NOW)));
    const database = await createTestDatabase();
    onTestFinished(database.close);
    onTestFinished(serveTestDatabase(database));
    db = database.db;
    const player = await insertPlayer(db);
    await insertEventType(db);
    request = await insertRequest(db, { playerId: player.id });
    vi.mocked(requireSession).mockResolvedValue({ ok: true, value: SESSION });
  }, DATABASE_TEST_TIMEOUT_MS);

  it.each(CALLS)(
    '[IHM-42] serves %s in the open session, asked for with its own address',
    async (_name, call, path) => {
      await call();

      expect(requireSession).toHaveBeenCalledExactlyOnceWith(path);
      expect(getDb).toHaveBeenCalledOnce();
    },
  );

  describe.each(CALLS)('%s', (_name, call) => {
    it.each([
      { kind: 'log-in', redirect: '/log-in?next=%2Fbacktests', ended: 'expired' },
      { kind: 'choose-password', redirect: '/choose-password' },
      { kind: 'database-not-configured' },
    ] as const)(
      '[IHM-42] [CL-DSN-17] rejects without a redirect, before the database, when the session is refused: $kind',
      async (error) => {
        vi.mocked(requireSession).mockResolvedValue({ ok: false, error });

        await expect(call()).rejects.toStrictEqual(notServed(`session refused (${error.kind})`));

        expect(getDb).not.toHaveBeenCalled();
        await expect(db.select().from(drafts)).resolves.toStrictEqual([]);
      },
    );

    it('[IHM-42] rejects when there is no database', async () => {
      vi.mocked(getDb).mockResolvedValueOnce({
        ok: false,
        error: { kind: 'database-not-configured' },
      });

      await expect(call()).rejects.toStrictEqual(
        notServed('no database (database-not-configured)'),
      );
    });
  });

  it.each(MALFORMED)(
    '[IHM-42] rejects %s before the session and the database, and writes nothing',
    async (_name, call) => {
      await expect(call()).rejects.toStrictEqual(notServed('malformed argument'));

      expect(requireSession).not.toHaveBeenCalled();
      expect(getDb).not.toHaveBeenCalled();
      await expect(db.select().from(drafts)).resolves.toStrictEqual([]);
    },
  );

  it('[IHM-42] [CL-DSN-17] keeps the text byte for byte, under the device of the session whatever the caller sent', async () => {
    await expect(
      actions.save({ ...UPLOAD, originDevice: 'Forged tablet', device: 'Forged tablet' }),
    ).resolves.toStrictEqual({
      ok: true,
      value: { withdrawnEventCount: 0, wasWritten: true, updatedAt: TYPED_AT },
    });

    await expect(db.select().from(drafts)).resolves.toMatchObject([
      {
        kind: 'research_result',
        backtestRequestId: REQUEST_ID,
        text: TEXT,
        updatedAt: new Date(TYPED_AT),
        originDevice: 'Phone',
      },
    ]);
    await expect(actions.load(IMPORT)).resolves.toStrictEqual({
      text: TEXT,
      updatedAt: TYPED_AT,
      originDevice: 'Phone',
    });
  });

  it('[IHM-42] [CL-IMP-27] [CL-DSN-17] [CL-DSN-22] answers each refusal of a save as it is, and writes nothing', async () => {
    await expect(actions.save({ ...UPLOAD, text: MEGABYTES_OVER })).resolves.toStrictEqual({
      ok: false,
      error: {
        kind: 'text_too_large',
        message: 'The pasted text is 2.01 MB, over the 2 MB limit.',
      },
    });
    await expect(actions.save({ ...UPLOAD, text: `${TEXT}\0` })).resolves.toStrictEqual({
      ok: false,
      error: { kind: 'unstorable_text' },
    });
    await expect(
      actions.save({ ...UPLOAD, target: { ...IMPORT, requestId: MISSING_ID } }),
    ).resolves.toStrictEqual({ ok: false, error: { kind: 'target_gone' } });
    await withdrawDrafts(db, []);
    await expect(actions.save(UPLOAD)).resolves.toStrictEqual({
      ok: false,
      error: { kind: 'events_withdrawn', withdrawnEventCount: 1 },
    });

    await expect(db.select().from(drafts)).resolves.toStrictEqual([]);
  });

  it('[IHM-42] discards the draft of its request alone', async () => {
    const otherPlayer = await insertPlayer(db, { source: 'p02' });
    const other = await insertRequest(db, { playerId: otherPlayer.id });
    const kept = { ...IMPORT, requestId: other.id };
    await actions.save(UPLOAD);
    await actions.save({ ...UPLOAD, target: kept });

    await expect(actions.discard(IMPORT)).resolves.toBeUndefined();

    await expect(actions.load(IMPORT)).resolves.toBeNull();
    await expect(actions.load(kept)).resolves.toMatchObject({ text: TEXT });
  });

  it('[CL-DSN-22] tells a device, at its contact, that the request of its sent copy is imported', async () => {
    await insertImport(db, { request });

    await expect(actions.check([IMPORT])).resolves.toStrictEqual({
      withdrawnEventCount: 0,
      retentionDays: 7,
      copies: [{ target: IMPORT, updatedAt: null, requestImported: true }],
    });
  });

  it('[CL-DSN-22] tells a device, at its contact, that a withdrawal took its sent copy', async () => {
    await actions.save(UPLOAD);
    await withdrawDrafts(db, [REQUEST_ID]);

    await expect(actions.check([IMPORT, GENERAL])).resolves.toStrictEqual({
      withdrawnEventCount: 1,
      retentionDays: 7,
      copies: [
        { target: IMPORT, updatedAt: null, requestImported: false },
        { target: GENERAL, updatedAt: null, requestImported: false },
      ],
    });
  });

  it('[IHM-42] [CL-DSN-17] answers as the operations of the drafts do on the same rows', async () => {
    const operations = draftServerOf(db, SESSION.device);
    const sent = [IMPORT, EXPLORATION, GENERAL];
    await operations.save({ ...UPLOAD, target: EXPLORATION });

    expect(await actions.save(UPLOAD)).toStrictEqual(await operations.save(UPLOAD));
    expect(await actions.load(IMPORT)).toStrictEqual(await operations.load(IMPORT));
    expect(await actions.check(sent)).toStrictEqual(await operations.check(sent));
    await actions.discard(IMPORT);
    await expect(operations.load(IMPORT)).resolves.toBeNull();
    await expect(operations.load(EXPLORATION)).resolves.toMatchObject({ text: TEXT });
  });

  it('[IMP-03] [DSN-32] puts the pasted text in no error, no log line and no answer but the draft loaded', async () => {
    const lines = (['debug', 'info', 'warn', 'error'] as const).map((level) =>
      vi.spyOn(logger, level).mockImplementation(() => undefined),
    );
    const said = [
      inspect(await actions.save(UPLOAD), { depth: null }),
      inspect(await actions.check([IMPORT]), { depth: null }),
      await rejectionOf(async () => actions.save({ ...UPLOAD, text: [TEXT] })),
      await rejectionOf(async () => actions.save({ ...UPLOAD, target: { kind: TEXT } })),
      await rejectionOf(async () => actions.load(TEXT)),
    ];
    // A device name that Postgres cannot hold fails the write, whose query carries the text.
    vi.mocked(requireSession).mockResolvedValueOnce({
      ok: true,
      value: { ...SESSION, device: 'Pho\0ne' },
    });
    said.push(await rejectionOf(async () => actions.save(UPLOAD)));
    vi.mocked(requireSession).mockResolvedValueOnce({
      ok: false,
      error: { kind: 'choose-password', redirect: '/choose-password' },
    });
    said.push(await rejectionOf(async () => actions.save(UPLOAD)));

    expect(said.at(-2)).toContain('The server copy of a draft could not be written.');
    expect(said.at(-1)).toContain('session refused (choose-password)');
    expect(said.join('\n')).not.toContain(WORDS);
    expect(
      inspect(
        lines.flatMap((line) => line.mock.calls),
        { depth: null },
      ),
    ).not.toContain(WORDS);
    await expect(actions.load(IMPORT)).resolves.toMatchObject({ text: TEXT });
  });
});
