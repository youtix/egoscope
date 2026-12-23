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
  /** The facts of the screen whose labels open a definition, the first of each term (IHM-15). */
  firsts: FirstFacts;
}>;

/** The first fact of the screen that has a detection confidence, and the first that has a type (IHM-15). */
type FirstFacts = Readonly<{ confident: FateFact | undefined; typed: FateFact | undefined }>;

/** What a fact says: its type, its detection confidence and justification, its outcome, and the reason or the event that goes with it (DET-54, CL-DET-01). */
function factItems(
  fact: FateFact,
  typeNames: ReadonlyMap<string, string>,
  firsts: FirstFacts,
): readonly DefinitionItem[] {
  const { eventTypeId, detectionConfidence, justification, notRelevantReason, attachedEventId } =
    fact;
  return [
    ...(eventTypeId === null
      ? []
      : [
          {
            term: (
              <GlossaryTerm
                term="eventType"
                label={sentence('detection.articleEventType')}
                plain={fact !== firsts.typed}
              />
            ),
            key: 'type',
            details: typeNames.get(eventTypeId) ?? eventTypeId,
          },
        ]),
    ...(detectionConfidence === null
      ? []
      : [
          {
            term: <GlossaryTerm term="detectionConfidence" plain={fact !== firsts.confident} />,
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
function Facts({ facts, typeNames, firsts }: FactsProps): ReactNode {
  if (facts.length === 0) {
    return <p className="text-ink-muted">{sentence('detection.articleNoFact')}</p>;
  }
  return (
    <section className="flex flex-col gap-3">
      <h4 className="font-semibold">{sentence('detection.articleFacts')}</h4>
      <ul className="flex flex-col gap-4">
        {keyedFacts(facts).map(({ key, fact }) => (
          <li key={key} className="rounded-lg border border-line p-3">
            <DefinitionList items={factItems(fact, typeNames, firsts)} />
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
  const allFacts = results.flatMap(({ facts }) => facts);
  const firsts: FirstFacts = {
    confident: allFacts.find(({ detectionConfidence }) => detectionConfidence !== null),
    typed: allFacts.find(({ eventTypeId }) => eventTypeId !== null),
  };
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
          <Facts facts={result.facts} typeNames={typeNames} firsts={firsts} />
        </Card>
      ))}
    </section>
  );
}
