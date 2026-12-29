import { act, renderHook } from '@testing-library/react';
import { redirect } from 'next/navigation';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { err, ok } from '@/lib/result';

import { forgetSave, savedResult } from './saved-result';
import { useImportFlow } from './use-import-flow';

import type {
  CheckAnswer,
  FlowPreview,
  ImportActions,
  ImportTarget,
  Refused,
  SaveAnswer,
  ShownCounts,
} from './use-import-flow';
import type { Preview } from '@/lib/imports';

// What the screen's own previews add to the part that the hook knows.
type ScreenPreview = FlowPreview & Readonly<{ name: string }>;

const REQUEST_ID = 7;
const SUMMARY = { requestId: REQUEST_ID, importId: 41 };
// Several lines, a carriage return and spaces at both ends, which must all reach the server.
const PASTED = '  {"events": [\r\n  {"position": 1}\n]}  ';
// What the checked text and the update of its preview send.
const TARGET: ImportTarget = { requestId: REQUEST_ID, text: PASTED };
const CHANGED = '{"events": []}';
const REFUSED: Refused = {
  kind: 'refused',
  message: 'Answer every question below.',
  errors: { mode: 'Choose a mode.' },
};
const OFFLINE = new TypeError('Failed to fetch');
// The address of the import screen, where every test starts.
const SCREEN_PATH = '/backtests/7/import';
const REPLACEMENT = { deletedCount: 4, correctedCount: 1 };

/** The preview of a result of the request, two of its events refused, one flagged and three not recorded. */
function previewWith(changes: Partial<Preview> = {}): Preview {
  return {
    request: {
      id: REQUEST_ID,
      reference: 'BT-0007',
      status: 'to_do',
      player: { id: 'b7c3b1de-0f0e-4a53-9d0c-5a1f6b1f2a10', displayName: 'Marlon Tredwick' },
    },
    cancellation: null,
    attachment: null,
    formatVersion: '1.0',
    mode: 'first_import',
    offeredModes: [],
    coverage: { retainedPeriods: [], coverageGaps: [] },
    replacement: null,
    resultWarnings: [],
    events: [],
    tally: {
      added: 5,
      addedWithWarning: 0,
      flagged: 1,
      duplicates: 0,
      sourcesAttached: 0,
      ignored: 0,
      refused: 2,
      awaitingSplitChoice: 0,
      notRecorded: 3,
      awaitingAnswers: 0,
    },
    noNewEvent: false,
    distribution: [],
    spotCheck: {
      sample: [],
      verdicts: [],
      inconsistentPositions: [],
      recommendsCorrection: false,
    },
    leadsAndLimitations: { leadCounts: {}, limitations: [], warnings: [] },
    recovery: undefined,
    confirmations: [],
    textDigest: 'digest of the text',
    digest: 'digest of the preview',
    ...changes,
  };
}

const FIRST: ScreenPreview = {
  name: 'first',
  checked: ok(previewWith()),
  correctionText: 'Correct events 2 and 6.',
};
const SECOND: ScreenPreview = {
  name: 'second',
  checked: ok(previewWith({ digest: 'digest of the second preview', replacement: REPLACEMENT })),
  correctionText: undefined,
};
const THIRD: ScreenPreview = { ...SECOND, name: 'third' };
const REFUSED_WHOLE: ScreenPreview = {
  name: 'refused whole',
  checked: err({
    kind: 'result_refused',
    errors: [{ kind: 'player_not_found' }],
    resultWarnings: [],
    offer: null,
    recovery: undefined,
  }),
  correctionText: 'Correct the player.',
};
const FIRST_COUNTS: ShownCounts = {
  digest: 'digest of the preview',
  refused: 2,
  flagged: 1,
  replacement: null,
};

/** The calls of a Server Action, each of which waits until the test settles it, by its number from 0. */
class HeldCalls<Answer> {
  readonly #calls: PromiseWithResolvers<Answer>[] = [];

  readonly hold = async (): Promise<Answer> => {
    const call = Promise.withResolvers<Answer>();
    this.#calls.push(call);
    return call.promise;
  };

  async #settle(number: number, how: (call: PromiseWithResolvers<Answer>) => void): Promise<void> {
    const call = this.#calls[number];
    if (call === undefined) {
      throw new Error(`The action has no call ${String(number)}.`);
    }
    await act(async () => {
      how(call);
      await Promise.allSettled([call.promise]);
    });
  }

  /** Gives a call its answer, and lets the hook take it. */
  async answer(answer: Answer, number = 0): Promise<void> {
    await this.#settle(number, ({ resolve }) => {
      resolve(answer);
    });
  }

  /** Makes a call reject, and lets the hook take its error. */
  async fail(error: unknown, number = 0): Promise<void> {
    await this.#settle(number, ({ reject }) => {
      reject(error);
    });
  }
}

/** The error that an action of the hook lets go on, or undefined when it lets none. */
async function errorOf(sent: Promise<void>): Promise<unknown> {
  try {
    await sent;
    return undefined;
  } catch (error) {
    return error;
  }
}

/** Everything that the browser keeps outside the memory of the page. */
function browserState() {
  return {
    local: Object.entries(localStorage),
    session: Object.entries(sessionStorage),
    cookie: document.cookie,
    address: `${location.pathname}${location.search}${location.hash}`,
    historyState: history.state as unknown,
  };
}

/** Empties the storages and sets the address, so that no test reads what an earlier one left there. */
function resetBrowser(): void {
  localStorage.clear();
  sessionStorage.clear();
  history.replaceState(null, '', SCREEN_PATH);
}

/** The form of the paste area, with `text` in its field. */
function pasteForm(text: string | File): FormData {
  const form = new FormData();
  form.set('text', text);
  return form;
}

/** The form of the owner's decisions, which the hook passes on unread. */
function decisions(): FormData {
  const form = new FormData();
  form.set('mode', 'replacement');
  return form;
}

/** The error through which Next.js carries out a redirect to the summary, as its `redirect()` throws it. */
function redirectError(): unknown {
  try {
    redirect('/backtests/7/import?import=41');
  } catch (error) {
    return error;
  }
}

/** The hook on the request, with actions that the test settles when it chooses. */
function open() {
  type Actions = ImportActions<ScreenPreview>;
  const check = new HeldCalls<CheckAnswer<ScreenPreview>>();
  const update = new HeldCalls<CheckAnswer<ScreenPreview>>();
  const save = new HeldCalls<SaveAnswer<ScreenPreview>>();
  const actions = {
    check: vi.fn<Actions['check']>(check.hold),
    update: vi.fn<Actions['update']>(update.hold),
    save: vi.fn<Actions['save']>(save.hold),
  };
  const { result } = renderHook(() => useImportFlow(REQUEST_ID, actions));
  const flow = () => result.current;
  /** What the screen shows of the flow. */
  const screen = () => {
    const { shown, isOutOfDate, refusal } = flow();
    return { shown: shown?.name ?? null, isOutOfDate, refusal };
  };
  return { actions, check, update, save, flow, screen };
}

/** The hook once a check of the pasted text answered with `shown`. */
async function openWith(shown: ScreenPreview) {
  const opened = open();
  void opened.flow().check(pasteForm(PASTED));
  await opened.check.answer({ kind: 'shown', shown });
  return opened;
}

const showing = (shown: string) => ({ shown, isOutOfDate: false, refusal: null });

describe('the flow of an import', () => {
  beforeEach(() => {
    forgetSave();
    resetBrowser();
  });

  describe('the three actions', () => {
    it('[IMP-03] checks the pasted text exactly as it is, and shows its preview', async () => {
      const { actions, check, flow, screen } = open();
      expect(screen()).toStrictEqual({ shown: null, isOutOfDate: false, refusal: null });

      const sent = flow().check(pasteForm(PASTED));
      expect(actions.check.mock.calls).toStrictEqual([[TARGET]]);
      await check.answer({ kind: 'shown', shown: FIRST });
      await sent;

      expect(flow().shown).toBe(FIRST);
      expect(screen()).toStrictEqual(showing('first'));
    });

    it('checks nothing without a text: no field, or a file in it', () => {
      const { actions, flow } = open();

      void flow().check(new FormData());
      void flow().check(pasteForm(new File([PASTED], 'result.json')));

      expect(actions.check).not.toHaveBeenCalled();
    });

    it('[IMP-03] updates and saves the text of the shown preview, whatever the paste area holds since', async () => {
      const { actions, check, update, flow, screen } = await openWith(FIRST);
      // The paste area holds another text, whose check was refused: the first preview stays.
      void flow().check(pasteForm(CHANGED));
      await check.answer(REFUSED, 1);
      const form = decisions();

      void flow().update(form);
      await update.answer({ kind: 'shown', shown: SECOND });
      expect(screen()).toStrictEqual(showing('second'));
      void flow().save(form);

      expect(actions.update.mock.calls).toStrictEqual([[TARGET, form]]);
      expect(actions.update.mock.calls[0]?.[1]).toBe(form);
      expect(actions.save.mock.calls[0]?.[0].text).toBe(PASTED);
      expect(actions.save.mock.calls[0]?.[1]).toBe(form);
    });

    it('[IMP-03] sends the text of a later check once its preview shows', async () => {
      const { actions, check, flow } = await openWith(FIRST);
      void flow().check(pasteForm(CHANGED));
      await check.answer({ kind: 'shown', shown: SECOND }, 1);

      void flow().update(decisions());

      expect(actions.update.mock.calls[0]?.[0]).toStrictEqual({ requestId: 7, text: CHANGED });
    });

    it.each([
      { title: 'a first import', shown: FIRST, counts: FIRST_COUNTS },
      {
        title: 'a replacement',
        shown: SECOND,
        counts: {
          digest: 'digest of the second preview',
          refused: 2,
          flagged: 1,
          replacement: { deletedCount: 4, correctedCount: 1 },
        },
      },
    ])(
      '[CL-IHM-18] saves $title with the digest and the counts that the owner saw',
      async ({ shown, counts }) => {
        const { actions, flow } = await openWith(shown);

        void flow().save(decisions());

        expect(actions.save.mock.calls[0]?.[0]).toStrictEqual({
          requestId: 7,
          text: PASTED,
          shown: counts,
        });
      },
    );

    it('[IMP-03] sends no update and no save with nothing shown', () => {
      const { actions, flow } = open();

      void flow().update(decisions());
      void flow().save(decisions());

      expect(actions.update).not.toHaveBeenCalled();
      expect(actions.save).not.toHaveBeenCalled();
      expect(savedResult(SUMMARY)).toBeNull();
    });

    it('[IMP-03] updates a result refused whole, but neither saves nor remembers it', async () => {
      const { actions, flow } = await openWith(REFUSED_WHOLE);

      void flow().save(decisions());
      void flow().update(decisions());

      expect(actions.save).not.toHaveBeenCalled();
      expect(savedResult(SUMMARY)).toBeNull();
      expect(actions.update).toHaveBeenCalledOnce();
    });
  });

  describe('the answers', () => {
    it.each([
      { action: 'check', number: 1, checksBefore: 2 },
      { action: 'update', number: 0, checksBefore: 1 },
      { action: 'save', number: 0, checksBefore: 1 },
    ] as const)(
      '[CL-IHM-18] keeps the shown preview when the $action is refused, and says so until a new preview',
      async ({ action, number, checksBefore }) => {
        const opened = await openWith(FIRST);
        const { check, flow, screen } = opened;

        void flow()[action](pasteForm(CHANGED));
        await opened[action].answer(REFUSED, number);

        expect(flow().shown).toBe(FIRST);
        expect(screen()).toStrictEqual({
          shown: 'first',
          isOutOfDate: false,
          refusal: { ...REFUSED, action },
        });
        // The answer's own object: a form takes the focus at every new one.
        expect(flow().refusal?.errors).toBe(REFUSED.errors);

        void flow().check(pasteForm(CHANGED));
        await check.answer({ kind: 'shown', shown: SECOND }, checksBefore);
        expect(screen()).toStrictEqual(showing('second'));
      },
    );

    it('[CL-IHM-18] shows the new preview of a save out of date, under the same text', async () => {
      const { actions, update, save, flow, screen } = await openWith(FIRST);
      // The refusal of an earlier update goes with the new preview.
      void flow().update(decisions());
      await update.answer(REFUSED);

      void flow().save(decisions());
      await save.answer({ kind: 'out_of_date', shown: SECOND });

      expect(screen()).toStrictEqual({ shown: 'second', isOutOfDate: true, refusal: null });
      void flow().save(decisions());
      expect(actions.save.mock.calls[1]?.[0]).toMatchObject({
        text: PASTED,
        shown: { digest: 'digest of the second preview', replacement: REPLACEMENT },
      });
    });

    it.each([
      { action: 'check', number: 1 },
      { action: 'update', number: 0 },
      { action: 'save', number: 1 },
    ] as const)(
      '[CL-IHM-18] says that the save was out of date until the $action is refused',
      async ({ action, number }) => {
        const opened = await openWith(FIRST);
        const { save, flow, screen } = opened;
        void flow().save(decisions());
        await save.answer({ kind: 'out_of_date', shown: SECOND });

        void flow()[action](pasteForm(CHANGED));
        expect(flow().isOutOfDate).toBe(true);
        await opened[action].answer(REFUSED, number);

        expect(screen()).toStrictEqual({
          shown: 'second',
          isOutOfDate: false,
          refusal: { ...REFUSED, action },
        });
      },
    );

    it.each([
      { action: 'check', number: 1 },
      { action: 'update', number: 0 },
    ] as const)(
      '[CL-IHM-18] says that the save was out of date until the $action shows a preview',
      async ({ action, number }) => {
        const opened = await openWith(FIRST);
        const { save, flow, screen } = opened;
        void flow().save(decisions());
        await save.answer({ kind: 'out_of_date', shown: SECOND });

        void flow()[action](pasteForm(CHANGED));
        await opened[action].answer({ kind: 'shown', shown: THIRD }, number);

        expect(screen()).toStrictEqual(showing('third'));
      },
    );

    it('[CL-IHM-18] says again that a second save in a row is out of date', async () => {
      const { save, flow, screen } = await openWith(FIRST);
      void flow().save(decisions());
      await save.answer({ kind: 'out_of_date', shown: SECOND });

      void flow().save(decisions());
      await save.answer({ kind: 'out_of_date', shown: THIRD }, 1);

      expect(screen()).toStrictEqual({ shown: 'third', isOutOfDate: true, refusal: null });
    });

    it.each([
      { action: 'check', title: 'an ordinary error', error: OFFLINE, number: 1 },
      { action: 'check', title: 'a redirect', error: redirectError(), number: 1 },
      { action: 'update', title: 'an ordinary error', error: OFFLINE, number: 0 },
      { action: 'update', title: 'a redirect', error: redirectError(), number: 0 },
    ] as const)(
      'lets $title of the $action go on, and keeps what it shows',
      async ({ action, error, number }) => {
        const opened = await openWith(FIRST);
        const { flow, screen } = opened;

        const raised = errorOf(flow()[action](pasteForm(CHANGED)));
        await opened[action].fail(error, number);

        expect(await raised).toBe(error);
        expect(screen()).toStrictEqual(showing('first'));
      },
    );
  });

  describe('the late answers', () => {
    it.each([
      { order: 'in their order', answers: [0, 1] },
      { order: 'in the other order', answers: [1, 0] },
    ])(
      '[IMP-03] shows the later of two checks, with its text, when they answer $order',
      async ({ answers }) => {
        const { actions, check, flow, screen } = open();
        void flow().check(pasteForm(PASTED));
        void flow().check(pasteForm(CHANGED));

        for (const number of answers) {
          await check.answer({ kind: 'shown', shown: number === 0 ? FIRST : SECOND }, number);
          // The earlier check never shows, not even before the later one answers.
          expect(flow().shown).not.toBe(FIRST);
        }

        expect(screen()).toStrictEqual(showing('second'));
        void flow().update(decisions());
        expect(actions.update.mock.calls[0]?.[0].text).toBe(CHANGED);
      },
    );

    it.each([
      { action: 'update', order: ['check', 'update'], shown: ['second', 'second'] },
      { action: 'update', order: ['update', 'check'], shown: ['first', 'second'] },
      { action: 'save', order: ['check', 'save'], shown: ['second', 'second'] },
      { action: 'save', order: ['save', 'check'], shown: ['first', 'second'] },
    ] as const)(
      '[IMP-03] drops the answer of the $action after which a check was sent, when they answer in the order $order',
      async ({ action, order, shown }) => {
        const { check, update, save, flow, screen } = await openWith(FIRST);
        const answers = {
          check: async () => check.answer({ kind: 'shown', shown: SECOND }, 1),
          update: async () => update.answer({ kind: 'shown', shown: THIRD }),
          save: async () => save.answer({ kind: 'out_of_date', shown: THIRD }),
        };
        const seen: unknown[] = [];
        void flow()[action](decisions());
        void flow().check(pasteForm(CHANGED));

        for (const answering of order) {
          await answers[answering]();
          seen.push(screen());
        }

        expect(seen).toStrictEqual(shown.map((name) => showing(name)));
        // Dropped or not, the answer of a save says that nothing was saved.
        expect(savedResult(SUMMARY)).toBeNull();
      },
    );

    it.each(['update', 'save'] as const)(
      '[IMP-03] drops the answer of the %s whose preview an earlier check replaced meanwhile',
      async (action) => {
        const opened = await openWith(FIRST);
        const { check, flow, screen } = opened;
        void flow().check(pasteForm(CHANGED));
        void flow()[action](decisions());

        await check.answer({ kind: 'shown', shown: SECOND }, 1);
        await opened[action].answer(REFUSED);

        expect(screen()).toStrictEqual(showing('second'));
        expect(savedResult(SUMMARY)).toBeNull();
      },
    );

    it('[IMP-03] never drops a check for an update sent while it runs', async () => {
      const { check, update, flow, screen } = await openWith(FIRST);
      void flow().check(pasteForm(CHANGED));
      void flow().update(decisions());

      await update.answer({ kind: 'shown', shown: THIRD });
      expect(screen()).toStrictEqual(showing('third'));
      await check.answer({ kind: 'shown', shown: SECOND }, 1);

      expect(screen()).toStrictEqual(showing('second'));
    });
  });

  describe('the memory of the tab', () => {
    it('[CL-IMP-04] [IMP-37] holds the two values of the shown preview when the save is sent, for its request', async () => {
      const { actions, save, flow } = await openWith(FIRST);
      const heldAtTheCall: unknown[] = [];
      actions.save.mockImplementationOnce(async () => {
        heldAtTheCall.push(savedResult(SUMMARY));
        return save.hold();
      });
      expect(savedResult(SUMMARY)).toBeNull();

      void flow().save(decisions());
      await save.answer(REFUSED);

      expect(heldAtTheCall).toStrictEqual([
        { correctionText: 'Correct events 2 and 6.', notRecordedCount: 3 },
      ]);
    });

    it.each([
      { title: 'a refusal', answer: REFUSED },
      { title: 'an answer out of date', answer: { kind: 'out_of_date', shown: SECOND } },
    ] as const)('[CL-IMP-04] [IMP-37] is empty after $title', async ({ answer }) => {
      const { save, flow } = await openWith(FIRST);

      void flow().save(decisions());
      await save.answer(answer);

      expect(savedResult(SUMMARY)).toBeNull();
    });

    it('[CL-IMP-04] [IMP-37] is empty after an ordinary error of the save, which goes on', async () => {
      const { save, flow, screen } = await openWith(FIRST);

      const raised = errorOf(flow().save(decisions()));
      await save.fail(OFFLINE);

      expect(await raised).toBe(OFFLINE);
      expect(savedResult(SUMMARY)).toBeNull();
      expect(screen()).toStrictEqual(showing('first'));
    });

    it('[CL-IMP-04] [IMP-37] is kept after the redirect of the save, which goes on, and nowhere else in the browser', async () => {
      localStorage.setItem('other', 'local');
      sessionStorage.setItem('other', 'session');
      const { save, flow } = await openWith(FIRST);
      const error = redirectError();

      const raised = errorOf(flow().save(decisions()));
      await save.fail(error);

      expect(await raised).toBe(error);
      // Written out, and not read before the save: an earlier test may have left the same values.
      expect(browserState()).toStrictEqual({
        local: [['other', 'local']],
        session: [['other', 'session']],
        cookie: '',
        address: '/backtests/7/import',
        historyState: null,
      });
      expect(savedResult(SUMMARY)).toStrictEqual({
        correctionText: 'Correct events 2 and 6.',
        notRecordedCount: 3,
      });
    });
  });
});
