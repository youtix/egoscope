// The texts that the journal must never hold (DSN-11, TRV-64), as markers that `leaksOf` of
// `journal-audit.ts` searches for: those of the fixtures, and a value for each secret of the
// configuration, with the failures of the real adapters that could write one, and the search
// for them after each operation of the audit.
import { parseServerEnv } from '@/lib/env';
import fixtures from '@data/fixtures/events/journal-audit/world.json';

import {
  AUDIT_OPERATIONS,
  isBackupFailed,
  isPassRun,
  leaksOf,
  requestSeasonGames,
  runOperations,
} from './journal-audit';

import type { AuditWorld, LeakFinding, Marker } from './journal-audit';

/** The marker of a secret, named after its variable, and the whole value that the variable takes. */
export type SecretMarker = Marker & Readonly<{ value: string }>;

/** The marker word of each forbidden text of the fixtures, under the name of what holds it. */
export const FIXTURE_MARKERS: readonly Marker[] = Object.entries(fixtures.markers).map(
  ([name, text]) => ({ name, text }),
);

/**
 * Runs `operations` over `world`, in order, and searches the journal for the markers of the
 * fixtures after each: gives every finding with the operation it follows. An operation that
 * erases an event also erases what the journal held of it (CL-TRV-10), so a search after the
 * last one alone would miss what the owner could read until then (DSN-11).
 */
export async function leaksAfterEach(
  world: AuditWorld,
  operations: typeof AUDIT_OPERATIONS = AUDIT_OPERATIONS,
): Promise<readonly (LeakFinding & Readonly<{ after: string }>)[]> {
  const found: (LeakFinding & Readonly<{ after: string }>)[] = [];
  for (const [name, run] of Object.entries(operations)) {
    await runOperations(world, { [name]: run });
    const leaks = await leaksOf(world.db, FIXTURE_MARKERS);
    found.push(...leaks.map((leak) => ({ after: name, ...leak })));
  }
  return found;
}

const KEY_BYTES = 32;
const TWO_HOURS_MS = 7_200_000;

/**
 * A marker value for each secret variable of `names`, in the first form that its schema accepts:
 * a plain token, a connection string whose password is the marker, on a host that cannot exist,
 * or a key of 32 bytes. Built from the name, so that no value stands in the repository.
 */
export function secretMarkers(names: readonly string[]): readonly SecretMarker[] {
  return names.map((name) => {
    const word = `marker-of-${name}.`;
    const key = Buffer.from(name.padEnd(KEY_BYTES, '-'));
    const url = `postgresql://audit:${word}@database.invalid/audit?sslmode=verify-full`;
    const forms = [
      { text: word, value: word },
      { text: word, value: url },
      ...(['base64url', 'base64'] as const).map((encoding) => {
        const value = key.toString(encoding);
        return { text: value, value };
      }),
    ];
    const accepted = forms.find(({ value }) => parseServerEnv({ [name]: value }).ok);
    if (accepted === undefined) {
      throw new Error(`No marker has the form that ${name} asks for.`);
    }
    return { name, ...accepted };
  });
}

/**
 * Fails, over `world`, a call of the statistics source and one of the backup storage for each
 * status of `statuses`, which `answerWith` makes the network answer: says whether every pass
 * ran and every backup failed. The purge of the first pass calls the storage too, and fails
 * there. No operation of it reads the process database.
 */
export async function isEveryServiceFailed(
  world: AuditWorld,
  statuses: readonly number[],
  answerWith: (status: number) => void,
): Promise<boolean> {
  await requestSeasonGames(world);
  let isFailed = true;
  for (const status of statuses) {
    answerWith(status);
    const isRun = await isPassRun(world);
    isFailed = (await isBackupFailed(world)) && isRun && isFailed;
    world.clock.advance(TWO_HOURS_MS);
  }
  return isFailed;
}
