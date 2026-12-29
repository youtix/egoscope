'use client';

import { Card, ChangedElsewhereNotice, Notice } from '@/lib/ui';
import { formatCount, sentence } from '@/lib/wording';

import { LeadsAndLimitations, PreviewCoverage } from './preview-coverage';
import { PREVIEW_FIELDS } from './preview-fields';
import { PreviewForm } from './preview-form';
import {
  BlockingErrors,
  CorrectionMessage,
  RecoveryNotice,
  RequestOffer,
  ResultWarnings,
} from './preview-problems';
import { PreviewSave } from './preview-save';
import { PreviewSummary } from './preview-summary';

import type { SavedEvent } from './preview-duplicates';
import type { ImportPaths } from './preview-problems';
import type { MessageContext, ReadResultOutcome, ResearchResult } from '@/lib/ai-exchange';
import type { CheckDecisions, CheckRefusal, Preview } from '@/lib/imports';
import type { Result } from '@/lib/result';
import type { FieldErrors } from '@/lib/ui';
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
  /** The name of each type that the preview holds. */
  typeNames: Readonly<Record<string, string>>;
  /** The saved events that events of the result resemble, and those that `decisions` names. */
  savedEvents: readonly SavedEvent[];
  /** The decisions that the preview was computed with. */
  decisions: CheckDecisions;
  /** Whether the preview replaces one that a save found out of date (CL-IHM-18). */
  isOutOfDate: boolean;
  /** Why the last update or save did nothing; null when none was refused. */
  refusal: Readonly<{ action: 'update' | 'save'; message: string; errors?: FieldErrors }> | null;
  updateAction: (formData: FormData) => void;
  saveAction: (formData: FormData) => void;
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

/** The shared notice of a preview that a save found out of date, around what the result gives now (CL-IHM-18). */
function OutOfDate({
  message,
  children,
}: Readonly<{ message: string; children: ReactNode }>): ReactNode {
  return (
    <ChangedElsewhereNotice
      title={sentence('interface.changedElsewhereTitle')}
      message={message}
      currentVersionTitle={sentence('interface.currentVersionTitle')}
    >
      {children}
    </ChangedElsewhereNotice>
  );
}

/** The correction message, when there is one (IMP-21, IHM-43). */
function Correction({ text }: Readonly<{ text: string | undefined }>): ReactNode {
  return text === undefined ? null : <CorrectionMessage text={text} />;
}

/**
 * A result refused whole, of which nothing is saved (IMP-09, IHM-29): its blocking errors,
 * what the owner may open instead, its warnings, then the correction message, and the save,
 * unavailable. What the recovery of a cut says of it stays out, since nothing of it can be
 * saved. When its preview was accepted before, a notice says first that it no longer is.
 */
function RefusedResult({
  resultRefusal,
  correctionText,
  context,
  timeZone,
  importPaths,
  isOutOfDate,
}: Omit<PartProps, 'refusal'> & Readonly<{ resultRefusal: ResultRefusal }>): ReactNode {
  const { errors, offer, resultWarnings } = resultRefusal;
  return (
    <>
      {isOutOfDate && (
        <OutOfDate message={sentence('imports.previewFormNowRefused')}>
          {sentence('imports.previewFormBlockingErrors', { k: formatCount(errors.length) })}
        </OutOfDate>
      )}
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
      <PreviewSave preview={null} names={PREVIEW_FIELDS} timeZone={timeZone} otherRequests={null} />
    </>
  );
}

/** What a preview only shows of the whole result: its coverage, its warnings, its leads and its limitations. */
function Detail({
  preview: { coverage, distribution, resultWarnings, leadsAndLimitations },
  leads,
  typeNames,
  context,
}: Pick<PartProps, 'typeNames' | 'context'> &
  Readonly<{ preview: Preview; leads: ResearchResult['unverifiedLeads'] }>): ReactNode {
  return (
    <>
      <PreviewCoverage coverage={coverage} distribution={distribution} typeNames={typeNames} />
      {resultWarnings.length > 0 && (
        <Card>
          <ResultWarnings warnings={resultWarnings} context={context} />
        </Card>
      )}
      <LeadsAndLimitations leads={leads} checks={leadsAndLimitations} />
    </>
  );
}

/**
 * The preview of a result (IMP-22): the recovery of a cut one, the advice to correct the
 * refused events first (IMP-24) and the correction message, then the summary, then the form
 * with the detail, folded, the choices and the save. The summary of a preview that a save
 * found out of date stands in the notice that says so, above all the rest (CL-IHM-18).
 */
function CheckedResult({
  preview,
  reading,
  correctionText,
  isOutOfDate,
  ...form
}: PartProps & Readonly<{ preview: Preview }>): ReactNode {
  const { recovery, tally } = preview;
  const { player, coveredPeriod, events, unverifiedLeads } = resultRead(reading);
  const summary = <PreviewSummary preview={preview} resultPlayerName={player.name} />;
  return (
    <>
      {isOutOfDate && (
        <OutOfDate message={sentence('interface.changedElsewhereMessage')}>{summary}</OutOfDate>
      )}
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
      {!isOutOfDate && summary}
      <PreviewForm
        {...form}
        preview={preview}
        readEvents={events}
        detail={
          <Detail
            preview={preview}
            leads={unverifiedLeads}
            typeNames={form.typeNames}
            context={form.context}
          />
        }
      />
    </>
  );
}

/**
 * What the check of a pasted result gives (IMP-20 to IMP-24, IHM-29, IHM-43): the preview
 * of what saving would do, with its choices and its save, or the errors that refuse the whole
 * result, with the correction message to copy to the AI. Every text of the result shows as
 * plain text (IMP-16).
 */
export function PreviewView({ checked, maxSourceLeadDays, ...parts }: PreviewViewProps): ReactNode {
  const context: MessageContext = { writeCount: formatCount, maxSourceLeadDays };
  return (
    <div className="flex flex-col gap-6">
      {checked.ok ? (
        <CheckedResult {...parts} preview={checked.value} context={context} />
      ) : (
        <RefusedResult {...parts} resultRefusal={checked.error} context={context} />
      )}
    </div>
  );
}
