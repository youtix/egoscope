import { paths } from '@/lib/navigation';
import { caseListProps, caseOriginOf, firstLabels, verdictHistoryProps } from '@/lib/screen-parts';
import { listCases, verdictHistory } from '@/lib/sensitivity';
import { CaseList, VerdictHistory } from '@/lib/ui';

import { namesOfPlayers, screenContext, trendScreen } from './queries';

import type { AddressParams } from '@/lib/screen-parts';
import type { ReactNode } from 'react';

/**
 * The cases and the verdict history of the general trend of the type that the address names
 * (SEN-28, SEN-37, SEN-40, IHM-46, IHM-48): every player's cases in groups by status, each
 * with the name of its player, of the origin that the address chooses, with the totals of
 * every origin from the same read, and the dated changes of the trend's verdict. It shares
 * the summary's read of the trend, and shows nothing for an unknown type or a type without
 * a trend, which the summary answers (CL-IHM-19, IHM-56).
 */
export async function TrendCases({
  typeId,
  searchParams,
}: Readonly<{ typeId: string; searchParams: Promise<AddressParams> }>): Promise<ReactNode> {
  const { db, zone } = await screenContext();
  const screen = await trendScreen(db, typeId);
  const shown = screen?.shown ?? null;
  if (shown === null) {
    return null;
  }
  const { trend, playerNames } = shown;
  const [groups, history, params] = await Promise.all([
    listCases(db, { eventTypeId: trend.eventTypeId }),
    verdictHistory(db, { trendId: trend.id }),
    searchParams,
  ]);
  const playerIds = Object.values(groups).flatMap((lines) => lines.map((line) => line.playerId));
  // One tracker for the whole block: a term opens its definition at its first label in
  // the block alone, in the list or in the history (CL-IHM-26).
  const isPlain = firstLabels();
  const cases = caseListProps({
    groups,
    origin: caseOriginOf(params),
    path: paths.generalTrend(typeId),
    casePath: paths.case,
    zone,
    isPlain,
    playerNames: await namesOfPlayers(db, playerNames, playerIds),
  });
  return (
    <div className="flex flex-col gap-6">
      <CaseList {...cases} />
      <VerdictHistory {...verdictHistoryProps(history, zone, isPlain)} />
    </div>
  );
}
