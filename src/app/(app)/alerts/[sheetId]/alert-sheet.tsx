import { paths } from '@/lib/navigation';
import { NotKeptOffline } from '@/lib/offline';
import { Card, GlossaryTerm, StatusPill, TextLink } from '@/lib/ui';
import { formatCount, label, sentence } from '@/lib/wording';

import { SheetCaveats } from './sheet-caveats';
import { SheetEvents } from './sheet-events';
import { SheetExpectedGame } from './sheet-expected-game';
import { SheetOutcomeBlock } from './sheet-outcome';
import { SheetSensitivity } from './sheet-sensitivity';

import type { AlertSheetView } from './queries';
import type { EpochMs } from '@/lib/time';
import type { ReactNode } from 'react';

/** The heading of a sheet: its number, its player with the link to their page, its status and its late mark (ALE-24, ALE-26). */
function SheetHeading({ sheet }: Pick<AlertSheetView, 'sheet'>): ReactNode {
  return (
    <Card title={sentence('tracking.sheetNumber', { n: formatCount(sheet.number) })}>
      <p className="flex flex-wrap items-center gap-2">
        <TextLink href={paths.player(sheet.player.id)} label={sheet.player.displayName} />
        <StatusPill label={label('AlertSheetStatus', sheet.status)} />
        {sheet.isLate && (
          <span className="text-sm font-medium">
            <GlossaryTerm term="lateSheet" />
          </span>
        )}
      </p>
    </Card>
  );
}

/**
 * An alert sheet from top to bottom, with nothing to expand (IHM-34): its heading, its
 * events, the verdict with its number of cases, the expected game, the caveats, the outcome
 * once there is one, and the standing notice, which ends every sheet (ALE-17). The device
 * keeps no copy of a sheet that is not open (IHM-57, CL-IHM-15).
 */
export function AlertSheet({
  view,
  now,
}: Readonly<{ view: AlertSheetView; now: EpochMs }>): ReactNode {
  const { sheet, sections, outcomes, zone } = view;
  const { player, expectedGames, caveats } = sheet;
  return (
    <div className="flex flex-col gap-6">
      {sheet.status !== 'open' && <NotKeptOffline />}
      <SheetHeading sheet={sheet} />
      <SheetEvents sections={sheet.sections} expectedGames={expectedGames} zone={zone} />
      <SheetSensitivity playerName={player.displayName} sections={sections} zone={zone} />
      <SheetExpectedGame
        playerName={player.displayName}
        entries={expectedGames}
        zone={zone}
        now={now}
      />
      <SheetCaveats caveats={caveats} sections={sheet.sections} />
      <SheetOutcomeBlock outcomes={outcomes} zone={zone} />
      {/* The dated updates of the sheet come here (ALE-20). */}
      <p>{sentence('alerts.standingNotice')}</p>
    </div>
  );
}
