'use client';

import { Card, Notice } from '@/lib/ui';
import { formatCount, sentence } from '@/lib/wording';

import {
  BlockingErrors,
  CorrectionMessage,
  RecoveryNotice,
  RequestOffer,
  ResultWarnings,
} from './preview-problems';
import { PreviewSummary } from './preview-summary';

import type { ImportPaths } from './preview-problems';
import type { MessageContext, ReadResultOutcome, ResearchResult } from '@/lib/ai-exchange';
import type { CheckRefusal, Preview } from '@/lib/imports';
import type { Result } from '@/lib/result';
import type { ReactNode } from 'react';

/** A result refused whole, the refusal of a check that the preview shows. */
type ResultRefusal = Extract<CheckRefusal, Readonly<{ kind: 'result_refused' }>>;

export type PreviewViewProps = Readonly<{
  /** What the check of the pasted text answers, for a request that exists. */
  checked: Result<Preview, ResultRefusal>;
  /** The reading of the pasted text; null for a text over the size limit, which nobody reads. */
  reading: ReadResultOutcome | null;
  /** The correction message for the research AI; undefined when it has nothing to correct. */
  correctionText: string | undefined;
  /** The value of `imports.maxSourceLeadDays`, which the messages of the import name. */
  maxSourceLeadDays: number;
  /** The owner's time zone, in which the dates of the requests read. */
  timeZone: string;
  importPaths: ImportPaths;
}>;

type PartProps = Omit<PreviewViewProps, 'checked' | 'maxSourceLeadDays'> &
  Readonly<{ context: MessageContext }>;

/** The result that a preview is made from; a preview without it is a bug of the caller. */
function resultRead(reading: ReadResultOutcome | null): ResearchResult {
  if (reading?.ok !== true) {
    throw new Error('A preview comes with the reading of its result.');
  }
  return reading.result;
}

/** The correction message, when there is one (IMP-21, IHM-43). */
function Correction({ text }: Readonly<{ text: string | undefined }>): ReactNode {
  return text === undefined ? null : <CorrectionMessage text={text} />;
}

/**
 * A result refused whole, of which nothing is saved (IMP-09, IHM-29): its blocking errors,
 * what the owner may open instead, its warnings, then the correction message. What the
 * recovery of a cut says of it stays out, since nothing of it can be saved.
 */
function RefusedResult({
  refusal,
  correctionText,
  context,
  timeZone,
  importPaths,
}: PartProps & Readonly<{ refusal: ResultRefusal }>): ReactNode {
  const { errors, offer, resultWarnings } = refusal;
  return (
    <Card title={sentence('imports.resultRefused')}>
      <BlockingErrors errors={errors} context={context} />
      {offer !== null && (
        <RequestOffer offer={offer} importPaths={importPaths} timeZone={timeZone} />
      )}
      {resultWarnings.length > 0 && (
        <ResultWarnings warnings={resultWarnings} context={context} isOpen />
      )}
      <Correction text={correctionText} />
    </Card>
  );
}

/**
 * The preview of a result (IMP-22): the recovery of a cut one, the advice to correct the
 * refused events first (IMP-24) and the correction message, then the summary, then the
 * detail, folded.
 */
function CheckedResult({
  preview,
  reading,
  correctionText,
  context,
}: PartProps & Readonly<{ preview: Preview }>): ReactNode {
  const { recovery, resultWarnings, tally } = preview;
  const { player, coveredPeriod } = resultRead(reading);
  return (
    <>
      {recovery !== undefined && (
        <RecoveryNotice recovery={recovery} coveredPeriod={coveredPeriod} />
      )}
      {tally.refused > 0 && (
        <Notice
          tone="warning"
          message={sentence('imports.correctFirst', { k: formatCount(tally.refused) })}
        />
      )}
      <Correction text={correctionText} />
      <PreviewSummary preview={preview} resultPlayerName={player.name} />
      {/* Slot "coverage": the retained coverage, its gaps and the distribution. */}
      {resultWarnings.length > 0 && (
        <Card>
          <ResultWarnings warnings={resultWarnings} context={context} />
        </Card>
      )}
      {/* Slot "events": the leads and the limitations, then every event. */}
      {/* Slot "save": the reasons to wait, the confirmations and "Save". */}
    </>
  );
}

/**
 * What the check of a pasted result gives (IMP-20 to IMP-24, IHM-29, IHM-43): the preview
 * of what saving would do, or the errors that refuse the whole result, with the correction
 * message to copy to the AI. Every text of the result shows as plain text (IMP-16).
 */
export function PreviewView({ checked, maxSourceLeadDays, ...parts }: PreviewViewProps): ReactNode {
  const context: MessageContext = { writeCount: formatCount, maxSourceLeadDays };
  return (
    <div className="flex flex-col gap-6">
      {checked.ok ? (
        <CheckedResult {...parts} preview={checked.value} context={context} />
      ) : (
        <RefusedResult {...parts} refusal={checked.error} context={context} />
      )}
    </div>
  );
}
