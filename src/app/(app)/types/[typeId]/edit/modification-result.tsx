'use client';

import { LinkButton, Notice } from '@/lib/ui';
import { formatCount, sentence } from '@/lib/wording';

import { SupplementsList } from './supplements-list';

import type { ResearchEffects, ResultLinks, SaveResult } from './schema';
import type { ReactNode } from 'react';

/** What an accepted save says first: that it was saved, and under which version (TAX-20, TAX-22). */
function savedSentence(result: SaveResult): string {
  switch (result.kind) {
    case 'proposal_saved': {
      return sentence('taxonomy.proposalSaved');
    }
    case 'formal_change': {
      return sentence('taxonomy.formalChangeSaved');
    }
    case 'substantive_change': {
      return sentence('taxonomy.substantiveChangeSaved', {
        version: formatCount(result.versionNumber),
      });
    }
  }
}

/**
 * What a substantive change of a research type did besides its version: the count of the
 * supplementary requests that a broadening proposed, with the line of each player to accept
 * it from (TAX-24, BKT-05, CA-TAX-13), and the events that a
 * narrowing marked to requalify, with the screen that reviews them (TAX-25).
 */
function ResearchLines({
  typeId,
  effects,
  reviewHref,
}: Readonly<{
  typeId: string;
  effects: ResearchEffects;
  reviewHref: ResultLinks['eventsToReview'];
}>): ReactNode {
  const { broadening, narrowing } = effects;
  return (
    <>
      {broadening !== null && (
        <>
          <p>
            {sentence('taxonomy.supplementsProposed', {
              count: formatCount(broadening.supplementsProposed),
            })}
          </p>
          <SupplementsList typeId={typeId} lines={broadening.lines ?? []} />
        </>
      )}
      {narrowing !== null && (
        <>
          <p>
            {sentence('taxonomy.eventsToRequalify', {
              count: formatCount(narrowing.markedToRequalify),
            })}
          </p>
          <div>
            <LinkButton href={reviewHref} label={sentence('taxonomy.reviewEvents')} />
          </div>
        </>
      )}
    </>
  );
}

/** What an accepted save did besides its sheet, none for a proposal or a formal change. */
function EffectLines({
  result,
  reviewHref,
}: Readonly<{ result: SaveResult; reviewHref: ResultLinks['eventsToReview'] }>): ReactNode {
  if (result.kind !== 'substantive_change') {
    return null;
  }
  return result.effects.kind === 'research' ? (
    <ResearchLines typeId={result.typeId} effects={result.effects} reviewHref={reviewHref} />
  ) : (
    <p>{sentence('taxonomy.derivationRunsAgain')}</p>
  );
}

/**
 * The result of a save of the edit screen, where the save was made: the region that
 * announces it, empty until a save is accepted; then what it saved, what it did besides,
 * and the link to the type's sheet, so that no result is a dead end (TAX-20, TAX-22,
 * TAX-24, TAX-25, CL-TAX-20, IHM-56).
 */
export function ModificationResult({
  result,
  links,
}: Readonly<{ result: SaveResult | undefined; links: ResultLinks }>): ReactNode {
  return (
    <div className="flex flex-col gap-3">
      <Notice tone="success" message={result === undefined ? undefined : savedSentence(result)} />
      {result !== undefined && (
        <>
          <EffectLines result={result} reviewHref={links.eventsToReview} />
          <div>
            <LinkButton
              href={links.typeSheet}
              label={sentence('taxonomy.validationOpenTypeSheet')}
              variant="secondary"
            />
          </div>
        </>
      )}
    </div>
  );
}
