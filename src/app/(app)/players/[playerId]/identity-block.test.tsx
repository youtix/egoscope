import { render, screen, waitFor, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import axe from 'axe-core';
import { describe, expect, it, onTestFinished, vi } from 'vitest';

import {
  createTestDatabase,
  parameterOverrides,
  playerNameVariants,
  playerStatusChanges,
  playerTeamChanges,
  teams,
} from '@/lib/db';
import { teams as teamNames } from '@/lib/games';
import {
  DATABASE_TEST_TIMEOUT_MS,
  insertLeagueSeason,
  insertPlayer,
  insertUnmappedPlayer,
  teamOneGameOn,
} from '@/lib/testing';
import { fixedClock, installFakeClock, toEpochMs } from '@/lib/time';
import { definition } from '@/lib/wording';

import { IdentityBlock } from './identity-block';

import type { StatusState } from './status-fields';
import type { Database, getDb } from '@/lib/db';

/** A status action of the page, bound to the player's identifier by the block. */
type StatusAction = (
  playerId: string,
  previous: StatusState,
  formData: FormData,
) => Promise<StatusState>;

// The database that `getDb()` gives the block: each test serves one of its own.
const harness = vi.hoisted(() => ({ getDb: vi.fn<typeof getDb>() }));

vi.mock(import('@/lib/db'), async (importOriginal) => ({
  ...(await importOriginal()),
  getDb: harness.getDb,
}));

// The three status actions, watched: each answers the state the form started from, changing
// nothing, so that a test sees which action a dialog of the block calls (their test runs them).
const statusActions = vi.hoisted(() => ({
  pausePlayerAction: vi.fn<StatusAction>(),
  withdrawPlayerAction: vi.fn<StatusAction>(),
  reactivatePlayerAction: vi.fn<StatusAction>(),
}));

vi.mock(import('./identity-block-actions'), () => statusActions);

// The WCAG 2.2 A and AA rules, as the end-to-end watch runs them (CL-IHM-08).
const WCAG_22_AA = { runOnly: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'] };
const NOT_FOUND = 'NEXT_HTTP_ERROR_FALLBACK;404';
// Wednesday 25 November 2026, 10:30 Paris time, 04:30 New York time.
const AT = toEpochMs(Date.UTC(2026, 10, 25, 9, 30));
const UNKNOWN_PLAYER = '3f2b8c1e-5d4a-4e6f-9a7b-1c2d3e4f5a6b';
const PLAYER_NAME = 'Orrin Thistlewood';

/** A database of the test's own, which the block reaches through `getDb()`. */
async function servedDatabase(): Promise<Database> {
  onTestFinished(installFakeClock(fixedClock(AT)));
  const database = await createTestDatabase();
  onTestFinished(database.close);
  harness.getDb.mockResolvedValue({ ok: true, db: database.db });
  return database.db;
}

/** The application identifier of the team of the invented league named `name`. */
async function teamId(db: Database, name: string): Promise<number> {
  const latest = await teamNames(db);
  const team = latest.find((candidate) => candidate.name === name);
  if (team === undefined) {
    throw new Error(`No team is named ${name}.`);
  }
  return team.teamId;
}

/**
 * An active player of the Herons, born on 14 March, with a spelling variant and an
 * ambiguous nickname, paused then reactivated, and whose team history holds the team
 * chosen at his addition, verified by his game of 10 November, an entered trade to the
 * Lynx that his game of 13 November for the Herons made void, the change back that this
 * game observed, then a change to a team that no season names.
 */
async function historiedPlayer(db: Database) {
  await insertLeagueSeason(db, '2026-27');
  const herons = await teamId(db, 'Herons');
  const lynx = await teamId(db, 'Lynx');
  const [unnamed] = await db
    .insert(teams)
    .values({ abbreviation: 'UNN', name: 'Unnamed' })
    .returning();
  const verifying = await teamOneGameOn(db, '2026-11-10');
  const voiding = await teamOneGameOn(db, '2026-11-13');
  const player = await insertPlayer(db, {
    overrides: {
      displayName: PLAYER_NAME,
      currentTeamId: herons,
      birthdayMonth: 3,
      birthdayDay: 14,
    },
  });
  await db.insert(playerNameVariants).values([
    {
      playerId: player.id,
      kind: 'spelling',
      text: 'Orin Thistlewood',
      normalizedText: 'orin thistlewood',
    },
    {
      playerId: player.id,
      kind: 'nickname',
      text: 'Thistle',
      normalizedText: 'thistle',
      isAmbiguous: true,
    },
  ]);
  await db.insert(playerStatusChanges).values([
    {
      playerId: player.id,
      changedAt: new Date(Date.UTC(2026, 10, 10, 8)),
      fromStatus: 'active',
      toStatus: 'paused',
    },
    {
      playerId: player.id,
      changedAt: new Date(Date.UTC(2026, 10, 12, 8)),
      fromStatus: 'paused',
      toStatus: 'active',
      reason: 'other',
    },
  ]);
  await db.insert(playerTeamChanges).values([
    {
      playerId: player.id,
      changedAt: new Date(Date.UTC(2026, 10, 2, 10)),
      previousTeamId: null,
      newTeamId: herons,
      origin: 'entered',
      gameId: verifying.gameId,
    },
    {
      playerId: player.id,
      changedAt: new Date(Date.UTC(2026, 10, 12, 8)),
      previousTeamId: herons,
      newTeamId: lynx,
      origin: 'entered',
      gameId: null,
    },
    {
      playerId: player.id,
      changedAt: new Date(voiding.scheduledStartAt),
      previousTeamId: lynx,
      newTeamId: herons,
      origin: 'observed',
      gameId: voiding.gameId,
    },
    {
      playerId: player.id,
      changedAt: new Date(Date.UTC(2026, 10, 20, 8)),
      previousTeamId: herons,
      newTeamId: unnamed?.id ?? null,
      origin: 'observed',
      gameId: null,
    },
  ]);
  return player;
}

/** The identity's values, in its order. */
function identityValues(): readonly (string | null)[] {
  return screen.getAllByRole('definition').map((value) => value.textContent);
}

/** The lines of the history titled `title`, oldest first. */
function historyLines(title: string): readonly (string | null)[] {
  return within(screen.getByRole('list', { name: title }))
    .getAllByRole('listitem')
    .map((line) => line.textContent);
}

/** The names of the block's buttons and the addresses of its links. */
function actions() {
  return {
    buttons: screen.getAllByRole('button').map((button) => button.textContent),
    links: screen
      .getAllByRole('link')
      .map((link) => [link.textContent, link.getAttribute('href')] as const),
  };
}

describe('IdentityBlock', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  it('[IHM-22] [JOU-08] [CL-JOU-16] [JOU-10] shows his name, status, current team, name variants with their ambiguous flag, day and month of birth and the date he was added, and no notice for the mapping of another player', async () => {
    const db = await servedDatabase();
    const player = await historiedPlayer(db);
    await insertUnmappedPlayer(db, { displayName: 'Tamsin Hollowell', status: 'active' });

    render(await IdentityBlock({ playerId: player.id }));

    expect(screen.getByRole('heading', { level: 2, name: PLAYER_NAME })).toBeVisible();
    expect(identityValues()).toStrictEqual([
      'Active',
      'Harbor City Herons',
      'Orin ThistlewoodSpelling variantThistleNicknameAmbiguous',
      '14 March',
      'Wed 25 Nov 2026, 10:30',
    ]);
    expect(screen.queryByText('Mapping to establish')).not.toBeInTheDocument();
  });

  it('[IHM-15] gives the name variants their definition at their label', async () => {
    const db = await servedDatabase();
    const player = await historiedPlayer(db);

    render(await IdentityBlock({ playerId: player.id }));

    expect(screen.getByRole('button', { name: 'Name variants' })).toBeVisible();
    expect(screen.getByText(definition('nameVariants').text)).toBeInTheDocument();
  });

  it('[JOU-15] [CL-JOU-12] [JOU-13] [CL-JOU-03] dates each status change with its reason, and each team change from the team chosen at addition on, with its origin and, entered, its mark', async () => {
    const db = await servedDatabase();
    const player = await historiedPlayer(db);

    render(await IdentityBlock({ playerId: player.id }));

    expect(historyLines('Status history')).toStrictEqual([
      'Tue 10 Nov 2026, 09:00: changed from Active to Paused',
      'Thu 12 Nov 2026, 09:00: changed from Paused to Active, reason: Other',
    ]);
    expect(historyLines('Team history')).toStrictEqual([
      'Mon 2 Nov 2026, 11:00: team changed from Without team to Harbor City Herons (Entered, Verified by the game of Tue 10 Nov 2026)',
      'Thu 12 Nov 2026, 09:00: team changed from Harbor City Herons to Pine Valley Lynx (Entered, Not yet verified)',
      'Sat 14 Nov 2026, 01:30: team changed from Pine Valley Lynx to Harbor City Herons (Observed)',
      'Fri 20 Nov 2026, 09:00: team changed from Harbor City Herons to Unknown (Observed)',
    ]);
  });

  it('[JOU-10] [CL-JOU-16] [IHM-14] shows the notice of a mapping to establish, his missing birthday and variants, and his dates in the owner’s zone', async () => {
    const db = await servedDatabase();
    await db
      .insert(parameterOverrides)
      .values({ parameterKey: 'display.timeZone', value: 'America/New_York' });
    const player = await insertUnmappedPlayer(db, { displayName: PLAYER_NAME, status: 'paused' });

    render(await IdentityBlock({ playerId: player.id }));

    expect(screen.getByRole('status')).toHaveTextContent('Mapping to establish');
    expect(identityValues()).toStrictEqual([
      'Paused',
      'Without team',
      'No spelling variant or nickname',
      'birthday not recorded: no birthday events',
      'Wed 25 Nov 2026, 04:30',
    ]);
    expect(historyLines('Status history')).toStrictEqual([
      'Wed 25 Nov 2026, 04:30: changed from Active to Paused',
    ]);
    expect(screen.getByText('No team change is recorded for him.')).toBeVisible();
  });

  it('[IHM-22] says that his status never changed', async () => {
    const db = await servedDatabase();
    const player = await insertPlayer(db);

    render(await IdentityBlock({ playerId: player.id }));

    expect(screen.getByText('His status has not changed since he was added.')).toBeVisible();
  });

  it.each([
    ['active', ['Pause', 'Withdraw'], []],
    ['paused', ['Reactivate', 'Withdraw'], []],
    ['withdrawn', ['Reactivate'], [['Delete player data', 'delete']]],
  ] as const)(
    '[JOU-27] [CL-IHM-08] offers a player whose status is %s the edit of his identity and only the changes that status allows',
    async (status, changes, deletion) => {
      const db = await servedDatabase();
      const player = await insertPlayer(db, { overrides: { status } });

      const { container } = render(await IdentityBlock({ playerId: player.id }));

      expect(actions()).toStrictEqual({
        buttons: ['Name variants', ...changes],
        links: [
          ['Edit identity', `/players/${player.id}/edit`],
          ...deletion.map(([text, segment]) => [text, `/players/${player.id}/${segment}`]),
        ],
      });
      const audit = await axe.run(container, WCAG_22_AA);
      expect(audit.violations).toStrictEqual([]);
    },
  );

  it.each([
    {
      status: 'active',
      trigger: 'Pause',
      confirm: 'Confirm the pause',
      called: 'pausePlayerAction',
    },
    {
      status: 'active',
      trigger: 'Withdraw',
      confirm: 'Confirm the withdrawal',
      called: 'withdrawPlayerAction',
    },
    {
      status: 'paused',
      trigger: 'Withdraw',
      confirm: 'Confirm the withdrawal',
      called: 'withdrawPlayerAction',
    },
    {
      status: 'paused',
      trigger: 'Reactivate',
      confirm: 'Confirm the reactivation',
      called: 'reactivatePlayerAction',
    },
    {
      status: 'withdrawn',
      trigger: 'Reactivate',
      confirm: 'Confirm the reactivation',
      called: 'reactivatePlayerAction',
    },
  ] as const)(
    '[JOU-27] sends the change of a player whose status is $status, "$trigger", to its own action, with his identifier and the version shown',
    async ({ status, trigger, confirm, called }) => {
      const db = await servedDatabase();
      const player = await insertPlayer(db, { overrides: { status } });
      for (const action of Object.values(statusActions)) {
        action.mockReset();
        action.mockResolvedValue({ status: 'idle', version: player.rowVersion });
      }
      render(await IdentityBlock({ playerId: player.id }));
      const user = userEvent.setup();

      await user.click(screen.getByRole('button', { name: trigger }));
      const dialog = await screen.findByRole('dialog');
      await user.click(within(dialog).getByRole('button', { name: confirm }));

      await waitFor(() => {
        expect(statusActions[called]).toHaveBeenCalledOnce();
      });
      expect(statusActions[called]).toHaveBeenCalledWith(
        player.id,
        { status: 'idle', version: player.rowVersion },
        expect.any(FormData),
      );
      expect(
        Object.entries(statusActions)
          .filter(([, action]) => action.mock.calls.length > 0)
          .map(([name]) => name),
      ).toStrictEqual([called]);
    },
  );

  it('[CL-IHM-19] shows the one generic page for an identifier that matches no player', async () => {
    await servedDatabase();

    await expect(IdentityBlock({ playerId: UNKNOWN_PLAYER })).rejects.toThrow(NOT_FOUND);
  });

  it('[IHM-22] says that the player cannot be read while the database cannot be reached', async () => {
    harness.getDb.mockResolvedValue({ ok: false, error: { kind: 'database-not-configured' } });

    render(await IdentityBlock({ playerId: UNKNOWN_PLAYER }));

    expect(screen.getByRole('alert')).toHaveTextContent(
      'The app cannot read this player right now: try again in a few minutes.',
    );
  });
});
