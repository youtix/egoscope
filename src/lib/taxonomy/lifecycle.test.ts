import { asc, eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it, onTestFinished } from 'vitest';

import {
  calendarDerivationRequests,
  createTestDatabase,
  eventTypes,
  eventTypeStatusChanges,
  journalEntries,
  recalculationJobs,
  typeIllustrationSources,
  typeSheetVersions,
} from '@/lib/db';
import { setParam } from '@/lib/params';
import { DATABASE_TEST_TIMEOUT_MS, insertEventType } from '@/lib/testing';
import { fixedClock, installFakeClock, toEpochMs } from '@/lib/time';

import * as tested from './lifecycle';
import { doNotReproposeList } from './queries';

import type { Database } from '@/lib/db';

const START = toEpochMs(Date.UTC(2026, 11, 9, 9, 0));
const TYPE = 'contract-dispute';
// The default of `events.maxDescriptionLength`, and the lower bound that a test sets.
const MAX_LENGTH = 200;
const LOWERED_LENGTH = 80;
const COMMENT = 'No outlet dates it.';
const REASON = 'Too rare to measure.';
const REJECTION_REASONS = [
  'not_clean',
  'not_datable',
  'duplicate_of_existing_type',
  'out_of_scope',
  'other',
] as const;

// A type in each state, as the row checks of the table want it.
const ROW_OF = {
  proposed: {},
  rejected: { status: 'rejected', rejectionReason: 'not_datable', rejectionComment: COMMENT },
  validated: { status: 'validated' },
  withdrawn: { status: 'withdrawn', withdrawalReasonKind: 'entered', withdrawalReason: REASON },
} as const;
type Status = keyof typeof ROW_OF;
const STATUSES: readonly Status[] = ['proposed', 'rejected', 'validated', 'withdrawn'];
const OPERATIONS = [
  { name: 'reject', from: 'proposed', refusal: 'not_proposed' },
  { name: 'reopen', from: 'rejected', refusal: 'not_rejected' },
] as const;

/** A text of one code point more than `limit`. */
const overLimit = (limit: number) => 'a'.repeat(limit + 1);
/** What a refused act leaves: its answer, and no write. */
const refused = (error: unknown) => ({ answer: { ok: false, error }, untouched: true });

describe('the rejection of a type', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  let db: Database;

  beforeEach(async () => {
    onTestFinished(installFakeClock(fixedClock(START)));
    const database = await createTestDatabase();
    db = database.db;
    onTestFinished(database.close);
  }, DATABASE_TEST_TIMEOUT_MS);

  /** Writes the type `id` in the state `status`, a complete sheet, version 1. */
  const put = async (status: Status, id = TYPE) =>
    insertEventType(db, { id, name: 'Contract dispute', status: 'proposed', ...ROW_OF[status] });

  const rowOf = async () => {
    const [row] = await db.select().from(eventTypes).where(eq(eventTypes.id, TYPE));
    return row;
  };
  const versionsOf = async () =>
    db.select().from(typeSheetVersions).orderBy(asc(typeSheetVersions.id));

  /** An illustration source of `typeId`. */
  const illustrate = async (typeId: string) =>
    db.insert(typeIllustrationSources).values({
      eventTypeId: typeId,
      position: 1,
      url: `https://press.example/${typeId}`,
      publicationDateOn: '2026-12-01',
    });

  /** What the acts write besides the type and its versions. */
  const effects = async () => ({
    transitions: await db
      .select()
      .from(eventTypeStatusChanges)
      .orderBy(asc(eventTypeStatusChanges.id)),
    journal: await db.select().from(journalEntries).orderBy(asc(journalEntries.id)),
    sources: await db.select().from(typeIllustrationSources),
    derivations: await db.select().from(calendarDerivationRequests),
    recalculations: await db.select().from(recalculationJobs).orderBy(asc(recalculationJobs.id)),
  });

  /** Everything that an act may write, for every type. */
  const everything = async () =>
    JSON.stringify([
      await db.select().from(eventTypes).orderBy(asc(eventTypes.id)),
      await versionsOf(),
      await effects(),
    ]);

  /** Runs `act` and says what it answered and whether it wrote nothing. */
  const attempt = async (act: () => Promise<unknown>) => {
    const before = await everything();
    const answer = await act();
    return { answer, untouched: (await everything()) === before };
  };

  /** Lowers `events.maxDescriptionLength`, as the owner would. */
  const lowerLimit = async () => {
    const saved = await db.transaction(async (tx) =>
      setParam(tx, {
        key: 'events.maxDescriptionLength',
        value: LOWERED_LENGTH,
        expectedVersion: 0,
      }),
    );
    expect(saved.ok).toBe(true);
  };

  const reject = async (comment?: string, expectedVersion = 1) =>
    db.transaction(async (tx) =>
      tested.reject(tx, TYPE, {
        reason: 'not_datable',
        ...(comment !== undefined && { comment }),
        expectedVersion,
      }),
    );
  const reopen = async (expectedVersion = 1) =>
    db.transaction(async (tx) => tested.reopen(tx, TYPE, { expectedVersion }));

  // Each act with content that it would refuse, at the version it is given.
  const BAD_CONTENT = {
    reject: async (version: number) => reject('“quoted”', version),
    reopen: async (version: number) => reopen(version),
  } as const;

  describe.each(OPERATIONS)('$name', ({ name, from, refusal }) => {
    const act = BAD_CONTENT[name];

    it.each(STATUSES.filter((status) => status !== from))(
      '[TAX-10] refuses a type that is %s, whatever its content and version, with no write',
      async (status) => {
        await put(status);

        expect(await attempt(async () => act(7))).toStrictEqual(refused({ kind: refusal, status }));
      },
    );

    it('[CL-IHM-18] refuses a type that is gone, with no write', async () => {
      expect(await attempt(async () => act(1))).toStrictEqual(
        refused({ kind: 'no_longer_exists' }),
      );
    });

    it('[CL-IHM-18] refuses a stale version with the type as it now stands, judging nothing of the content, with no write', async () => {
      await put(from);
      await db.update(eventTypes).set({ rowVersion: 3 }).where(eq(eventTypes.id, TYPE));
      const current = await rowOf();

      expect(await attempt(async () => act(1))).toStrictEqual(
        refused({ kind: 'changed_elsewhere', current }),
      );
    });
  });

  describe('reject', () => {
    it('[TAX-10] [TAX-13] [CL-TAX-16] rejects a proposal with its reason and trimmed comment, a dated transition and a journal entry, and erases its illustration sources alone', async () => {
      const proposal = await put('proposed');
      await illustrate(TYPE);
      await put('proposed', 'bereavement');
      await illustrate('bereavement');

      const rejected = await db.transaction(async (tx) =>
        tested.reject(tx, TYPE, {
          reason: 'out_of_scope',
          comment: `  ${COMMENT}  `,
          expectedVersion: 1,
        }),
      );

      const stored = await rowOf();
      expect(stored).toStrictEqual({
        ...proposal,
        status: 'rejected',
        rejectionReason: 'out_of_scope',
        rejectionComment: COMMENT,
        rowVersion: 2,
      });
      expect(rejected).toStrictEqual({ ok: true, value: stored });
      expect(await effects()).toMatchObject({
        transitions: [
          {
            eventTypeId: TYPE,
            changedAt: new Date(START),
            fromStatus: 'proposed',
            toStatus: 'rejected',
          },
        ],
        journal: [{ messageKey: 'type_rejected', eventTypeId: TYPE }],
        sources: [{ eventTypeId: 'bereavement' }],
        derivations: [],
        recalculations: [],
      });
    });

    it('[TAX-13] [TAX-16] [CL-TAX-10] puts the rejected type in the do-not-repropose list with its reason and never its comment', async () => {
      const proposal = await put('proposed');

      await reject(COMMENT);

      const list = await doNotReproposeList(db, 'exploration');
      expect(list).toContainEqual({
        id: TYPE,
        name: 'Contract dispute',
        definition: proposal.definition,
        rejectionReason: 'not_datable',
      });
      expect(JSON.stringify(list)).not.toContain(COMMENT);
    });

    it.each(REJECTION_REASONS)(
      '[TAX-13] writes the reason %s of the closed list',
      async (reason) => {
        await put('proposed');

        await db.transaction(async (tx) => tested.reject(tx, TYPE, { reason, expectedVersion: 1 }));

        expect(await rowOf()).toMatchObject({ status: 'rejected', rejectionReason: reason });
      },
    );

    it.each([undefined, '', '\t\n'])(
      '[TAX-13] [CL-TAX-11] keeps no comment for %j',
      async (comment) => {
        await put('proposed');

        await reject(comment);

        expect(await rowOf()).toMatchObject({ status: 'rejected', rejectionComment: null });
      },
    );

    it('[TAX-13] [CL-TAX-11] [DSN-20] takes a comment of the bound in code points, spaces trimmed, and refuses one more', async () => {
      await put('proposed');
      const attempted = await attempt(async () => reject(overLimit(MAX_LENGTH)));

      const accepted = await reject(` ${'é𝟙'.repeat(MAX_LENGTH / 2)} `);

      expect(attempted).toStrictEqual(
        refused({
          kind: 'invalid_comment',
          breaches: [{ kind: 'too_long', length: MAX_LENGTH + 1, maxLength: MAX_LENGTH }],
        }),
      );
      expect(accepted.ok).toBe(true);
      const stored = await rowOf();
      expect(stored?.rejectionComment).toHaveLength(MAX_LENGTH * 1.5);
    });

    it('[TAX-13] [CL-TAX-11] [DSN-20] reads the bound of the comment from events.maxDescriptionLength', async () => {
      await put('proposed');
      await lowerLimit();

      const attempted = await attempt(async () => reject(overLimit(LOWERED_LENGTH)));

      expect(attempted).toStrictEqual(
        refused({
          kind: 'invalid_comment',
          breaches: [{ kind: 'too_long', length: LOWERED_LENGTH + 1, maxLength: LOWERED_LENGTH }],
        }),
      );
    });

    it('[TAX-13] [CL-TAX-11] [DSN-21] refuses a comment with a quotation mark, beside a comment too long', async () => {
      await put('proposed');

      const attempted = await attempt(async () => reject(`He said “no”.${'a'.repeat(MAX_LENGTH)}`));

      expect(attempted).toStrictEqual(
        refused({
          kind: 'invalid_comment',
          breaches: [
            { kind: 'too_long', length: MAX_LENGTH + 13, maxLength: MAX_LENGTH },
            { kind: 'quotation_mark', character: '“' },
          ],
        }),
      );
    });
  });

  describe('reopen', () => {
    it('[TAX-10] [TAX-14] [CL-TAX-16] brings a rejected type back to proposed with the sheet it had, rejection cleared and no illustration source', async () => {
      const proposal = await put('proposed');
      await illustrate(TYPE);
      await reject(COMMENT);

      const reopened = await reopen(2);

      const stored = await rowOf();
      expect(stored).toStrictEqual({ ...proposal, rowVersion: 3 });
      expect(reopened).toStrictEqual({ ok: true, value: stored });
      expect(await effects()).toMatchObject({
        transitions: [
          {
            eventTypeId: TYPE,
            changedAt: new Date(START),
            fromStatus: 'proposed',
            toStatus: 'rejected',
          },
          {
            eventTypeId: TYPE,
            changedAt: new Date(START),
            fromStatus: 'rejected',
            toStatus: 'proposed',
          },
        ],
        journal: [
          { messageKey: 'type_rejected', eventTypeId: TYPE },
          { messageKey: 'type_reopened', eventTypeId: TYPE },
        ],
        sources: [],
        derivations: [],
        recalculations: [],
      });
    });
  });
});
