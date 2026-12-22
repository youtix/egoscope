import 'server-only';

import { io } from 'next/cache';

import { getDb } from '@/lib/db';
import { logger } from '@/lib/log';
import { paths } from '@/lib/navigation';
import { formatInstant, formatZoneStatement } from '@/lib/time';
import { Card, LinkButton, Notice, PageHeader } from '@/lib/ui';
import { formatCount, sentence, valueLabel } from '@/lib/wording';

import { hubStatus } from './queries';

import type { HubStatus } from './queries';
import type { Route } from 'next';
import type { ReactNode } from 'react';

/** One entry of the hub: the title that names its screen, its address and its status line. */
type Entry = Readonly<{ title: string; href: Route; status: string | null }>;

/** The status line of the sources: how many are active, down and silent, or why there is none (IHM-71, IHM-56). */
function sourcesLine({ sources }: HubStatus): string {
  return sources === null
    ? sentence('collection.hubNoSource')
    : sentence('collection.hubSources', {
        k: formatCount(sources.active),
        down: formatCount(sources.down),
        silent: formatCount(sources.silent),
      });
}

/** The status line of the collection journal: the latest run's start and result, or that none ran (IHM-71, IHM-56). */
function collectionRunLine({ lastCollectionRun, zone }: HubStatus): string {
  if (lastCollectionRun === null) {
    return sentence('collection.hubNoCollectionRun');
  }
  const date = formatInstant(lastCollectionRun.startedAt, zone, 'short');
  return lastCollectionRun.result === null
    ? sentence('collection.hubLastCollectionRunRunning', { date })
    : sentence('collection.hubLastCollectionRun', {
        date,
        result: valueLabel('TaskRunResult', lastCollectionRun.result),
      });
}

/** The status line of the detection journal: the latest run's start and the events it created, or that none ran (IHM-71, IHM-56). */
function detectionRunLine({ lastDetectionRun, zone }: HubStatus): string {
  return lastDetectionRun === null
    ? sentence('collection.hubNoDetectionRun')
    : sentence('collection.hubLastDetectionRun', {
        date: formatInstant(lastDetectionRun.startedAt, zone, 'short'),
        k: formatCount(lastDetectionRun.eventsCreated),
      });
}

/** The status line of each entry (IHM-71). */
type StatusLines = Readonly<
  Record<'sources' | 'collection' | 'queue' | 'notRelevant' | 'detection' | 'instructions', string>
>;

function statusLines(status: HubStatus): StatusLines {
  return {
    sources: sourcesLine(status),
    collection: collectionRunLine(status),
    queue: sentence('collection.hubQueue', {
      k: formatCount(status.queue.eligible),
      failed: formatCount(status.queue.failed),
    }),
    notRelevant: sentence('collection.hubNotRelevant', { k: formatCount(status.notRelevantCount) }),
    detection: detectionRunLine(status),
    instructions: sentence('detection.instructionsFixed'),
  };
}

/**
 * The six entries of IHM-71, in its order, each with its status line; the status is null
 * while the database cannot be read, and the entries stay, since none of them needs it.
 */
function entriesOf(status: HubStatus | null): readonly Entry[] {
  const lines = status === null ? null : statusLines(status);
  const screens = [
    { key: 'sources', title: sentence('interface.pressSources'), href: paths.pressSources() },
    {
      key: 'collection',
      title: sentence('interface.collectionJournal'),
      href: paths.collectionRuns(),
    },
    {
      key: 'queue',
      title: sentence('interface.classificationQueue'),
      href: paths.classificationQueue(),
    },
    {
      key: 'notRelevant',
      title: sentence('interface.notRelevantArticles'),
      href: paths.notRelevantArticles(),
    },
    {
      key: 'detection',
      title: sentence('interface.detectionJournal'),
      href: paths.detectionJournal(),
    },
    {
      key: 'instructions',
      title: sentence('interface.modelInstructions'),
      href: paths.modelInstructions(),
    },
  ] as const satisfies readonly (Readonly<{ key: keyof StatusLines }> & Omit<Entry, 'status'>)[];
  return screens.map(({ key, title, href }) => ({
    title,
    href,
    status: lines === null ? null : lines[key],
  }));
}

/** The entries as a list: each a link to its screen, under its status line when there is one. */
function EntryList({ entries }: Readonly<{ entries: readonly Entry[] }>): ReactNode {
  return (
    <ul className="flex flex-col gap-4">
      {entries.map(({ title, href, status }) => (
        <li key={href}>
          <Card>
            <LinkButton href={href} label={title} />
            {status !== null && <p>{status}</p>}
          </Card>
        </li>
      ))}
    </ul>
  );
}

/**
 * The hub of the More menu (IHM-71): the press sources, the collection journal, the
 * classification queue, the kept not-relevant articles, the detection journal and the
 * model instructions, each a link to its screen under a one-line status read at this
 * request, which refreshes nothing by itself. The zone is stated once at the top when an
 * instant is shown (CL-IHM-04); a database that cannot be read is told in words, and the
 * six links stay, since none of them needs it.
 */
export async function CollectionHub(): Promise<ReactNode> {
  // The sources' indicators start from the clock: the status is read at the request.
  await io();
  const title = sentence('interface.collectionAndDetection');
  const database = await getDb();
  if (!database.ok) {
    logger.error('The status of the collection and detection hub could not be read.', {
      cause: database.error.kind,
    });
    return (
      <>
        <PageHeader title={title} />
        <Notice tone="danger" message={sentence('collection.hubNotRead')} />
        <EntryList entries={entriesOf(null)} />
      </>
    );
  }
  const status = await hubStatus(database.db);
  const isInstantShown = status.lastCollectionRun !== null || status.lastDetectionRun !== null;
  return (
    <>
      <PageHeader
        title={title}
        {...(isInstantShown && { description: formatZoneStatement(status.zone) })}
      />
      <EntryList entries={entriesOf(status)} />
    </>
  );
}
