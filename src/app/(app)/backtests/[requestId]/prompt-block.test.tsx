import { render, screen } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import axe from 'axe-core';
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';

import { createTestDatabase, parameterOverrides } from '@/lib/db';
import {
  DATABASE_TEST_TIMEOUT_MS,
  insertEventType,
  insertPlayer,
  insertRequest,
} from '@/lib/testing';
import { fixedClock, installFakeClock, toEpochMs } from '@/lib/time';

import { PromptBlock } from './prompt-block';
import { recordPromptCopiedAction } from './prompt-block-actions';

import type { Database, DatabaseResult, getDb } from '@/lib/db';
import type { ActionState } from '@/lib/result';

// The database that `getDb()` gives the block: each test serves one of its own.
const harness = vi.hoisted(() => ({ getDb: vi.fn<typeof getDb>() }));

vi.mock(import('@/lib/db'), async (importOriginal) => ({
  ...(await importOriginal()),
  getDb: harness.getDb,
}));
vi.mock(import('./prompt-block-actions'), () => ({ recordPromptCopiedAction: vi.fn() }));

// The WCAG 2.2 A and AA rules, as the end-to-end watch runs them (CL-IHM-08).
const WCAG_22_AA = { runOnly: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'] };
const NOT_FOUND = 'NEXT_HTTP_ERROR_FALLBACK;404';
// 10:00 Paris time on Friday 20 November 2026.
const AT = toEpochMs(Date.UTC(2026, 10, 20, 9));
// A prompt over several lines, with accents and quotes, which a copy keeps byte for byte.
const PROMPT = [
  'DEEP RESEARCH — EVENT HISTORY OF AN NBA PLAYER',
  '',
  'Player: Ansel Varga — « événements publics », “quoted”, "straight", \'single\'.',
  'Period to cover: from his first NBA game to 2026-11-08 inclusive.',
].join('\n');
const RESEARCH_TOOL = 'https://research.example/new';
const SUCCEEDED: ActionState = { status: 'succeeded', message: 'Prompt copied' };

/** A database of the test's own, with a request to do for an invented player, which `getDb()` gives the block. */
async function servedRequest(overrides: Parameters<typeof insertRequest>[1]['overrides'] = {}) {
  onTestFinished(installFakeClock(fixedClock(AT)));
  const database = await createTestDatabase();
  onTestFinished(database.close);
  harness.getDb.mockResolvedValue({ ok: true, db: database.db });
  const player = await insertPlayer(database.db);
  await insertEventType(database.db);
  const request = await insertRequest(database.db, {
    playerId: player.id,
    overrides: { promptText: PROMPT, ...overrides },
  });
  return { db: database.db, request };
}

/** Sets the address of the research tool, as the display settings do. */
async function setResearchTool(db: Database): Promise<void> {
  await db
    .insert(parameterOverrides)
    .values({ parameterKey: 'display.researchToolUrl', value: RESEARCH_TOOL });
}

/** The block of the request `requestId`, rendered. */
async function shown(requestId: number) {
  return render(await PromptBlock({ requestId }));
}

/** Gives the page the phone's share sheet, which `share` stands for. */
function installShareSheet(share: (data: ShareData) => Promise<void>): void {
  Object.defineProperty(navigator, 'share', { value: share, configurable: true });
}

/** A share sheet that reports the text shared. */
async function sheetReportsShared(): Promise<void> {
  await Promise.resolve();
}

/** A share sheet that the owner closes: it rejects as the browser's does. */
async function sheetIsClosed(): Promise<void> {
  await Promise.resolve();
  throw new DOMException('Closed', 'AbortError');
}

/** The page keeps the phone as it is: no share sheet. */
function doNothing(): void {
  // Nothing to install.
}

/** A share sheet that fails as a browser's does when it cannot open: it is not a close. */
async function sheetFails(): Promise<void> {
  await Promise.resolve();
  throw new DOMException('Not allowed', 'NotAllowedError');
}

describe('PromptBlock', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  beforeEach(() => {
    vi.mocked(recordPromptCopiedAction).mockResolvedValue(SUCCEEDED);
  });

  afterEach(() => {
    Reflect.deleteProperty(navigator, 'share');
  });

  it('[IHM-27] shows the prompt whole in its own text, folded behind "Show all", under a heading that opens the definition of the prompt', async () => {
    const user = userEvent.setup();
    const { request } = await servedRequest();

    await shown(request.id);

    expect(screen.getByRole('region', { name: 'Prompt' })).toHaveTextContent(PROMPT, {
      normalizeWhitespace: false,
    });
    expect(screen.getByRole('button', { name: 'Show all' })).toBeVisible();
    await user.click(screen.getByRole('button', { name: 'Show all' }));
    expect(screen.getByRole('button', { name: 'Show less' })).toBeVisible();
    expect(screen.queryByRole('button', { name: 'Show all' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Prompt' })).toHaveAttribute(
      'popovertarget',
      screen.getByText('The text the app writes for you to paste into a deep-research AI.', {
        exact: true,
      }).id,
    );
  });

  it('[IHM-39] [BKT-20] puts the whole prompt on the clipboard in one tap, confirms it and records the copy', async () => {
    const user = userEvent.setup();
    const { request } = await servedRequest();
    await shown(request.id);

    await user.click(screen.getByRole('button', { name: 'Copy prompt' }));

    expect(await navigator.clipboard.readText()).toBe(PROMPT);
    expect(await screen.findByText('Prompt copied')).toBeVisible();
    expect(recordPromptCopiedAction).toHaveBeenCalledExactlyOnceWith(request.id, 'copied');
  });

  it('[IHM-39] shows no copy before the first one, and shows none for a mere "Show all"', async () => {
    const user = userEvent.setup();
    const { request } = await servedRequest();
    await shown(request.id);

    await user.click(screen.getByRole('button', { name: 'Show all' }));

    expect(screen.queryByText(/prompt copied on/u)).not.toBeInTheDocument();
    expect(recordPromptCopiedAction).not.toHaveBeenCalled();
  });

  it('[BKT-20] [CL-BKT-12] records a completed share as a share, and the share sheet receives the whole prompt', async () => {
    const user = userEvent.setup();
    // The sheet reports the text shared.
    const share = vi.fn<(data: ShareData) => Promise<void>>(sheetReportsShared);
    installShareSheet(share);
    const { request } = await servedRequest();
    await shown(request.id);

    await user.click(screen.getByRole('button', { name: 'Share' }));

    expect(share).toHaveBeenCalledExactlyOnceWith({ text: PROMPT });
    expect(recordPromptCopiedAction).toHaveBeenCalledExactlyOnceWith(request.id, 'shared');
  });

  it('[BKT-20] [CL-BKT-12] records nothing when the owner closes the share sheet', async () => {
    const user = userEvent.setup();
    const share = vi.fn<(data: ShareData) => Promise<void>>(sheetIsClosed);
    installShareSheet(share);
    const { request } = await servedRequest();
    await shown(request.id);

    await user.click(screen.getByRole('button', { name: 'Share' }));

    expect(share).toHaveBeenCalledOnce();
    expect(recordPromptCopiedAction).not.toHaveBeenCalled();
  });

  it('[BKT-20] [CL-BKT-12] records a share as a copy where the phone has no share sheet, since the button copied the prompt', async () => {
    const user = userEvent.setup();
    const { request } = await servedRequest();
    await shown(request.id);

    await user.click(screen.getByRole('button', { name: 'Share' }));

    expect(await navigator.clipboard.readText()).toBe(PROMPT);
    expect(await screen.findByText('Prompt copied')).toBeVisible();
    expect(recordPromptCopiedAction).toHaveBeenCalledExactlyOnceWith(request.id, 'copied');
  });

  it('[CL-IHM-14] [IHM-57] offline, copies the prompt, says that its time is not recorded and sends nothing', async () => {
    const user = userEvent.setup();
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
    const { request } = await servedRequest();
    await shown(request.id);

    await user.click(screen.getByRole('button', { name: 'Copy prompt' }));

    expect(await navigator.clipboard.readText()).toBe(PROMPT);
    expect(
      await screen.findByText('Prompt copied. Offline: the time of this copy is not recorded.'),
    ).toBeVisible();
    expect(recordPromptCopiedAction).not.toHaveBeenCalled();
  });

  it('[CL-IHM-14] [IHM-57] offline, records no completed share either', async () => {
    const user = userEvent.setup();
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
    // The sheet reports the text shared.
    installShareSheet(sheetReportsShared);
    const { request } = await servedRequest();
    await shown(request.id);

    await user.click(screen.getByRole('button', { name: 'Share' }));

    expect(recordPromptCopiedAction).not.toHaveBeenCalled();
  });

  it('[IHM-39] says that the copy was not recorded when the server refuses it or cannot be reached', async () => {
    const user = userEvent.setup();
    const { request } = await servedRequest();
    await shown(request.id);
    vi.mocked(recordPromptCopiedAction).mockResolvedValueOnce({
      status: 'failed',
      message: 'This request no longer exists, so the copy was not recorded.',
      fieldErrors: {},
    });

    await user.click(screen.getByRole('button', { name: 'Copy prompt' }));

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'This request no longer exists, so the copy was not recorded.',
    );

    vi.mocked(recordPromptCopiedAction).mockRejectedValueOnce(new TypeError('Failed to fetch'));
    await user.click(screen.getByRole('button', { name: 'Copy prompt' }));

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'The prompt is copied, but its copy time was not recorded: copy it again to record it.',
    );

    await user.click(screen.getByRole('button', { name: 'Copy prompt' }));

    expect(screen.getByRole('alert')).toBeEmptyDOMElement();
  });

  it.each([
    ['Copy prompt', 'no share sheet', doNothing],
    ['Share', 'no share sheet', doNothing],
    ['Share', 'a share sheet that fails', () => installShareSheet(sheetFails)],
  ])(
    '[IHM-39] [CL-BKT-12] when the phone refuses the clipboard (%s, %s), selects the whole prompt, says so and records nothing',
    async (button, _sheet, prepare) => {
      const user = userEvent.setup();
      prepare();
      vi.spyOn(navigator.clipboard, 'writeText').mockRejectedValue(
        new DOMException('Refused', 'NotAllowedError'),
      );
      const { request } = await servedRequest();
      await shown(request.id);
      globalThis.getSelection()?.removeAllRanges();

      await user.click(screen.getByRole('button', { name: button }));

      expect(
        await screen.findByText(
          'Your phone did not allow copying. The text is selected: press and hold it, then choose Copy.',
        ),
      ).toBeVisible();
      expect(globalThis.getSelection()?.toString()).toBe(PROMPT);
      expect(screen.queryByText('Prompt copied')).not.toBeInTheDocument();
      expect(recordPromptCopiedAction).not.toHaveBeenCalled();
    },
  );

  it('[IHM-27] [BKT-20] shows when the prompt was last copied, in the owner’s zone', async () => {
    // 23:30 UTC on 19 November: already Friday 20 November, 00:30, in Paris.
    const lastCopiedAt = new Date(Date.UTC(2026, 10, 19, 23, 30));
    const { request } = await servedRequest({
      lastCopiedAt,
      promptProducedAt: new Date(Date.UTC(2026, 10, 19, 12)),
    });

    await shown(request.id);

    expect(screen.getByText('prompt copied on Fri 20 Nov 2026 at 00:30')).toBeVisible();
    expect(screen.queryByText('The copied text is no longer up to date')).not.toBeInTheDocument();
  });

  it('[IHM-27] writes the date of the last copy in the zone of the display setting', async () => {
    const { db, request } = await servedRequest({
      lastCopiedAt: new Date(Date.UTC(2026, 10, 19, 23, 30)),
      promptProducedAt: new Date(Date.UTC(2026, 10, 19, 12)),
    });
    await db
      .insert(parameterOverrides)
      .values({ parameterKey: 'display.timeZone', value: 'America/New_York' });

    await shown(request.id);

    expect(screen.getByText('prompt copied on Thu 19 Nov 2026 at 18:30')).toBeVisible();
  });

  it('[BKT-20] warns that the copied text is no longer up to date when the prompt was produced again after the last copy', async () => {
    const { request } = await servedRequest({
      lastCopiedAt: new Date(Date.UTC(2026, 10, 19, 12)),
      promptProducedAt: new Date(Date.UTC(2026, 10, 19, 12, 0, 1)),
    });

    await shown(request.id);

    expect(screen.getByText('prompt copied on Thu 19 Nov 2026 at 13:00')).toBeVisible();
    expect(screen.getByText('The copied text is no longer up to date')).toBeVisible();
  });

  it('[BKT-20] leaves the warning out when the prompt was produced before, or at the instant of, the last copy', async () => {
    const copiedAt = new Date(Date.UTC(2026, 10, 19, 12));
    const { request } = await servedRequest({ lastCopiedAt: copiedAt, promptProducedAt: copiedAt });

    await shown(request.id);

    expect(screen.getByText(/prompt copied on/u)).toBeVisible();
    expect(screen.queryByText('The copied text is no longer up to date')).not.toBeInTheDocument();
  });

  it('[IHM-39] shows the prompt and its buttons whatever the status of the request', async () => {
    const { request } = await servedRequest({ status: 'canceled', canceledAt: new Date(AT) });

    await shown(request.id);

    expect(screen.getByRole('region', { name: 'Prompt' })).toHaveTextContent(PROMPT, {
      normalizeWhitespace: false,
    });
    expect(screen.getByRole('button', { name: 'Copy prompt' })).toBeEnabled();
    expect(screen.getByRole('button', { name: 'Share' })).toBeEnabled();
  });

  it('[IHM-44] opens the research tool in a new tab when its address is set, and names no tool', async () => {
    const { db, request } = await servedRequest();
    await setResearchTool(db);

    await shown(request.id);

    const link = screen.getByRole('link', { name: 'Open research tool' });
    expect(link).toHaveAttribute('href', RESEARCH_TOOL);
    expect(link).toHaveAttribute('target', '_blank');
  });

  it('[IHM-44] offers no research tool while its address is not set', async () => {
    const { request } = await servedRequest();

    await shown(request.id);

    expect(screen.queryByRole('link', { name: 'Open research tool' })).not.toBeInTheDocument();
  });

  it('[CL-IHM-19] is a missing page for an identifier that names no request', async () => {
    const { request } = await servedRequest();

    await expect(PromptBlock({ requestId: request.id + 1 })).rejects.toMatchObject({
      digest: NOT_FOUND,
    });
  });

  it('[IHM-16] tells in words that the prompt cannot be read when the database fails', async () => {
    const failure: DatabaseResult = { ok: false, error: { kind: 'database-not-configured' } };
    harness.getDb.mockResolvedValue(failure);

    render(await PromptBlock({ requestId: 1 }));

    expect(screen.getByRole('alert')).toHaveTextContent(
      'The prompt could not be read: reload the screen to try again.',
    );
  });

  it('[IHM-61] passes the WCAG 2.2 AA rules, with a copy, its warning and the research tool', async () => {
    const { db, request } = await servedRequest({
      lastCopiedAt: new Date(Date.UTC(2026, 10, 19, 12)),
      promptProducedAt: new Date(Date.UTC(2026, 10, 19, 13)),
    });
    await setResearchTool(db);

    const { container } = await shown(request.id);

    await expect(axe.run(container, WCAG_22_AA)).resolves.toHaveProperty('violations', []);
  });
});
