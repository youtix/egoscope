import { paths } from '@/lib/navigation';
import { formatInstant, formatZoneStatement, toEpochMs } from '@/lib/time';
import { Card, DefinitionList, EmptyState, GlossaryTerm, PageHeader, TextLink } from '@/lib/ui';
import { formatCount, sentence, valueLabel } from '@/lib/wording';

import type { RunDetailScreen } from './queries';
import type { Article, SourceRead } from '@/lib/collection';
import type { EpochMs } from '@/lib/time';
import type { DefinitionItem } from '@/lib/ui';
import type { ReactNode } from 'react';

type ScreenProps = Readonly<{ screen: RunDetailScreen }>;

/** A period of a source read, from its first instant to its last, in the short form. */
function period(start: EpochMs, end: EpochMs, zone: string): string {
  return sentence('collection.journalFromTo', {
    start: formatInstant(start, zone, 'short'),
    end: formatInstant(end, zone, 'short'),
  });
}

/**
 * The result of one source read (COL-48): success or failure with its reason in plain words,
 * its attempts (CL-COL-09), and, when the read had them, the uncollected period of a
 * reactivated source (CL-COL-04), the new address of a permanent redirect (CL-COL-19) and
 * the interruption that a successful read ended (CL-COL-06).
 */
function readFacts(read: SourceRead, zone: string): DefinitionItem[] {
  const { uncollectedPeriod, permanentRedirectUrl, interruptionStartedAt } = read;
  return [
    {
      term: sentence('collection.runResult'),
      details: valueLabel('SourceReadOutcome', read.outcome),
    },
    ...(read.outcome === 'failure'
      ? [
          {
            term: sentence('collection.runFailureReason'),
            details: valueLabel('SourceReadFailureReason', read.failureReason),
          },
        ]
      : []),
    { term: sentence('collection.runReadAttempts'), details: formatCount(read.readAttempts) },
    ...(uncollectedPeriod === null
      ? []
      : [
          {
            term: sentence('collection.runUncollectedPeriod'),
            details: period(uncollectedPeriod.startAt, uncollectedPeriod.endAt, zone),
          },
        ]),
    ...(permanentRedirectUrl === null
      ? []
      : [{ term: sentence('collection.runNewFeedAddress'), details: permanentRedirectUrl }]),
    ...(interruptionStartedAt === null
      ? []
      : [
          {
            term: sentence('collection.runInterruptionEnded'),
            details: period(interruptionStartedAt, read.readAt, zone),
          },
        ]),
  ];
}

/** One article that the run recorded, its title opening its screen (COL-49). */
function ArticleLine({ article, zone }: Readonly<{ article: Article; zone: string }>): ReactNode {
  const collectedAt = toEpochMs(article.firstCollectedAt.getTime());
  return (
    <li>
      <TextLink href={paths.article(article.id)} label={article.title} />
      <p className="text-ink-muted">
        {sentence('collection.runArticleCollected', {
          outlet: article.outletName,
          date: formatInstant(collectedAt, zone, 'short'),
        })}
      </p>
    </li>
  );
}

/**
 * The articles that the run recorded, while they are kept, each opening its screen; those
 * that are gone are counted, never listed (COL-49, CA-COL-27). A run that recorded none
 * says so (IHM-56).
 */
function RunArticles({ screen }: ScreenProps): ReactNode {
  const { articles, noLongerKept, zone } = screen;
  // The screen's first label of an article opens its definition (IHM-15).
  const title = <GlossaryTerm term="article" label={sentence('collection.runArticles')} />;
  return (
    <Card title={title}>
      {noLongerKept === 0 && articles.length === 0 ? (
        <EmptyState
          title={sentence('collection.runNoArticle')}
          reason={sentence('collection.runNoArticleReason')}
          headingLevel="h3"
        />
      ) : (
        <ul className="space-y-3">
          {articles.map((article) => (
            <ArticleLine key={article.id} article={article} zone={zone} />
          ))}
        </ul>
      )}
      {noLongerKept > 0 && (
        <p>{sentence('collection.runArticlesNoLongerKept', { k: formatCount(noLongerKept) })}</p>
      )}
    </Card>
  );
}

/**
 * The detail of a collection run (COL-48, COL-49): the result of each source it read, then
 * the articles it recorded while they are kept. Instants in the short form, in the zone that
 * the screen states once at its top (CL-IHM-04).
 */
export function RunDetail({ screen }: ScreenProps): ReactNode {
  const { run, zone } = screen;
  return (
    <>
      <PageHeader title={sentence('interface.runDetail')} description={formatZoneStatement(zone)} />
      <Card
        title={sentence('collection.journalRunOf', {
          start: formatInstant(run.startedAt, zone, 'short'),
        })}
      >
        {run.reads.map((read) => (
          <Card key={read.pressSourceId} title={read.outletName} headingLevel="h3">
            <DefinitionList items={readFacts(read, zone)} />
          </Card>
        ))}
      </Card>
      <RunArticles screen={screen} />
    </>
  );
}
