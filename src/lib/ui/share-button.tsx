'use client';

import { Button } from './button';
import { useCopy } from './use-copy';

import type { ReactNode } from 'react';

/**
 * What a press of the share button came to: the share sheet reported the text
 * shared, the button copied it instead, or the person closed the sheet.
 */
export type ShareOutcome = 'shared' | 'copied' | 'canceled';

export type ShareButtonProps = Readonly<{
  /** The text that the button shares, whole. */
  text: string;
  label: string;
  /** What the button says once it copied the text, where the phone has no share sheet. */
  copiedMessage: string;
  /** What it says when the clipboard is refused too: how to copy the selected text by a long press. */
  fallbackMessage: string;
  /** The identifier of the element that shows the text, selected when the clipboard is refused. */
  selectTargetId?: string;
  /**
   * Told once for each press that reaches an end. Not told when the clipboard is
   * refused too: nothing was shared or copied then (BKT-20, CL-BKT-12).
   */
  onOutcome?: (outcome: ShareOutcome) => void;
}>;

/** Says whether `error` is the owner closing the share sheet, which is no failure. */
function isCanceled(error: unknown): boolean {
  return error instanceof DOMException && error.name === 'AbortError';
}

/**
 * Hands `text` to the share sheet. `unavailable` says that there is none, or that it
 * failed for another reason than being closed: the text is to be copied instead.
 */
async function openShareSheet(text: string): Promise<ShareOutcome | 'unavailable'> {
  if (!('share' in navigator)) {
    return 'unavailable';
  }
  try {
    await navigator.share({ text });
  } catch (error) {
    return isCanceled(error) ? 'canceled' : 'unavailable';
  }
  return 'shared';
}

/**
 * Hands a text to the phone's share sheet, such as to send the prompt to the
 * research app (IHM-27). Where there is no share sheet, or it fails, the button
 * copies the text instead and says so; closing the sheet does nothing. It tells
 * its outcome, so that a screen records a completed share or a copy and not a
 * canceled share (BKT-20, CL-BKT-12).
 */
export function ShareButton({
  text,
  label,
  copiedMessage,
  fallbackMessage,
  selectTargetId,
  onOutcome,
}: ShareButtonProps): ReactNode {
  const { status, copy } = useCopy({
    text,
    copiedMessage,
    fallbackMessage,
    selectTargetId,
    onCopied: () => onOutcome?.('copied'),
  });
  const share = async (): Promise<void> => {
    const outcome = await openShareSheet(text);
    if (outcome === 'unavailable') {
      await copy();
      return;
    }
    onOutcome?.(outcome);
  };
  return (
    <div className="flex flex-col items-start gap-1">
      <Button
        label={label}
        onClick={() => {
          void share();
        }}
      />
      <p role="status" className="min-h-[1lh] text-sm text-ink-muted">
        {status}
      </p>
    </div>
  );
}
