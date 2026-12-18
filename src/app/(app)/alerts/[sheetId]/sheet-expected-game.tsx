import { formatGameTime, formatTimeRemaining } from '@/lib/time';
import { Card, DefinitionList } from '@/lib/ui';
import { sentence, valueLabel } from '@/lib/wording';

import type { ExpectedGameEntry } from '@/lib/alerts';
import type { EpochMs, TipOff } from '@/lib/time';
import type { DefinitionItem } from '@/lib/ui';
import type { ReactNode } from 'react';

type SheetExpectedGameProps = Readonly<{
  playerName: string;
  entries: readonly ExpectedGameEntry[];
  zone: string;
  now: EpochMs;
}>;

/** An entry that names a game, current or superseded, with the start it recorded. */
type GameEntry = ExpectedGameEntry & Readonly<{ scheduledStartAt: EpochMs }>;

const hasGame = (entry: ExpectedGameEntry): entry is GameEntry => entry.scheduledStartAt !== null;

/** The start and its to-be-determined flag as the entry recorded them, never the game's own now (C-44). */
const tipOffOf = ({ scheduledStartAt, isStartTimeTbd }: GameEntry): TipOff => ({
  scheduledStartAt,
  isStartTimeTbd,
});

/** The opponent and, when the calendar says it, home or away (STA-26). */
function gameItems({ opponent, isHome }: GameEntry): readonly DefinitionItem[] {
  return [
    ...(opponent === null
      ? []
      : [{ term: sentence('interface.opponent'), details: opponent.name }]),
    ...(isHome === null
      ? []
      : [
          {
            term: sentence('interface.homeOrAway'),
            details: valueLabel('GameVenue', isHome ? 'home' : 'away'),
          },
        ]),
  ];
}

/**
 * The current expected game: its tip-off in the owner's zone, named, with its US date and
 * part of day when they differ; the opponent, home or away; the time remaining computed at
 * display, none once the game has started; that it is the measured game unless the player
 * is absent; and why it is the next one when the reference date follows the tip-off of
 * the team's game that day (ALE-15, IHM-14, CL-ALE-02, CL-STA-14).
 */
function CurrentGame({
  entry,
  playerName,
  zone,
  now,
}: Readonly<{ entry: GameEntry; playerName: string; zone: string; now: EpochMs }>): ReactNode {
  const tipOff = tipOffOf(entry);
  const remaining = formatTimeRemaining(tipOff, now, zone);
  return (
    <div className="flex flex-col gap-2">
      <p className="font-semibold">{formatGameTime(tipOff, zone, 'full')}</p>
      <DefinitionList
        items={[
          ...gameItems(entry),
          ...(remaining === null
            ? []
            : [{ term: sentence('alerts.timeRemaining'), details: remaining }]),
        ]}
      />
      <p>{sentence('alerts.measuredUnlessAbsent', { player: playerName })}</p>
      {entry.passedGameId !== null && <p>{sentence('alerts.referenceAfterTipOff')}</p>}
    </div>
  );
}

/** A superseded game, struck through as it was recorded, with the reason it was replaced (ALE-23). */
function SupersededGame({ entry, zone }: Readonly<{ entry: GameEntry; zone: string }>): ReactNode {
  return (
    <li className="flex flex-col gap-0.5">
      <s className="flex flex-wrap gap-x-2 text-ink-muted">
        <span>{formatGameTime(tipOffOf(entry), zone, 'full')}</span>
        {entry.opponent !== null && <span>{entry.opponent.name}</span>}
      </s>
      {entry.supersessionReason !== null && (
        <span className="text-sm font-medium">
          {valueLabel('ExpectedGameChangeReason', entry.supersessionReason)}
        </span>
      )}
    </li>
  );
}

/**
 * The expected-game block of an alert sheet (ALE-15, ALE-23, CL-ALE-02): the current
 * expected game, or "Expected game unknown" with its reason, then each game it replaced,
 * struck through with its reason, in the order recorded. It says nothing of the coming
 * game's performance (ALE-18).
 */
export function SheetExpectedGame({
  playerName,
  entries,
  zone,
  now,
}: SheetExpectedGameProps): ReactNode {
  const games = entries.filter((entry) => hasGame(entry));
  const current = games.find((entry) => entry.state === 'current');
  const unknownReason = entries.find((entry) => entry.state === 'unknown')?.unknownReason ?? null;
  const superseded = games.filter((entry) => entry.state === 'superseded');
  return (
    <Card title={sentence('tracking.expectedGame')}>
      {current !== undefined && (
        <CurrentGame entry={current} playerName={playerName} zone={zone} now={now} />
      )}
      {unknownReason !== null && (
        <p className="flex flex-wrap gap-x-2">
          <span className="font-semibold">{sentence('alerts.expectedGameUnknown')}</span>
          <span>{valueLabel('ExpectedGameUnknownReason', unknownReason)}</span>
        </p>
      )}
      {superseded.length > 0 && (
        <ul className="flex flex-col gap-2">
          {superseded.map((entry) => (
            <SupersededGame key={entry.id} entry={entry} zone={zone} />
          ))}
        </ul>
      )}
    </Card>
  );
}
