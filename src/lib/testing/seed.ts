import { err, ok } from '@/lib/result';

import { ownArticleFate } from './instances/own-article-fate';
import { ownBacktestBlock } from './instances/own-backtest-block';
import { ownBereavementEvent } from './instances/own-bereavement-event';
import { ownBereavementRequestToDo } from './instances/own-bereavement-request-to-do';
import { ownCopiedRequests } from './instances/own-copied-requests';
import { ownDetectionJournal } from './instances/own-detection-journal';
import { ownDetectionRequest } from './instances/own-detection-request';
import { ownDirectoryIdentity } from './instances/own-directory-identity';
import { ownEventsToReview } from './instances/own-events-to-review';
import { ownJournalEntries } from './instances/own-journal-entries';
import { ownLot2EventEverywhere } from './instances/own-lot2-event-everywhere';
import { ownPlayerDetectedBlock } from './instances/own-player-detected-block';
import { ownPlayerToDelete } from './instances/own-player-to-delete';
import { ownPlayerWithCases } from './instances/own-player-with-cases';
import { ownProfiledPlayer } from './instances/own-profiled-player';
import { ownRemappablePlayer } from './instances/own-remappable-player';
import { ownRequestToDo } from './instances/own-request-to-do';
import { ownRequestToEdit } from './instances/own-request-to-edit';
import { ownTypeOccurrences } from './instances/own-type-occurrences';
import { ownTypeToEdit } from './instances/own-type-to-edit';
import { ownTypeToModify } from './instances/own-type-to-modify';
import { ownTypeToReject } from './instances/own-type-to-reject';
import { ownTypeToSplit } from './instances/own-type-to-split';
import { ownTypeToWithdraw } from './instances/own-type-to-withdraw';
import { ownTypesToMerge } from './instances/own-types-to-merge';
import { ownTypesToValidate } from './instances/own-types-to-validate';
import { loadReferenceData, scenarios, underSeedLock } from './scenarios';

import type { InstanceKey, InstanceScenario, JsonValue } from './instance-scenario';
import type { Scenario, SeedError } from './scenarios';
import type { Database } from '@/lib/db';
import type { Result } from '@/lib/result';

/**
 * The per-caller scenarios by name, each a file of src/lib/testing/instances/: one line per
 * scenario, in name order. A task adds its own line, and touches no other. Every name
 * starts with `own-`, which no shared scenario's does, so that the two registries never
 * share a name.
 */
export const instanceScenarios: ReadonlyMap<string, InstanceScenario<JsonValue>> = new Map<
  string,
  InstanceScenario<JsonValue>
>([
  ['own-article-fate', ownArticleFate],
  ['own-backtest-block', ownBacktestBlock],
  ['own-bereavement-event', ownBereavementEvent],
  ['own-bereavement-request-to-do', ownBereavementRequestToDo],
  ['own-copied-requests', ownCopiedRequests],
  ['own-detection-journal', ownDetectionJournal],
  ['own-detection-request', ownDetectionRequest],
  ['own-directory-identity', ownDirectoryIdentity],
  ['own-events-to-review', ownEventsToReview],
  ['own-journal-entries', ownJournalEntries],
  ['own-lot2-event-everywhere', ownLot2EventEverywhere],
  ['own-player-detected-block', ownPlayerDetectedBlock],
  ['own-player-to-delete', ownPlayerToDelete],
  ['own-player-with-cases', ownPlayerWithCases],
  ['own-profiled-player', ownProfiledPlayer],
  ['own-remappable-player', ownRemappablePlayer],
  ['own-request-to-do', ownRequestToDo],
  ['own-request-to-edit', ownRequestToEdit],
  ['own-type-occurrences', ownTypeOccurrences],
  ['own-type-to-edit', ownTypeToEdit],
  ['own-type-to-modify', ownTypeToModify],
  ['own-type-to-reject', ownTypeToReject],
  ['own-type-to-split', ownTypeToSplit],
  ['own-type-to-withdraw', ownTypeToWithdraw],
  ['own-types-to-merge', ownTypesToMerge],
  ['own-types-to-validate', ownTypesToValidate],
]);

/** What `/api/test/seed` asks: the scenarios to apply, and the key of the test's instance. */
export type SeedRequest = Readonly<{
  scenarios: readonly string[];
  instance?: InstanceKey | undefined;
}>;

/** What a seed applied, and what each per-caller scenario wrote, by name. */
export type Seeded = Readonly<{
  applied: readonly string[];
  written: Readonly<Record<string, JsonValue>>;
}>;

/** Why a seed that names per-caller scenarios wrote nothing. */
export type InstanceRefusal =
  | Readonly<{ kind: 'instance_required'; names: readonly string[] }>
  | Readonly<{ kind: 'instance_exists'; instance: InstanceKey; names: readonly string[] }>;

/** The scenarios that a seed knows by name: the shared ones, and the per-caller ones. */
type Registries = Readonly<{
  shared: ReadonlyMap<string, Scenario>;
  instances: ReadonlyMap<string, InstanceScenario<JsonValue>>;
}>;

// What a seed knows unless a test gives its own: every world, and every per-caller scenario.
const REGISTRIES: Registries = { shared: scenarios, instances: instanceScenarios };

/** A per-caller scenario named in a seed, under the seed's key. */
type OwnStep = Readonly<{
  kind: 'instance';
  name: string;
  scenario: InstanceScenario<JsonValue>;
  key: InstanceKey;
}>;

/** A name of a seed as the seed runs it. */
type Step = Readonly<{ kind: 'shared'; name: string; scenario: Scenario }> | OwnStep;

/**
 * The steps of `request`, in its order, or why the seed refuses it before it opens its
 * transaction: a name that neither registry holds, then a per-caller name without a key.
 */
function stepsOf(
  request: SeedRequest,
  { shared, instances }: Registries,
): Result<readonly Step[], SeedError | InstanceRefusal> {
  const steps: Step[] = [];
  const unknown: string[] = [];
  const keyless: string[] = [];
  for (const name of request.scenarios) {
    const own = instances.get(name);
    const common = shared.get(name);
    if (own !== undefined && request.instance !== undefined) {
      steps.push({ kind: 'instance', name, scenario: own, key: request.instance });
    } else if (own !== undefined) {
      keyless.push(name);
    } else if (common === undefined) {
      unknown.push(name);
    } else {
      steps.push({ kind: 'shared', name, scenario: common });
    }
  }
  if (unknown.length > 0) {
    return err({ kind: 'unknown_scenarios', names: unknown });
  }
  return keyless.length > 0 ? err({ kind: 'instance_required', names: keyless }) : ok(steps);
}

/**
 * The per-caller steps of `steps` whose instance the seed would write twice, each once, in
 * the order of their first appearance: those named twice, and those whose instance exists.
 */
async function takenInstances(tx: Database, steps: readonly Step[]): Promise<readonly OwnStep[]> {
  const own = steps.filter((step): step is OwnStep => step.kind === 'instance');
  const names = own.map(({ name }) => name);
  const taken: OwnStep[] = [];
  for (const [index, step] of own.entries()) {
    const isFirst = names.indexOf(step.name) === index;
    const isNamedAgain = names.lastIndexOf(step.name) !== index;
    if (isFirst && (isNamedAgain || (await step.scenario.exists(tx, step.key)))) {
      taken.push(step);
    }
  }
  return taken;
}

/** Runs `steps` in their order, each once the one before it has ended, and gives what the per-caller ones wrote, by name. */
async function runSteps(tx: Database, steps: readonly Step[]): Promise<Record<string, JsonValue>> {
  const written: Record<string, JsonValue> = {};
  for (const step of steps) {
    if (step.kind === 'instance') {
      written[step.name] = await step.scenario.write(tx, step.key);
    } else {
      await step.scenario(tx);
    }
  }
  return written;
}

/**
 * Applies a seed (TRV-76): what `/api/test/seed` does to the in-memory database of the
 * hermetic server. Refuses, writing nothing, (a) a name that neither registry holds,
 * `unknown_scenarios`; (b) a per-caller name without a key, `instance_required`; (c) under
 * the seed lock, before the reference data and before any write, a per-caller scenario
 * whose instance exists under the key or that the request names twice, `instance_exists`,
 * each name once, in the order of their first appearance. Otherwise loads the reference
 * data, then runs every name in the order given, each once the one before it has ended: a
 * shared scenario as `applyScenarios` does, the key changing nothing for it, and a
 * per-caller one under the key, its answer recorded under its name. `registries` holds
 * the scenarios by name, those of every world and of src/lib/testing/instances/ unless a
 * test gives its own.
 */
export async function applySeed(
  db: Database,
  request: SeedRequest,
  registries: Registries = REGISTRIES,
): Promise<Result<Seeded, SeedError | InstanceRefusal>> {
  const steps = stepsOf(request, registries);
  if (!steps.ok) {
    return steps;
  }
  return underSeedLock(db, async (tx): Promise<Result<Seeded, InstanceRefusal>> => {
    const [first, ...others] = await takenInstances(tx, steps.value);
    if (first !== undefined) {
      const names = [first, ...others].map(({ name }) => name);
      return err({ kind: 'instance_exists', instance: first.key, names });
    }
    await loadReferenceData(tx);
    const written = await runSteps(tx, steps.value);
    return ok({ applied: request.scenarios, written });
  });
}
