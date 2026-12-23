import 'server-only';

import { inArray } from 'drizzle-orm';
import { notFound } from 'next/navigation';

import { article } from '@/lib/collection';
import { eventTypes, getDb } from '@/lib/db';
import { articleFate } from '@/lib/detection';
import { getParam } from '@/lib/params';

import { ArticleReferences } from './article-references';
import { ClassificationResults } from './classification-results';
import { RecognizedPlayers } from './recognized-players';

import type { Database } from '@/lib/db';
import type { ArticleFate } from '@/lib/detection';
import type { ReactNode } from 'react';

/** The name of every type that a fact of the article names, by identifier, in one statement. */
async function typeNames(db: Database, fate: ArticleFate): Promise<ReadonlyMap<string, string>> {
  const ids = new Set(
    fate.results
      .flatMap(({ facts }) => facts.map(({ eventTypeId }) => eventTypeId))
      .filter((id) => id !== null),
  );
  if (ids.size === 0) {
    return new Map();
  }
  const rows = await db
    .select({ id: eventTypes.id, name: eventTypes.name })
    .from(eventTypes)
    .where(inArray(eventTypes.id, [...ids]));
  return new Map(rows.map(({ id, name }) => [id, name]));
}

/**
 * The fate of an article (DET-54, DET-53, IHM-71): its references, its status and attached
 * events or reasons, the players recognized in it and its classification results, every
 * instant in the owner's zone (IHM-14). An article that is gone, whose results went with
 * it (COL-36), shows "This item no longer exists" (CL-DSN-05, CL-IHM-19).
 */
export async function ArticleBlock({
  articleId,
}: Readonly<{ articleId: number }>): Promise<ReactNode> {
  const database = await getDb();
  if (!database.ok) {
    throw new Error(`The article page cannot reach the database: ${database.error.kind}.`);
  }
  const { db } = database;
  const [fate, stored] = await Promise.all([articleFate(db, articleId), article(db, articleId)]);
  if (fate === null || stored === null) {
    notFound();
  }
  const zone = await getParam(db, 'display.timeZone');
  return (
    <div className="flex flex-col gap-6">
      <ArticleReferences fate={fate} stored={stored} zone={zone} />
      <RecognizedPlayers players={fate.players} processingStatus={fate.processingStatus} />
      <ClassificationResults
        processingStatus={fate.processingStatus}
        results={fate.results}
        players={fate.players}
        typeNames={await typeNames(db, fate)}
        zone={zone}
      />
    </div>
  );
}
