import { render, within } from '@testing-library/react';
import axe from 'axe-core';
import { describe, expect, it } from 'vitest';

import { toEpochMs, toIsoDate } from '@/lib/time';

import { CaseEvents } from './case-block-events';

import type { CaseEventDetail, DerivationBasis, DerivedGame } from '@/lib/sensitivity';

const ZONE = 'Europe/Paris';
const WCAG_22_AA = { runOnly: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'] };
// A tip-off at 19:30 New York time on Tuesday 4 November 2025, 01:30 Paris time on the 5th.
const TIP_OFF = toEpochMs(Date.UTC(2025, 10, 5, 0, 30));
const HERONS = { teamId: 1, location: 'Harbor City', name: 'Herons', abbreviation: 'HCH' };
const LYNX = { teamId: 2, location: 'Pine Valley', name: 'Lynx', abbreviation: 'PVL' };
// His last game for the Lynx, two days before he joined the Herons.
const DEPARTURE_DAY = toIsoDate('2025-11-01');
const DERIVED_FROM_THE_CALENDAR = 'Derived from the calendar';
const GAME_TIME = 'Wednesday 5 November 2025, 01:30 Paris time — Tuesday evening in the US';

/** An event of a case, with neither sources nor context indications unless `overrides` gives them. */
function eventOf(overrides: Partial<CaseEventDetail> = {}): CaseEventDetail {
  return {
    id: 7,
    origin: 'historical',
    referenceDateOn: toIsoDate('2025-11-03'),
    referenceAt: null,
    description: 'Every outlet covered the player on the same day.',
    sources: [],
    derivedGame: null,
    injuryReturn: 'unknown',
    injuryReturnOrigin: null,
    gameStakes: 'unknown',
    gameStakesOrigin: null,
    ...overrides,
  };
}

/** The game of a calendar-derived event, between the Lynx and the Herons at home. */
function derivedGameOf(overrides: Partial<DerivedGame> = {}): DerivedGame {
  return {
    id: 12,
    gameDay: toIsoDate('2025-11-04'),
    scheduledStartAt: TIP_OFF,
    isStartTimeTbd: false,
    teams: { away: LYNX, home: HERONS },
    basis: null,
    ...overrides,
  };
}

/** The facts of the event part, each as its label and the text of its value. */
function factsOf(view: HTMLElement): readonly (readonly [string, string])[] {
  const values = within(view).queryAllByRole('definition');
  return within(view)
    .queryAllByRole('term')
    .map((term, index) => [term.textContent, values[index]?.textContent ?? ''] as const);
}

/** The text of the fact that stands for the sources of the one calendar-derived event of `game`. */
function sourcesOf(game: DerivedGame): string | undefined {
  const { container } = render(
    <CaseEvents events={[eventOf({ origin: 'calendar', derivedGame: game })]} zone={ZONE} />,
  );
  return factsOf(container).find(([term]) => term === 'Sources')?.[1];
}

describe('the events of a case', () => {
  it('[CL-VUE-15] [IHM-25] shows a birthday in place of its sources by its game, its tip-off, its two teams and the recorded birthday', () => {
    const basis: DerivationBasis = { kind: 'birthday', month: 11, day: 4 };

    expect(sourcesOf(derivedGameOf({ basis }))).toBe(
      [
        DERIVED_FROM_THE_CALENDAR,
        GAME_TIME,
        'Pine Valley Lynx at Harbor City Herons',
        'His recorded birthday: 4 November',
      ].join(''),
    );
  });

  it('[CL-VUE-15] [CL-TAX-18] shows a meeting with a former team by the day of his last game for it', () => {
    const basis: DerivationBasis = {
      kind: 'former_team',
      formerTeam: LYNX,
      departureDay: DEPARTURE_DAY,
    };

    expect(sourcesOf(derivedGameOf({ basis }))).toBe(
      [
        DERIVED_FROM_THE_CALENDAR,
        GAME_TIME,
        'Pine Valley Lynx at Harbor City Herons',
        'His last game for Pine Valley Lynx: Saturday 1 November 2025',
      ].join(''),
    );
  });

  it('[CL-VUE-15] leaves out the teams whose names are not stored, and the basis that the stored data no longer gives', () => {
    const unnamed: DerivationBasis = {
      kind: 'former_team',
      formerTeam: null,
      departureDay: DEPARTURE_DAY,
    };

    expect(sourcesOf(derivedGameOf({ teams: null, basis: unnamed }))).toBe(
      [
        DERIVED_FROM_THE_CALENDAR,
        GAME_TIME,
        'His last game for his former team: Saturday 1 November 2025',
      ].join(''),
    );
    expect(sourcesOf(derivedGameOf({ basis: null }))).toBe(
      [DERIVED_FROM_THE_CALENDAR, GAME_TIME, 'Pine Valley Lynx at Harbor City Herons'].join(''),
    );
  });

  it('[IHM-25] [SEN-18] shows no sources for an event that has none, and a context indication without an origin alone', () => {
    const { container } = render(
      <CaseEvents
        events={[eventOf({ gameStakes: 'high', gameStakesOrigin: 'research' })]}
        zone={ZONE}
      />,
    );

    expect(factsOf(container)).toStrictEqual([
      ['Reference date', 'Monday 3 November 2025'],
      ['Return from injury', 'Unknown'],
      ['Game stakes', 'HighResearch'],
    ]);
  });

  it('[IHM-61] passes the WCAG 2.2 AA rules with a calendar-derived event', async () => {
    const basis: DerivationBasis = { kind: 'birthday', month: 11, day: 4 };
    const { container } = render(
      <CaseEvents
        events={[eventOf({ origin: 'calendar', derivedGame: derivedGameOf({ basis }) })]}
        zone={ZONE}
      />,
    );

    await expect(axe.run(container, WCAG_22_AA)).resolves.toHaveProperty('violations', []);
  });
});
