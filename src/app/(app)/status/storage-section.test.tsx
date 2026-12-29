import { render, screen } from '@testing-library/react';
import axe from 'axe-core';
import { eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';

import {
  boxScores,
  cases,
  createTestDatabase,
  databaseActivityMinutes,
  events,
  eventTypes,
  followedPlayers,
  imports,
  incidents,
  journalEntries,
  parameterOverrides,
} from '@/lib/db';
import { record } from '@/lib/journal';
import { databaseVolume } from '@/lib/quotas';
import {
  DATABASE_TEST_TIMEOUT_MS,
  databaseAtEightyFivePercent,
  profiledPlayer,
  setOwnerParam,
} from '@/lib/testing';
import { fixedClock, installFakeClock, now, toEpochMs } from '@/lib/time';

import { StorageSection } from './storage-section';

import type { Database, DatabaseResult } from '@/lib/db';

const harness = vi.hoisted(() => ({ getDb: vi.fn<() => Promise<DatabaseResult>>() }));
vi.mock(import('@/lib/db'), async (importOriginal) => ({
  ...(await importOriginal()),
  getDb: harness.getDb,
}));

// The WCAG 2.2 A and AA rules, as the end-to-end watch runs them (CL-IHM-08).
const WCAG_22_AA = { runOnly: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'] };
// Tuesday 24 November 2026, 10:00 UTC. The month renews on 1 December at 00:00 UTC, which is
// 30 November at 19:00 in New York.
const AT = toEpochMs(Date.UTC(2026, 10, 24, 10));
const BYTES_PER_MB = 1_000_000;
const TEN_MINUTES_MS = 600_000;
// Longer than every retention of the parameters, whose defaults these tests keep.
const LONG_AGO_MS = 400 * 86_400_000;
const VOLUME = 'Database volume';
const COMPUTE = 'Database compute this month';
const VOLUME_WARNING = 'Database volume warning';
const NOTHING_DELETED =
  'The app deletes none of your players, types, research results, events, cases, statistics or settings to free space.';
const OWN_ESTIMATE =
  "This is the app's own estimate: the console of the database service has the exact figure.";

/** The value that the section shows for `term`. */
function fact(term: string): string | null {
  const index = screen.getAllByRole('term').findIndex((shown) => shown.textContent === term);
  return screen.getAllByRole('definition')[index]?.textContent ?? null;
}

/** A size of the test database, which is under 1,000 MB, in megabytes rounded up to the hundredth. */
const megabytes = (bytes: number): string => String(Math.ceil(bytes / 10_000) / 100);

/** What the section says of the volume measured now against its capacity, worked out from the bytes. */
async function volumeOfCapacity(db: Database): Promise<string> {
  const { usedBytes, capacityBytes } = await databaseVolume(db);
  const capacity = (capacityBytes ?? 0) / BYTES_PER_MB;
  const percent = Math.round(usedBytes / BYTES_PER_MB / (capacity / 100));
  return `${megabytes(usedBytes)} MB of ${String(capacity)} MB (${String(percent)}%)`;
}

/** Records `count` active minutes of November, ten minutes apart: six minutes of compute at 0.25 CU each. */
async function activeMinutes(db: Database, count: number): Promise<void> {
  await db.insert(databaseActivityMinutes).values(
    Array.from({ length: count }, (_, index) => ({
      minuteAt: new Date(Date.UTC(2026, 10, 2) + index * TEN_MINUTES_MS),
      instanceId: 'instance-a',
    })),
  );
}

describe('StorageSection', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  let db: Database;

  beforeEach(async () => {
    const database = await createTestDatabase();
    onTestFinished(database.close);
    onTestFinished(installFakeClock(fixedClock(AT)));
    db = database.db;
    harness.getDb.mockResolvedValue({ ok: true, db });
    await setOwnerParam(db, 'display.timeZone', 'America/New_York');
  }, DATABASE_TEST_TIMEOUT_MS);

  it('[TRV-07] [CA-TRV-04] shows at 85 % of the capacity the volume with its warning, and that the app deletes nothing of the owner to free space', async () => {
    await databaseAtEightyFivePercent(db);
    const measured = await volumeOfCapacity(db);

    render(await StorageSection());

    expect(screen.getByRole('heading', { level: 2, name: 'Storage' })).toBeVisible();
    expect(fact(VOLUME)).toBe(`${measured}${VOLUME_WARNING}${NOTHING_DELETED}`);
  });

  it('[TRV-07] shows the volume without a warning below the warning share', async () => {
    const { usedBytes } = await databaseVolume(db);
    const capacity = Math.ceil(usedBytes / (0.79 * BYTES_PER_MB));
    await setOwnerParam(db, 'quotas.database.capacityMegabytes', capacity);
    const measured = await volumeOfCapacity(db);

    render(await StorageSection());

    expect(fact(VOLUME)).toBe(measured);
  });

  it('[TRV-07] shows the true share of a volume past the capacity entered', async () => {
    await setOwnerParam(db, 'quotas.database.capacityMegabytes', 5);
    const { usedBytes } = await databaseVolume(db);
    expect(usedBytes).toBeGreaterThan(5 * BYTES_PER_MB);
    const measured = await volumeOfCapacity(db);

    render(await StorageSection());

    expect(fact(VOLUME)).toBe(`${measured}${VOLUME_WARNING}${NOTHING_DELETED}`);
  });

  it('[TRV-07] [TRV-46] [TRV-64] shows what is used while no capacity nor limit is entered, and nothing else', async () => {
    await activeMinutes(db, 60);
    const { usedBytes } = await databaseVolume(db);

    const { container } = render(await StorageSection());

    // The whole text, so that a value of the configuration has no place in it.
    const shown = container.textContent;
    expect(shown).toBe(
      [
        'Storage',
        VOLUME,
        `${megabytes(usedBytes)} MB used; capacity not entered yet`,
        COMPUTE,
        '1.5 hours used; limit not entered yet',
        OWN_ESTIMATE,
      ].join(''),
    );
  });

  it.each([
    {
      state: 'its warning at the warning share',
      minutes: 64,
      used: '1.6',
      warning: 'Quota warning',
    },
    { state: 'no warning below that share', minutes: 60, used: '1.5', warning: '' },
  ])(
    '[TRV-05] [CA-TRV-04] [CL-TRV-12] shows the month’s compute with $state, and its renewal in the owner’s zone',
    async ({ minutes, used, warning }) => {
      await setOwnerParam(db, 'quotas.database.computeHoursPerMonth', 2);
      await activeMinutes(db, minutes);

      render(await StorageSection());

      expect(fact(COMPUTE)).toBe(
        `${used} of 2 hours, renews on Mon 30 Nov 2026, 19:00${warning}${OWN_ESTIMATE}`,
      );
    },
  );

  it('[IHM-61] breaks no accessibility rule while both uses warn', async () => {
    await setOwnerParam(db, 'quotas.database.computeHoursPerMonth', 1);
    await activeMinutes(db, 60);
    await databaseAtEightyFivePercent(db);

    render(await StorageSection());

    expect(screen.getByText('Quota warning')).toBeVisible();
    expect(screen.getByText(VOLUME_WARNING)).toBeVisible();
    const results = await axe.run(document.body, WCAG_22_AA);
    expect(results.violations).toStrictEqual([]);
  });
});

/** One pass of the data purge alone, as the registry of the app declares it, on fakes of its own. */
async function runPurge(db: Database): Promise<void> {
  vi.resetModules();
  vi.stubEnv('EGOSCOPE_FAKES', 'runtime-cache,backup-storage');
  vi.stubEnv('VERCEL_DEPLOYMENT_ID', 'dpl_test');
  vi.stubGlobal(Symbol.for('egoscope.runtime-cache.process-fake'), undefined);
  const { execute } = await import('@/lib/scheduler');
  const { registry } = await import('@/lib/tasks');
  await execute(
    db,
    registry().filter(({ key }) => key === 'purge'),
  );
}

/** Every row of the seven kinds of data that the app never deletes to free space (TRV-07). */
const keptForever = async (db: Database) => ({
  players: await db.select().from(followedPlayers).orderBy(followedPlayers.id),
  types: await db.select().from(eventTypes).orderBy(eventTypes.id),
  researchResults: await db.select().from(imports).orderBy(imports.id),
  events: await db.select().from(events).orderBy(events.id),
  cases: await db.select().from(cases).orderBy(cases.id),
  statistics: await db.select().from(boxScores).orderBy(boxScores.gameId, boxScores.playerId),
  settings: await db.select().from(parameterOverrides).orderBy(parameterOverrides.parameterKey),
});

describe('what a purge keeps', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  it('[TRV-07] [CA-TRV-04] keeps at 85 % of the capacity every player, type, research result, event, case, statistic and setting, however old, while it deletes an old journal entry', async () => {
    const { db, close } = await createTestDatabase();
    onTestFinished(close);
    await profiledPlayer(db);
    await db.transaction(async (tx) =>
      record(tx, { messageKey: 'trigger_refused', occurredAt: now() }),
    );
    await databaseAtEightyFivePercent(db);
    const before = await keptForever(db);
    const later = toEpochMs(now() + LONG_AGO_MS);
    onTestFinished(installFakeClock(fixedClock(later)));

    await runPurge(db);

    // The pass measured the volume, and deleted what a retention limits.
    const warnings = await db
      .select({ status: incidents.status })
      .from(incidents)
      .where(eq(incidents.kind, 'database_volume_warning'));
    expect(warnings).toStrictEqual([{ status: 'open' }]);
    expect(await db.$count(journalEntries, eq(journalEntries.messageKey, 'trigger_refused'))).toBe(
      0,
    );
    expect(Object.values(before).every((rows) => rows.length > 0)).toBe(true);
    expect(await keptForever(db)).toStrictEqual(before);
  });
});
