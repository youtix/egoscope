import { guardScreen, paths } from '@/lib/navigation';
import { PageHeader } from '@/lib/ui';
import { sentence } from '@/lib/wording';

import { ProfileSummary } from './profile-summary';
import { profileZoneStatement } from './queries';

import type { ReactNode } from 'react';

/**
 * The profile detail, /players/[playerId]/profiles/[typeId] (module map section 3.3,
 * IHM-24): the statement of the zone its dates are written in (CL-IHM-04), its summary in
 * the default view, which needs no query string, then the slots of its other blocks, which
 * take the page's `searchParams` for their filters.
 */
export default async function ProfileDetailPage({
  params,
}: Readonly<PageProps<'/players/[playerId]/profiles/[typeId]'>>): Promise<ReactNode> {
  const { playerId, typeId } = await params;
  await guardScreen(paths.profile(playerId, typeId));
  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        title={sentence('interface.profileDetail')}
        description={await profileZoneStatement()}
      />
      <ProfileSummary playerId={playerId} typeId={typeId} />

      {/* --- Slot: cases and verdict history, the cases in groups with the origin filter and
          the verdict history, given the page's `searchParams`, which SS-screen-profile-cases
          adds --- */}

      {/* --- Slot: views by origin (Lot 2, SEN-21), given the page's `searchParams`, which
          SS-screen-views-by-origin adds --- */}
    </div>
  );
}
