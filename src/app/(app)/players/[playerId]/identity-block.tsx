import 'server-only';

import { inArray } from 'drizzle-orm';
import { notFound } from 'next/navigation';

import { games, getDb } from '@/lib/db';
import { pendingMappings, teams } from '@/lib/games';
import { paths } from '@/lib/navigation';
import { getParam } from '@/lib/params';
import { get as getPlayer, history } from '@/lib/players';
import { formatDayAndMonth, formatInstant, toEpochMs } from '@/lib/time';
import { Badge, Card, DefinitionList, GlossaryTerm, LinkButton, Notice } from '@/lib/ui';
import { label, sentence, valueLabel } from '@/lib/wording';

import { CurrentStatus } from './current-status';
import {
  pausePlayerAction,
  reactivatePlayerAction,
  withdrawPlayerAction,
} from './identity-block-actions';
import { IdentityHistory } from './identity-history';
import { StatusDialog } from './status-dialog';

import type { HistoryContext } from './identity-history';
import type { StatusChangeKind } from './status-fields';
import type { Database } from '@/lib/db';
import type {
  NameVariant,
  PlayerDetail,
  PlayerHistoryEntry,
  PlayerStatus,
  StatusHistoryEntry,
  TeamHistoryEntry,
} from '@/lib/players';
import type { EpochMs } from '@/lib/time';
import type { ReactNode } from 'react';

// The status changes that each status allows, as the page offers them (JOU-15, JOU-27).
const OFFERED_CHANGES = {
  active: ['pause', 'withdraw'],
  paused: ['reactivate', 'withdraw'],
  withdrawn: ['reactivate'],
} as const satisfies Readonly<Record<PlayerStatus, readonly StatusChangeKind[]>>;

// The status action of each change.
const STATUS_ACTIONS = {
  pause: pausePlayerAction,
  withdraw: withdrawPlayerAction,
  reactivate: reactivatePlayerAction,
} as const satisfies Readonly<Record<StatusChangeKind, unknown>>;

/** What the block shows of the player besides his identity. */
type IdentityFacts = Readonly<{
  statuses: readonly StatusHistoryEntry[];
  teamChanges: readonly TeamHistoryEntry[];
  isMappingToEstablish: boolean;
  context: HistoryContext;
}>;

/**
 * The start of each game that `entries` name, by game: those that verified an entered
 * change, whose date its mark writes (CL-JOU-03). One query, whatever their number, and
 * none when no change names a game.
 */
async function gameStartsOf(
  db: Database,
  entries: readonly TeamHistoryEntry[],
): Promise<ReadonlyMap<number, EpochMs>> {
  const gameIds = entries.map((entry) => entry.gameId).filter((gameId) => gameId !== null);
  if (gameIds.length === 0) {
    return new Map();
  }
  const rows = await db
    .select({ id: games.id, start: games.scheduledStartAt })
    .from(games)
    .where(inArray(games.id, gameIds));
  return new Map(rows.map(({ id, start }) => [id, toEpochMs(start.getTime())]));
}

/** A team's name, as the list of players writes it, or "Without team" (CL-JOU-20). */
async function teamTextOf(db: Database): Promise<HistoryContext['teamText']> {
  const latest = await teams(db);
  const names = new Map(latest.map((team) => [team.teamId, team]));
  return (teamId) => {
    if (teamId === null) {
      return sentence('players.withoutTeam');
    }
    const team = names.get(teamId);
    return team === undefined
      ? sentence('interface.unknownValue')
      : sentence('interface.teamName', { location: team.location, name: team.name });
  };
}

/** His histories, his mapping status, read through `games`, and what writes them (JOU-10, IHM-22). */
async function identityFacts(db: Database, playerId: string): Promise<IdentityFacts> {
  const entries: readonly PlayerHistoryEntry[] = await history(db, playerId);
  const teamChanges = entries.filter((entry) => entry.kind === 'team');
  const pending = await pendingMappings(db);
  return {
    statuses: entries.filter((entry) => entry.kind === 'status'),
    teamChanges,
    isMappingToEstablish: pending.some((mapping) => mapping.playerId === playerId),
    context: {
      zone: await getParam(db, 'display.timeZone'),
      teamText: await teamTextOf(db),
      gameStarts: await gameStartsOf(db, teamChanges),
    },
  };
}

/** A name variant, with its kind and, when it also names others, its ambiguous flag (JOU-08, JOU-09). */
function Variant({ variant }: Readonly<{ variant: NameVariant }>): ReactNode {
  return (
    <span className="flex flex-wrap items-center gap-2">
      {variant.text}
      <Badge label={valueLabel('NameVariantKind', variant.kind)} />
      {variant.isAmbiguous ? <Badge label={sentence('players.ambiguous')} /> : null}
    </span>
  );
}

/** His name variants, or the sentence that says he has none. */
function Variants({ variants }: Readonly<{ variants: readonly NameVariant[] }>): ReactNode {
  return variants.length === 0 ? (
    sentence('players.noNameVariant')
  ) : (
    <ul className="flex flex-col gap-1">
      {variants.map((variant) => (
        <li key={variant.id}>
          <Variant variant={variant} />
        </li>
      ))}
    </ul>
  );
}

/** His identity: status, current team, name variants, birthday and the date he was added (JOU-08, CL-JOU-16). */
function Identity({
  player,
  context,
}: Readonly<{ player: PlayerDetail; context: HistoryContext }>): ReactNode {
  const { birthday } = player;
  return (
    <DefinitionList
      items={[
        {
          term: sentence('players.status'),
          details: <CurrentStatus label={label('PlayerStatus', player.status)} />,
        },
        { term: sentence('players.currentTeam'), details: context.teamText(player.currentTeamId) },
        {
          term: <GlossaryTerm term="nameVariants" />,
          key: 'nameVariants',
          details: <Variants variants={player.variants} />,
        },
        {
          term: sentence('players.birthday'),
          details:
            birthday === null
              ? sentence('players.noBirthday')
              : formatDayAndMonth(birthday.month, birthday.day),
        },
        {
          term: sentence('players.addedOn'),
          details: formatInstant(player.addedAt, context.zone, 'short'),
        },
      ]}
    />
  );
}

/**
 * The actions that his status allows (JOU-27): edit the identity, always; pause, active;
 * reactivate, paused or withdrawn; withdraw, active or paused; delete his data, withdrawn.
 */
function StatusActions({ player }: Readonly<{ player: PlayerDetail }>): ReactNode {
  return (
    <>
      <LinkButton href={paths.editPlayer(player.id)} label={sentence('interface.editIdentity')} />
      {OFFERED_CHANGES[player.status].map((kind) => (
        <StatusDialog
          key={`${kind} ${String(player.rowVersion)}`}
          kind={kind}
          playerName={player.displayName}
          version={player.rowVersion}
          action={STATUS_ACTIONS[kind].bind(null, player.id)}
        />
      ))}
      {player.status === 'withdrawn' ? (
        <LinkButton
          href={paths.deletePlayerData(player.id)}
          label={sentence('interface.deletePlayerData')}
          variant="danger"
        />
      ) : null}
    </>
  );
}

/**
 * The identity block of the player page (IHM-22, JOU-27): his name, status, current team
 * or "Without team", name variants with their ambiguous flags, day and month of birth or
 * "birthday not recorded: no birthday events" (CL-JOU-16), the date he was added, the
 * notice "Mapping to establish" while his mapping is pending (JOU-10), his status and team
 * histories (CL-JOU-03), and the actions that his status allows. An identifier that
 * matches no player shows the one generic page (CL-IHM-19).
 */
export async function IdentityBlock({
  playerId,
}: Readonly<{ playerId: string }>): Promise<ReactNode> {
  const database = await getDb();
  if (!database.ok) {
    return <Notice tone="danger" message={sentence('players.playerNotRead')} />;
  }
  const player = await getPlayer(database.db, playerId);
  if (player === null) {
    notFound();
  }
  const facts = await identityFacts(database.db, player.id);
  return (
    <Card title={player.displayName} actions={<StatusActions player={player} />}>
      {facts.isMappingToEstablish ? (
        <Notice tone="warning" message={label('StatsSourceMappingStatus', 'to_establish')} />
      ) : null}
      <Identity player={player} context={facts.context} />
      <IdentityHistory
        statuses={facts.statuses}
        teams={facts.teamChanges}
        context={facts.context}
      />
    </Card>
  );
}
