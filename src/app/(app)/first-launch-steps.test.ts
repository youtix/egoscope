import { eq } from 'drizzle-orm';
import { describe, expect, it, onTestFinished, vi } from 'vitest';

import { createTestDatabase, eventTypes, sensitivityProfiles } from '@/lib/db';
import { setUiSetting } from '@/lib/params';
import {
  DATABASE_TEST_TIMEOUT_MS,
  insertCalendarType,
  insertEventType,
  insertPlayer,
  insertProfile,
  insertRequest,
  leaguePlayerId,
  MEDIA_STORM,
} from '@/lib/testing';
import { toEpochMs } from '@/lib/time';

import { guideSteps } from './first-launch-steps';

import type { GuideStep, GuideStepAccess, GuideStepKey } from './first-launch-steps';
import type { Database } from '@/lib/db';

const FIRST_ADDED = new Date(Date.UTC(2026, 9, 1));
const LATER_ADDED = new Date(Date.UTC(2026, 9, 2));
const COPIED_AT = new Date(Date.UTC(2026, 10, 3, 9));
const VIEWED_AT = toEpochMs(Date.UTC(2026, 10, 4, 9));
const FIRST_PLAYER = leaguePlayerId('p01');
const SECOND_PLAYER = leaguePlayerId('p02');
const FIRST_SETTINGS_VERSION = 0;

async function database(): Promise<Database> {
  const created = await createTestDatabase();
  onTestFinished(created.close);
  return created.db;
}

/** The step `key` as the guide gives it. */
async function stepOf(db: Database, key: GuideStepKey): Promise<GuideStep> {
  const steps = await guideSteps(db);
  const step = steps.find((candidate) => candidate.key === key);
  if (step === undefined) {
    throw new Error(`The guide has no step ${key}.`);
  }
  return step;
}

/** Whether the stored data check the step `key`. */
async function doneOf(db: Database, key: GuideStepKey): Promise<boolean | null> {
  const step = await stepOf(db, key);
  return step.done;
}

/** Where the step `key` leads, or why it cannot yet. */
async function accessOf(db: Database, key: GuideStepKey): Promise<GuideStepAccess> {
  const step = await stepOf(db, key);
  return step.access;
}

/** A validated research type and a followed player, the first of the league. */
async function typeAndPlayer(db: Database): Promise<void> {
  await insertEventType(db);
  await insertPlayer(db);
}

describe('guideSteps', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  it('[IHM-53] gives the six steps of Lot 1 in order, none checked, each leading to its screen, on an empty installation', async () => {
    const db = await database();

    const steps = await guideSteps(db);

    expect(steps.map(({ key, label, done }) => ({ key, label, done }))).toStrictEqual([
      { key: 'install-app', label: 'Install the app on your phone (optional)', done: null },
      { key: 'validate-type', label: 'Validate at least one event type', done: false },
      { key: 'add-player', label: 'Add at least one player', done: false },
      { key: 'request-backtest', label: 'Request a backtest and copy the prompt', done: false },
      { key: 'save-result', label: 'Paste and save the result', done: false },
      { key: 'view-profile', label: 'Look at the first profile', done: false },
    ]);
    expect(steps.map((step) => step.access)).toStrictEqual([
      { kind: 'open', href: '/help' },
      { kind: 'open', href: '/types' },
      { kind: 'open', href: '/players/new' },
      { kind: 'inactive', reason: 'no validated type' },
      { kind: 'inactive', reason: 'no request yet: request a backtest and copy the prompt first' },
      { kind: 'inactive', reason: 'no profile yet: paste and save the result first' },
    ]);
  });

  it('[CA-IHM-13] makes "Request a backtest and copy the prompt" inactive with "no validated type" while only proposed types exist', async () => {
    const db = await database();
    await insertEventType(db, { id: 'bereavement', name: 'Bereavement', status: 'proposed' });
    await insertPlayer(db);

    expect(await accessOf(db, 'request-backtest')).toStrictEqual({
      kind: 'inactive',
      reason: 'no validated type',
    });
  });

  describe('"Validate at least one event type"', () => {
    it('[IHM-53] is checked by a validated research type', async () => {
      const db = await database();
      await insertEventType(db);

      expect(await doneOf(db, 'validate-type')).toBe(true);
    });

    it('[IHM-53] is not checked by a proposed or a withdrawn type', async () => {
      const db = await database();
      await insertEventType(db, { id: 'proposed-one', name: 'Proposed', status: 'proposed' });
      await insertEventType(db, {
        id: 'withdrawn-one',
        name: 'Withdrawn',
        status: 'withdrawn',
        withdrawalReasonKind: 'entered',
        withdrawalReason: 'Out of scope.',
      });

      expect(await doneOf(db, 'validate-type')).toBe(false);
    });

    it('[CL-IHM-28] is not checked by a validated calendar-derived type, and the request stays inactive', async () => {
      const db = await database();
      await insertCalendarType(db);
      await insertPlayer(db);

      expect(await doneOf(db, 'validate-type')).toBe(false);
      expect(await accessOf(db, 'request-backtest')).toStrictEqual({
        kind: 'inactive',
        reason: 'no validated type',
      });
    });
  });

  describe('"Add at least one player"', () => {
    it('[IHM-53] is checked by an active or a paused player', async () => {
      const db = await database();
      await insertPlayer(db, { overrides: { status: 'paused' } });

      expect(await doneOf(db, 'add-player')).toBe(true);
    });

    it('[IHM-53] is not checked by a withdrawn player', async () => {
      const db = await database();
      await insertPlayer(db, { overrides: { status: 'withdrawn' } });

      expect(await doneOf(db, 'add-player')).toBe(false);
    });
  });

  describe('"Request a backtest and copy the prompt"', () => {
    it('[IHM-53] says that no player is followed once a research type is validated', async () => {
      const db = await database();
      await insertEventType(db);

      expect(await accessOf(db, 'request-backtest')).toStrictEqual({
        kind: 'inactive',
        reason: 'no followed player yet',
      });
    });

    it('[IHM-53] opens the page of the player added first, passing over a withdrawn one and the order of writing', async () => {
      const db = await database();
      await insertEventType(db);
      await insertPlayer(db, {
        source: 'p01',
        overrides: { status: 'withdrawn', addedAt: new Date(Date.UTC(2026, 8, 1)) },
      });
      await insertPlayer(db, { source: 'p02', overrides: { addedAt: LATER_ADDED } });
      await insertPlayer(db, { source: 'p03', overrides: { addedAt: FIRST_ADDED } });

      expect(await accessOf(db, 'request-backtest')).toStrictEqual({
        kind: 'open',
        href: `/players/${leaguePlayerId('p03')}`,
      });
    });

    it('[IHM-53] opens the request that waits for its prompt to be copied, where the prompt is copied', async () => {
      const db = await database();
      await typeAndPlayer(db);
      const waiting = await insertRequest(db, { playerId: FIRST_PLAYER });

      expect(await accessOf(db, 'request-backtest')).toStrictEqual({
        kind: 'open',
        href: `/backtests/${String(waiting.id)}`,
      });
    });

    it('[IHM-53] opens the first player rather than a request, once a prompt was copied', async () => {
      const db = await database();
      await typeAndPlayer(db);
      await insertPlayer(db, { source: 'p02' });
      await insertRequest(db, { playerId: SECOND_PLAYER });
      await insertRequest(db, { playerId: FIRST_PLAYER, overrides: { lastCopiedAt: COPIED_AT } });

      const step = await stepOf(db, 'request-backtest');

      expect(step.done).toBe(true);
      expect(step.access).toStrictEqual({ kind: 'open', href: `/players/${FIRST_PLAYER}` });
    });

    it('[IHM-53] opens the first player when the only request was canceled', async () => {
      const db = await database();
      await typeAndPlayer(db);
      await insertRequest(db, {
        playerId: FIRST_PLAYER,
        overrides: { status: 'canceled', canceledAt: COPIED_AT },
      });

      expect(await accessOf(db, 'request-backtest')).toStrictEqual({
        kind: 'open',
        href: `/players/${FIRST_PLAYER}`,
      });
    });

    it('[CA-IHM-13] says "no validated type" even while a request waits for its prompt to be copied', async () => {
      const db = await database();
      await typeAndPlayer(db);
      await insertRequest(db, { playerId: FIRST_PLAYER });
      await db
        .update(eventTypes)
        .set({
          status: 'withdrawn',
          withdrawalReasonKind: 'entered',
          withdrawalReason: 'Out of scope.',
        })
        .where(eq(eventTypes.id, MEDIA_STORM));

      expect(await accessOf(db, 'request-backtest')).toStrictEqual({
        kind: 'inactive',
        reason: 'no validated type',
      });
    });

    it('[IHM-53] is not checked by a request to do whose prompt was not copied', async () => {
      const db = await database();
      await typeAndPlayer(db);
      await insertRequest(db, { playerId: FIRST_PLAYER });

      expect(await doneOf(db, 'request-backtest')).toBe(false);
    });

    it('[IHM-53] is checked by a request to do whose prompt was copied', async () => {
      const db = await database();
      await typeAndPlayer(db);
      await insertRequest(db, { playerId: FIRST_PLAYER, overrides: { lastCopiedAt: COPIED_AT } });

      expect(await doneOf(db, 'request-backtest')).toBe(true);
    });

    it('[IHM-53] is not checked by a canceled request whose prompt was copied', async () => {
      const db = await database();
      await typeAndPlayer(db);
      await insertRequest(db, {
        playerId: FIRST_PLAYER,
        overrides: { status: 'canceled', canceledAt: COPIED_AT, lastCopiedAt: COPIED_AT },
      });

      expect(await doneOf(db, 'request-backtest')).toBe(false);
    });

    it('[IHM-53] is checked by an imported request, whose prompt was necessarily used', async () => {
      const db = await database();
      await typeAndPlayer(db);
      await insertRequest(db, {
        playerId: FIRST_PLAYER,
        overrides: { status: 'imported', importedAt: COPIED_AT },
      });

      expect(await doneOf(db, 'request-backtest')).toBe(true);
    });
  });

  describe('"Paste and save the result"', () => {
    it('[IHM-53] stays inactive with a request whose prompt was not copied, and says that the prompt is to copy', async () => {
      const db = await database();
      await typeAndPlayer(db);
      await insertRequest(db, { playerId: FIRST_PLAYER });

      const step = await stepOf(db, 'save-result');

      expect(step.done).toBe(false);
      expect(step.access).toStrictEqual({
        kind: 'inactive',
        reason: 'the prompt of your request is not copied yet: copy it first',
      });
    });

    it('[IHM-53] says that there is no request when the only request was canceled', async () => {
      const db = await database();
      await typeAndPlayer(db);
      await insertRequest(db, {
        playerId: FIRST_PLAYER,
        overrides: { status: 'canceled', canceledAt: COPIED_AT },
      });

      expect(await accessOf(db, 'save-result')).toStrictEqual({
        kind: 'inactive',
        reason: 'no request yet: request a backtest and copy the prompt first',
      });
    });

    it('[IHM-53] opens the request in progress once its prompt was copied, not yet checked', async () => {
      const db = await database();
      await typeAndPlayer(db);
      const request = await insertRequest(db, {
        playerId: FIRST_PLAYER,
        overrides: { lastCopiedAt: COPIED_AT },
      });

      const step = await stepOf(db, 'save-result');

      expect(step.done).toBe(false);
      expect(step.access).toStrictEqual({ kind: 'open', href: `/backtests/${String(request.id)}` });
    });

    it('[IHM-53] prefers, among the requests to do, one whose prompt was copied', async () => {
      const db = await database();
      await typeAndPlayer(db);
      await insertPlayer(db, { source: 'p02' });
      await insertRequest(db, { playerId: FIRST_PLAYER });
      const copied = await insertRequest(db, {
        playerId: SECOND_PLAYER,
        overrides: { lastCopiedAt: COPIED_AT },
      });

      expect(await accessOf(db, 'save-result')).toStrictEqual({
        kind: 'open',
        href: `/backtests/${String(copied.id)}`,
      });
    });

    it('[IHM-53] is checked by an imported request, and opens the request to do whose prompt was copied rather than the imported one', async () => {
      const db = await database();
      await typeAndPlayer(db);
      await insertPlayer(db, { source: 'p02' });
      const imported = await insertRequest(db, {
        playerId: FIRST_PLAYER,
        overrides: { status: 'imported', importedAt: COPIED_AT },
      });
      const inProgress = await insertRequest(db, {
        playerId: SECOND_PLAYER,
        overrides: { lastCopiedAt: COPIED_AT },
      });
      expect(await accessOf(db, 'save-result')).toStrictEqual({
        kind: 'open',
        href: `/backtests/${String(inProgress.id)}`,
      });
      expect(imported.id).not.toBe(inProgress.id);
      expect(await doneOf(db, 'save-result')).toBe(true);
    });

    it('[IHM-53] opens the imported request rather than a request to do whose prompt was not copied', async () => {
      const db = await database();
      await typeAndPlayer(db);
      await insertPlayer(db, { source: 'p02' });
      const imported = await insertRequest(db, {
        playerId: FIRST_PLAYER,
        overrides: { status: 'imported', importedAt: COPIED_AT },
      });
      await insertRequest(db, { playerId: SECOND_PLAYER });

      expect(await accessOf(db, 'save-result')).toStrictEqual({
        kind: 'open',
        href: `/backtests/${String(imported.id)}`,
      });
    });

    it('[IHM-53] opens the imported request when none is to do', async () => {
      const db = await database();
      await typeAndPlayer(db);
      const imported = await insertRequest(db, {
        playerId: FIRST_PLAYER,
        overrides: { status: 'imported', importedAt: COPIED_AT },
      });

      expect(await accessOf(db, 'save-result')).toStrictEqual({
        kind: 'open',
        href: `/backtests/${String(imported.id)}`,
      });
    });

    it('[IHM-53] is not checked by a canceled request', async () => {
      const db = await database();
      await typeAndPlayer(db);
      await insertRequest(db, {
        playerId: FIRST_PLAYER,
        overrides: { status: 'canceled', canceledAt: COPIED_AT },
      });

      expect(await doneOf(db, 'save-result')).toBe(false);
    });
  });

  describe('"Look at the first profile"', () => {
    it('[IHM-53] opens the first profile of a player and is not checked until he has looked at it', async () => {
      const db = await database();
      await typeAndPlayer(db);
      await insertProfile(db, { playerId: FIRST_PLAYER });

      const step = await stepOf(db, 'view-profile');

      expect(step.done).toBe(false);
      expect(step.access).toStrictEqual({
        kind: 'open',
        href: `/players/${FIRST_PLAYER}/profiles/${MEDIA_STORM}`,
      });
    });

    it('[IHM-53] is checked by the instant of the first profile viewed, and by it alone', async () => {
      const db = await database();
      await typeAndPlayer(db);
      await insertProfile(db, { playerId: FIRST_PLAYER });
      await db.transaction(async (tx) =>
        setUiSetting(tx, {
          key: 'firstProfileViewedAt',
          value: VIEWED_AT,
          expectedVersion: FIRST_SETTINGS_VERSION,
        }),
      );

      expect(await doneOf(db, 'view-profile')).toBe(true);
    });

    it('[IHM-53] passes over the profile of a withdrawn player', async () => {
      const db = await database();
      await insertEventType(db);
      await insertPlayer(db, { source: 'p01', overrides: { status: 'withdrawn' } });
      await insertPlayer(db, { source: 'p02' });
      await insertProfile(db, { playerId: FIRST_PLAYER });
      await insertProfile(db, { playerId: SECOND_PLAYER });

      expect(await accessOf(db, 'view-profile')).toStrictEqual({
        kind: 'open',
        href: `/players/${SECOND_PLAYER}/profiles/${MEDIA_STORM}`,
      });
    });

    it('[IHM-53] says that the profile is still to be calculated once the result is saved', async () => {
      const db = await database();
      await typeAndPlayer(db);
      await insertRequest(db, {
        playerId: FIRST_PLAYER,
        overrides: { status: 'imported', importedAt: COPIED_AT },
      });

      const profile = await stepOf(db, 'view-profile');

      expect(await doneOf(db, 'save-result')).toBe(true);
      expect(profile.access).toStrictEqual({
        kind: 'inactive',
        reason: 'no profile yet: it appears once your saved result has been calculated',
      });
    });

    it('[IHM-53] asks for the result to be saved first while a request only has its prompt copied', async () => {
      const db = await database();
      await typeAndPlayer(db);
      await insertRequest(db, { playerId: FIRST_PLAYER, overrides: { lastCopiedAt: COPIED_AT } });

      expect(await accessOf(db, 'view-profile')).toStrictEqual({
        kind: 'inactive',
        reason: 'no profile yet: paste and save the result first',
      });
    });

    it("[IHM-53] stays inactive when the only profile is a withdrawn player's", async () => {
      const db = await database();
      await insertEventType(db);
      await insertPlayer(db, { overrides: { status: 'withdrawn' } });
      await insertProfile(db, { playerId: FIRST_PLAYER });

      expect(await accessOf(db, 'view-profile')).toStrictEqual({
        kind: 'inactive',
        reason: 'no profile yet: paste and save the result first',
      });
    });

    it('[IHM-53] opens the profile that was written first, whatever the order of the storage', async () => {
      const db = await database();
      await insertEventType(db);
      await insertEventType(db, { id: 'second-type', name: 'Second type' });
      await insertPlayer(db);
      const first = await insertProfile(db, { playerId: FIRST_PLAYER, eventTypeId: 'second-type' });
      await insertProfile(db, { playerId: FIRST_PLAYER, eventTypeId: MEDIA_STORM });
      // A recalculation rewrites a row, which moves it after the other in the table's storage.
      await db
        .update(sensitivityProfiles)
        .set({ computedAt: new Date(Date.UTC(2026, 10, 5)) })
        .where(eq(sensitivityProfiles.id, first.id));

      expect(await accessOf(db, 'view-profile')).toStrictEqual({
        kind: 'open',
        href: `/players/${FIRST_PLAYER}/profiles/second-type`,
      });
    });
  });

  it('[IHM-53] ends with the two steps of Lot 2 on a Lot 2 server', async () => {
    vi.stubEnv('EGOSCOPE_LOT', '2');
    vi.resetModules();
    const lot2 = await import('./first-launch-steps');

    const steps = await lot2.guideSteps(await database());

    expect(steps.map((step) => step.key).slice(-3)).toStrictEqual([
      'view-profile',
      'link-telegram',
      'check-press-sources',
    ]);
  });

  it('[IHM-53] never lets the optional installation step block another: it only leads to Help and carries no answer', async () => {
    const db = await database();

    const install = await stepOf(db, 'install-app');

    expect(install).toStrictEqual({
      key: 'install-app',
      label: 'Install the app on your phone (optional)',
      done: null,
      access: { kind: 'open', href: '/help' },
    });
    expect(await accessOf(db, 'validate-type')).toStrictEqual({ kind: 'open', href: '/types' });
    expect(await accessOf(db, 'add-player')).toStrictEqual({ kind: 'open', href: '/players/new' });
  });
});
