'use client';

import { useId } from 'react';

import { Card, CopyButton, LongText } from '@/lib/ui';
import { sentence } from '@/lib/wording';

import type { SentenceKey } from '@/lib/wording';
import type { ReactNode } from 'react';

// The four steps of the round trip, in their order (IHM-31, TAX-16).
const HOW_TO = [
  'taxonomy.exploreHowToCopy',
  'taxonomy.exploreHowToRun',
  'taxonomy.exploreHowToCopyAnswer',
  'taxonomy.exploreHowToPasteBack',
] as const satisfies readonly SentenceKey[];

/**
 * The prompt of an exploration and how to use it (IHM-31, IHM-39, TAX-16): the four steps
 * of the round trip, then the prompt, whole, with the button that copies it in one tap and,
 * when the phone refuses the clipboard, selects it for a long press.
 */
export function PromptPanel({ prompt }: Readonly<{ prompt: string }>): ReactNode {
  const promptId = useId();
  return (
    <>
      <Card title={sentence('taxonomy.exploreHowToTitle')}>
        <ol className="flex list-decimal flex-col gap-1 pl-6">
          {HOW_TO.map((step) => (
            <li key={step}>{sentence(step)}</li>
          ))}
        </ol>
      </Card>
      <Card
        actions={
          <CopyButton
            text={prompt}
            label={sentence('taxonomy.exploreCopyPrompt')}
            copiedMessage={sentence('taxonomy.explorePromptCopied')}
            fallbackMessage={sentence('taxonomy.exploreCopyRefused')}
            selectTargetId={promptId}
          />
        }
      >
        <LongText id={promptId} label={sentence('taxonomy.explorePromptLabel')} text={prompt} />
      </Card>
    </>
  );
}
