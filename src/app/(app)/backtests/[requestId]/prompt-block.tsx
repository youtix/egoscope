import 'server-only';

import { io } from 'next/cache';
import { notFound } from 'next/navigation';

import { get } from '@/lib/backtests';
import { getDb } from '@/lib/db';
import { logger } from '@/lib/log';
import { getParam } from '@/lib/params';
import { formatDate, now, toZoned } from '@/lib/time';
import { Card, GlossaryTerm, LinkButton, LongText, Notice } from '@/lib/ui';
import { definition, sentence } from '@/lib/wording';

import { PromptButtons } from './prompt-buttons';

import type { RequestDetail } from '@/lib/backtests';
import type { ReactNode } from 'react';

// The identifier of the element that shows the prompt: the buttons select it when the
// phone refuses the clipboard, so that the owner copies it by a long press.
const PROMPT_TEXT_ID = 'request-prompt';

/** The heading of the block, whose label is the first occurrence of the term "prompt" (IHM-15). */
function PromptHeading(): ReactNode {
  return (
    <h2 className="text-lg leading-snug font-semibold">
      <GlossaryTerm term="researchPrompt" />
    </h2>
  );
}

/**
 * When the prompt was last copied, in the owner's zone, and the warning that the prompt
 * changed since (IHM-27, BKT-20): nothing before the first copy.
 */
function CopyState({
  request,
  zone,
}: Readonly<{ request: RequestDetail; zone: string }>): ReactNode {
  if (request.lastCopiedAt === null) {
    return null;
  }
  const { on, time } = toZoned(request.lastCopiedAt, zone);
  return (
    <div className="flex flex-col gap-2">
      <p className="first-letter:uppercase">
        {sentence('backtests.promptLastCopy', { date: formatDate(on), time })}
      </p>
      {request.isCopiedTextStale && (
        <Notice tone="warning" message={sentence('backtests.copiedTextStale')} />
      )}
    </div>
  );
}

/**
 * The prompt of a request, folded to its first lines with "Show all", copied in one tap
 * or handed to the phone's share sheet, with the date of its last copy, the warning when
 * the prompt was produced again after it, and the research tool when the owner set its
 * address (IHM-27, IHM-39, IHM-44, BKT-20). It shows whatever the status of the request;
 * only Copy and Share count as a copy, never showing the whole text (CL-BKT-12). An
 * identifier that names no request is a missing page (CL-IHM-19); a database that fails
 * is told in words, never hidden (IHM-16).
 */
export async function PromptBlock({
  requestId,
}: Readonly<{ requestId: number }>): Promise<ReactNode> {
  // The prompt and its last copy are read at the time of the request, never in a prerender.
  await io();
  const database = await getDb();
  if (!database.ok) {
    logger.error('The prompt of a request could not be read.', { cause: database.error.kind });
    return <Notice tone="danger" message={sentence('backtests.promptUnavailable')} />;
  }
  const { db } = database;
  const [request, zone, researchToolUrl] = await Promise.all([
    get(db, requestId, now()),
    getParam(db, 'display.timeZone'),
    getParam(db, 'display.researchToolUrl'),
  ]);
  if (request === null) {
    notFound();
  }
  return (
    <Card
      headingLevel="h2"
      actions={
        researchToolUrl === '' ? undefined : (
          <LinkButton
            href={new URL(researchToolUrl)}
            label={sentence('backtests.openResearchTool')}
          />
        )
      }
    >
      <PromptHeading />
      <LongText
        label={definition('researchPrompt').label}
        text={request.prompt.text}
        id={PROMPT_TEXT_ID}
        fold={{
          showAllLabel: sentence('backtests.promptShowAll'),
          showLessLabel: sentence('backtests.promptShowLess'),
        }}
      />
      <PromptButtons requestId={requestId} text={request.prompt.text} textId={PROMPT_TEXT_ID} />
      <CopyState request={request} zone={zone} />
    </Card>
  );
}
