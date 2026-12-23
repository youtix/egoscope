import { eq, sql, TransactionRollbackError } from 'drizzle-orm';
import { redirect } from 'next/navigation';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ZodError } from 'zod';

import { requireSession } from '@/lib/auth';
import { createTestDatabase, drafts, eventTypes } from '@/lib/db';
import { paths } from '@/lib/navigation';
import { generateExplorationPrompt, seedCandidateTypes } from '@/lib/taxonomy';
import {
  DATABASE_TEST_TIMEOUT_MS,
  insertEventType,
  MEDIA_STORM,
  setOwnerParam,
} from '@/lib/testing';
import { fixedClock, installFakeClock, toEpochMs } from '@/lib/time';
import cutAnswer from '@data/fixtures/ai-exchange/exploration/cut-answer.json';
import researchResult from '@data/fixtures/ai-exchange/exploration/research-result.json';
import fixture from '@data/fixtures/taxonomy/exploration-types.json';

import { generatePrompt, submitResponse } from './actions';
import { FIELD, IDEA_AIM, pickField, tickField } from './schema';

import type { PromptState, ResponseState } from './actions';
import type { Database, Transaction } from '@/lib/db';
import type { Result } from '@/lib/result';

vi.mock(import('@/lib/auth'), () => ({ requireSession: vi.fn() }));
vi.mock(import('next/navigation'), () => ({
  redirect: vi.fn(() => {
    throw new Error('NEXT_REDIRECT');
  }),
}));
const { getDb, transaction } = vi.hoisted(() => ({ getDb: vi.fn(), transaction: vi.fn() }));
vi.mock(import('@/lib/db'), async (importOriginal) => ({
  ...(await importOriginal()),
  getDb,
  transaction,
}));

const START = toEpochMs(Date.UTC(2026, 10, 26, 9, 0));
const SEEDED_PROPOSAL = 'public-humiliation';
const { feud: FEUD, standoff: STANDOFF, benching: BENCHING } = fixture.types;
const THREE_TYPES = `Here is the response.\n{"format": "egoscope-exploration", "format_version": "1.0", "proposed_types": ${JSON.stringify([FEUD, STANDOFF, BENCHING])}}`;
const RESEARCH_RESULT = researchResult.pasted.join('\n');
const SESSION = {
  id: 4,
  device: 'Phone',
  openedAt: toEpochMs(Date.UTC(2026, 10, 26, 8)),
  passwordStatus: 'chosen',
} as const;
const UNAVAILABLE = 'The app cannot reach its database right now: try again in a few minutes.';
const GONE = 'This proposal no longer exists: choose another one, or deepen an idea.';
const NOT_PROPOSED = 'This type is no longer a proposal: choose another one, or deepen an idea.';
const CHOOSING: PromptState = { kind: 'choosing' };

const formOf = (fields: Readonly<Record<string, string>>): FormData => {
  const form = new FormData();
  for (const [name, value] of Object.entries(fields)) {
    form.set(name, value);
  }
  return form;
};
const pasteOf = (text: string, ...boxes: readonly string[]): FormData =>
  formOf({ [FIELD.text]: text, ...Object.fromEntries(boxes.map((box) => [box, 'on'])) });
const start = (target: string | null): ResponseState => ({
  target,
  previewed: null,
  step: { kind: 'paste' },
});

/** Checks `text`, then sends it again with the boxes given, as the preview's form does. */
async function confirm(target: string | null, text: string, ...boxes: readonly string[]) {
  const previewed = await submitResponse(start(target), pasteOf(text));
  return submitResponse(previewed, pasteOf(text, ...boxes));
}

/** Asks for the prompt targeted on the type `aim`. */
const aimAt = async (aim: string) =>
  generatePrompt(CHOOSING, formOf({ [FIELD.mode]: 'targeted', [FIELD.aim]: aim }));

describe('the exploration screen actions', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  let db: Database;

  /** `transaction()` of `@/lib/db` on the test database: rolled back when its work fails. */
  async function onTestDatabase(
    work: (tx: Transaction) => Promise<Result<unknown, unknown>>,
  ): Promise<Result<unknown, unknown>> {
    let failure: Result<unknown, unknown> | undefined;
    try {
      return await db.transaction(async (tx) => {
        const result = await work(tx);
        if (!result.ok) {
          failure = result;
          tx.rollback();
        }
        return result;
      });
    } catch (error) {
      if (failure !== undefined && error instanceof TransactionRollbackError) {
        return failure;
      }
      throw error;
    }
  }

  beforeEach(async () => {
    const database = await createTestDatabase();
    db = database.db;
    await seedCandidateTypes(db, START);
    const restoreClock = installFakeClock(fixedClock(START));
    vi.mocked(requireSession).mockResolvedValue({ ok: true, value: SESSION });
    getDb.mockResolvedValue({ ok: true, db });
    transaction.mockImplementation(onTestDatabase);
    return async () => {
      restoreClock();
      await database.close();
    };
  }, DATABASE_TEST_TIMEOUT_MS);

  const saveDraft = async (eventTypeId: string | null) =>
    db.insert(drafts).values({
      kind: 'exploration_response',
      explorationEventTypeId: eventTypeId,
      text: THREE_TYPES,
      originDevice: 'Phone',
    });
  async function draftTargets() {
    const rows = await db.select({ id: drafts.explorationEventTypeId }).from(drafts);
    return rows.map(({ id }) => id);
  }
  async function typeCount() {
    const rows = await db.select({ id: eventTypes.id }).from(eventTypes);
    return rows.length;
  }
  async function explored() {
    const rows = await db
      .select({ name: eventTypes.name, status: eventTypes.status })
      .from(eventTypes)
      .where(eq(eventTypes.origin, 'exploration'))
      .orderBy(eventTypes.name);
    return rows;
  }

  describe('generatePrompt', () => {
    it('[IHM-31] [TAX-16] writes the general prompt, for the general draft', async () => {
      const prompt = await generateExplorationPrompt(db, { mode: 'general' });

      const state = await generatePrompt(CHOOSING, formOf({ [FIELD.mode]: 'general' }));

      expect(prompt.ok).toBe(true);
      expect(state).toStrictEqual({
        kind: 'ready',
        input: { mode: 'general', aim: IDEA_AIM, idea: '' },
        prompt: prompt.ok && prompt.value,
        target: null,
      });
    });

    it('[TAX-16] [CL-DSN-17] writes the prompt targeted on a proposal, for the draft of that proposal', async () => {
      const aim = { kind: 'proposal', typeId: SEEDED_PROPOSAL } as const;
      const prompt = await generateExplorationPrompt(db, { mode: 'targeted', aim });

      const state = await generatePrompt(
        CHOOSING,
        formOf({ [FIELD.mode]: 'targeted', [FIELD.aim]: SEEDED_PROPOSAL, [FIELD.idea]: 'ignored' }),
      );

      expect(state).toMatchObject({
        kind: 'ready',
        prompt: prompt.ok && prompt.value,
        target: SEEDED_PROPOSAL,
      });
    });

    it('[TAX-16] [CL-DSN-17] writes the prompt targeted on an idea, which shares the general draft', async () => {
      const aim = { kind: 'idea', idea: 'A player skips the media day.' } as const;
      const prompt = await generateExplorationPrompt(db, { mode: 'targeted', aim });

      const state = await generatePrompt(
        CHOOSING,
        formOf({ [FIELD.mode]: 'targeted', [FIELD.aim]: IDEA_AIM, [FIELD.idea]: aim.idea }),
      );

      expect(state).toMatchObject({
        kind: 'ready',
        prompt: prompt.ok && prompt.value,
        target: null,
      });
    });

    it('[TAX-16] refuses a blank idea on its field, before reaching the database, keeping the choice', async () => {
      const blank = ' '.repeat(3);
      const input = { mode: 'targeted', aim: IDEA_AIM, idea: blank } as const;

      const state = await generatePrompt(
        CHOOSING,
        formOf({ [FIELD.mode]: 'targeted', [FIELD.aim]: IDEA_AIM, [FIELD.idea]: blank }),
      );

      const message = 'Describe your idea in one sentence, or choose a proposal to deepen.';
      expect(state).toStrictEqual({ kind: 'refused', input, message, errors: { idea: message } });
      expect(getDb).not.toHaveBeenCalled();
    });

    it('[TAX-16] refuses a proposal that is gone or no longer proposed, on the field of the aim', async () => {
      await insertEventType(db);

      expect(await aimAt('vanished')).toMatchObject({ message: GONE, errors: { aim: GONE } });
      expect(await aimAt(MEDIA_STORM)).toMatchObject({
        message: NOT_PROPOSED,
        errors: { aim: NOT_PROPOSED },
      });
    });

    it('[IHM-10] sends a device without a session to the login page, and answers without a database', async () => {
      vi.mocked(requireSession).mockResolvedValueOnce({
        ok: false,
        error: { kind: 'log-in', redirect: '/log-in?next=%2Ftypes%2Fexplore', ended: 'expired' },
      });
      const general = formOf({ [FIELD.mode]: 'general' });

      await expect(generatePrompt(CHOOSING, general)).rejects.toThrow('NEXT_REDIRECT');
      expect(redirect).toHaveBeenCalledWith('/log-in?next=%2Ftypes%2Fexplore');
      expect(getDb).not.toHaveBeenCalled();

      vi.mocked(requireSession).mockResolvedValueOnce({
        ok: false,
        error: { kind: 'database-not-configured' },
      });
      expect(await generatePrompt(CHOOSING, general)).toMatchObject({ message: UNAVAILABLE });
      getDb.mockResolvedValueOnce({ ok: false, error: { kind: 'database-not-configured' } });
      expect(await generatePrompt(CHOOSING, general)).toMatchObject({ message: UNAVAILABLE });
    });
  });

  describe('submitResponse', () => {
    it('[TAX-17] [CL-TAX-04] checks a pasted response and previews its types, creating nothing', async () => {
      await saveDraft(null);

      const state = await submitResponse(start(null), pasteOf(THREE_TYPES));

      expect(state.step.kind).toBe('preview');
      expect([typeof state.previewed?.digest, state.previewed?.expectedVersion]).toStrictEqual([
        'string',
        null,
      ]);
      const step = state.step.kind === 'preview' ? state.step : null;
      expect(
        step?.preview.proposedTypes.map(({ proposedType }) => proposedType.name),
      ).toStrictEqual(['Locker room feud', 'Contract standoff', 'Public benching']);
      expect([step?.proposal, step?.chosen, step?.failure]).toStrictEqual([null, [], null]);
      expect([await explored(), await draftTargets()]).toStrictEqual([[], [null]]);
    });

    it('[CA-TAX-17] refuses a backtest result as not an exploration response, creating nothing and keeping the draft', async () => {
      await saveDraft(null);

      const state = await confirm(null, RESEARCH_RESULT, tickField(1));

      expect(state).toStrictEqual({
        target: null,
        previewed: null,
        step: { kind: 'refused', message: 'This text is not an exploration response.' },
      });
      expect([await explored(), await draftTargets()]).toStrictEqual([[], [null]]);
    });

    it('[CA-TAX-07] refuses an out-of-format response with what is wrong, creating nothing', async () => {
      const faulty = THREE_TYPES.replace('"Contract standoff",', '"Contract standoff",,');

      const state = await confirm(null, faulty, tickField(1));

      expect(state.step).toStrictEqual({
        kind: 'refused',
        message:
          'The JSON is not valid around proposed type 2. Ask the AI to send the whole response again as strict JSON: straight quotation marks, no comment, no citation marker and no comma after the last item of a list.',
      });
      expect(await explored()).toStrictEqual([]);
    });

    it('[CA-TAX-07] [TAX-17] refuses a cut answer with what is wrong, writing no type at all', async () => {
      const before = await typeCount();

      const state = await confirm(null, cutAnswer.pasted.join('\n'), tickField(1));

      expect([state.step, await typeCount()]).toStrictEqual([
        {
          kind: 'refused',
          message:
            'The text stops before the end of the response: proposed type 3 is cut off. Copy the whole answer again, or ask the AI for fewer types.',
        },
        before,
      ]);
    });

    it('[IMP-02] [CL-IMP-27] refuses a response over the size limit, creating nothing', async () => {
      await setOwnerParam(db, 'imports.maxPastedTextMegabytes', 0.5);
      const large =
        ' '.repeat(500_001 - new TextEncoder().encode(THREE_TYPES).length) + THREE_TYPES;

      const state = await submitResponse(start(null), pasteOf(large));

      expect(state.step).toStrictEqual({
        kind: 'refused',
        message: 'The pasted text is 0.51 MB, over the 0.5 MB limit.',
      });
    });

    it('[TAX-15] [TAX-17] [CA-TAX-08] creates only the ticked types, as exploration proposals, and discards the general draft in the same transaction', async () => {
      await saveDraft(null);
      await saveDraft(SEEDED_PROPOSAL);

      const state = await confirm(null, THREE_TYPES, tickField(1), tickField(3));

      const ids = await db
        .select({ id: eventTypes.id, name: eventTypes.name })
        .from(eventTypes)
        .where(eq(eventTypes.origin, 'exploration'))
        .orderBy(eventTypes.name);
      expect(state).toStrictEqual({
        target: null,
        previewed: null,
        step: {
          kind: 'created',
          created: ids.map(({ id, name }) => ({ name, href: paths.typeSheet(id) })),
          copied: false,
        },
      });
      expect(await explored()).toStrictEqual([
        { name: 'Locker room feud', status: 'proposed' },
        { name: 'Public benching', status: 'proposed' },
      ]);
      expect(await draftTargets()).toStrictEqual([SEEDED_PROPOSAL]);
      expect(transaction).toHaveBeenCalledOnce();
    });

    it('[TAX-17] creates nothing when nothing is ticked, and says what to do', async () => {
      const state = await confirm(null, THREE_TYPES);

      expect(state.step).toMatchObject({
        kind: 'preview',
        chosen: [],
        failure: 'Tick at least one type to create, or abandon the preview.',
      });
      expect(transaction).not.toHaveBeenCalled();
      expect(await explored()).toStrictEqual([]);
    });

    it('[TAX-17] checks again, never creates, a text changed since its preview', async () => {
      const previewed = await submitResponse(start(null), pasteOf(THREE_TYPES));
      const changed = THREE_TYPES.replace('Public benching', 'Public demotion');

      const state = await submitResponse(previewed, pasteOf(changed, tickField(1)));

      expect(state.step.kind).toBe('preview');
      expect(state.previewed?.digest).not.toBe(previewed.previewed?.digest);
      expect(transaction).not.toHaveBeenCalled();
      expect(await explored()).toStrictEqual([]);
    });

    it('[TAX-17] [CA-TAX-08] rolls back every type when one ticked position is not in the response, keeping the boxes', async () => {
      await saveDraft(null);

      const state = await confirm(null, THREE_TYPES, tickField(1), tickField(4));

      expect(state.step).toMatchObject({
        kind: 'preview',
        chosen: [tickField(1), tickField(4)],
        failure:
          'Proposed type 4 cannot be saved from this response: check the response again, then tick again.',
        isChangedElsewhere: false,
      });
      expect([await explored(), await draftTargets()]).toStrictEqual([[], [null]]);
    });

    it('[TAX-15] refuses a ticked type whose name cannot become a proposal', async () => {
      const nameless = THREE_TYPES.replace('"Contract standoff"', '"!!!"');

      const state = await confirm(null, nameless, tickField(2));

      expect(state.step).toMatchObject({
        kind: 'preview',
        failure:
          'Proposed type 2 cannot become a proposal: its name needs at least one letter or digit.',
      });
    });

    it('[TAX-17] [CL-DSN-17] previews beside the targeted proposal, copies the picked elements and discards that proposal draft only', async () => {
      await saveDraft(null);
      await saveDraft(SEEDED_PROPOSAL);
      const previewed = await submitResponse(start(SEEDED_PROPOSAL), pasteOf(THREE_TYPES));

      const state = await submitResponse(
        previewed,
        pasteOf(THREE_TYPES, pickField(2, 'definition')),
      );

      expect(previewed.step).toMatchObject({
        kind: 'preview',
        proposal: { id: SEEDED_PROPOSAL, version: 1, sheet: { name: 'Public humiliation' } },
      });
      expect(previewed.previewed?.expectedVersion).toBe(1);
      expect(state.step).toStrictEqual({ kind: 'created', created: [], copied: true });
      const [target] = await db
        .select({ definition: eventTypes.definition })
        .from(eventTypes)
        .where(eq(eventTypes.id, SEEDED_PROPOSAL));
      expect(target?.definition).toBe(STANDOFF.definition);
      expect(await draftTargets()).toStrictEqual([null]);
    });

    it('[TAX-17] asks for a tick or a pick on the targeted screen, ignoring picks on the general one', async () => {
      const targeted = await confirm(SEEDED_PROPOSAL, THREE_TYPES);
      const general = await confirm(null, THREE_TYPES, pickField(1, 'name'));

      expect(targeted.step).toMatchObject({
        failure: 'Tick a type to create or an element to copy, or abandon the preview.',
      });
      expect(general.step).toMatchObject({
        failure: 'Tick at least one type to create, or abandon the preview.',
        chosen: [pickField(1, 'name')],
      });
    });

    it('[CL-IHM-18] shows a proposal changed since the preview as it now stands, creating nothing, and saves with its new version', async () => {
      const previewed = await submitResponse(start(SEEDED_PROPOSAL), pasteOf(THREE_TYPES));
      await db
        .update(eventTypes)
        .set({ definition: 'Changed elsewhere.', rowVersion: sql`${eventTypes.rowVersion} + 1` })
        .where(eq(eventTypes.id, SEEDED_PROPOSAL));
      const boxes = [tickField(1), pickField(1, 'name')];

      const stale = await submitResponse(previewed, pasteOf(THREE_TYPES, ...boxes));
      const saved = await submitResponse(stale, pasteOf(THREE_TYPES, ...boxes));

      expect(stale.step).toMatchObject({
        kind: 'preview',
        proposal: { version: 2, sheet: { definition: 'Changed elsewhere.' } },
        chosen: boxes,
        failure: null,
        isChangedElsewhere: true,
      });
      expect(stale.previewed?.expectedVersion).toBe(2);
      expect(saved.step).toMatchObject({ kind: 'created', copied: true });
      expect(await explored()).toStrictEqual([{ name: 'Locker room feud', status: 'proposed' }]);
    });

    it('[CL-IHM-18] sends a targeted confirmation that carries no version as stale, creating nothing', async () => {
      const previewed = await submitResponse(start(SEEDED_PROPOSAL), pasteOf(THREE_TYPES));
      const digest = previewed.previewed?.digest ?? '';
      const unseen = { ...previewed, previewed: { digest, expectedVersion: null } };

      const state = await submitResponse(unseen, pasteOf(THREE_TYPES, pickField(1, 'name')));

      expect(state.step).toMatchObject({ kind: 'preview', isChangedElsewhere: true });
      expect(await explored()).toStrictEqual([]);
    });

    it('[TAX-16] [TAX-17] refuses a targeted proposal that is gone or no longer proposed, at the check and at the confirmation', async () => {
      await insertEventType(db);
      const previewed = await submitResponse(start(SEEDED_PROPOSAL), pasteOf(THREE_TYPES));
      const picked = pasteOf(THREE_TYPES, pickField(1, 'name'));

      const checkedGone = await submitResponse(start('vanished'), pasteOf(THREE_TYPES));
      const checkedValidated = await submitResponse(start(MEDIA_STORM), pasteOf(THREE_TYPES));
      const confirmedGone = await submitResponse({ ...previewed, target: 'vanished' }, picked);
      const confirmedValidated = await submitResponse(
        { ...previewed, target: MEDIA_STORM },
        picked,
      );
      const nothingChosenGone = await submitResponse(
        { ...previewed, target: 'vanished' },
        pasteOf(THREE_TYPES),
      );

      expect(
        [checkedGone, checkedValidated, confirmedGone, confirmedValidated, nothingChosenGone].map(
          ({ step }) => step,
        ),
      ).toStrictEqual(
        [GONE, NOT_PROPOSED, GONE, NOT_PROPOSED, GONE].map((message) => ({
          kind: 'refused',
          message,
        })),
      );
      expect(await explored()).toStrictEqual([]);
    });

    it('[TAX-17] keeps the preview with the reason when the targeted proposal refuses the picked elements', async () => {
      const previewed = await submitResponse(start(SEEDED_PROPOSAL), pasteOf(THREE_TYPES));
      transaction.mockResolvedValueOnce({
        ok: false,
        error: { kind: 'invalid_fields', fields: { name: 'required' } },
      });

      const state = await submitResponse(previewed, pasteOf(THREE_TYPES, pickField(2, 'name')));

      expect(state.step).toMatchObject({
        kind: 'preview',
        chosen: [pickField(2, 'name')],
        failure:
          'The proposal cannot take these elements as they stand: untick them, then try again.',
      });
    });

    it('[TAX-17] goes back to the paste with the reader message when the confirmation refuses the response whole', async () => {
      const previewed = await submitResponse(start(null), pasteOf(THREE_TYPES));
      const message = 'The response is cut and cannot be read.';
      transaction.mockResolvedValueOnce({
        ok: false,
        error: { kind: 'cut_not_recoverable', message },
      });

      const state = await submitResponse(previewed, pasteOf(THREE_TYPES, tickField(1)));

      expect(state).toStrictEqual({
        target: null,
        previewed: null,
        step: { kind: 'refused', message },
      });
    });

    it('[TRV-14] answers without a database, at the check and at the confirmation', async () => {
      const previewed = await submitResponse(start(null), pasteOf(THREE_TYPES));
      getDb.mockResolvedValueOnce({ ok: false, error: { kind: 'database-not-configured' } });
      const checked = await submitResponse(start(null), pasteOf(THREE_TYPES));
      transaction.mockResolvedValueOnce({ ok: false, error: { kind: 'database-not-configured' } });
      const confirmed = await submitResponse(previewed, pasteOf(THREE_TYPES, tickField(1)));

      expect(checked.step).toStrictEqual({ kind: 'refused', message: UNAVAILABLE });
      expect(confirmed.step).toStrictEqual({ kind: 'refused', message: UNAVAILABLE });
    });

    it('[IHM-10] sends a device without a session to the login page, and refuses a forged state', async () => {
      vi.mocked(requireSession).mockResolvedValueOnce({
        ok: false,
        error: { kind: 'choose-password', redirect: '/choose-password' },
      });

      await expect(submitResponse(start(null), pasteOf(THREE_TYPES))).rejects.toThrow(
        'NEXT_REDIRECT',
      );
      expect(redirect).toHaveBeenCalledWith('/choose-password');
      await expect(
        submitResponse({ ...start(null), target: '' }, pasteOf(THREE_TYPES)),
      ).rejects.toThrow(ZodError);
      expect(await explored()).toStrictEqual([]);
    });
  });
});
