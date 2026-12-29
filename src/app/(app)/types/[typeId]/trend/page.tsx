import { guardScreen, paths } from '@/lib/navigation';
import { GlossaryTerm, PageHeader } from '@/lib/ui';

import { trendZoneStatement } from './queries';
import { TrendCases } from './trend-cases';
import { TrendSummary } from './trend-summary';

import type { ReactNode } from 'react';

/**
 * The general trend of a type, /types/[typeId]/trend (module map section 3.3, SEN-28 to
 * SEN-30): the statement of the zone its dates are written in (CL-IHM-04), its summary in
 * the default view, which needs no query string, then its cases and verdict history and
 * the slot of its other block, which take the page's `searchParams` for their filters.
 */
export default async function GeneralTrendPage({
  params,
  searchParams,
}: Readonly<PageProps<'/types/[typeId]/trend'>>): Promise<ReactNode> {
  const { typeId } = await params;
  await guardScreen(paths.generalTrend(typeId));
  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        title={<GlossaryTerm term="generalTrend" />}
        description={await trendZoneStatement()}
      />
      <TrendSummary typeId={typeId} />

      <TrendCases typeId={typeId} searchParams={searchParams} />

      {/* --- Slot: views by origin (Lot 2, SEN-21), given the page's `searchParams`, which
          SS-screen-views-by-origin adds --- */}
    </div>
  );
}
