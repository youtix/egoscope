import { paths } from '@/lib/navigation';
import { Card, DefinitionList, EmptyState, GlossaryTerm, StatusPill, TextLink } from '@/lib/ui';
import { formatCount, sentence, valueLabel } from '@/lib/wording';

import { provenanceItems } from './result-provenance';

import type { ArticleFate, FateFact, FateResult, RecognizedPlayer } from '@/lib/detection';
import type { DefinitionItem } from '@/lib/ui';
import type { ReactNode } from 'react';

type FactsProps = Readonly<{
  facts: readonly FateFact[];
  /** The names of the facts' types, by identifier. */
  typeNames: ReadonlyMap<string, string>;
  /** The first fact of the screen that has a detection confidence: the one whose label opens the definition (IHM-15). */
  firstConfident: FateFact | undefined;
}>;

/** What a fact says: its type, its detection confidence and justification, its outcome, and the reason or the event that goes with it (DET-54, CL-DET-01). */
function factItems(
  fact: FateFact,
  typeNames: ReadonlyMap<string, string>,
  firstConfident: FateFact | undefined,
): readonly DefinitionItem[] {
  const { eventTypeId, detectionConfidence, justification, notRelevantReason, attachedEventId } =
    fact;
  return [
    ...(eventTypeId === null
      ? []
      : [
          {
            term: sentence('detection.articleEventType'),
            details: typeNames.get(eventTypeId) ?? eventTypeId,
          },
        ]),
    ...(detectionConfidence === null
      ? []
      : [
          {
            term: <GlossaryTerm term="detectionConfidence" plain={fact !== firstConfident} />,
            key: 'confidence',
            details: formatCount(detectionConfidence),
          },
        ]),
    ...(justification === null
      ? []
      : [{ term: sentence('detection.articleJustification'), details: justification }]),
    {
      term: sentence('detection.articleOutcome'),
      details: <StatusPill label={valueLabel('FactOutcome', fact.outcome)} />,
    },
    ...(notRelevantReason === null
      ? []
      : [
          {
            term: sentence('detection.articleReason'),
            details: valueLabel('NotRelevantReason', notRelevantReason),
          },
        ]),
    ...(attachedEventId === null
      ? []
      : [
          {
            term: sentence('detection.articleAttachedEvent'),
            details: (
              <TextLink
                href={paths.event(attachedEventId)}
                label={sentence('detection.articleOpenEvent', { id: String(attachedEventId) })}
              />
            ),
          },
        ]),
  ];
}

/**
 * The facts of a result with a key each: what the fact says, then its rank among the facts
 * that say the same (a fact has no identifier of its own in the read).
 */
function keyedFacts(
  facts: readonly FateFact[],
): readonly Readonly<{ key: string; fact: FateFact }>[] {
  const seen = new Map<string, number>();
  return facts.map((fact) => {
    const said = JSON.stringify(fact);
    const rank = seen.get(said) ?? 0;
    seen.set(said, rank + 1);
    return { key: `${said}#${String(rank)}`, fact };
  });
}

/** The facts of a result, each with what became of it; a result with none says so (DET-54). */
function Facts({ facts, typeNames, firstConfident }: FactsProps): ReactNode {
  if (facts.length === 0) {
    return <p className="text-ink-muted">{sentence('detection.articleNoFact')}</p>;
  }
  return (
    <section className="flex flex-col gap-3">
      <h4 className="font-semibold">{sentence('detection.articleFacts')}</h4>
      <ul className="flex flex-col gap-4">
        {keyedFacts(facts).map(({ key, fact }) => (
          <li key={key} className="rounded-lg border border-line p-3">
            <DefinitionList items={factItems(fact, typeNames, firstConfident)} />
          </li>
        ))}
      </ul>
    </section>
  );
}

type ResultsProps = Readonly<{
  /** The article's processing status, which says why it has no result. */
  processingStatus: ArticleFate['processingStatus'];
  results: readonly FateResult[];
  players: readonly RecognizedPlayer[];
  typeNames: ReadonlyMap<string, string>;
  zone: string;
}>;

/**
 * Why an article has no classification result (IHM-56, CL-DET-01, CL-DET-23): the
 * classification has not run on it yet, it waits for it, the prefilter recognized nobody in it
 * so that it has no part, or its parts were closed with no result.
 */
function noResultReason(
  processingStatus: ArticleFate['processingStatus'],
  hasPlayers: boolean,
): string {
  if (processingStatus === 'to_analyze') {
    return sentence('detection.articleNoResultReason');
  }
  if (processingStatus === 'awaiting_classification') {
    return sentence('detection.articleNoResultWaiting');
  }
  if (processingStatus === 'not_relevant') {
    return sentence(
      hasPlayers ? 'detection.articleNoResultClosed' : 'detection.articleNoResultNoPlayer',
    );
  }
  return sentence('detection.articleNoResultStored');
}

/**
 * Every classification result of the article, in the order the read gives, oldest first
 * (DET-54): the player, the provenance (DET-53, DET-47) and the facts with their outcomes.
 * With none, the empty state that says why, by the article's status (IHM-56). The first
 * detection confidence of the screen opens its definition (IHM-15).
 */
export function ClassificationResults({
  processingStatus,
  results,
  players,
  typeNames,
  zone,
}: ResultsProps): ReactNode {
  if (results.length === 0) {
    return (
      <EmptyState
        title={sentence('detection.articleNoResult')}
        reason={noResultReason(processingStatus, players.length > 0)}
      />
    );
  }
  const names = new Map(players.map(({ playerId, displayName }) => [playerId, displayName]));
  const firstConfident = results
    .flatMap(({ facts }) => facts)
    .find(({ detectionConfidence }) => detectionConfidence !== null);
  return (
    <section className="flex flex-col gap-4">
      <h2 className="text-lg leading-snug font-semibold">{sentence('detection.articleResults')}</h2>
      {results.map((result, index) => (
        <Card
          key={result.resultId}
          headingLevel="h3"
          title={sentence('detection.articleResultTitle', {
            n: formatCount(index + 1),
            player: names.get(result.playerId) ?? result.playerId,
          })}
        >
          <DefinitionList items={provenanceItems(result, zone)} />
          <Facts facts={result.facts} typeNames={typeNames} firstConfident={firstConfident} />
        </Card>
      ))}
    </section>
  );
}
