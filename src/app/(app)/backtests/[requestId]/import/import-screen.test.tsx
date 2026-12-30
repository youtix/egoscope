import { act, render, screen, waitFor, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import axe from 'axe-core';
import { IDBFactory } from 'fake-indexeddb';
import { redirect } from 'next/navigation';
import { Activity, Component } from 'react';
import { beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';

import { draftKey } from '@/lib/device-drafts';
import { ok } from '@/lib/result';
import { fixedClock, installFakeClock, toEpochMs } from '@/lib/time';
import { Button, Form, FormField, TextInput } from '@/lib/ui';

import { ImportScreen } from './import-screen';
import { forgetSave, rememberSave, savedResult } from './saved-result';

import type { ImportScreenProps } from './import-screen';
import type { FlowPreview, ImportActions, Refused } from './use-import-flow';
import type { DraftServer, DraftUpload } from '@/lib/device-drafts';
import type { Preview } from '@/lib/imports';
import type { ReactNode } from 'react';

// The WCAG 2.2 A and AA rules, as the end-to-end watch runs them (CL-IHM-08).
const WCAG_22_AA = { runOnly: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'] };
const REQUEST_ID = 7;
const SAVED_AT = toEpochMs(Date.UTC(2026, 10, 18, 1, 30));
// Several lines and spaces at both ends, which must all reach the server.
const PASTED = '  {"events": [\n  {"position": 1}\n]}  ';
const CHANGED = '{"events": ["corrected"]}';
const FAILED = 'The app could not do this now. Try again, and if it fails again, try later.';
const NOT_CHECKED = 'The text could not be checked';
const TARGET = { requestId: REQUEST_ID, text: PASTED };
const SAVED_VALUES = { correctionText: 'Correct event 2.', notRecordedCount: 3 };
const OFFLINE = new TypeError('Failed to fetch');
const REFUSED: Refused = { kind: 'refused', message: 'Answer the question.' };

type ScreenPreview = FlowPreview & Readonly<{ name: string }>;
type Actions = ImportActions<ScreenPreview>;
type ActionName = keyof Actions;

/** The preview called `name`, two of its events refused, one flagged and three not recorded. */
function previewCalled(name: string): ScreenPreview {
  const preview: Preview = {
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
    spotCheck: { sample: [], verdicts: [], inconsistentPositions: [], recommendsCorrection: false },
    leadsAndLimitations: { leadCounts: {}, limitations: [], warnings: [] },
    recovery: undefined,
    confirmations: [],
    textDigest: `text of ${name}`,
    digest: `digest of ${name}`,
  };
  return { name, checked: ok(preview), correctionText: SAVED_VALUES.correctionText };
}

const FIRST = previewCalled('first');
const SECOND = previewCalled('second');

// The IndexedDB connections open. The fake server answers in the same turn of the event loop,
// so everything that a test started waits for one of these connections.
const underWay = { count: 0 };

/** A new IndexedDB for one test, which counts each connection from its opening to its closing. */
function countedIndexedDb(): IDBFactory {
  const factory = new IDBFactory();
  const openDatabase = factory.open.bind(factory);
  factory.open = (name, version) => {
    underWay.count += 1;
    const request = openDatabase(name, version);
    request.addEventListener('success', () => {
      const database = request.result;
      const closeDatabase = database.close.bind(database);
      database.close = () => {
        underWay.count -= 1;
        closeDatabase();
      };
    });
    return request;
  };
  return factory;
}

/** Waits until every save, restore, contact and action that the test started has ended, and is shown. */
async function workEnded(): Promise<void> {
  do {
    await act(async () => {
      await new Promise((resolve) => {
        setTimeout(resolve, 0);
      });
    });
  } while (underWay.count > 0);
}

/** The answer of the server comes in the same turn of the event loop. */
async function answered(): Promise<void> {
  await Promise.resolve();
}

/** The draft actions over a map; what the server refuses, and whether the request is imported, are for the test to set. */
function fakeServer() {
  const held = new Map<string, DraftUpload>();
  const state = { withdrawnEventCount: 0, requestImported: false };
  const server = {
    check: vi.fn<DraftServer['check']>(async (sent) => {
      await answered();
      return {
        withdrawnEventCount: state.withdrawnEventCount,
        retentionDays: 7,
        copies: sent.map((target) => ({
          target,
          updatedAt: held.get(draftKey(target))?.updatedAt ?? null,
          requestImported: state.requestImported,
        })),
      };
    }),
    load: vi.fn<DraftServer['load']>(async (target) => {
      await answered();
      const copy = held.get(draftKey(target));
      return copy === undefined ? null : { ...copy, originDevice: 'Phone' };
    }),
    save: vi.fn<DraftServer['save']>(async (upload) => {
      await answered();
      held.set(draftKey(upload.target), upload);
      const { withdrawnEventCount } = state;
      const { updatedAt } = upload;
      return ok({ withdrawnEventCount, wasWritten: true, updatedAt });
    }),
    discard: vi.fn<DraftServer['discard']>().mockResolvedValue(undefined),
  } satisfies DraftServer;
  /** What the save of an import does on the server: the request is imported, and its draft goes. */
  const saveImport = () => {
    state.requestImported = true;
    held.clear();
  };
  return { server, state, saveImport };
}

/** Stands for the form of the preview: what it is given, a choice, and a form for each action. */
const renderPreview: ImportScreenProps<ScreenPreview>['renderPreview'] = (shown, flow) => {
  const refusalOf = (action: ActionName) => (flow.refusal?.action === action ? flow.refusal : {});
  return (
    <>
      <p>{`Preview: ${shown.name}${flow.isOutOfDate ? ', changed elsewhere' : ''}`}</p>
      <Form {...refusalOf('update')} action={flow.updateAction} errorSummaryTitle="Not updated">
        <FormField name="choice" label="Choice">
          <TextInput />
        </FormField>
        <Button type="submit" label="Update" />
      </Form>
      <Form {...refusalOf('save')} action={flow.saveAction} errorSummaryTitle="Not saved">
        <Button type="submit" label="Save" />
      </Form>
    </>
  );
};

/** Stands for the router: after a redirect of the screen, it shows what the new address holds. */
class RedirectBoundary extends Component<Readonly<{ children: ReactNode; target: ReactNode }>> {
  static getDerivedStateFromError() {
    return { hasRedirected: true };
  }

  override state = { hasRedirected: false };

  override render(): ReactNode {
    return this.state.hasRedirected ? this.props.target : this.props.children;
  }
}

// The memory of the tab outlives a test, so each saved import has a number of its own.
const savedImports = { lastId: 40 };
function newImportId(): number {
  savedImports.lastId += 1;
  return savedImports.lastId;
}

function newSetup() {
  const actions = {
    check: vi.fn<Actions['check']>().mockResolvedValue({ kind: 'shown', shown: FIRST }),
    update: vi.fn<Actions['update']>().mockResolvedValue({ kind: 'shown', shown: SECOND }),
    save: vi.fn<Actions['save']>(async () => {
      await answered();
      redirect('/backtests/7/import?import=41');
    }),
  };
  const drafts = fakeServer();
  /** The screen at the address of a saved import, or without one. */
  const at = (savedImportId: number | null) => (
    <ImportScreen
      requestId={REQUEST_ID}
      maxMegabytes={2}
      timeZone="UTC"
      draftServer={drafts.server}
      actions={actions}
      savedImportId={savedImportId}
      summary={savedImportId === null ? null : <h2>{`Summary of ${String(savedImportId)}`}</h2>}
      renderPreview={renderPreview}
    />
  );
  return { ...drafts, actions, at, user: userEvent.setup() };
}
type Setup = ReturnType<typeof newSetup>;

const BUTTONS = { check: 'Check', update: 'Update', save: 'Save' } as const;
const SUMMARIES = { check: NOT_CHECKED, update: 'Not updated', save: 'Not saved' } as const;
const ACTIONS: readonly ActionName[] = ['check', 'update', 'save'];

const field = () => screen.getByRole('textbox', { name: 'Pasted text' });
const refusedForms = () =>
  Object.values(SUMMARIES).filter((name) => screen.queryByRole('alert', { name }) !== null);
const previewPart = () => screen.queryByRole('region', { name: 'Result of the check' });

async function show(node: ReactNode) {
  // An error that reaches a boundary is what the test looks for, not a line of the console.
  const view = render(node, { onCaughtError: () => undefined });
  await workEnded();
  return view;
}

async function paste(user: Setup['user'], text: string): Promise<void> {
  await user.clear(field());
  await user.click(field());
  await user.paste(text);
  await workEnded();
}

async function press(user: Setup['user'], action: ActionName): Promise<void> {
  await user.click(screen.getByRole('button', { name: BUTTONS[action] }));
  await workEnded();
}

/** Pastes `text`, checks it, and shows its preview. */
async function checkText(user: Setup['user'], text = PASTED): Promise<void> {
  await paste(user, text);
  await press(user, 'check');
  expect(previewPart()).toHaveTextContent('Preview: first');
}

/** Saves an import from the screen, to its summary, as a redirect of the save does. */
async function saveFromScreen({ at, user, saveImport }: Setup, importId: number) {
  const view = await show(<RedirectBoundary target={at(importId)}>{at(null)}</RedirectBoundary>);
  await checkText(user);
  saveImport();
  await press(user, 'save');
  expect(screen.getByText(`Summary of ${String(importId)}`)).toBeVisible();
  return view;
}

/** Checks that the first preview and the pasted text are still there. */
function expectKept(): void {
  expect(screen.getByText('Preview: first')).toBeVisible();
  expect(field()).toHaveValue(PASTED);
}

async function expectAccessible(): Promise<void> {
  await expect(axe.run(document.body, WCAG_22_AA)).resolves.toHaveProperty('violations', []);
}

describe('the import screen', () => {
  let setup: Setup;

  beforeEach(() => {
    underWay.count = 0;
    vi.stubGlobal('indexedDB', countedIndexedDb());
    onTestFinished(installFakeClock(fixedClock(SAVED_AT)));
    forgetSave();
    setup = newSetup();
    // The screen is gone by now (vitest.dom-setup.ts): its work ends in this test's database.
    return async () => {
      await workEnded();
      vi.unstubAllGlobals();
      vi.restoreAllMocks();
    };
  });

  describe('the actions of the import screen', () => {
    it('[IMP-03] checks the pasted text exactly as it is, and shows its preview under the paste area', async () => {
      const { actions, at, user } = setup;
      await show(at(null));
      expect(previewPart()).not.toBeInTheDocument();

      await checkText(user);

      expect(actions.check.mock.calls).toStrictEqual([[TARGET]]);
      expect(field()).toHaveValue(PASTED);
      expect(field().compareDocumentPosition(screen.getByText('Preview: first'))).toBe(
        Node.DOCUMENT_POSITION_FOLLOWING,
      );
    });

    it.each(['update', 'save'] as const)(
      '[IMP-03] sends the %s with the text of the shown preview, whatever the paste area holds since',
      async (action) => {
        const { actions, at, user } = setup;
        actions[action].mockResolvedValue(REFUSED);
        await show(at(null));
        await checkText(user);
        await paste(user, CHANGED);

        await press(user, action);

        expect(actions[action].mock.calls[0]?.[0]).toMatchObject(TARGET);
        expect(field()).toHaveValue(CHANGED);
      },
    );

    it.each(ACTIONS)(
      '[IMP-03] [CL-IHM-18] shows the refusal of the %s in its own form alone, and keeps the preview and the text',
      async (action) => {
        const { actions, at, user } = setup;
        await show(at(null));
        await checkText(user);
        const errors = { [action === 'check' ? 'text' : 'choice']: 'Correct this field.' };
        actions[action].mockResolvedValueOnce({ ...REFUSED, errors });

        await press(user, action);

        const alert = screen.getByRole('alert', { name: SUMMARIES[action] });
        expect(alert).toHaveTextContent('Answer the question.');
        expect(within(alert).getByRole('link', { name: 'Correct this field.' })).toBeVisible();
        expect(refusedForms()).toStrictEqual([SUMMARIES[action]]);
        expectKept();
      },
    );

    it('[CL-IHM-18] shows the new preview of a save out of date, and says that it is one', async () => {
      const { actions, at, user } = setup;
      actions.save.mockResolvedValueOnce({ kind: 'out_of_date', shown: SECOND });
      await show(at(null));
      await checkText(user);

      await press(user, 'save');

      expect(screen.getByText('Preview: second, changed elsewhere')).toBeVisible();
    });

    it.each(ACTIONS)(
      '[IMP-03] says in its place that the %s failed, loses nothing, and says so until the next answer',
      async (action) => {
        const { actions, at, user } = setup;
        await show(at(null));
        await checkText(user);
        await user.type(screen.getByRole('textbox', { name: 'Choice' }), 'Kept');
        actions[action].mockRejectedValueOnce(OFFLINE);

        await press(user, action);

        expect(screen.getByRole('alert', { name: SUMMARIES[action] })).toHaveTextContent(FAILED);
        expect(refusedForms()).toStrictEqual([SUMMARIES[action]]);
        expectKept();
        expect(screen.getByRole('textbox', { name: 'Choice' })).toHaveValue('Kept');

        // The next answer takes the message away, whatever the action that failed.
        await press(user, 'update');
        expect(screen.queryByText(FAILED)).not.toBeInTheDocument();
      },
    );

    it('keeps saying that a check failed when an update sent before it answers too late', async () => {
      const { actions, at, user } = setup;
      const updated = Promise.withResolvers<Awaited<ReturnType<Actions['update']>>>();
      actions.update.mockReturnValueOnce(updated.promise);
      await show(at(null));
      await checkText(user);
      actions.check.mockRejectedValueOnce(OFFLINE);
      await press(user, 'update');
      await press(user, 'check');

      updated.resolve({ kind: 'shown', shown: SECOND });
      await workEnded();

      expect(screen.getByText('Preview: first')).toBeVisible();
      expect(screen.getByRole('alert', { name: NOT_CHECKED })).toHaveTextContent(FAILED);
    });

    it.each(ACTIONS)('lets a redirect of the %s go on to the router', async (action) => {
      const { actions, at, user } = setup;
      await show(<RedirectBoundary target={<p>Log in</p>}>{at(null)}</RedirectBoundary>);
      await checkText(user);
      actions[action].mockImplementationOnce(async () => {
        await answered();
        redirect('/backtests/7/import?import=41');
      });

      await press(user, action);

      expect(screen.getByText('Log in')).toBeVisible();
    });
  });

  describe('the parts of the import screen', () => {
    it('[IHM-28] [IHM-29] shows the summary above the empty paste area, until a new preview shows', async () => {
      const { at, user } = setup;
      await show(at(newImportId()));
      const summary = screen.getByRole('heading', { name: /^Summary of/u });
      expect(field()).toHaveValue('');
      expect(summary.compareDocumentPosition(field())).toBe(Node.DOCUMENT_POSITION_FOLLOWING);

      await checkText(user);

      expect(summary).not.toBeInTheDocument();
      expect(field()).toBeVisible();
    });

    it('shows the new summary and no old preview when the address names another import', async () => {
      const { at, user } = setup;
      const importId = newImportId();
      const { rerender } = await show(at(null));
      await checkText(user);

      rerender(at(importId));
      await workEnded();

      expect(previewPart()).not.toBeInTheDocument();
      expect(screen.getByText(`Summary of ${String(importId)}`)).toBeVisible();
    });

    it('moves the focus to each new preview, and to none when an action is refused', async () => {
      const { actions, at, user } = setup;
      await show(at(null));
      await checkText(user);
      await waitFor(() => {
        expect(previewPart()).toHaveFocus();
      });

      await press(user, 'update');
      expect(screen.getByText('Preview: second')).toBeVisible();
      await waitFor(() => {
        expect(previewPart()).toHaveFocus();
      });

      actions.update.mockResolvedValueOnce(REFUSED);
      await press(user, 'update');
      await waitFor(() => {
        expect(screen.getByRole('alert', { name: 'Not updated' })).toHaveFocus();
      });
    });

    it('leaves the focus where it is when the screen returns with the same preview', async () => {
      const { at, user } = setup;
      const screenIn = (mode: 'visible' | 'hidden') => <Activity mode={mode}>{at(null)}</Activity>;
      const { rerender } = await show(screenIn('visible'));
      await checkText(user);
      act(() => {
        field().focus();
      });

      rerender(screenIn('hidden'));
      rerender(screenIn('visible'));
      await workEnded();

      expect(screen.getByText('Preview: first')).toBeVisible();
      expect(previewPart()).not.toHaveFocus();
    });

    it('[IHM-28] [IHM-29] is accessible in each of its states', async () => {
      const { actions, at, user } = setup;
      await show(at(newImportId()));
      await expectAccessible();
      actions.check.mockResolvedValueOnce(REFUSED);
      await paste(user, PASTED);
      await press(user, 'check');
      expect(screen.getByRole('alert', { name: NOT_CHECKED })).toBeVisible();
      await expectAccessible();
      await checkText(user);
      await expectAccessible();
      actions.update.mockRejectedValueOnce(OFFLINE);
      await press(user, 'update');
      expect(screen.getByRole('alert', { name: 'Not updated' })).toBeVisible();
      await expectAccessible();
      actions.save.mockResolvedValueOnce({ kind: 'out_of_date', shown: SECOND });
      await press(user, 'save');
      expect(screen.getByText('Preview: second, changed elsewhere')).toBeVisible();
      await expectAccessible();
    });
  });

  describe('what the tab remembers of a save', () => {
    it('[IHM-42] forgets the copy of the device after the save of this tab', async () => {
      const { at } = setup;
      const { unmount } = await saveFromScreen(setup, newImportId());
      expect(field()).toHaveValue('');

      unmount();
      await show(at(null));
      expect(field()).toHaveValue('');
    });

    it('[IHM-42] keeps the copy of the device for a summary that is merely opened', async () => {
      const { at, user, saveImport } = setup;
      const { unmount } = await show(at(null));
      await paste(user, PASTED);
      unmount();
      saveImport();

      await show(at(newImportId()));

      expect(field()).toHaveValue(PASTED);
    });

    it('[IHM-42] keeps a text pasted after the save when the screen shows the same import again', async () => {
      const { at, user } = setup;
      const importId = newImportId();
      const { unmount } = await saveFromScreen(setup, importId);
      await paste(user, CHANGED);
      unmount();

      await show(at(importId));

      expect(savedResult({ requestId: REQUEST_ID, importId })).toStrictEqual(SAVED_VALUES);
      expect(field()).toHaveValue(CHANGED);
    });

    it('[CL-IMP-04] leaves the values of a second save on its way to the import of that save', async () => {
      const { actions, at, user } = setup;
      const first = newImportId();
      rememberSave(REQUEST_ID, SAVED_VALUES);
      const { rerender, unmount } = await show(at(first));
      await checkText(user, CHANGED);
      actions.save.mockReturnValueOnce(Promise.withResolvers<never>().promise);
      await press(user, 'save');

      rerender(at(first));
      unmount();
      await show(at(first));

      const second = { requestId: REQUEST_ID, importId: newImportId() };
      expect(savedResult(second)).toStrictEqual(SAVED_VALUES);
    });

    it('[CL-IMP-04] empties the memory of the tab when it opens without a saved import, and not with one', async () => {
      const { at } = setup;
      const importId = newImportId();
      rememberSave(REQUEST_ID, SAVED_VALUES);
      const { unmount } = await show(at(importId));
      expect(savedResult({ requestId: REQUEST_ID, importId })).toStrictEqual(SAVED_VALUES);
      unmount();

      await show(at(null));

      expect(savedResult({ requestId: REQUEST_ID, importId })).toBeNull();
    });
  });

  describe('what the paste area of the screen says of its draft', () => {
    it('[CL-IMP-27] shows the refusal of a text that the server finds too large', async () => {
      const { at, server, user } = setup;
      const message = 'The pasted text is 1.5 MB, over the 1 MB limit.';
      server.save.mockResolvedValue({ ok: false, error: { kind: 'text_too_large', message } });
      await show(at(null));

      await paste(user, PASTED);

      expect(screen.getByText(message)).toBeVisible();
      expect(field()).toHaveValue(PASTED);
    });

    it('[CL-DSN-22] says that a draft typed offline was discarded when events were withdrawn meanwhile', async () => {
      const { at, state, user } = setup;
      await show(at(null));
      const isOnline = vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
      await paste(user, PASTED);
      state.withdrawnEventCount = 1;
      isOnline.mockReturnValue(true);

      globalThis.dispatchEvent(new Event('online'));
      await workEnded();

      expect(
        screen.getByText(
          'Drafts typed offline were discarded because events were withdrawn or declined for sensitivity meanwhile.',
        ),
      ).toBeVisible();
      expect(field()).toHaveValue('');
    });
  });
});
