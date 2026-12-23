// The content of a preview (IMP-07, IMP-08, IMP-22 to IMP-24, IMP-28, IMP-29): what the owner
// decides on it, its mode, and its composition from the settled events of a result, with
// the spot check, the confirmations that the save asks for and the digests.
import 'server-only';

import { checkLeadsAndLimitations } from '@/lib/ai-exchange';

import {
  drawSample,
  previewDigest,
  sourcesToCheck,
  spotCheckOf,
  textDigest,
} from './preview-sample';

import type { ReplacementScope } from './duplicates';
import type { TypeDistribution } from './preview-distribution';
import type { EventAnswer, PreviewEvent, PreviewEvents, PreviewTally } from './preview-events';
import type { SourceVerdict, SpotCheck } from './preview-sample';
import type { AttachmentOffer, Tied } from './preview-tie';
import type { ImportRow } from './types';
import type {
  ResearchResult,
  ResultTextChecks,
  ResultWarning,
  SplitChoice,
  TruncationRecovery,
} from '@/lib/ai-exchange';
import type { RequestCancellation, RequestDetail } from '@/lib/backtests';
import type { Database } from '@/lib/db';
import type { ParamReader } from '@/lib/params';
import type { CoverageGap, RetainedCoverage, RetainedPeriod } from '@/lib/stats-engine';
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

/** A text pasted from a request, at the instant of its check, with the parameters in force. */
export type Pasted = Readonly<{
  db: Database;
  request: RequestDetail;
  text: string;
  at: EpochMs;
  params: ParamReader;
}>;

/**
 * The mode of the import (IMP-22, IMP-28, IMP-29): a first import unless the player has
 * historical events in the retained coverage, when the owner's choice holds, addition by
 * default.
 */
export function modesOf(
  scope: ReplacementScope,
  chosen: NonNullable<CheckDecisions['mode']> = 'addition',
): Readonly<{ mode: ImportMode; offeredModes: readonly ImportMode[] }> {
  return scope.deletedCount > 0
    ? { mode: chosen, offeredModes: ['addition', 'replacement'] }
    : { mode: 'first_import', offeredModes: ['first_import'] };
}

/** What a preview is built from, once its events are settled. */
export type Settled = Readonly<{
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
export function previewOf(settled: Settled): Preview {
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
