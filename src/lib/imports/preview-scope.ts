// The scope of a research result tied to its request (IMP-10 to IMP-17, IMP-30, CL-IMP-21,
// CL-IMP-35, CA-TAX-15, CA-TAX-16): the checks of its events against the whole taxonomy,
// the requested types and periods and the parameters in force, and the coverage it retains.
import 'server-only';

import { checkEvents } from '@/lib/ai-exchange';
import { firstNbaGame } from '@/lib/games';
import { cleanLink, retainedCoverage } from '@/lib/stats-engine';
import { checkFacts } from '@/lib/taxonomy';
import { toIsoDate } from '@/lib/time';

import type { EventCheck, ResearchResult, SplitChoice, TaxonomyType } from '@/lib/ai-exchange';
import type { RequestDetail } from '@/lib/backtests';
import type { Database } from '@/lib/db';
import type { ParamReader } from '@/lib/params';
import type { PlannedType, RetainedCoverage } from '@/lib/stats-engine';
import type { EpochMs } from '@/lib/time';

/** What the scope of a result is judged with: the request, the instant of the check and the parameters in force. */
export type ScopeInput = Readonly<{
  db: Database;
  request: RequestDetail;
  at: EpochMs;
  params: ParamReader;
}>;

/** The checks of the events of a result and the coverage it retains. */
export type Scoped = Readonly<{ coverage: RetainedCoverage; checks: readonly EventCheck[] }>;

/**
 * The types that the request still asks for and that the taxonomy withdrew outside any
 * merge or split since (TAX-31, CA-TAX-16).
 */
function withdrawnSince(
  request: RequestDetail,
  taxonomy: readonly TaxonomyType[],
): ReadonlySet<string> {
  const notValidated = new Set(
    taxonomy
      .filter((fact) => fact.standing === 'research' && fact.status !== 'validated')
      .map(({ id }) => id),
  );
  return new Set(
    request.types
      .filter(({ eventTypeId, isRequested }) => isRequested && notValidated.has(eventTypeId))
      .map(({ eventTypeId }) => eventTypeId),
  );
}

/** What the scope of a result depends on: the whole taxonomy and his first NBA game, if known. */
type ScopeFacts = Readonly<{
  taxonomy: readonly TaxonomyType[];
  firstNbaGameOn: string | undefined;
}>;

/**
 * The coverage that the result retains (IMP-10, CL-IMP-35, CA-TAX-16): of the request's
 * planned types, a requested type withdrawn since left out, as from the declared types, so
 * that a replacement leaves its saved events as they are. Any other declared type outside
 * the request, whatever its status, is ignored with the warning of IMP-10.
 */
function retainedCoverageOf(
  request: RequestDetail,
  result: ResearchResult,
  { taxonomy, firstNbaGameOn }: ScopeFacts,
): RetainedCoverage {
  const withdrawn = withdrawnSince(request, taxonomy);
  const planned = request.types
    .filter(({ eventTypeId }) => !withdrawn.has(eventTypeId))
    .map((type): PlannedType => ({
      eventTypeId: type.eventTypeId,
      periodStartOn: type.periodStartOn === null ? undefined : toIsoDate(type.periodStartOn),
      periodEndOn: toIsoDate(type.periodEndOn),
      isRequested: type.isRequested,
    }));
  const declared = {
    coveredTypes: result.coveredTypes.filter((typeId) => !withdrawn.has(typeId)),
    startOn: toIsoDate(result.coveredPeriod.startOn),
    endOn: toIsoDate(result.coveredPeriod.endOn),
  };
  const firstOn = firstNbaGameOn === undefined ? undefined : toIsoDate(firstNbaGameOn);
  return retainedCoverage(planned, declared, firstOn);
}

/**
 * The checks of the events of a result tied to `request` (IMP-10 to IMP-17, IMP-30,
 * CL-IMP-21, CA-TAX-15, CA-TAX-16), with the coverage it retains: each requested type,
 * a type that a reduction took out being none, judged over its period, a period from his
 * first NBA game starting on that game's date once known and on the declared start until
 * then, under the sheet version of the request's prompt, against the whole taxonomy, so
 * that an event of a type merged since the request goes to its surviving type and one of
 * a known type outside the request is ignored; with `events.maxDescriptionLength`,
 * `backtests.maxSourcesPerEvent`, `imports.maxSourceLeadDays`,
 * `imports.disallowedSourceDomains` and the instant of the check, after which no source
 * may be published.
 */
export async function scopedChecks(
  { db, request, at, params }: ScopeInput,
  result: ResearchResult,
  splitChoices: readonly SplitChoice[],
): Promise<Scoped> {
  const taxonomy = await checkFacts(db);
  const first = await firstNbaGame(db, request.player.id);
  const firstNbaGameOn = first?.firstNbaGameOn;
  const requestedTypes = request.types
    .filter(({ isRequested }) => isRequested)
    .map((type) => ({
      id: type.eventTypeId,
      period: {
        startOn: type.periodStartOn ?? firstNbaGameOn ?? result.coveredPeriod.startOn,
        endOn: type.periodEndOn,
      },
      sheetVersion: type.sheetVersionNumber,
    }));
  const checks = checkEvents(result.events, {
    taxonomy,
    requestedTypes,
    coveredTypes: result.coveredTypes,
    declaredPeriod: result.coveredPeriod,
    firstNbaGameOn,
    splitChoices,
    maxDescriptionLength: params.get('events.maxDescriptionLength'),
    maxSourcesPerEvent: params.get('backtests.maxSourcesPerEvent'),
    maxSourceLeadDays: params.get('imports.maxSourceLeadDays'),
    sourceRules: {
      cleanLink,
      disallowedDomains: params.get('imports.disallowedSourceDomains'),
      checkedAt: at,
    },
  });
  return { coverage: retainedCoverageOf(request, result, { taxonomy, firstNbaGameOn }), checks };
}
