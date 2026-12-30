import { render, screen, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

import { toEpochMs } from '@/lib/time';

import { ProfilesBlock } from './profiles-block';

const { getDb } = vi.hoisted(() => ({ getDb: vi.fn() }));
vi.mock(import('@/lib/db'), async (importOriginal) => ({ ...(await importOriginal()), getDb }));
const reads = vi.hoisted(() => ({
  getProfile: vi.fn(),
  listProfiles: vi.fn(),
  validatedSheets: vi.fn(),
  coverage: vi.fn(),
  plannedEnds: vi.fn(),
  remainingRefusalSum: vi.fn(),
  getParam: vi.fn(),
}));
vi.mock(import('@/lib/sensitivity'), () => ({
  getProfile: reads.getProfile,
  listProfiles: reads.listProfiles,
}));
vi.mock(import('@/lib/taxonomy'), () => ({ validatedSheets: reads.validatedSheets }));
vi.mock(import('@/lib/backtests'), async (importOriginal) => ({
  ...(await importOriginal()),
  coverage: reads.coverage,
  plannedEnds: reads.plannedEnds,
}));
vi.mock(import('@/lib/imports'), () => ({ remainingRefusalSum: reads.remainingRefusalSum }));
vi.mock(import('@/lib/params'), () => ({ getParam: reads.getParam }));

const PLAYER_ID = '5f0c6a3e-9b1d-4c2a-8e7f-1a2b3c4d5e6f';
const NO_CASE = 'No case for this type yet';
const CALENDAR_REASON =
  'Its events come from the calendar of the followed players, not from a backtest: they appear once a followed player has such a game.';

// A research type covered, one not covered and a calendar-derived one, which the coverage
// never lists. The player has a profile of none of them.
const TYPES = [
  { id: 'fan-vote', name: 'Fan vote' },
  { id: 'media-storm', name: 'Media storm' },
  { id: 'birthday', name: 'Birthday game' },
];
const COVERAGE = [
  {
    eventTypeId: 'fan-vote',
    coveredPeriods: [{ recordedAt: toEpochMs(Date.UTC(2026, 10, 19, 12)) }],
    isIncluded: true,
  },
  { eventTypeId: 'media-storm', coveredPeriods: [], isIncluded: false },
];

/** Renders the player's block, with a line per type and no profile. */
async function renderBlock() {
  getDb.mockResolvedValue({ ok: true, db: {} });
  reads.validatedSheets.mockResolvedValue(TYPES);
  reads.listProfiles.mockResolvedValue({ profiles: [] });
  reads.getProfile.mockResolvedValue(null);
  reads.coverage.mockResolvedValue(COVERAGE);
  reads.plannedEnds.mockResolvedValue(new Map());
  reads.remainingRefusalSum.mockResolvedValue(0);
  reads.getParam.mockResolvedValue('Europe/Paris');
  return render(await ProfilesBlock({ playerId: PLAYER_ID }));
}

/** The line of the type named `name`. */
const lineNamed = (name: string) => screen.getByRole('listitem', { name });

describe('a line of the profiles block without a profile', () => {
  it('[IHM-17] leads from the heading of a type without a profile to its sheet', async () => {
    await renderBlock();

    expect(
      TYPES.map(({ name }) => {
        const heading = within(lineNamed(name)).getByRole('heading', { level: 3, name });
        return within(heading).getByRole('link', { name }).getAttribute('href');
      }),
    ).toStrictEqual(['/types/fan-vote', '/types/media-storm', '/types/birthday']);
  });

  it('[IHM-56] [CL-BKT-03] says why a calendar-derived type has no case yet, and gives that reason for no research type', async () => {
    await renderBlock();

    const birthday = within(lineNamed('Birthday game'));
    expect(birthday.getByText(NO_CASE)).toBeVisible();
    expect(birthday.getByText(CALENDAR_REASON)).toBeVisible();
    expect(screen.getAllByText(CALENDAR_REASON)).toHaveLength(1);
    expect(screen.getAllByText(NO_CASE)).toHaveLength(1);
  });
});
