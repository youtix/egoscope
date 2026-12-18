import { formatDate, formatInstant, gameDay } from '@/lib/time';
import { Card } from '@/lib/ui';
import { label, sentence, valueLabel } from '@/lib/wording';

import type { StatusHistoryEntry, TeamHistoryEntry } from '@/lib/players';
import type { EpochMs } from '@/lib/time';
import type { ReactNode } from 'react';

/** What the histories need to write their lines: the owner's zone, the team names, the verifying games' starts. */
export type HistoryContext = Readonly<{
  zone: string;
  /** A team's name, or "Without team" for none (CL-JOU-20). */
  teamText: (teamId: number | null) => string;
  /** The start of each game that verified an entered team change, by game identifier. */
  gameStarts: ReadonlyMap<number, EpochMs>;
}>;

/** One status change: its date, the statuses it went from and to, and its reason if one was chosen (JOU-15, CL-JOU-12). */
function statusLine(entry: StatusHistoryEntry, zone: string): string {
  const values = {
    date: formatInstant(entry.changedAt, zone, 'short'),
    from: label('PlayerStatus', entry.fromStatus),
    to: label('PlayerStatus', entry.toStatus),
  };
  return entry.reason === null
    ? sentence('players.statusChanged', values)
    : sentence('players.statusChangedWithReason', {
        ...values,
        reason: valueLabel('PlayerStatusChangeReason', entry.reason),
      });
}

/**
 * The mark of an entered team change (CL-JOU-03): verified by the game of its US Eastern
 * date when a game verified it, otherwise not yet verified, a void entry included.
 */
function verification(gameId: number | null, gameStarts: HistoryContext['gameStarts']): string {
  const start = gameId === null ? undefined : gameStarts.get(gameId);
  return start === undefined
    ? valueLabel('TeamChangeVerification', 'unverified')
    : valueLabel('TeamChangeVerification', 'verified', { date: formatDate(gameDay(start)) });
}

/** One team change: its date, the teams it went from and to, its origin and, entered, its mark (JOU-13, CL-JOU-03). */
function teamLine(entry: TeamHistoryEntry, context: HistoryContext): string {
  const values = {
    date: formatInstant(entry.changedAt, context.zone, 'short'),
    from: context.teamText(entry.previousTeamId),
    to: context.teamText(entry.newTeamId),
    origin: valueLabel('TeamChangeOrigin', entry.origin),
  };
  return entry.origin === 'entered'
    ? sentence('players.enteredTeamChanged', {
        ...values,
        verification: verification(entry.gameId, context.gameStarts),
      })
    : sentence('players.teamChanged', values);
}

/** A line of a history: its text, keyed by its instant and its text, which no two changes share. */
type DatedLine = Readonly<{ key: string; text: string }>;

/** The line of `entry` written by `write`. */
function datedLine<E extends Readonly<{ changedAt: EpochMs }>>(
  entry: E,
  write: (entry: E) => string,
): DatedLine {
  const text = write(entry);
  return { key: `${String(entry.changedAt)} ${text}`, text };
}

/** A titled list of dated lines, oldest first, or the sentence that says it is empty. */
function DatedLines({
  title,
  lines,
  empty,
}: Readonly<{ title: string; lines: readonly DatedLine[]; empty: string }>): ReactNode {
  return (
    <Card title={title} headingLevel="h3">
      {lines.length === 0 ? (
        <p className="text-ink-muted">{empty}</p>
      ) : (
        <ol aria-label={title} className="flex flex-col gap-2">
          {lines.map((line) => (
            <li key={line.key}>{line.text}</li>
          ))}
        </ol>
      )}
    </Card>
  );
}

/**
 * The status and team histories of the player page, oldest first (JOU-13, JOU-15,
 * IHM-22): each status change with its reason, each team change from the team chosen at
 * addition on, with its origin and, entered, "not yet verified" or "verified by the game
 * of {date}"; a void entry is followed by the change back that its game observed
 * (CL-JOU-03).
 */
export function IdentityHistory({
  statuses,
  teams,
  context,
}: Readonly<{
  statuses: readonly StatusHistoryEntry[];
  teams: readonly TeamHistoryEntry[];
  context: HistoryContext;
}>): ReactNode {
  return (
    <>
      <DatedLines
        title={sentence('players.statusHistory')}
        lines={statuses.map((entry) =>
          datedLine(entry, (status) => statusLine(status, context.zone)),
        )}
        empty={sentence('players.noStatusChange')}
      />
      <DatedLines
        title={sentence('players.teamHistory')}
        lines={teams.map((entry) => datedLine(entry, (team) => teamLine(team, context)))}
        empty={sentence('players.noTeamChange')}
      />
    </>
  );
}
