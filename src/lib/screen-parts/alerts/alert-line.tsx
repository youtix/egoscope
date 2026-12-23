import { formatGameTime } from '@/lib/time';
import { Badge, DefinitionList, GlossaryTerm, StatusPill, TextLink, Verdict } from '@/lib/ui';
import { formatCount, label, sentence, valueLabel } from '@/lib/wording';

import type { AlertSheetLine, ExpectedGameEntry, SheetSnapshot } from '@/lib/alerts';
import type { DefinitionItem } from '@/lib/ui';
import type { Route } from 'next';
import type { ComponentProps, ReactNode } from 'react';

/**
 * Whether the line writes the labels of its glossary terms as plain text, for a line
 * after the one that showed the term's first label on the screen (IHM-15, CL-IHM-26).
 */
type AlertLinePlainTerms = Readonly<{ eventType: boolean; verdict: boolean }>;

type AlertLineProps = Readonly<{
  line: AlertSheetLine;
  /** The owner's zone, `display.timeZone`, in which the game is written. */
  zone: string;
  plain: AlertLinePlainTerms;
  /**
   * The address of an alert sheet, `paths.alertSheet` of `@/lib/navigation`, which the route
   * passes in: the barrel of `@/lib/navigation` carries server-only code, and client
   * components import this part's barrel.
   */
  sheetPath: (sheetNumber: number) => Route<`/alerts/${string}`>;
}>;

type VerdictValue = ComponentProps<typeof Verdict>['verdict'];

/** The verdict at issue, from its stored level and its direction, null exactly when the level is inconclusive (SEN-23, ALE-09). */
function verdictOf({ verdictLevel, verdictDirection }: SheetSnapshot): VerdictValue {
  if (verdictLevel === 'inconclusive') {
    return { level: verdictLevel, direction: null };
  }
  if (verdictDirection === null) {
    throw new Error(`A ${verdictLevel} verdict holds no direction, which its row check refuses.`);
  }
  return { level: verdictLevel, direction: verdictDirection };
}

/**
 * The live expected game of the sheet: its tip-off in the owner's zone, with its US day
 * when it differs and "time TBD" for a time still to be determined, or "Expected game
 * unknown" with its reason (ALE-15, ALE-23, CL-TRV-02, CL-IHM-07).
 */
function gameItem(entry: ExpectedGameEntry, zone: string): DefinitionItem {
  const { scheduledStartAt, isStartTimeTbd, unknownReason } = entry;
  if (scheduledStartAt !== null) {
    return {
      term: valueLabel('ExpectedGameState', 'current'),
      details: formatGameTime({ scheduledStartAt, isStartTimeTbd }, zone, 'full'),
    };
  }
  if (unknownReason === null) {
    throw new Error(
      `The expected-game entry ${String(entry.id)} holds neither a game nor a reason.`,
    );
  }
  return {
    term: valueLabel('ExpectedGameState', 'unknown'),
    details: valueLabel('ExpectedGameUnknownReason', unknownReason),
  };
}

/**
 * The line of an alert sheet, as the player page, the alert history and Home show it
 * (IHM-22, IHM-33): its number, linking to the sheet, its status and its late mark; the
 * types of its sections; its live expected game; and the verdict at issue with its profile
 * confidence and valid cases, or "Profile being computed" while its profile has no values
 * yet (ALE-05, ALE-06, ALE-24, ALE-26).
 */
export function AlertLine({ line, zone, plain, sheetPath }: AlertLineProps): ReactNode {
  const { issuedProfile: profile, expectedGame } = line;
  const types: DefinitionItem = {
    term: <GlossaryTerm term="eventType" plain={plain.eventType} />,
    key: 'types',
    details: line.eventTypes.map((type) => type.name).join(', '),
  };
  return (
    <div className="flex flex-col gap-2">
      <p className="flex flex-wrap items-center gap-2">
        <TextLink
          href={sheetPath(line.number)}
          label={sentence('tracking.sheetNumber', { n: formatCount(line.number) })}
        />
        <StatusPill label={label('AlertSheetStatus', line.status)} />
        {line.isLate && <Badge label={valueLabel('AlertSheetTiming', 'late')} />}
      </p>
      <DefinitionList
        items={expectedGame === null ? [types] : [types, gameItem(expectedGame, zone)]}
      />
      {profile === null ? (
        <p>{valueLabel('ProfileSnapshotState', 'pending')}</p>
      ) : (
        <Verdict
          verdict={verdictOf(profile)}
          confidence={profile.profileConfidence}
          validCount={profile.validCount}
          plain={plain.verdict}
        />
      )}
    </div>
  );
}
