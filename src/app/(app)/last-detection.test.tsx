import { render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';

import { createTestDatabase } from '@/lib/db';
import {
  DATABASE_TEST_TIMEOUT_MS,
  insertCollectionRun,
  insertDetectionRun,
  noQueryDatabase,
} from '@/lib/testing';
import { DefinitionList } from '@/lib/ui';

import type { Database } from '@/lib/db';

const OLDEST = new Date(Date.UTC(2026, 10, 22, 6));
const NEWEST = new Date(Date.UTC(2026, 10, 24, 14));
const MIDDLE = new Date(Date.UTC(2026, 10, 23, 6));

/** The function of a build that serves `lot`, which reads the lot when it loads. */
async function detectionOfLot(lot: '1' | '2') {
  vi.stubEnv('EGOSCOPE_LOT', lot);
  vi.resetModules();
  const { lastDetection } = await import('./last-detection');
  return lastDetection;
}

/** The fact of a Lot 2 build over `db`, rendered in its list under the zone `zone`. */
async function shown(db: Database, zone: string) {
  const lastDetection = await detectionOfLot('2');
  return render(<DefinitionList items={await lastDetection(db, zone)} />);
}

/** A run of the detection journal of the task `taskKey`, started at `startedAt`. */
async function journalRun(
  db: Database,
  startedAt: Date,
  taskKey: 'detection' | 'classification-resume' = 'detection',
): Promise<void> {
  const run = await insertCollectionRun(db, { overrides: { taskKey, startedAt } });
  await insertDetectionRun(db, { taskRunId: run.id });
}

describe('lastDetection', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  let db: Database;

  beforeEach(async () => {
    const database = await createTestDatabase();
    onTestFinished(database.close);
    db = database.db;
  }, DATABASE_TEST_TIMEOUT_MS);

  it('[IHM-19] gives no fact, and reads nothing, while the build serves Lot 1', async () => {
    const lastDetection = await detectionOfLot('1');
    const refusing = noQueryDatabase();

    await expect(lastDetection(refusing.db, 'Asia/Tokyo')).resolves.toStrictEqual([]);
    expect(refusing.attempts()).toStrictEqual([]);
  });

  it('[IHM-19] says "Never" before any detection run', async () => {
    await shown(db, 'Asia/Tokyo');

    expect(screen.getByRole('term')).toHaveTextContent(/^Last detection$/u);
    expect(screen.getByRole('definition')).toHaveTextContent(/^Never$/u);
  });

  it('[IHM-19] [CL-IHM-04] gives the start of the newest run, whatever its task, in the short form and in the zone given', async () => {
    await journalRun(db, OLDEST);
    await journalRun(db, NEWEST, 'classification-resume');
    await journalRun(db, MIDDLE);

    const view = await shown(db, 'Asia/Tokyo');

    expect(screen.getByRole('definition')).toHaveTextContent(/^Tue 24 Nov 2026, 23:00$/u);

    view.unmount();
    await shown(db, 'America/New_York');

    expect(screen.getByRole('definition')).toHaveTextContent(/^Tue 24 Nov 2026, 09:00$/u);
  });
});
