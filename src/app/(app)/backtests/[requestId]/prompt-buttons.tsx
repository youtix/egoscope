'use client';

import { useState, useTransition } from 'react';

import { useOnlineStatus } from '@/lib/offline';
import { CopyButton, Notice, ShareButton } from '@/lib/ui';
import { sentence } from '@/lib/wording';

import { recordPromptCopiedAction } from './prompt-block-actions';

import type { RecordedOutcome } from './prompt-block-actions';
import type { ShareOutcome } from '@/lib/ui';
import type { ReactNode } from 'react';

export type PromptButtonsProps = Readonly<{
  requestId: number;
  /** The whole prompt, which both buttons hand over as it is stored (BKT-20). */
  text: string;
  /** The identifier of the element that shows the prompt, selected when the clipboard is refused. */
  textId: string;
}>;

/**
 * "Copy prompt", the main action, and "Share", which opens the phone's share sheet where
 * there is one (IHM-39, IHM-27). A completed copy or share records the copy instant, a
 * canceled share nothing (BKT-20, CL-BKT-12). Offline, the prompt still reaches the
 * clipboard but nothing is recorded or sent later, and the confirmation says so
 * (CL-IHM-14, IHM-57).
 */
export function PromptButtons({ requestId, text, textId }: PromptButtonsProps): ReactNode {
  const isOffline = useOnlineStatus() === 'offline';
  const [failure, setFailure] = useState<string | undefined>(undefined);
  const [, startTransition] = useTransition();

  const record = (outcome: RecordedOutcome): void => {
    if (isOffline) {
      return;
    }
    startTransition(async () => {
      try {
        const state = await recordPromptCopiedAction(requestId, outcome);
        setFailure(state.status === 'failed' ? state.message : undefined);
      } catch {
        setFailure(sentence('backtests.copyNotRecorded'));
      }
    });
  };
  const recordShare = (outcome: ShareOutcome): void => {
    if (outcome !== 'canceled') {
      record(outcome);
    }
  };
  const copiedMessage = isOffline
    ? sentence('backtests.promptCopiedOffline')
    : sentence('backtests.promptCopied');
  const fallbackMessage = sentence('backtests.promptCopyRefused');

  return (
    <>
      <div className="flex flex-wrap items-start gap-3">
        <CopyButton
          text={text}
          label={sentence('backtests.promptCopy')}
          copiedMessage={copiedMessage}
          fallbackMessage={fallbackMessage}
          selectTargetId={textId}
          onCopied={() => record('copied')}
        />
        <ShareButton
          text={text}
          label={sentence('backtests.promptShare')}
          copiedMessage={copiedMessage}
          fallbackMessage={fallbackMessage}
          selectTargetId={textId}
          onOutcome={recordShare}
        />
      </div>
      <Notice tone="danger" message={failure} />
    </>
  );
}
