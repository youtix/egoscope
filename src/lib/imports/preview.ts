// The check of a pasted research result and its preview (IMP-02 to IMP-29, IMP-37).
import 'server-only';

import { checkEvents, checkLeadsAndLimitations } from '@/lib/ai-exchange';
import { get } from '@/lib/backtests';
import { firstNbaGame } from '@/lib/games';
import { record } from '@/lib/journal';
import { getParams } from '@/lib/params';
import { err, ok } from '@/lib/result';
import { cleanLink, retainedCoverage } from '@/lib/stats-engine';
import { checkFacts } from '@/lib/taxonomy';
import { now, toIsoDate } from '@/lib/time';

import { replacementScope } from './duplicates';
import { previewEvents } from './preview-events';
import {
  drawSample,
  previewDigest,
  sourcesToCheck,
  spotCheckOf,
  textDigest,
} from './preview-sample';
import { readAndTie } from './preview-tie';

import type { ReplacementScope } from './duplicates';
import type {
  EventAnswer,
  PreviewEvent,
  PreviewEvents,
  PreviewTally,
  TypeDistribution,
} from './preview-events';
import type { SourceVerdict, SpotCheck } from './preview-sample';
import type { AttachmentOffer, Tied, TieRefusal } from './preview-tie';
import type { ImportRow } from './types';
import type {
  EventCheck,
  ResearchResult,
  ResultTextChecks,
  ResultWarning,
  SplitChoice,
  TaxonomyType,
  TruncationRecovery,
} from '@/lib/ai-exchange';
import type { RequestCancellation, RequestDetail } from '@/lib/backtests';
import type { Database } from '@/lib/db';
import type { ParamReader } from '@/lib/params';
import type { Result } from '@/lib/result';
import type {
  CoverageGap,
  PlannedType,
  RetainedCoverage,
  RetainedPeriod,
} from '@/lib/stats-engine';
import type { EpochMs } from '@/lib/time';

/** The mode of an import, the glossary's `ImportMode` (IMP-22, IMP-28, IMP-29). */
export type ImportMode = ImportRow['mode'];

/**
 * What the owner decided on a preview so far: the mode he chose, when two are offered;
 * his split choices, his answers on possible duplicates and duplicates, the events he
 * does not record as sensitive data, and his verdicts on the drawn sources.
 */
export type CheckDecisions = Readonly<{
  mode: 'addition' | 'replacement' | undefined;
  splitChoices: readonly SplitChoice[];
  answers: readonly EventAnswer[];
  declined: readonly number[];
  verdicts: readonly SourceVerdict[];
}>;

/** What `check` takes: the request the result is pasted from, the pasted text and the owner's decisions. */
export type CheckInput = Readonly<{ requestId: number; text: string; decisions: CheckDecisions }>;

/**
 * A confirmation that the save asks for on its own (IMP-07, IMP-08, IMP-24, IMP-29): to
 * import into a canceled request, to replace, to save without the refused events, to
 * attach a result whose reference does not designate the request.
 */
export type Confirmation = 'canceled_request' | 'replacement' | 'partial_import' | 'attachment';

/**
 * The preview of a research result (IMP-22): the request with its cancellation; the offer
 * to attach the result; the format version; the mode and the modes offered; the retained
 * coverage and its gaps; what a replacement deletes; the whole-result warnings; each
 * event with its outcome; the tally, "no new event" for an addition that adds none, and
 * the distribution by type and season; the spot check; the leads and the limitations;
 * what a recovered cut says; the confirmations that the save asks for; and the digests.
 */
export type Preview = Readonly<{
  request: Pick<RequestDetail, 'id' | 'reference' | 'status' | 'player'>;
  cancellation: RequestCancellation | null;
  attachment: AttachmentOffer | null;
  formatVersion: ResearchResult['formatVersion'];
  mode: ImportMode;
  offeredModes: readonly ImportMode[];
  coverage: Readonly<{
    retainedPeriods: readonly RetainedPeriod[];
    coverageGaps: readonly CoverageGap[];
  }>;
  replacement: Readonly<{ deletedCount: number; correctedCount: number }> | null;
  resultWarnings: readonly ResultWarning[];
  events: readonly PreviewEvent[];
  tally: PreviewTally;
  noNewEvent: boolean;
  distribution: readonly TypeDistribution[];
  spotCheck: SpotCheck;
  leadsAndLimitations: ResultTextChecks;
  recovery: TruncationRecovery | undefined;
  confirmations: readonly Confirmation[];
  textDigest: string;
  digest: string;
}>;

/**
 * Why there is no preview: the request is no request's, or the result is refused whole
 * (IMP-02, IMP-04 to IMP-07, IMP-09), with its blocking errors, the warnings found, what
 * the owner may open instead and what a recovered cut says.
 */
export type CheckRefusal =
  Readonly<{ kind: 'request_not_found' }> | (Readonly<{ kind: 'result_refused' }> & TieRefusal);

type Checked = Result<Preview, CheckRefusal>;

/** A text pasted from a request, at the instant of its check, with the parameters in force. */
type Pasted = Readonly<{
  db: Database;
  request: RequestDetail;
  text: string;
  at: EpochMs;
  params: ParamReader;
}>;

/**
 * Journals a result refused whole (IMP-31, CL-IMP-33, DSN-11): one entry of the request,
 * with the kind of its first blocking error and the UTF-8 size of the text, nothing of
 * its content.
 */
async function refuse({ db, request, text }: Pasted, refusal: TieRefusal): Promise<Checked> {
  const [first] = refusal.errors;
  if (first === undefined) {
    throw new Error('A result refused whole has a blocking error.');
  }
  const sizeBytes = Buffer.byteLength(text, 'utf8');
  await db.transaction(async (tx) => {
    await record(tx, {
      messageKey: 'import_refused',
      backtestRequestId: request.id,
      params: { refusal: first.kind, sizeBytes },
    });
  });
  return err({ kind: 'result_refused', ...refusal });
}

/** Whether the taxonomy withdrew a type outside any merge or split since the request (TAX-31, CA-TAX-16). */
function isWithdrawn(typeId: string, taxonomy: readonly TaxonomyType[]): boolean {
  const fact = taxonomy.find(({ id }) => id === typeId);
  return fact?.standing === 'research' && fact.status !== 'validated';
}

/** What the scope of a result depends on: the whole taxonomy and his first NBA game, if known. */
type ScopeFacts = Readonly<{
  taxonomy: readonly TaxonomyType[];
  firstNbaGameOn: string | undefined;
}>;

/**
 * The coverage that the result retains (IMP-10, CL-IMP-35, CA-TAX-16): of the request's
 * planned types, a type withdrawn since the request left out, as from the declared types,
 * so that a replacement leaves its saved events as they are.
 */
function retainedCoverageOf(
  request: RequestDetail,
  result: ResearchResult,
  { taxonomy, firstNbaGameOn }: ScopeFacts,
): RetainedCoverage {
  const planned = request.types
    .filter(({ eventTypeId }) => !isWithdrawn(eventTypeId, taxonomy))
    .map((type): PlannedType => ({
      eventTypeId: type.eventTypeId,
      periodStartOn: type.periodStartOn === null ? undefined : toIsoDate(type.periodStartOn),
      periodEndOn: toIsoDate(type.periodEndOn),
      isRequested: type.isRequested,
    }));
  const declared = {
    coveredTypes: result.coveredTypes.filter((typeId) => !isWithdrawn(typeId, taxonomy)),
    startOn: toIsoDate(result.coveredPeriod.startOn),
    endOn: toIsoDate(result.coveredPeriod.endOn),
  };
  const firstOn = firstNbaGameOn === undefined ? undefined : toIsoDate(firstNbaGameOn);
  return retainedCoverage(planned, declared, firstOn);
}

/**
 * The checks of the events of a tied result (IMP-10 to IMP-17, IMP-30, CL-IMP-21): each
 * requested type judged over its period, a period from his first NBA game starting on
 * that game's date once known and on the declared start until then, under the sheet
 * version of the request's prompt, against the whole taxonomy; with the retained coverage.
 */
async function eventChecksOf(
  { db, request, at, params }: Pasted,
  { result }: Tied,
  splitChoices: CheckDecisions['splitChoices'],
): Promise<Readonly<{ coverage: RetainedCoverage; checks: readonly EventCheck[] }>> {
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

/**
 * The mode of the import (IMP-22, IMP-28, IMP-29): a first import unless the player has
 * historical events in the retained coverage, when the owner's choice holds, addition by
 * default.
 */
function modesOf(
  scope: ReplacementScope,
  chosen: NonNullable<CheckDecisions['mode']> = 'addition',
): Readonly<{ mode: ImportMode; offeredModes: readonly ImportMode[] }> {
  return scope.deletedCount > 0
    ? { mode: chosen, offeredModes: ['addition', 'replacement'] }
    : { mode: 'first_import', offeredModes: ['first_import'] };
}

/** What a preview is built from, once its events are settled. */
type Settled = Readonly<{
  pasted: Pasted;
  tied: Tied;
  coverage: RetainedCoverage;
  modes: ReturnType<typeof modesOf>;
  replacement: ReplacementScope | null;
  previewed: PreviewEvents;
  verdicts: CheckDecisions['verdicts'];
}>;

/**
 * The preview of a settled result (IMP-07, IMP-08, IMP-22 to IMP-24, IMP-29, CL-IMP-26):
 * the spot check of the sources drawn among the events to add, the leads and the
 * limitations, the confirmations that the save asks for on their own, and the digest of
 * the whole, which changes with anything the preview says.
 */
function previewOf(settled: Settled): Preview {
  const { pasted, tied, coverage, modes, replacement, previewed } = settled;
  const { request, text, params } = pasted;
  const { mode } = modes;
  const { events, tally } = previewed;
  const digest = textDigest(text);
  const sample = drawSample(digest, sourcesToCheck(events), params.get('imports.spotCheckSources'));
  const leadsAndLimitations = checkLeadsAndLimitations(
    tied.result,
    tied.requestedIds,
    params.get('events.maxDescriptionLength'),
  );
  const needs: readonly (readonly [boolean, Confirmation])[] = [
    [request.status === 'canceled', 'canceled_request'],
    [mode === 'replacement', 'replacement'],
    [tally.refused > 0, 'partial_import'],
    [tied.tie.attachment !== null, 'attachment'],
  ];
  const content = {
    request: {
      id: request.id,
      reference: request.reference,
      status: request.status,
      player: request.player,
    },
    cancellation: request.cancellation,
    attachment: tied.tie.attachment,
    formatVersion: tied.result.formatVersion,
    ...modes,
    coverage: { retainedPeriods: coverage.retainedPeriods, coverageGaps: coverage.coverageGaps },
    replacement: replacement && {
      deletedCount: replacement.deletedCount,
      correctedCount: replacement.correctedCount,
    },
    resultWarnings: [
      ...tied.resultWarnings,
      ...coverage.resultWarnings,
      ...tied.tie.warnings,
      ...leadsAndLimitations.warnings,
    ],
    ...previewed,
    noNewEvent: mode === 'addition' && tally.added === 0,
    spotCheck: spotCheckOf(sample, settled.verdicts),
    leadsAndLimitations,
    recovery: tied.recovery,
    confirmations: needs.filter(([isNeeded]) => isNeeded).map(([, confirmation]) => confirmation),
    textDigest: digest,
  };
  return { ...content, digest: previewDigest(digest, content) };
}

/**
 * Checks a research result pasted from the request `requestId` and builds its preview
 * (IMP-02 to IMP-29, IMP-37, BKT-28, CL-IMP-17, CL-IMP-20, CL-IMP-27, CL-IMP-32, CL-IMP-33,
 * CL-IMP-36, CL-BKT-20, CA-IMP-03, CA-IMP-11, CA-IMP-16, CA-TAX-15, CA-TAX-16). A text too
 * large, unreadable or not tied to the request and its player is refused whole, with one
 * journal entry `import_refused` that holds the refusal's kind and the size. Otherwise
 * the events are checked, compared with the earlier ones and his saved historical events,
 * and counted under the mode, with the spot check drawn from the text and the digest that
 * the save compares. Nothing else is stored.
 */
export async function check(
  db: Database,
  { requestId, text, decisions }: CheckInput,
): Promise<Checked> {
  const at = now();
  const request = await get(db, requestId, at);
  if (request === null) {
    return err({ kind: 'request_not_found' });
  }
  const pasted: Pasted = { db, request, text, at, params: await getParams(db) };
  const tied = await readAndTie(db, request, {
    text,
    maxMegabytes: pasted.params.get('imports.maxPastedTextMegabytes'),
  });
  if (!tied.ok) {
    return refuse(pasted, tied.error);
  }
  const { coverage, checks } = await eventChecksOf(pasted, tied.value, decisions.splitChoices);
  const scope = await replacementScope(db, request.player.id, coverage.retainedPeriods);
  const modes = modesOf(scope, decisions.mode);
  const replacement = modes.mode === 'replacement' ? scope : null;
  const previewed = await previewEvents(db, {
    playerId: request.player.id,
    checks,
    answers: decisions.answers,
    declined: decisions.declined,
    replacement,
  });
  const { verdicts } = decisions;
  return ok(
    previewOf({ pasted, tied: tied.value, coverage, modes, replacement, previewed, verdicts }),
  );
}
