import { createHash } from 'node:crypto';

import { eq, sql } from 'drizzle-orm';
import { redirect } from 'next/navigation';
import { beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { ZodError } from 'zod';

import { createTestDatabase, drafts, eventTypes, getDb, serveTestDatabase } from '@/lib/db';
import { discardDraft } from '@/lib/drafts';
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
import type { Database } from '@/lib/db';

const { requireSession } = vi.hoisted(() => ({ requireSession: vi.fn() }));
vi.mock(import('@/lib/auth'), () => ({ requireSession }));
vi.mock(import('next/navigation'), () => ({
  redirect: vi.fn(() => {
    throw new Error('NEXT_REDIRECT');
  }),
}));
// The real functions, watched: a test sees whether an action asked for the database, and
// makes the discard, the last step of a confirmation, fail.
vi.mock(import('@/lib/db'), async (importOriginal) => {
  const original = await importOriginal();
  return { ...original, getDb: vi.fn(original.getDb) };
});
vi.mock(import('@/lib/drafts'), async (importOriginal) => {
  const original = await importOriginal();
  return { ...original, discardDraft: vi.fn(original.discardDraft) };
});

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
const CUT =
  'The text stops before the end of the response: proposed type 3 is cut off. Copy the whole answer again, or ask the AI for fewer types.';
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

/**
 * A database of the test's own at a fixed instant, with the seeded proposals, served by
 * `serveTestDatabase` as the process database, so that the actions run in a real
 * transaction.
 */
async function servedDatabase(): Promise<Database> {
  onTestFinished(installFakeClock(fixedClock(START)));
  const database = await createTestDatabase();
  onTestFinished(database.close);
  onTestFinished(serveTestDatabase(database));
  await seedCandidateTypes(database.db, START);
  return database.db;
}

const saveDraft = async (db: Database, eventTypeId: string | null) =>
  db.insert(drafts).values({
    kind: 'exploration_response',
    explorationEventTypeId: eventTypeId,
    text: THREE_TYPES,
    originDevice: 'Phone',
  });

/** The target of each exploration draft that the server keeps. */
async function draftTargets(db: Database) {
  const rows = await db.select({ id: drafts.explorationEventTypeId }).from(drafts);
  return rows.map(({ id }) => id);
}

async function typeCount(db: Database) {
  const rows = await db.select({ id: eventTypes.id }).from(eventTypes);
  return rows.length;
}

/** The types that an exploration created, by name. */
async function explored(db: Database) {
  return db
    .select({ name: eventTypes.name, status: eventTypes.status })
    .from(eventTypes)
    .where(eq(eventTypes.origin, 'exploration'))
    .orderBy(eventTypes.name);
}

/** Checks `text`, then sends it again with the boxes given, as the preview's form does. */
async function confirm(target: string | null, text: string, ...boxes: readonly string[]) {
  const previewed = await submitResponse(start(target), pasteOf(text));
  return submitResponse(previewed, pasteOf(text, ...boxes));
}

/** Asks for the prompt targeted on the type `aim`. */
const aimAt = async (aim: string) =>
  generatePrompt(CHOOSING, formOf({ [FIELD.mode]: 'targeted', [FIELD.aim]: aim }));

describe('the exploration screen actions', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  beforeEach(() => {
    vi.clearAllMocks();
    requireSession.mockResolvedValue({ ok: true, value: SESSION });
  });

  describe('generatePrompt', () => {
    it('[IHM-31] [TAX-16] writes the general prompt, for the general draft', async () => {
      const db = await servedDatabase();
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
      const db = await servedDatabase();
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
      const db = await servedDatabase();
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
      await servedDatabase();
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
      const db = await servedDatabase();
      await insertEventType(db);

      expect(await aimAt('vanished')).toMatchObject({ message: GONE, errors: { aim: GONE } });
      expect(await aimAt(MEDIA_STORM)).toMatchObject({
        message: NOT_PROPOSED,
        errors: { aim: NOT_PROPOSED },
      });
    });

    it('[IHM-10] sends a device without a session to the login page, and answers without a database', async () => {
      await servedDatabase();
      requireSession.mockResolvedValueOnce({
        ok: false,
        error: { kind: 'log-in', redirect: '/log-in?next=%2Ftypes%2Fexplore', ended: 'expired' },
      });
      const general = formOf({ [FIELD.mode]: 'general' });

      await expect(generatePrompt(CHOOSING, general)).rejects.toThrow('NEXT_REDIRECT');
      expect(redirect).toHaveBeenCalledWith('/log-in?next=%2Ftypes%2Fexplore');
      expect(getDb).not.toHaveBeenCalled();

      requireSession.mockResolvedValueOnce({
        ok: false,
        error: { kind: 'database-not-configured' },
      });
      expect(await generatePrompt(CHOOSING, general)).toMatchObject({ message: UNAVAILABLE });
      vi.mocked(getDb).mockResolvedValueOnce({
        ok: false,
        error: { kind: 'database-not-configured' },
      });
      expect(await generatePrompt(CHOOSING, general)).toMatchObject({ message: UNAVAILABLE });
    });
  });

  describe('submitResponse', () => {
    it('[TAX-17] [CL-TAX-04] checks a pasted response and previews its types, creating nothing', async () => {
      const db = await servedDatabase();
      await saveDraft(db, null);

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
      expect([await explored(db), await draftTargets(db)]).toStrictEqual([[], [null]]);
    });

    it('[CA-TAX-17] refuses a backtest result as not an exploration response, creating nothing and keeping the draft', async () => {
      const db = await servedDatabase();
      await saveDraft(db, null);

      const state = await confirm(null, RESEARCH_RESULT, tickField(1));

      expect(state).toStrictEqual({
        target: null,
        previewed: null,
        step: { kind: 'refused', message: 'This text is not an exploration response.' },
      });
      expect([await explored(db), await draftTargets(db)]).toStrictEqual([[], [null]]);
    });

    it('[CA-TAX-07] refuses an out-of-format response with what is wrong, creating nothing', async () => {
      const db = await servedDatabase();
      const faulty = THREE_TYPES.replace('"Contract standoff",', '"Contract standoff",,');

      const state = await confirm(null, faulty, tickField(1));

      expect(state.step).toStrictEqual({
        kind: 'refused',
        message:
          'The JSON is not valid around proposed type 2. Ask the AI to send the whole response again as strict JSON: straight quotation marks, no comment, no citation marker and no comma after the last item of a list.',
      });
      expect(await explored(db)).toStrictEqual([]);
    });

    it('[CA-TAX-07] [TAX-17] refuses a cut answer with what is wrong, writing no type at all', async () => {
      const db = await servedDatabase();
      const before = await typeCount(db);

      const state = await confirm(null, cutAnswer.pasted.join('\n'), tickField(1));

      expect([state.step, await typeCount(db)]).toStrictEqual([
        { kind: 'refused', message: CUT },
        before,
      ]);
    });

    it('[IMP-02] [CL-IMP-27] refuses a response over the size limit, creating nothing', async () => {
      const db = await servedDatabase();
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
      const db = await servedDatabase();
      await saveDraft(db, null);
      await saveDraft(db, SEEDED_PROPOSAL);
      const begun = vi.spyOn(db, 'transaction');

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
      expect(await explored(db)).toStrictEqual([
        { name: 'Locker room feud', status: 'proposed' },
        { name: 'Public benching', status: 'proposed' },
      ]);
      expect(await draftTargets(db)).toStrictEqual([SEEDED_PROPOSAL]);
      expect(begun).toHaveBeenCalledOnce();
    });

    it('[TAX-17] [CA-TAX-08] creates nothing when the draft cannot be discarded, the last step of the same transaction', async () => {
      const db = await servedDatabase();
      await saveDraft(db, null);
      vi.mocked(discardDraft).mockRejectedValueOnce(new Error('No discard.'));

      await expect(confirm(null, THREE_TYPES, tickField(1))).rejects.toThrow('No discard.');

      expect([await explored(db), await draftTargets(db)]).toStrictEqual([[], [null]]);
    });

    it('[TAX-17] creates nothing when nothing is ticked, and says what to do', async () => {
      const db = await servedDatabase();
      await saveDraft(db, null);
      const begun = vi.spyOn(db, 'transaction');

      const state = await confirm(null, THREE_TYPES);

      expect(state.step).toMatchObject({
        kind: 'preview',
        chosen: [],
        failure: 'Tick at least one type to create, or abandon the preview.',
      });
      expect(begun).not.toHaveBeenCalled();
      expect([await explored(db), await draftTargets(db)]).toStrictEqual([[], [null]]);
    });

    it('[TAX-17] checks again, never creates, a text changed since its preview', async () => {
      const db = await servedDatabase();
      await saveDraft(db, null);
      const previewed = await submitResponse(start(null), pasteOf(THREE_TYPES));
      const changed = THREE_TYPES.replace('Public benching', 'Public demotion');
      const begun = vi.spyOn(db, 'transaction');

      const state = await submitResponse(previewed, pasteOf(changed, tickField(1)));

      expect(state.step.kind).toBe('preview');
      expect(state.previewed?.digest).not.toBe(previewed.previewed?.digest);
      expect(begun).not.toHaveBeenCalled();
      expect([await explored(db), await draftTargets(db)]).toStrictEqual([[], [null]]);
    });

    it('[TAX-17] [CA-TAX-08] rolls back every type when one ticked position is not in the response, keeping the boxes', async () => {
      const db = await servedDatabase();
      await saveDraft(db, null);

      const state = await confirm(null, THREE_TYPES, tickField(1), tickField(4));

      expect(state.step).toMatchObject({
        kind: 'preview',
        chosen: [tickField(1), tickField(4)],
        failure:
          'Proposed type 4 cannot be saved from this response: check the response again, then tick again.',
        isChangedElsewhere: false,
      });
      expect([await explored(db), await draftTargets(db)]).toStrictEqual([[], [null]]);
    });

    it('[TAX-15] refuses a ticked type whose name cannot become a proposal', async () => {
      await servedDatabase();
      const nameless = THREE_TYPES.replace('"Contract standoff"', '"!!!"');

      const state = await confirm(null, nameless, tickField(2));

      expect(state.step).toMatchObject({
        kind: 'preview',
        failure:
          'Proposed type 2 cannot become a proposal: its name needs at least one letter or digit.',
      });
    });

    it('[TAX-17] [CL-DSN-17] previews beside the targeted proposal, copies the picked elements and discards that proposal draft only', async () => {
      const db = await servedDatabase();
      await saveDraft(db, null);
      await saveDraft(db, SEEDED_PROPOSAL);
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
      expect(await draftTargets(db)).toStrictEqual([null]);
    });

    it('[TAX-17] asks for a tick or a pick on the targeted screen, ignoring picks on the general one', async () => {
      await servedDatabase();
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
      const db = await servedDatabase();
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
      expect(await explored(db)).toStrictEqual([{ name: 'Locker room feud', status: 'proposed' }]);
    });

    it('[CL-IHM-18] sends a targeted confirmation that carries no version as stale, creating nothing', async () => {
      const db = await servedDatabase();
      const previewed = await submitResponse(start(SEEDED_PROPOSAL), pasteOf(THREE_TYPES));
      const digest = previewed.previewed?.digest ?? '';
      const unseen = { ...previewed, previewed: { digest, expectedVersion: null } };

      const state = await submitResponse(unseen, pasteOf(THREE_TYPES, pickField(1, 'name')));

      expect(state.step).toMatchObject({ kind: 'preview', isChangedElsewhere: true });
      expect(await explored(db)).toStrictEqual([]);
    });

    it('[TAX-16] [TAX-17] refuses a targeted proposal that is gone or no longer proposed, at the check and at the confirmation', async () => {
      const db = await servedDatabase();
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
      expect(await explored(db)).toStrictEqual([]);
    });

    it('[TAX-17] keeps the preview with the reason when the targeted proposal refuses the picked elements, creating nothing', async () => {
      const db = await servedDatabase();
      await saveDraft(db, SEEDED_PROPOSAL);
      // A name of the one white space that the reader keeps: a sheet refuses it as blank.
      const blankName = THREE_TYPES.replace('"Contract standoff"', '"\u{85}"');
      const boxes = [tickField(1), pickField(2, 'name')];

      const state = await confirm(SEEDED_PROPOSAL, blankName, ...boxes);

      expect(state.step).toMatchObject({
        kind: 'preview',
        proposal: { version: 1, sheet: { name: 'Public humiliation' } },
        chosen: boxes,
        failure:
          'The proposal cannot take these elements as they stand: untick them, then try again.',
      });
      expect([await explored(db), await draftTargets(db)]).toStrictEqual([[], [SEEDED_PROPOSAL]]);
    });

    it('[TAX-17] goes back to the paste with the reader message when the confirmation refuses the response whole, creating nothing', async () => {
      const db = await servedDatabase();
      await saveDraft(db, null);
      const before = await typeCount(db);
      // No check previews a cut answer: a device that sends its digest confirms it unseen.
      const cut = cutAnswer.pasted.join('\n');
      const digest = createHash('sha256').update(cut).digest('hex');
      const unseen = { ...start(null), previewed: { digest, expectedVersion: null } };
      const begun = vi.spyOn(db, 'transaction');

      const state = await submitResponse(unseen, pasteOf(cut, tickField(1)));

      expect(state).toStrictEqual({
        target: null,
        previewed: null,
        step: { kind: 'refused', message: CUT },
      });
      expect(begun).toHaveBeenCalledOnce();
      expect([await typeCount(db), await draftTargets(db)]).toStrictEqual([before, [null]]);
    });

    it('[TRV-14] answers without a database, at the check and at the confirmation', async () => {
      const { db, close } = await createTestDatabase();
      onTestFinished(close);
      await saveDraft(db, null);
      // A preview with the fakes switch, the one valid Vercel configuration without a
      // database URL, on a server that has opened no database: `transaction()` itself finds
      // none. The action alone is given one twice, to reach the confirmation. The mock is
      // registered again, since a reset keeps the module that its factory gave.
      vi.resetModules();
      vi.stubGlobal(Symbol.for('egoscope.db.opened-databases'), undefined);
      vi.stubEnv('VERCEL_ENV', 'preview');
      vi.stubEnv('EGOSCOPE_FAKES', 'all');
      vi.doMock(import('@/lib/db'), async (importOriginal) => {
        const original = await importOriginal();
        const given = { ok: true, db } as const;
        const serverDb = vi.fn(original.getDb);
        serverDb.mockResolvedValueOnce(given).mockResolvedValueOnce(given);
        return { ...original, getDb: serverDb };
      });
      const server = await import('./actions');

      const previewed = await server.submitResponse(start(null), pasteOf(THREE_TYPES));
      const confirmed = await server.submitResponse(previewed, pasteOf(THREE_TYPES, tickField(1)));
      const checked = await server.submitResponse(start(null), pasteOf(THREE_TYPES));

      expect(previewed.step.kind).toBe('preview');
      expect(checked.step).toStrictEqual({ kind: 'refused', message: UNAVAILABLE });
      expect(confirmed.step).toStrictEqual({ kind: 'refused', message: UNAVAILABLE });
      expect([await explored(db), await draftTargets(db)]).toStrictEqual([[], [null]]);
    });

    it('[IHM-10] sends a device without a session to the login page, and refuses a forged state', async () => {
      const db = await servedDatabase();
      requireSession.mockResolvedValueOnce({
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
      expect(await explored(db)).toStrictEqual([]);
    });
  });
});
