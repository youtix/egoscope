import { render, screen } from '@testing-library/react';
import axe from 'axe-core';
import { beforeEach, describe, expect, it, onTestFinished } from 'vitest';

import { backups, createTestDatabase, serveTestDatabase } from '@/lib/db';
import { DATABASE_TEST_TIMEOUT_MS, setOwnerParam } from '@/lib/testing';
import { fixedClock, installFakeClock, toEpochMs } from '@/lib/time';
import { assertNoBettingWords } from '@/lib/wording';

import { BackupsSection } from './backups-section';

import type { Database } from '@/lib/db';

// The WCAG 2.2 A and AA rules, as the end-to-end watch runs them (CL-IHM-08).
const WCAG_22_AA = { runOnly: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'] };
/** An instant of November 2026 in UTC, five hours ahead of New York, by its day, hour and minute. */
const nov = (day: number, hour: number, minute = 0): Date =>
  new Date(Date.UTC(2026, 10, day, hour, minute));
// Wednesday 25 November 2026, 05:00 in New York.
const AT = toEpochMs(nov(25, 10).getTime());
const IN_DOUBT =
  'An old backup could not be deleted, or its deletion could not be verified: it may still exist. The app tries again by itself.';

type BackupValues = typeof backups.$inferInsert;

/** A scheduled backup stored since `startedAt`, seven minutes long, unless told otherwise. */
const stored = (startedAt: Date, overrides: Partial<BackupValues> = {}): BackupValues => ({
  kind: 'weekly',
  status: 'done',
  startedAt,
  finishedAt: new Date(startedAt.getTime() + 7 * 60 * 1000),
  objectName: `egoscope-backup-${String(startedAt.getTime())}-weekly.bin`,
  sizeBytes: 1_000_000,
  ...overrides,
});

/** The facts of the section, in order: each term with the text of its value. */
function facts(): readonly (readonly [string | null, string | null])[] {
  const values = screen.getAllByRole('definition');
  return screen
    .getAllByRole('term')
    .map((term, index) => [term.textContent, values[index]?.textContent ?? null]);
}

/** Shows the section, and gives the element that holds it. */
async function show(): Promise<HTMLElement> {
  return render(await BackupsSection()).container;
}

/** The identifiers of the accessibility rules that the section breaks. */
async function accessibilityViolations(): Promise<readonly string[]> {
  const results = await axe.run(document.body, WCAG_22_AA);
  return results.violations.map((violation) => violation.id);
}

describe('BackupsSection', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  let db: Database;

  beforeEach(async () => {
    onTestFinished(installFakeClock(fixedClock(AT)));
    const database = await createTestDatabase();
    onTestFinished(database.close);
    onTestFinished(serveTestDatabase(database));
    db = database.db;
    await setOwnerParam(db, 'display.timeZone', 'America/New_York');
  }, DATABASE_TEST_TIMEOUT_MS);

  it('[TRV-46] [TRV-50] shows the last backup with its instant in the owner’s zone, its kind and its size, and the backups stored against the number to keep', async () => {
    await setOwnerParam(db, 'backups.kept', 5);
    await db
      .insert(backups)
      .values([
        stored(nov(9, 4), { deletedAt: nov(22, 10) }),
        stored(nov(16, 4)),
        stored(nov(22, 10), { kind: 'before_update', sizeBytes: 2_345_678 }),
      ]);

    await show();

    expect(screen.getByRole('heading', { level: 2, name: 'Backups' })).toBeVisible();
    expect(facts()).toStrictEqual([
      ['Last backup', 'DoneSun 22 Nov 2026, 05:072 days ago'],
      ['Kind', 'Before an update'],
      ['Size', '2.35 MB'],
      ['Stored backups', '2 stored, 5 kept at most'],
    ]);
    expect(screen.queryByText(IN_DOUBT)).not.toBeInTheDocument();
    expect(await accessibilityViolations()).toStrictEqual([]);
  });

  it.each([
    ['missing_key', 'Backup key missing'],
    ['missing_token', 'Storage token missing or refused'],
    ['storage_unreachable', 'Storage unreachable'],
    ['storage_not_private', 'Storage not private'],
    ['upload_failed', 'Upload failed'],
    ['verification_failed', 'Verification failed'],
  ] as const)(
    '[TRV-46] [TRV-50] [TRV-64] says that the last backup failed for %s by its cause alone, with the newest backup still stored, and no value of the configuration nor name of a file',
    async (failureCause, cause) => {
      await db.insert(backups).values([
        stored(nov(9, 4)),
        stored(nov(16, 4)),
        {
          kind: 'manual',
          status: 'failed',
          startedAt: nov(22, 10),
          finishedAt: nov(22, 10, 1),
          failureCause,
        },
      ]);

      const section = await show();

      expect(section).toHaveTextContent(
        new RegExp(
          [
            '^Backups',
            'Last backupFailedSun 22 Nov 2026, 05:012 days ago',
            'KindOn demand',
            `Cause of the failure${cause}`,
            'Newest stored backupSun 15 Nov 2026, 23:009 days ago',
            'Stored backups2 stored, 8 kept at most$',
          ].join(''),
          'u',
        ),
      );
      expect(await accessibilityViolations()).toStrictEqual([]);
    },
  );

  it('[TRV-50] names no stored backup after a failure when none is stored', async () => {
    await db.insert(backups).values({
      kind: 'weekly',
      status: 'failed',
      startedAt: nov(22, 10),
      failureCause: 'missing_key',
    });

    await show();

    expect(facts()).toStrictEqual([
      ['Last backup', 'FailedSun 22 Nov 2026, 05:003 days ago'],
      ['Kind', 'Scheduled'],
      ['Cause of the failure', 'Backup key missing'],
      ['Stored backups', '0 stored, 8 kept at most'],
    ]);
  });

  it('[TRV-50] dates a backup without an end by its start, and gives no size when it is unknown', async () => {
    await db.insert(backups).values(stored(nov(22, 10), { finishedAt: null, sizeBytes: null }));

    await show();

    expect(facts()).toStrictEqual([
      ['Last backup', 'DoneSun 22 Nov 2026, 05:003 days ago'],
      ['Kind', 'Scheduled'],
      ['Stored backups', '1 stored, 8 kept at most'],
    ]);
  });

  it('[CL-DSN-07] [CL-TRV-04] warns while the register is in doubt, the backup that may still exist counted as stored', async () => {
    await db
      .insert(backups)
      .values([stored(nov(16, 4), { deletionFailedAt: nov(22, 11) }), stored(nov(22, 10))]);

    await show();

    expect(screen.getByRole('status')).toHaveTextContent(IN_DOUBT);
    expect(facts().at(-1)).toStrictEqual(['Stored backups', '2 stored, 8 kept at most']);
    expect(await accessibilityViolations()).toStrictEqual([]);
  });

  it('[IHM-56] says before the first backup what makes it', async () => {
    const section = await show();

    expect(screen.getByRole('heading', { level: 3, name: 'No backup yet' })).toBeVisible();
    expect(section).toHaveTextContent(
      /^BackupsNo backup yetThe scheduled task makes the first one, and so does an update that changes the data structure\.$/u,
    );
    expect(await accessibilityViolations()).toStrictEqual([]);
    assertNoBettingWords(document.body.textContent);
  });

  it('[CL-TRV-04] offers no download of a backup, nor any other action', async () => {
    await db.insert(backups).values(stored(nov(22, 10)));

    await show();

    expect(screen.queryAllByRole('link')).toStrictEqual([]);
    expect(screen.queryAllByRole('button')).toStrictEqual([]);
  });
});
