import { paths } from '@/lib/navigation';
import { formatInstant, toEpochMs } from '@/lib/time';
import { Card, DefinitionList, GlossaryTerm, StatusPill, TextLink } from '@/lib/ui';
import { label, sentence, valueLabel } from '@/lib/wording';

import type { ArticleWithSightings } from '@/lib/collection';
import type { ArticleFate } from '@/lib/detection';
import type { DefinitionItem } from '@/lib/ui';
import type { ReactNode } from 'react';

type Props = Readonly<{
  fate: ArticleFate;
  /** The article as the collection holds it, which gives the precision and the first collection. */
  stored: ArticleWithSightings;
  zone: string;
}>;

/**
 * The retained publication instant with the precision of its date. An article without a date
 * keeps its first collection as retained instant (COL-21), which is no publication time: it
 * reads "No date" alone, and the first collection has its own row (COL-19).
 */
function publishedText(fate: ArticleFate, stored: ArticleWithSightings, zone: string): string {
  const precision = stored.retainedPublishedAtPrecision;
  if (precision === 'none') {
    return valueLabel('DatePrecision', precision);
  }
  return sentence('interface.datedValue', {
    date: formatInstant(fate.retainedPublishedAt, zone, 'short'),
    precision: valueLabel('DatePrecision', precision),
  });
}

/** What the article is, its outlet, link and instants, the retained one with the precision of its date (DET-54, COL-19, COL-22). */
function referenceItems({ fate, stored, zone }: Props): readonly DefinitionItem[] {
  return [
    { term: sentence('interface.sourceTitle'), details: fate.title },
    { term: sentence('interface.sourceOutlet'), details: fate.outletName },
    {
      term: sentence('interface.sourceLink'),
      details: <TextLink href={new URL(fate.link)} label={fate.link} />,
    },
    {
      term: sentence('interface.sourcePublished'),
      details: publishedText(fate, stored, zone),
    },
    {
      term: sentence('detection.articleFirstCollected'),
      details: formatInstant(toEpochMs(stored.firstCollectedAt.getTime()), zone, 'short'),
    },
  ];
}

/** The events that the article is attached to, or the sentence that says it is attached to none (DET-54). */
function AttachedEvents({ eventIds }: Readonly<{ eventIds: readonly number[] }>): ReactNode {
  if (eventIds.length === 0) {
    return sentence('detection.articleNoAttachedEvent');
  }
  return (
    <ul className="flex flex-col gap-1">
      {eventIds.map((id) => (
        <li key={id}>
          <TextLink
            href={paths.event(id)}
            label={sentence('detection.articleOpenEvent', { id: String(id) })}
          />
        </li>
      ))}
    </ul>
  );
}

/** The reasons why the article is not relevant, written. */
function Reasons({ reasons }: Readonly<{ reasons: ArticleFate['notRelevantReasons'] }>): ReactNode {
  return (
    <ul className="flex flex-col gap-1">
      {reasons.map((reason) => (
        <li key={reason}>{valueLabel('NotRelevantReason', reason)}</li>
      ))}
    </ul>
  );
}

/** The article's fate: its status, the events it is attached to, and its reasons if it is not relevant (DET-54, IHM-71). */
function fateItems(fate: ArticleFate): readonly DefinitionItem[] {
  return [
    {
      term: sentence('detection.articleStatus'),
      details: <StatusPill label={label('ArticleProcessingStatus', fate.processingStatus)} />,
    },
    {
      term: <GlossaryTerm term="event" label={sentence('detection.articleAttachedEvents')} />,
      key: 'events',
      details: <AttachedEvents eventIds={fate.attachedEventIds} />,
    },
    ...(fate.notRelevantReasons.length === 0
      ? []
      : [
          {
            term: sentence('detection.articleNotRelevantReasons'),
            details: <Reasons reasons={fate.notRelevantReasons} />,
          },
        ]),
  ];
}

/**
 * The references of an article and what became of it (DET-54, IHM-71): title, outlet and
 * link, the retained instant with the precision of its date, the first collection, then
 * its status, the events it is attached to and, when it is not relevant, the reasons.
 */
export function ArticleReferences({ fate, stored, zone }: Props): ReactNode {
  return (
    <>
      <Card title={sentence('detection.articleReferences')}>
        <DefinitionList items={referenceItems({ fate, stored, zone })} />
      </Card>
      <Card title={sentence('detection.articleFate')}>
        <DefinitionList items={fateItems(fate)} />
      </Card>
    </>
  );
}
