'use client';

import { useState } from 'react';

import { ShareButton } from '@/lib/ui';

import type { ShareOutcome } from '@/lib/ui';
import type { ReactNode } from 'react';

type ShareOutcomeSampleProps = Readonly<{
  text: string;
  selectTargetId: string;
}>;

/** The share button, with the last outcome that it reported written under it. */
export function ShareOutcomeSample({ text, selectTargetId }: ShareOutcomeSampleProps): ReactNode {
  const [outcome, setOutcome] = useState<ShareOutcome | undefined>(undefined);
  return (
    <div className="flex flex-col items-start gap-1">
      <ShareButton
        text={text}
        label="Share"
        copiedMessage="Text copied, to paste where you want"
        fallbackMessage="Copy refused: the text is selected, copy it with a long press."
        selectTargetId={selectTargetId}
        onOutcome={setOutcome}
      />
      <p className="text-sm text-ink-muted">Last share: {outcome ?? 'none yet'}</p>
    </div>
  );
}
