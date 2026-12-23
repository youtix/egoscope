import { notFound } from 'next/navigation';
import { Suspense } from 'react';

import { guardScreen, paths } from '@/lib/navigation';
import { GlossaryTerm, PageHeader, Skeleton } from '@/lib/ui';
import { sentence } from '@/lib/wording';

import { ArticleBlock } from './article-block';
import { requestedArticleId } from './article-id';
import { zoneStatement } from './zone-statement';

import type { ReactNode } from 'react';

/**
 * The fate of a collected article, /collection/articles/[articleId] (module map section
 * 3.3, DET-54, IHM-71): the statement of the zone its instants are written in (CL-IHM-04),
 * then its block. A Lot 2 screen, not found while the lot is 1 (IHM-16); an address that
 * names no article is a missing page before any guard or read (CL-IHM-19).
 */
export default async function ArticlePage({
  params,
}: Readonly<PageProps<'/collection/articles/[articleId]'>>): Promise<ReactNode> {
  const id = await requestedArticleId(params);
  if (id === null) {
    notFound();
  }
  await guardScreen(paths.article(id));
  return (
    <div className="flex flex-col gap-6">
      <PageHeader title={<GlossaryTerm term="article" />} description={await zoneStatement()} />
      <Suspense fallback={<Skeleton label={sentence('interface.loadingScreen')} />}>
        <ArticleBlock articleId={id} />
      </Suspense>
    </div>
  );
}
