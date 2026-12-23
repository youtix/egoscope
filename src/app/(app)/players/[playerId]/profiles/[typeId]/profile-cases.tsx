import { paths } from '@/lib/navigation';
import { caseListProps, caseOriginOf, firstLabels, verdictHistoryProps } from '@/lib/screen-parts';
import { listCases, verdictHistory } from '@/lib/sensitivity';
import { CaseList, VerdictHistory } from '@/lib/ui';

import { profileScreen, screenContext } from './queries';

import type { AddressParams } from '@/lib/screen-parts';
import type { ReactNode } from 'react';

/**
 * The cases and the verdict history of the profile that the address names (IHM-24,
 * IHM-46, IHM-48, SEN-37, SEN-40): its cases in groups by status, of the origin that the
 * address chooses, with the totals of every origin from the same read, and the dated
 * changes of its verdict. It shares the summary's read of the profile, and shows nothing
 * for an address that names none, which the summary answers (CL-IHM-19).
 */
export async function ProfileCases({
  playerId,
  typeId,
  searchParams,
}: Readonly<{
  playerId: string;
  typeId: string;
  searchParams: Promise<AddressParams>;
}>): Promise<ReactNode> {
  const { db, zone } = await screenContext();
  const screen = await profileScreen(db, playerId, typeId);
  if (screen === null) {
    return null;
  }
  const { profile } = screen;
  const [groups, history, params] = await Promise.all([
    listCases(db, { playerId: profile.playerId, eventTypeId: profile.eventTypeId }),
    verdictHistory(db, { profileId: profile.id }),
    searchParams,
  ]);
  // One tracker for the whole block: a term opens its definition at its first label in
  // the block alone, in the list or in the history (CL-IHM-26).
  const isPlain = firstLabels();
  const cases = caseListProps({
    groups,
    origin: caseOriginOf(params),
    path: paths.profile(playerId, typeId),
    casePath: paths.case,
    zone,
    isPlain,
  });
  return (
    <div className="flex flex-col gap-6">
      <CaseList {...cases} />
      <VerdictHistory {...verdictHistoryProps(history, zone, isPlain)} />
    </div>
  );
}
