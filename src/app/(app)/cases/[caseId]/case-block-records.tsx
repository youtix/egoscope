import { formatGameTime, formatInstant } from '@/lib/time';
import { GlossaryTerm } from '@/lib/ui';
import { definition, formatGap, label, sentence, valueLabel } from '@/lib/wording';

import { Facts, NamedCard } from './case-block-facts';

import type { Fact } from './case-block-facts';
import type { CaseDecisionItem, CaseHistoryItem } from '@/lib/sensitivity';
import type { ReactNode } from 'react';

// The index of no history line, as `findIndex` gives it when no line names a game.
const NO_LINE = -1;

/** A line under a label: the label, muted, then its text. */
function Labeled({ name, text }: Readonly<{ name: ReactNode; text: string }>): ReactNode {
  return (
    <span>
      <span className="text-ink-muted">{name}</span> {text}
    </span>
  );
}

/**
 * The reason of a decision, from the closed list of its kind (SEN-17): an exclusion has
 * an exclusion reason and a reinstatement a reinstatement reason, never both.
 */
function reasonsOf({ exclusionReason, reinstatementReason }: CaseDecisionItem): readonly string[] {
  return [
    ...(exclusionReason === null ? [] : [valueLabel('ManualExclusionReason', exclusionReason)]),
    ...(reinstatementReason === null
      ? []
      : [valueLabel('ManualReinstatementReason', reinstatementReason)]),
  ];
}

/** A manual decision: when, what, why, its comment and the status it found (SEN-17). */
function decisionFact(decision: CaseDecisionItem, zone: string): Fact {
  return {
    key: `${String(decision.decidedAt)}-${decision.kind}`,
    term: formatInstant(decision.decidedAt, zone, 'short'),
    details: (
      <>
        <span className="font-medium">{valueLabel('ManualDecisionKind', decision.kind)}</span>
        {reasonsOf(decision).map((reason) => (
          <span key={reason}>{reason}</span>
        ))}
        {decision.comment !== null && (
          <Labeled name={sentence('sensitivity.comment')} text={decision.comment} />
        )}
        <span className="text-ink-muted">
          {sentence('sensitivity.statusBeforeDecision', {
            status: label('CaseStatus', decision.previousStatus),
          })}
        </span>
      </>
    ),
  };
}

/** Whether a history entry names its measured game: the first entry's, and a later one's when it differs from the entry before it (CL-SEN-12). */
function doesNameGame(entry: CaseHistoryItem, before: CaseHistoryItem | undefined): boolean {
  return entry.measuredGame !== null && before?.measuredGame?.id !== entry.measuredGame.id;
}

/**
 * Where a line of the history stands: the entry before it, the owner's zone, and whether
 * its measured game is the first label of the term on the screen.
 */
type HistoryLine = Readonly<{
  before: CaseHistoryItem | undefined;
  zone: string;
  isFirstLabel: boolean;
}>;

/**
 * The measured game of a history entry when it is news (`doesNameGame`), or its loss, "No
 * measured game" (CL-SEN-12). Its name is the term's first label on the screen when
 * `isFirstLabel`, and opens the term's definition (IHM-15, CL-IHM-26).
 */
function gameFact(entry: CaseHistoryItem, { before, zone, isFirstLabel }: HistoryLine): ReactNode {
  const { measuredGame: game } = entry;
  if (game === null) {
    return (before?.measuredGame ?? null) === null ? null : (
      <span>{sentence('sensitivity.noMeasuredGame')}</span>
    );
  }
  const name = isFirstLabel ? (
    <GlossaryTerm term="measuredGame" />
  ) : (
    definition('measuredGame').label
  );
  return doesNameGame(entry, before) ? (
    <Labeled name={name} text={formatGameTime(game, zone, 'full')} />
  ) : null;
}

/** A change of the case: when, its status with its reason, its gap with its status, its game when it changed, and its cause (SEN-07, SEN-08, SEN-37, CL-SEN-12). */
function historyFact(entry: CaseHistoryItem, line: HistoryLine): Fact {
  return {
    key: `${String(entry.recordedAt)}-${entry.status}-${entry.cause}-${String(entry.measuredGame?.id ?? 'none')}`,
    term: formatInstant(entry.recordedAt, line.zone, 'short'),
    details: (
      <>
        <span className="font-medium">{label('CaseStatus', entry.status)}</span>
        {entry.statusReason !== null && (
          <span>{valueLabel('CaseStatusReason', entry.statusReason)}</span>
        )}
        {entry.normalizedGap !== null && (
          <span>
            {formatGap(entry.normalizedGap)}
            {entry.gapStatus !== null && <> {label('GapStatus', entry.gapStatus)}</>}
          </span>
        )}
        {gameFact(entry, line)}
        <Labeled
          name={sentence('sensitivity.changeCause')}
          text={valueLabel('VerdictChangeCause', entry.cause)}
        />
      </>
    ),
  };
}

/** The manual decisions on a case, oldest first, each with its date, kind, reason, comment and the status it found (SEN-17, SEN-18). */
export function CaseDecisions({
  decisions,
  zone,
}: Readonly<{ decisions: readonly CaseDecisionItem[]; zone: string }>): ReactNode {
  return decisions.length === 0 ? null : (
    <NamedCard title={sentence('sensitivity.manualDecision')}>
      <Facts facts={decisions.map((decision) => decisionFact(decision, zone))} />
    </NamedCard>
  );
}

/**
 * The history of a case, oldest first: each change of its status, game or gap, with its
 * cause, and the game where it changed (SEN-07, SEN-08, SEN-37, CL-SEN-12). When the
 * summary above shows no measured game, the case's `measuredGame` being null, the first
 * line that names one writes the term's first label on the screen (IHM-15, CL-IHM-26).
 */
export function CaseHistory({
  history,
  measuredGame,
  zone,
}: Readonly<{
  history: readonly CaseHistoryItem[];
  measuredGame: CaseHistoryItem['measuredGame'];
  zone: string;
}>): ReactNode {
  const firstNaming =
    measuredGame === null
      ? history.findIndex((entry, index) => doesNameGame(entry, history[index - 1]))
      : NO_LINE;
  return history.length === 0 ? null : (
    <NamedCard title={sentence('sensitivity.caseHistory')}>
      <Facts
        facts={history.map((entry, index) =>
          historyFact(entry, {
            before: history[index - 1],
            zone,
            isFirstLabel: index === firstNaming,
          }),
        )}
      />
    </NamedCard>
  );
}
