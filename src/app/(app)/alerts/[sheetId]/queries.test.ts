import { describe, expect, it, onTestFinished, vi } from 'vitest';

import { createTestDatabase } from '@/lib/db';
import {
  DATABASE_TEST_TIMEOUT_MS,
  insertAlertSheet,
  insertAwaitingCase,
  insertDetectedEvent,
  insertEventType,
  insertPlayer,
  insertSheetEvent,
  insertSheetOutcome,
  insertSheetSection,
  insertSheetSnapshot,
  insertTrackedCase,
  setOwnerParam,
} from '@/lib/testing';
import { fixedClock, installFakeClock, toEpochMs } from '@/lib/time';

import { readAlertSheet } from './queries';

import type { Database } from '@/lib/db';
import type { getCase } from '@/lib/sensitivity';
import type { trackedCase } from '@/lib/tracking';

// The cases that the two reads of an outcome were asked for: the reads are the real ones.
const asked = vi.hoisted(() => ({
  cases: vi.fn<(id: number) => void>(),
  tracked: vi.fn<(id: number) => void>(),
}));

vi.mock(import('@/lib/sensitivity'), async (importOriginal) => {
  const original = await importOriginal();
  return {
    ...original,
    getCase: async (...args: Parameters<typeof getCase>) => {
      asked.cases(args[1]);
      return original.getCase(...args);
    },
  };
});
vi.mock(import('@/lib/tracking'), async (importOriginal) => {
  const original = await importOriginal();
  return {
    ...original,
    trackedCase: async (...args: Parameters<typeof trackedCase>) => {
      asked.tracked(args[1]);
      return original.trackedCase(...args);
    },
  };
});

const AT = toEpochMs(Date.UTC(2026, 10, 18, 8, 10));
const NO_FACTS = {
  confidenceReasons: [],
  warnings: [],
  isIncompleteProfile: false,
  earlierVersionCaseCount: 0,
  excludedByCriterion: [],
};

/** A database of the test's own on a clock fixed at AT, with a sheet of its player and the section of its media storm. */
async function sheetWithSection() {
  onTestFinished(installFakeClock(fixedClock(AT)));
  const { db, close } = await createTestDatabase();
  onTestFinished(close);
  await insertEventType(db);
  const { id: playerId } = await insertPlayer(db);
  const sheet = await insertAlertSheet(db, { playerId });
  const section = await insertSheetSection(db, { alertSheetId: sheet.id });
  return { db, playerId, sheetId: sheet.id, sectionId: section.id };
}

/** Records on the section the outcome of an event of the player, whose case is `caseId`. */
async function outcomeOf(
  db: Database,
  {
    playerId,
    sectionId,
    caseId,
  }: Readonly<{ playerId: string; sectionId: number; caseId: number | null }>,
): Promise<number> {
  const event = await insertDetectedEvent(db, { playerId, overrides: { caseId } });
  const placed = await insertSheetEvent(db, { sectionId, playerEventId: event.id });
  await insertSheetOutcome(db, { sheetEventId: placed.id });
  return event.id;
}

describe('readAlertSheet', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  it('[ALE-27] gives the case and the tracking of an outcome that has a case, read once each, and neither for one that has none', async () => {
    const { db, sheetId, ...of } = await sheetWithSection();
    const { id: caseId } = await insertAwaitingCase(db, { playerId: of.playerId });
    await insertTrackedCase(db, { caseId });
    const withCase = await outcomeOf(db, { ...of, caseId });
    const withoutCase = await outcomeOf(db, { ...of, caseId: null });

    const view = await readAlertSheet(db, sheetId);

    expect(
      view?.outcomes.map(({ outcome, caseDetail, trackedCase: tracked }) => [
        outcome.eventId,
        outcome.caseId,
        caseDetail?.status ?? null,
        tracked === null ? null : tracked.category,
        tracked !== null,
      ]),
    ).toStrictEqual([
      [withCase, caseId, 'awaiting_game', null, true],
      [withoutCase, null, null, null, false],
    ]);
    expect(asked.cases.mock.calls).toStrictEqual([[caseId]]);
    expect(asked.tracked.mock.calls).toStrictEqual([[caseId]]);
  });

  it('[ALE-09] [ALE-19] gives each section the facts frozen with its profile, and none to a section without a profile', async () => {
    const { db, sheetId, sectionId } = await sheetWithSection();
    await insertSheetSnapshot(db, {
      owner: { sectionId },
      overrides: {
        detail: {
          confidenceStepDownReasons: ['high_dispersion', 'fragile_verdict'],
          earlierVersionCaseCount: 2,
          notices: [],
          warnings: [{ kind: 'team_history_from', season: '2021-22' }],
          excludedReasons: Object.fromEntries([
            ['manual', 1],
            ['injury_return', 3],
            ['co_occurring', 0],
          ]),
          isIncomplete: true,
        },
      },
    });
    await insertEventType(db, { id: 'rookie-wall', name: 'A rookie wall' });
    await insertSheetSection(db, {
      alertSheetId: sheetId,
      overrides: {
        kind: 'later_event',
        eventTypeId: 'rookie-wall',
        profileState: 'pending',
        frozenAt: null,
      },
    });

    const view = await readAlertSheet(db, sheetId);

    expect(
      view?.sections.map(({ section, facts }) => [section.eventTypeName, facts]),
    ).toStrictEqual([
      [
        'Media storm',
        {
          confidenceReasons: ['high_dispersion', 'fragile_verdict'],
          warnings: [{ kind: 'team_history_from', season: '2021-22' }],
          isIncompleteProfile: true,
          earlierVersionCaseCount: 2,
          excludedByCriterion: [
            { criterion: 'injury_return', count: 3 },
            { criterion: 'manual', count: 1 },
          ],
        },
      ],
      ['A rookie wall', NO_FACTS],
    ]);
  });

  it('[IHM-34] [IHM-14] gives the sheet itself and the zone of the owner', async () => {
    const { db, playerId, sheetId } = await sheetWithSection();
    await setOwnerParam(db, 'display.timeZone', 'America/New_York');

    const view = await readAlertSheet(db, sheetId);

    expect(view).toMatchObject({
      sheet: { number: sheetId, status: 'open', isLate: false, player: { id: playerId } },
      outcomes: [],
      zone: 'America/New_York',
    });
  });

  it('[CL-IHM-19] gives null for a number that no sheet has', async () => {
    const { db, sheetId } = await sheetWithSection();

    await expect(readAlertSheet(db, sheetId + 1)).resolves.toBeNull();
  });
});
