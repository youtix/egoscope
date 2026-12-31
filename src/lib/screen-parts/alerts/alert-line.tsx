import { formatGameTime } from '@/lib/time';
import { Badge, DefinitionList, GlossaryTerm, StatusPill, TextLink, Verdict } from '@/lib/ui';
import { formatCount, formatGap, label, sentence, valueLabel } from '@/lib/wording';

import type {
  AlertSheetLine,
  ExpectedGameEntry,
  OutcomeSummary,
  SheetSnapshot,
} from '@/lib/alerts';
import type { DefinitionItem } from '@/lib/ui';
import type { Route } from 'next';
import type { ComponentProps, ReactNode } from 'react';

/**
 * Whether the line writes the labels of its glossary terms as plain text, for a line
 * after the one that showed the term's first label on the screen (IHM-15, CL-IHM-26).
 * The terms that only a full line shows are optional.
 */
type AlertLinePlainTerms = Readonly<{
  eventType: boolean;
  verdict: boolean;
  followedPlayer?: boolean;
  normalizedGap?: boolean;
  caseCategory?: boolean;
}>;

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
  /**
   * Whether the line also writes what the alert history shows of a sheet (IHM-33): its
   * player, why it was canceled, and the gap and the category of each of its outcomes.
   * Home passes it too, for the player of its open sheets, which hold neither a
   * cancellation reason nor an outcome. Absent, it leaves them out, as the page of one
   * player does (IHM-22).
   */
  isFull?: boolean;
  /**
   * The time remaining before the expected game, already written, which Home shows right
   * after the game (ALE-15, CL-ALE-23): the part reads no clock and computes no time.
   * Absent or null, the line leaves it out.
   */
  timeRemaining?: string | null;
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

/** A value, marked provisional while its case's gap is (CL-ALE-12). */
function OutcomeValue({
  value,
  isProvisional,
}: Readonly<{ value: string; isProvisional: boolean }>): ReactNode {
  return (
    <span className="flex flex-wrap items-center gap-2">
      <span className="tabular-nums">{value}</span>
      {isProvisional && <Badge label={label('GapStatus', 'provisional')} />}
    </span>
  );
}

/** The gap and the category of one outcome, each only once its case has it (IHM-33, SUI-22). */
function outcomeItems(
  { gap, gapStatus, category }: OutcomeSummary,
  plain: Readonly<{ normalizedGap: boolean; caseCategory: boolean }>,
): readonly DefinitionItem[] {
  const isProvisional = gapStatus === 'provisional';
  return [
    ...(gap === null
      ? []
      : [
          {
            term: <GlossaryTerm term="normalizedGap" plain={plain.normalizedGap} />,
            key: 'gap',
            details: <OutcomeValue value={formatGap(gap)} isProvisional={isProvisional} />,
          },
        ]),
    ...(category === null
      ? []
      : [
          {
            term: <GlossaryTerm term="caseCategory" plain={plain.caseCategory} />,
            key: 'category',
            details: (
              <OutcomeValue
                value={valueLabel('CaseCategory', category)}
                isProvisional={isProvisional}
              />
            ),
          },
        ]),
  ];
}

/**
 * The outcomes of a closed sheet, one per case, each with its own gap and category
 * (IHM-33, SUI-22, CL-ALE-12); a term opens its definition at its first label among them.
 */
function Outcomes({
  outcomes,
  plain,
}: Readonly<{ outcomes: readonly OutcomeSummary[]; plain: AlertLinePlainTerms }>): ReactNode {
  const firstGap = outcomes.find(({ gap }) => gap !== null);
  const firstCategory = outcomes.find(({ category }) => category !== null);
  return outcomes
    .filter(({ gap, category }) => gap !== null || category !== null)
    .map((outcome) => (
      <DefinitionList
        key={outcome.eventId}
        items={outcomeItems(outcome, {
          normalizedGap: plain.normalizedGap === true || outcome !== firstGap,
          caseCategory: plain.caseCategory === true || outcome !== firstCategory,
        })}
      />
    ));
}

/**
 * The facts of the line, in their order: the player of a full line, the types of the
 * sheet's sections, its live expected game, the time remaining when one is given and, on a
 * full line, why it was canceled.
 */
function factItems({
  line,
  zone,
  plain,
  isFull,
  timeRemaining,
}: Required<Omit<AlertLineProps, 'sheetPath'>>): readonly DefinitionItem[] {
  const { expectedGame, cancellationReason } = line;
  return [
    ...(isFull
      ? [
          {
            term: <GlossaryTerm term="followedPlayer" plain={plain.followedPlayer} />,
            key: 'player',
            details: line.player.displayName,
          },
        ]
      : []),
    {
      term: <GlossaryTerm term="eventType" plain={plain.eventType} />,
      key: 'types',
      details: line.eventTypes.map((type) => type.name).join(', '),
    },
    ...(expectedGame === null ? [] : [gameItem(expectedGame, zone)]),
    ...(timeRemaining === null
      ? []
      : [{ term: sentence('alerts.timeRemaining'), details: timeRemaining }]),
    ...(isFull && cancellationReason !== null
      ? [
          {
            term: sentence('alerts.cancellationReason'),
            details: valueLabel('AlertSheetCancellationReason', cancellationReason),
          },
        ]
      : []),
  ];
}

/**
 * The verdict at issue with its profile confidence and its valid cases or, for a sheet
 * without a profile, whether it is being computed or its type has no measured case yet
 * (ALE-05, ALE-06, CL-ALE-27).
 */
function IssuedVerdict({
  line: { issuedProfile: profile, isProfilePending },
  isPlain,
}: Readonly<{ line: AlertSheetLine; isPlain: boolean }>): ReactNode {
  if (profile === null) {
    return (
      <p>
        {isProfilePending
          ? valueLabel('ProfileSnapshotState', 'pending')
          : valueLabel('ProfileStatusNotice', 'no_measured_case_yet')}
      </p>
    );
  }
  return (
    <Verdict
      verdict={verdictOf(profile)}
      confidence={profile.profileConfidence}
      validCount={profile.validCount}
      plain={isPlain}
    />
  );
}

/**
 * The line of an alert sheet, as the player page, the alert history and Home show it
 * (IHM-22, IHM-33): its number, linking to the sheet, its status and its late mark; the
 * types of its sections; its live expected game; and the verdict at issue with its profile
 * confidence and valid cases, or why there is none (ALE-05, ALE-06, ALE-24, ALE-26,
 * CL-ALE-27). With `isFull`, also its player, why it was canceled, and the gap and the
 * category of each outcome of a closed sheet (SUI-22, CL-ALE-12). With `timeRemaining`,
 * also the time remaining before that game, as the caller wrote it (ALE-15, CL-ALE-23).
 */
export function AlertLine({
  line,
  zone,
  plain,
  sheetPath,
  isFull = false,
  timeRemaining = null,
}: AlertLineProps): ReactNode {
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
      <DefinitionList items={factItems({ line, zone, plain, isFull, timeRemaining })} />
      <IssuedVerdict line={line} isPlain={plain.verdict} />
      {isFull && <Outcomes outcomes={line.outcomes} plain={plain} />}
    </div>
  );
}
