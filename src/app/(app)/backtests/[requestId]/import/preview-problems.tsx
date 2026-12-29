import { blockingErrorMessage, resultWarningMessage } from '@/lib/ai-exchange';
import { formatDate, toIsoDate, toZoned } from '@/lib/time';
import { CopyButton, Disclosure, LongText, Notice, StatusPill, TextLink } from '@/lib/ui';
import { formatCount, label, sentence } from '@/lib/wording';

import type {
  BlockingError,
  MessageContext,
  ResearchResult,
  ResultWarning,
  TruncationRecovery,
} from '@/lib/ai-exchange';
import type { TieOffer } from '@/lib/imports';
import type { EpochMs } from '@/lib/time';
import type { Route } from 'next';
import type { ReactNode } from 'react';

/** The address of the import screen of each request that an offer names, by the request's identifier. */
export type ImportPaths = Readonly<Record<number, Route<`/backtests/${string}/import`>>>;

// The element that shows the correction message, which the copy button selects when the
// phone refuses the clipboard, so that the owner copies it by a long press.
const CORRECTION_TEXT_ID = 'import-correction-message';

/** The lists that a cut lost, in the words of the recovery notice (CL-IMP-18). */
function lostText(lostLists: TruncationRecovery['lostLists']): string {
  const areLeadsLost = lostLists.includes('unverified_leads');
  const areLimitationsLost = lostLists.includes('limitations');
  if (areLeadsLost && areLimitationsLost) {
    return sentence('imports.leadsAndLimitationsLost');
  }
  if (areLeadsLost) {
    return sentence('imports.leadsLost');
  }
  return areLimitationsLost
    ? sentence('imports.limitationsLost')
    : sentence('imports.nothingElseLost');
}

/** What the recovery of a cut result says of it, by where the cut fell (IMP-05, CL-IMP-18). */
function recoveryText(
  { recoveredEventCount, eventsListComplete, lostLists }: TruncationRecovery,
  coveredPeriod: ResearchResult['coveredPeriod'],
): string {
  const k = formatCount(recoveredEventCount);
  const lost = lostText(lostLists);
  if (!eventsListComplete) {
    return sentence('imports.recoveryDuringEvents', {
      n: formatCount(recoveredEventCount + 1),
      k,
      date: formatDate(toIsoDate(coveredPeriod.endOn)),
      lost,
    });
  }
  return lostLists.length === 0
    ? sentence('imports.recoveryAfterEventsNothingLost', { k })
    : sentence('imports.recoveryAfterEvents', { k, lost });
}

/**
 * The notice that opens the preview of a cut result (IMP-05, CL-IMP-18): the events
 * recovered, the covered period as the reading shortened it or as declared, the lists lost,
 * and the correction message as the other way forward.
 */
export function RecoveryNotice({
  recovery,
  coveredPeriod,
}: Readonly<{
  recovery: TruncationRecovery;
  coveredPeriod: ResearchResult['coveredPeriod'];
}>): ReactNode {
  return <Notice tone="warning" message={recoveryText(recovery, coveredPeriod)} />;
}

/** The blocking errors of a result refused whole, each with what is wrong and how to fix it (IMP-20, IHM-29). */
export function BlockingErrors({
  errors,
  context,
}: Readonly<{ errors: readonly BlockingError[]; context: MessageContext }>): ReactNode {
  return errors.map((error) => {
    const { text } = blockingErrorMessage(error, context);
    return <Notice key={text} tone="danger" message={text} />;
  });
}

type OfferPlaces = Readonly<{ importPaths: ImportPaths; timeZone: string }>;

/** The link to the import screen of the request `requestId`; an offer without its address is a bug of the caller. */
function RequestLink({
  requestId,
  reference,
  importPaths,
}: Readonly<{ requestId: number; reference: string; importPaths: ImportPaths }>): ReactNode {
  const path = importPaths[requestId];
  if (path === undefined) {
    throw new Error(`No address was given for the import screen of request ${String(requestId)}.`);
  }
  return <TextLink href={path} label={sentence('imports.openRequest', { reference })} />;
}

/** The day that an instant falls on in the owner's zone. */
function ownerDay(instant: EpochMs, timeZone: string): string {
  return formatDate(toZoned(instant, timeZone).on);
}

/**
 * What the owner may open instead of a result that is for another request (IMP-07,
 * CL-IMP-32): the request that its reference designates, or the requests of the player it
 * is about, each with its status and its creation date.
 */
export function RequestOffer({
  offer,
  importPaths,
  timeZone,
}: Readonly<{ offer: TieOffer }> & OfferPlaces): ReactNode {
  if (offer.kind === 'open_request') {
    const { requestId, reference } = offer;
    return (
      <p>
        <RequestLink requestId={requestId} reference={reference} importPaths={importPaths} />
      </p>
    );
  }
  if (offer.requests.length === 0) {
    return <p>{sentence('imports.noRequestToOpen')}</p>;
  }
  return (
    <ul className="flex flex-col gap-3">
      {offer.requests.map(({ id, reference, status, createdAt }) => (
        <li key={id} className="flex flex-wrap items-center gap-x-3 gap-y-1">
          <RequestLink requestId={id} reference={reference} importPaths={importPaths} />
          <StatusPill label={label('BacktestRequestStatus', status)} />
          <span className="text-ink-muted">
            {`${sentence('backtests.requestCreatedOn')} ${ownerDay(createdAt, timeZone)}`}
          </span>
        </li>
      ))}
    </ul>
  );
}

/**
 * The warnings on the whole result, each with its message (IMP-20, IMP-22, IHM-29), behind
 * their count: folded in the detail of a preview, open on a result refused whole, which has
 * no summary before them. A caller without a warning leaves it out.
 */
export function ResultWarnings({
  warnings,
  context,
  isOpen = false,
}: Readonly<{
  warnings: readonly ResultWarning[];
  context: MessageContext;
  isOpen?: boolean;
}>): ReactNode {
  const messages = warnings.map((warning) => resultWarningMessage(warning, context).text);
  return (
    <Disclosure
      summary={sentence('imports.resultWarnings', { k: formatCount(messages.length) })}
      defaultOpen={isOpen}
    >
      <ul className="flex list-disc flex-col gap-2 pl-6">
        {messages.map((message) => (
          <li key={message}>{message}</li>
        ))}
      </ul>
    </Disclosure>
  );
}

/**
 * The correction message for the research AI, copied in one tap (IHM-43, IMP-21), with its
 * text folded under the button: when the phone refuses the clipboard, the text is selected
 * and the button says how to copy it by a long press.
 */
export function CorrectionMessage({ text }: Readonly<{ text: string }>): ReactNode {
  return (
    <div className="flex flex-col gap-2">
      <CopyButton
        text={text}
        label={sentence('imports.copyCorrectionMessage')}
        copiedMessage={sentence('imports.correctionMessageCopied')}
        fallbackMessage={sentence('backtests.promptCopyRefused')}
        selectTargetId={CORRECTION_TEXT_ID}
      />
      <LongText
        label={sentence('imports.correctionMessage')}
        text={text}
        id={CORRECTION_TEXT_ID}
        fold={{
          showAllLabel: sentence('backtests.promptShowAll'),
          showLessLabel: sentence('backtests.promptShowLess'),
        }}
      />
    </div>
  );
}
