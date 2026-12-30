// The installation check (TRV-47; module map §1.10, §2.6): each service checked on its own,
// one plain-English result per service, then the wake plan rewritten and one journal entry.
import 'server-only';

import { randomUUID } from 'node:crypto';

import { backupStorage } from '@/lib/backup-storage';
import { checkStorage } from '@/lib/backups';
import { getDb, ping } from '@/lib/db';
import { activeLot, hostCheck, redact } from '@/lib/env';
import { record } from '@/lib/journal';
import { logger } from '@/lib/log';
import { isLotActive } from '@/lib/navigation';
import { getParams, listRegistry } from '@/lib/params';
import { withQuota } from '@/lib/quotas';
import { runtimeCache } from '@/lib/runtime-cache';
import { computeWakePlan, triggerStatuses } from '@/lib/scheduler';
import { statsSource } from '@/lib/stats-source';
import { formatInstant, now, toEpochMs } from '@/lib/time';
import { writePlan } from '@/lib/wake-plan';
import { sentence } from '@/lib/wording';

import {
  checkLanguageModel,
  checkNewsFeeds,
  checkNotifications,
  limitsInUse,
} from './installation-check-lot2';
import {
  databaseSentence,
  hostSentence,
  statsSourceSentence,
  storageSentence,
} from './installation-check-sentences';
import { registry } from './registry';

import type { Database } from '@/lib/db';
import type { Lot } from '@/lib/env';
import type { ServiceRole } from '@/lib/incidents';
import type { RegistryRow } from '@/lib/params';
import type { LimitKey } from '@/lib/quotas';
import type { CallContext } from '@/lib/stats-source';
import type { EpochMs } from '@/lib/time';

const LOT_2: Lot = 2;

// The time that a port has to answer in, given in its call context (TRV-47).
const CALL_DEADLINE_MS = 20_000;
// The time after which a check is given up, longer than the ports' so that a port answers by
// itself first: it alone bounds the runtime cache and the reads of the database.
const CHECK_LIMIT_MS = 25_000;

const CACHE_KEY_PREFIX = 'installation-check:';
const CACHE_TTL_SECONDS = 60;

/** What the check names: a service by its role, or the host's runtime cache. */
type CheckedService = ServiceRole | 'runtime_cache';

/** The result of one service: its failure comes with sentences that each give a probable cause and what to do. */
export type ServiceCheck = Readonly<{
  service: CheckedService;
  result: 'success' | 'failure';
  /** The sentences to show, its own failure first, then its limits not entered; empty on success. */
  problems: readonly string[];
}>;

/** The answer of the installation check: one result per service, in a fixed order (TRV-47). */
export type InstallationCheck = Readonly<{
  checkedAt: EpochMs;
  services: readonly ServiceCheck[];
}>;

type Problems = readonly string[];

/** The check of one service, which gives its problems; one that needs the database is not made without it. */
type ServiceStep = Readonly<{ service: CheckedService }> &
  (
    | Readonly<{ needsDatabase: false; check: () => Promise<Problems> }>
    | Readonly<{
        needsDatabase: true;
        check: (db: Database, context: CallContext) => Promise<Problems>;
      }>
  );

type Found = Readonly<{ service: CheckedService; problems: Problems }>;

/** What bounded work came to: its value, no answer in time, or a throw. */
type Broken = Readonly<{ kind: 'late' | 'threw' }>;
type Bounded<T> = Readonly<{ kind: 'done'; value: T }> | Broken;

const LATE: Broken = { kind: 'late' };
const THREW: Broken = { kind: 'threw' };

/** The service that a quota limit's key names: `statsSource` of `quotas.statsSource.requestsPerDay`. */
type LimitedService = LimitKey extends `quotas.${infer S}.${string}` ? S : never;

// The role of each service that has quota limits, by its name in their keys.
const ROLE_OF: Readonly<Record<LimitedService, ServiceRole>> = {
  statsSource: 'stats_source',
  workersAi: 'language_model',
  groq: 'language_model',
  database: 'database',
  hosting: 'hosting',
  telegram: 'notifications',
  backupStorage: 'backup_storage',
};

/** Runs `work`; a throw is logged with its step, without any secret, and goes no further (TRV-64). */
async function attempted<T>(step: string, work: () => Promise<T>): Promise<Bounded<T>> {
  try {
    return { kind: 'done', value: await work() };
  } catch (error) {
    logger.error('A step of the installation check threw.', { step, error: redact(error) });
    return THREW;
  }
}

/** Runs `work` for `CHECK_LIMIT_MS` at most: neither a throw nor a missing answer leaves it. */
async function bounded<T>(step: string, work: () => Promise<T>): Promise<Bounded<T>> {
  let timer: NodeJS.Timeout | undefined;
  const limit = new Promise<Broken>((resolve) => {
    timer = setTimeout(resolve, CHECK_LIMIT_MS, LATE);
  });
  const outcome = await Promise.race([attempted(step, work), limit]);
  clearTimeout(timer);
  if (outcome.kind === 'late') {
    logger.error('A step of the installation check did not answer in time.', { step });
  }
  return outcome;
}

/** What the owner reads of a check that gave no result. */
const brokenSentence = ({ kind }: Broken): string =>
  kind === 'late'
    ? sentence('crossCutting.installationCheckTooLong')
    : sentence('crossCutting.installationCheckStopped');

/** The database once it answered, or why it did not: the first check, which others wait for. */
async function openDatabase(): Promise<Readonly<{ db: Database | null; problems: Problems }>> {
  const outcome = await bounded('database', async () => {
    const answered = await ping();
    return answered.ok ? getDb() : answered;
  });
  if (outcome.kind !== 'done') {
    return { db: null, problems: [brokenSentence(outcome)] };
  }
  return outcome.value.ok
    ? { db: outcome.value.db, problems: [] }
    : { db: null, problems: [databaseSentence(outcome.value.error)] };
}

/** Writes a value under a key of this check alone, reads it back and deletes it. */
async function checkRuntimeCache(): Promise<Problems> {
  const cache = runtimeCache();
  const id = randomUUID();
  const key = `${CACHE_KEY_PREFIX}${id}`;
  const written = await cache.set(key, id, CACHE_TTL_SECONDS);
  const read = await cache.get(key);
  const deleted = await cache.delete(key);
  return written.ok && read.ok && read.value === id && deleted.ok
    ? []
    : [sentence('crossCutting.installationCheckRuntimeCache')];
}

async function checkHost(): Promise<Problems> {
  const host = await Promise.resolve(hostCheck());
  return host.ok ? [] : [hostSentence(host.error)];
}

/** Whether the stats source answers: it has no key to check (CA-TRV-15). */
async function checkStatsSource(db: Database, context: CallContext): Promise<Problems> {
  const access = statsSource();
  if (!access.ok) {
    return [sentence('crossCutting.installationCheckStatsSourceUnreadable')];
  }
  const guarded = await withQuota(
    db,
    { service: 'statsSource', estimate: { requests: 1 }, priority: true },
    async () => access.source.checkHealth(context),
  );
  if (!guarded.ok) {
    return [sentence('crossCutting.installationCheckStatsSourceQuota')];
  }
  return guarded.value.ok ? [] : [statsSourceSentence(guarded.value.error)];
}

async function checkBackupStorage(db: Database, context: CallContext): Promise<Problems> {
  const checked = await checkStorage(db, { storage: backupStorage(), context });
  return checked.ok ? [] : [storageSentence(checked)];
}

/** Whether the trigger calls the app, from its last calls, whose names came in a request's header. */
async function checkTrigger(db: Database): Promise<Problems> {
  const params = await getParams(db);
  const { trigger, lastAcceptedAt, callers } = await triggerStatuses(
    now(),
    params.get('scheduler.expectedTickIntervalMinutes'),
  );
  if (trigger === null) {
    return [sentence('crossCutting.installationCheckTriggerUnknown')];
  }
  if (trigger === 'normal') {
    return [];
  }
  if (lastAcceptedAt === null) {
    return [sentence('crossCutting.installationCheckTriggerNeverCalled')];
  }
  const written = (at: EpochMs) => formatInstant(at, params.get('display.timeZone'), 'short');
  const calls = callers.map(
    ({ caller, lastCallAt }) => `${redact(caller)} (${written(lastCallAt)})`,
  );
  return [
    sentence('crossCutting.installationCheckTriggerSilent', {
      date: written(lastAcceptedAt),
      calls: calls.join(', '),
    }),
  ];
}

const LOT_1_CHECKS: readonly ServiceStep[] = [
  { service: 'runtime_cache', needsDatabase: false, check: checkRuntimeCache },
  { service: 'hosting', needsDatabase: false, check: checkHost },
  { service: 'stats_source', needsDatabase: true, check: checkStatsSource },
  { service: 'backup_storage', needsDatabase: true, check: checkBackupStorage },
  { service: 'trigger_service', needsDatabase: true, check: checkTrigger },
];

// The Lot 2 checks of module map 1.10, made after those of Lot 1 and only while Lot 2 is active.
const LOT_2_CHECKS: readonly ServiceStep[] = [
  { service: 'language_model', needsDatabase: true, check: checkLanguageModel },
  { service: 'news_feeds', needsDatabase: true, check: checkNewsFeeds },
  { service: 'notifications', needsDatabase: true, check: checkNotifications },
];

/** The call context of a check that starts now. */
const callContext = (): CallContext => ({
  deadline: toEpochMs(now() + CALL_DEADLINE_MS),
  signal: new AbortController().signal,
});

/** What `step` runs, or null for a check that needs the database while it does not answer. */
function workOf(step: ServiceStep, db: Database | null): (() => Promise<Problems>) | null {
  if (!step.needsDatabase) {
    return step.check;
  }
  return db === null ? null : async () => step.check(db, callContext());
}

/** The checks of `steps`, made at the same time, each within its bounds and in the order given. */
async function runSteps(
  steps: readonly ServiceStep[],
  db: Database | null,
): Promise<readonly Found[]> {
  return Promise.all(
    steps.map(async (step): Promise<Found> => {
      const { service } = step;
      const work = workOf(step, db);
      if (work === null) {
        return { service, problems: [sentence('crossCutting.installationCheckNeedsDatabase')] };
      }
      const outcome = await bounded(service, work);
      return {
        service,
        problems: outcome.kind === 'done' ? outcome.value : [brokenSentence(outcome)],
      };
    }),
  );
}

/**
 * The parameters of the active lot without a value, Groq's only while the chain holds Groq, and
 * what went wrong when they could not be read, a failure of the database's own row; none while
 * the database does not answer.
 */
async function readUnset(
  db: Database | null,
): Promise<Readonly<{ unset: readonly RegistryRow[]; problems: Problems }>> {
  if (db === null) {
    return { unset: [], problems: [] };
  }
  const outcome = await bounded('limits', async () => {
    const rows = await listRegistry(db, activeLot());
    return limitsInUse(
      db,
      rows.filter(({ setting }) => setting?.value === null),
    );
  });
  return outcome.kind === 'done'
    ? { unset: outcome.value, problems: [] }
    : { unset: [], problems: [brokenSentence(outcome)] };
}

/** One sentence per service sheet that gives limits of `service` not entered yet (CL-TRV-12). */
function limitProblems(service: CheckedService, unset: readonly RegistryRow[]): Problems {
  const names = Object.entries(ROLE_OF).filter(([, role]) => role === service);
  const limits = unset.filter(({ key }) =>
    names.some(([name]) => key.startsWith(`quotas.${name}.`)),
  );
  return Array.from(
    Map.groupBy(limits, ({ source }) => source),
    ([sheet, rows]) =>
      sentence('crossCutting.installationCheckLimitsNotEntered', {
        // A label holds a comma, so a semicolon separates two of them.
        parameters: rows.map(({ label }) => label).join('; '),
        sheet,
      }),
  );
}

/** Computes the wake plan again and writes it, as the end of a database pass does (module map §1.9). */
async function rewritePlan(db: Database): Promise<void> {
  const written = await writePlan(await computeWakePlan(db, registry(), now()));
  if (!written.ok) {
    logger.error('The installation check could not write the wake plan.', {
      cause: written.error.kind,
    });
  }
}

/** Writes the one journal entry of the check, in a transaction of its own, without details. */
async function journalCheck(db: Database, services: readonly ServiceCheck[]): Promise<void> {
  const failedCount = services.filter(({ result }) => result === 'failure').length;
  await db.transaction(async (tx) =>
    record(
      tx,
      failedCount === 0
        ? { messageKey: 'installation_check_passed' }
        : { messageKey: 'installation_check_failed', params: { failedCount } },
    ),
  );
}

/**
 * The installation check over the Lot 2 checks of `lot2`, the file's own unless a test gives
 * others: `checkInstallation` says what it does.
 */
export async function checkServices(
  lot2: readonly ServiceStep[] = LOT_2_CHECKS,
): Promise<InstallationCheck> {
  const checkedAt = now();
  const { db, problems } = await openDatabase();
  const [lot1Found, limits] = await Promise.all([runSteps(LOT_1_CHECKS, db), readUnset(db)]);
  const lot2Found = await runSteps(isLotActive(LOT_2) ? lot2 : [], db);
  const database: Found = { service: 'database', problems: [...problems, ...limits.problems] };
  const services = [database, ...lot1Found, ...lot2Found].map((found): ServiceCheck => {
    const all = [...found.problems, ...limitProblems(found.service, limits.unset)];
    return {
      service: found.service,
      result: all.length === 0 ? 'success' : 'failure',
      problems: all,
    };
  });
  if (db !== null) {
    await bounded('wake plan', async () => rewritePlan(db));
    await bounded('journal', async () => journalCheck(db, services));
  }
  return { checkedAt, services };
}

/**
 * The installation check, run at any time (TRV-47, CA-TRV-15; CL-TRV-04, CL-TRV-12): the
 * database first, then at the same time the runtime cache, the host's system variables, the
 * stats source, the backup storage's round trip and the trigger; then, while Lot 2 is active and
 * at the same time, the language model, the news feeds and the Telegram webhook, which it
 * registers. Each service has one result, success or failure with its probable cause and what
 * to do in plain English; a quota limit not entered yet fails the row of its service, Groq's
 * only while the model chain holds Groq. A check that fails, throws or does not answer in time
 * changes no other row, and a check that needs the database is not made while it does not
 * answer. Once every row is known, and only when the database answered, it rewrites the wake
 * plan (module map §1.9), since the registration may have changed how Telegram's updates
 * arrive, and writes one journal entry; it journals no failed call (CL-TRV-31) and opens no
 * incident of its own. The answer, the entry and the log hold no secret (TRV-64). It always
 * answers, and checks no session: the action that calls it does.
 */
export async function checkInstallation(): Promise<InstallationCheck> {
  return checkServices();
}
