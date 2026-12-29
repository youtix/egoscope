// What the three files of the guard of the seeds share, and only they import (issue #993):
// the names that a seed knows, from its two registries, and the seed itself. The guard is
// three files so that CI's shards run them at the same time: fixed-point.test.ts takes each
// name of Lot 1 alone, fixed-point-order.test.ts several names in one database, and
// fixed-point-lot2.test.ts the names that wait.
import assert from 'node:assert/strict';

import { scenarios } from './scenarios';
import { applySeed, instanceScenarios } from './seed';
import { DATABASE_TEST_TIMEOUT_MS } from './timeouts';

import type { Database } from '@/lib/db';

/** The lot whose tasks the passes run. */
export const LOT_1 = 1;
const KEY = '188785e9f1';

/** Every name of the two registries. */
export const NAMES: readonly string[] = [...scenarios.keys(), ...instanceScenarios.keys()];

/**
 * The scenarios of Lot 2 that a pass still changes, until F-followups-coherent-seeds-lot2
 * settles them: a name leaves this list with its scenario.
 */
export const LOT_2_WAITING: readonly string[] = [
  'classification-queue-with-incident',
  'detected-events-with-every-mark',
  'player-with-exposure-counts',
  'open-alert-sheet',
  'below-threshold-and-not-covered',
  'closed-sheet-with-outcome',
  'late-and-canceled-sheets',
  'validation-table',
];

/** Every other name, a new one included, which the guard covers without a line of its own. */
export const COVERED: readonly string[] = NAMES.filter((name) => !LOT_2_WAITING.includes(name));

// How many times the limit of a database test a test of several passes may take.
const DATABASE_TESTS_LONG = 4;
/** The time limit of a test that seeds a whole league and runs several passes over it. */
export const PASSES_TIMEOUT_MS = DATABASE_TESTS_LONG * DATABASE_TEST_TIMEOUT_MS;

/** Applies `names` in one seed, the per-caller ones under `KEY`; a refusal is a bug of the test. */
export async function seed(db: Database, names: readonly string[]): Promise<void> {
  const seeded = await applySeed(db, { scenarios: names, instance: KEY });
  assert.ok(seeded.ok, `The seed was refused: ${JSON.stringify(seeded)}`);
}
