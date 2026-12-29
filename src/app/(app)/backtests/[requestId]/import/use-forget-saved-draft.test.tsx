import { act, render, renderHook, screen } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import axe from 'axe-core';
import { IDBFactory } from 'fake-indexeddb';
import { Activity } from 'react';
import { beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';

import { draftKey } from '@/lib/device-drafts';
import { fixedClock, installFakeClock, toEpochMs } from '@/lib/time';

import { ResearchResultPasteArea } from './paste-area';
import { useForgetSavedDraft } from './use-forget-saved-draft';

import type { ResearchResultPasteAreaProps } from './paste-area';
import type { DraftServer, DraftUpload, PasteDraft } from '@/lib/device-drafts';
import type { ReactNode } from 'react';

// The WCAG 2.2 A and AA rules, as the end-to-end watch runs them (CL-IHM-08).
const WCAG_22_AA = { runOnly: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'] };
const SAVED_AT = toEpochMs(Date.UTC(2026, 10, 18, 1, 30));
const RESULT = '{"events": []}';
const CORRECTED = '{"events": ["corrected"]}';

// The IndexedDB connections open. The calls of the fake server answer in the same turn of the
// event loop, so everything that a test started waits for one of these connections.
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

async function nextTurn(): Promise<void> {
  await new Promise((resolve) => {
    setTimeout(resolve, 0);
  });
}

/**
 * Waits until every save, restore and contact that the test started has ended, and is shown.
 * React runs the effects of a turn as its `act` ends, and the work that they start counts too.
 */
async function workEnded(): Promise<void> {
  do {
    await act(nextTurn);
  } while (underWay.count > 0);
}

/** The answer of the server comes in the same turn of the event loop. */
async function answered(): Promise<void> {
  await Promise.resolve();
}

/** The draft actions over a map, on a server where the import of the request can be saved. */
function fakeServer() {
  const held = new Map<string, DraftUpload>();
  let isImported = false;
  const server: DraftServer = {
    check: async (sent) => {
      await answered();
      return {
        withdrawnEventCount: 0,
        retentionDays: 7,
        copies: sent.map((target) => ({
          target,
          updatedAt: held.get(draftKey(target))?.updatedAt ?? null,
          requestImported: isImported,
        })),
      };
    },
    load: async (target) => {
      await answered();
      const copy = held.get(draftKey(target));
      return copy === undefined ? null : { ...copy, originDevice: 'Phone' };
    },
    save: async (upload) => {
      await answered();
      held.set(draftKey(upload.target), upload);
      return {
        ok: true,
        value: { withdrawnEventCount: 0, wasWritten: true, updatedAt: upload.updatedAt },
      };
    },
    discard: async (target) => {
      await answered();
      held.delete(draftKey(target));
    },
  };
  /** What the save of the import does: the request is imported, and the server copy goes. */
  const saveImport = () => {
    isImported = true;
    held.clear();
  };
  return { held, server, saveImport };
}

type Saved = Pick<ResearchResultPasteAreaProps, 'isJustSaved'>;

/** The paste area with a new `server` object, as each render of the screen gives one. */
function area(server: DraftServer, saved: Saved): ReactNode {
  return (
    <ResearchResultPasteArea
      requestId={7}
      server={{ ...server }}
      maxMegabytes={2}
      timeZone="UTC"
      checkAction={() => undefined}
      {...saved}
    />
  );
}

function field(): HTMLElement {
  return screen.getByRole('textbox', { name: 'Pasted text' });
}

async function paste(text: string): Promise<void> {
  const user = userEvent.setup();
  await user.click(field());
  await user.paste(text);
  await workEnded();
}

/** Opens the screen on a device whose sent copy the server no longer holds, its import saved. */
async function openAfterSave(saved: Saved) {
  const { held, server, saveImport } = fakeServer();
  const { unmount } = render(area(server, {}));
  await workEnded();
  await paste(RESULT);
  expect(held.size).toBe(1);
  unmount();
  saveImport();
  const view = render(area(server, saved));
  await workEnded();
  return { ...view, server };
}

describe('the paste area once its import is saved', () => {
  beforeEach(() => {
    underWay.count = 0;
    vi.stubGlobal('indexedDB', countedIndexedDb());
    onTestFinished(installFakeClock(fixedClock(SAVED_AT)));
    // The paste area is gone by now (vitest.dom-setup.ts): its work ends in this test's database.
    return async () => {
      await workEnded();
      vi.unstubAllGlobals();
      vi.restoreAllMocks();
    };
  });

  it('[IHM-42] [DSN-32] forgets the copy of the device in the tab that saved, for good', async () => {
    const { unmount, server } = await openAfterSave({ isJustSaved: true });

    expect(field()).toHaveValue('');
    await expect(axe.run(document.body, WCAG_22_AA)).resolves.toHaveProperty('violations', []);
    unmount();
    render(area(server, {}));
    await workEnded();
    expect(field()).toHaveValue('');
  });

  it.each([{}, { isJustSaved: false }])(
    '[IHM-42] [CL-DSN-22] keeps the text of a device that did not save, marked as already imported: %o',
    async (saved) => {
      await openAfterSave(saved);

      expect(field()).toHaveValue(RESULT);
      expect(screen.getByText('Request already imported')).toBeVisible();
    },
  );

  it('[IHM-42] keeps a text pasted afterwards through a new render and the return of the network', async () => {
    const { rerender, server } = await openAfterSave({ isJustSaved: true });
    await paste(CORRECTED);

    rerender(area(server, { isJustSaved: true }));
    await workEnded();
    expect(field()).toHaveValue(CORRECTED);
    globalThis.dispatchEvent(new Event('online'));
    await workEnded();

    expect(field()).toHaveValue(CORRECTED);
  });

  it('[IHM-42] keeps a text pasted offline afterwards when Next.js hides the screen and shows it again', async () => {
    const { server } = fakeServer();
    const screenIn = (mode: 'visible' | 'hidden') => (
      <Activity mode={mode}>{area(server, { isJustSaved: true })}</Activity>
    );
    const { rerender } = render(screenIn('visible'));
    await workEnded();
    // Offline, the device holds the only copy: no contact can bring a forgotten one back.
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
    await paste(CORRECTED);

    rerender(screenIn('hidden'));
    rerender(screenIn('visible'));
    await workEnded();

    expect(field()).toHaveValue(CORRECTED);
  });
});

describe('useForgetSavedDraft', () => {
  it('[IHM-42] waits until the draft is ready, forgets it once, and again only after another save', () => {
    const saved = vi.fn<PasteDraft['saved']>().mockResolvedValue(undefined);
    const draft = (isReady: boolean): PasteDraft => ({
      ready: isReady,
      text: RESULT,
      updatedAt: SAVED_AT,
      status: 'kept',
      sent: true,
      unsentDiscarded: false,
      refusal: null,
      change: vi.fn<PasteDraft['change']>(),
      discard: vi.fn<PasteDraft['discard']>(),
      saved,
    });
    const { rerender } = renderHook(
      ({ isReady, isJustSaved }) => {
        useForgetSavedDraft(draft(isReady), isJustSaved);
      },
      { initialProps: { isReady: false, isJustSaved: true } },
    );
    expect(saved).not.toHaveBeenCalled();

    rerender({ isReady: true, isJustSaved: true });
    rerender({ isReady: true, isJustSaved: true });
    expect(saved).toHaveBeenCalledOnce();

    rerender({ isReady: true, isJustSaved: false });
    expect(saved).toHaveBeenCalledOnce();
    rerender({ isReady: true, isJustSaved: true });
    expect(saved).toHaveBeenCalledTimes(2);
  });
});
