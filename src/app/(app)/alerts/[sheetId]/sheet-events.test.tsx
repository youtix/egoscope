import { render, screen, within } from '@testing-library/react';
import axe from 'axe-core';
import { describe, expect, it } from 'vitest';

import { toEpochMs } from '@/lib/time';
import { assertNoBettingWords, definition } from '@/lib/wording';

import { SheetEvents } from './sheet-events';

import type { ExpectedGameEntry, SheetEventBlock } from '@/lib/alerts';

type PressOrigin = Extract<SheetEventBlock['origin'], { kind: 'press' }>;
type CalendarOrigin = Extract<SheetEventBlock['origin'], { kind: 'calendar' }>;

const WCAG_22_AA = { runOnly: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'] };
const PARIS = 'Europe/Paris';

// The example of 09: public on Monday 16 November 2026 at 23:40 Paris time, 25 h 50 before the
// tip-off of Wednesday 18 November at 01:30.
const PUBLIC_AT = toEpochMs(Date.UTC(2026, 10, 16, 22, 40));
const TIP_OFF = toEpochMs(Date.UTC(2026, 10, 18, 0, 30));
const SECOND_SOURCE_AT = toEpochMs(Date.UTC(2026, 10, 17, 1, 15));
const DISMISSED_AT = toEpochMs(Date.UTC(2026, 10, 17, 8, 30));
// A game of that Wednesday whose time is to be determined: its deemed start is 00:00 in New
// York, 06:00 in Paris.
const TBD_START = toEpochMs(Date.UTC(2026, 10, 18, 5));

const HOME_TEAM = { id: 7, abbreviation: 'RVF', name: 'Riverton Foxes' };
const AWAY_TEAM = { id: 8, abbreviation: 'LKH', name: 'Lakemont Herons' };

const FIRST_SOURCE: PressOrigin['sources'][number] = {
  outlet: 'Courtside Daily',
  title: 'Coach: he is not a closer',
  publishedAt: PUBLIC_AT,
  precision: 'exact',
  link: 'https://courtside.example.test/closer',
};
const SECOND_SOURCE: PressOrigin['sources'][number] = {
  outlet: 'Hoops Wire',
  title: 'Le coach met en doute son meneur',
  publishedAt: SECOND_SOURCE_AT,
  precision: 'approximate',
  link: 'https://hoops.example.test/meneur',
};

const EVENT: SheetEventBlock = {
  eventId: 31,
  sectionId: 1,
  addedAt: DISMISSED_AT,
  detectionConfidenceAtIssue: 86,
  eventTypeId: 'public-humiliation',
  eventTypeName: 'Public humiliation',
  classificationOrigin: 'model',
  description: 'At a press conference, the coach doubted that the player can decide a game.',
  referenceAt: PUBLIC_AT,
  referencePrecision: 'exact',
  detectedStatus: 'detected',
  dismissalReason: null,
  dismissedAt: null,
  context: {
    injuryReturn: 'yes',
    injuryReturnOrigin: 'classification',
    gameStakes: 'unknown',
    gameStakesOrigin: null,
  },
  origin: { kind: 'press', sources: [FIRST_SOURCE, SECOND_SOURCE] },
};
const DISMISSED: SheetEventBlock = {
  ...EVENT,
  eventId: 32,
  eventTypeId: 'media-storm',
  eventTypeName: 'Media storm',
  description: 'One outlet reported a rumor that nobody confirmed.',
  detectedStatus: 'dismissed',
  dismissalReason: 'not_an_event',
  dismissedAt: DISMISSED_AT,
  origin: { kind: 'press', sources: [] },
};
const DERIVED_GAME: CalendarOrigin['game'] = {
  id: 40,
  scheduledStartAt: TIP_OFF,
  isStartTimeTbd: false,
  homeTeam: HOME_TEAM,
  awayTeam: AWAY_TEAM,
};
const CALENDAR: SheetEventBlock = {
  ...EVENT,
  eventId: 33,
  detectionConfidenceAtIssue: null,
  eventTypeId: 'birthday',
  eventTypeName: "Player's birthday",
  classificationOrigin: null,
  description: 'The player plays on their birthday.',
  referenceAt: null,
  referencePrecision: null,
  detectedStatus: null,
  context: {
    injuryReturn: 'no',
    injuryReturnOrigin: 'research',
    gameStakes: 'high',
    gameStakesOrigin: 'user',
  },
  origin: { kind: 'calendar', game: DERIVED_GAME },
};

const CURRENT: ExpectedGameEntry = {
  id: 2,
  state: 'current',
  gameId: 40,
  scheduledStartAt: TIP_OFF,
  isStartTimeTbd: false,
  opponent: HOME_TEAM,
  isHome: false,
  passedGameId: null,
  unknownReason: null,
  recordedAt: PUBLIC_AT,
  supersededAt: null,
  supersessionReason: null,
};
// The game first expected, a day earlier, which the current one replaced.
const SUPERSEDED: ExpectedGameEntry = {
  ...CURRENT,
  id: 1,
  state: 'superseded',
  gameId: 39,
  scheduledStartAt: toEpochMs(Date.UTC(2026, 10, 17, 0, 30)),
  supersededAt: SECOND_SOURCE_AT,
  supersessionReason: 'postponed',
};
const UNKNOWN: ExpectedGameEntry = {
  ...CURRENT,
  id: 3,
  state: 'unknown',
  gameId: null,
  scheduledStartAt: null,
  opponent: null,
  isHome: null,
  unknownReason: 'offseason',
};
const TBD: ExpectedGameEntry = { ...CURRENT, scheduledStartAt: TBD_START, isStartTimeTbd: true };

/** The event with one source, the first one changed by `source`. */
const withSource = (source: Partial<PressOrigin['sources'][number]>): SheetEventBlock => ({
  ...EVENT,
  origin: { kind: 'press', sources: [{ ...FIRST_SOURCE, ...source }] },
});

/** Renders the block of a sheet that holds `events` in one section. */
const shown = (
  events: readonly SheetEventBlock[],
  entries: readonly ExpectedGameEntry[] = [CURRENT],
): HTMLElement =>
  render(<SheetEvents sections={[{ events }]} expectedGames={entries} zone={PARIS} />).container;

/** The words of an element as a person reads them, the definitions of its glossary terms left out. */
function textOf(element: Element): string {
  const words: string[] = [];
  const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode(); node !== null; node = walker.nextNode()) {
    const text = node.textContent?.trim() ?? '';
    if (text !== '' && node.parentElement?.closest('[popover]') === null) {
      words.push(text);
    }
  }
  return words.join(' ');
}

/** The label that a term shows, without the definition that its button opens. */
const labelOf = (term: HTMLElement): string =>
  within(term).queryByRole('button')?.textContent ?? term.textContent;

/** The facts of the block in their order, each label with its value; the facts of the sources follow "Sources", which stands alone. */
function facts(): readonly (readonly string[])[] {
  const values = screen.queryAllByRole('definition');
  return screen.queryAllByRole('term').map((term, index) => {
    const label = labelOf(term);
    return label === 'Sources' ? [label] : [label, values[index]?.textContent ?? ''];
  });
}

/** The facts of the sources alone. */
const sourceFacts = (): readonly (readonly string[])[] =>
  facts().slice(facts().findIndex(([label]) => label === 'Sources') + 1);

/** The values that the block shows under `label`, none when it has no such fact. */
const valuesOf = (label: string): readonly string[] =>
  facts()
    .filter(([term]) => term === label)
    .map(([, value = '']) => value);

/** The values of "Before tip-off" for an event public at `referenceAt`, before the game of `entry`. */
function leadTimes(
  referenceAt: number,
  entry: ExpectedGameEntry,
  zone: string = PARIS,
): readonly string[] {
  const event = { ...EVENT, referenceAt: toEpochMs(referenceAt) };
  const { unmount } = render(
    <SheetEvents sections={[{ events: [event] }]} expectedGames={[entry]} zone={zone} />,
  );
  const values = valuesOf('Before tip-off');
  unmount();
  return values;
}

const headings = (): readonly string[] =>
  screen.queryAllByRole('heading').map((heading) => heading.textContent);

describe('the events of an alert sheet', () => {
  it('[ALE-08] [ALE-21] [IHM-34] shows the type, the description, the public instant, the lead time of the example, the confidence, the context and every source of an event', () => {
    const container = shown([EVENT]);

    expect(screen.getByRole('heading', { level: 2 })).toHaveAccessibleName('Event');
    expect(facts()).toStrictEqual([
      ['Type', 'Public humiliation'],
      [
        'Description',
        'At a press conference, the coach doubted that the player can decide a game.',
      ],
      ['Reference date', 'Monday 16 November 2026, 23:40 Paris time'],
      ['Precision', 'Exact'],
      ['Before tip-off', '25 h 50'],
      ['Detection confidence', '86'],
      ['Return from injury', 'Yes (origin: Classification)'],
      ['Game stakes', 'Unknown'],
      ['Sources'],
      ['Outlet', 'Courtside Daily'],
      ['Title', 'Coach: he is not a closer'],
      ['Published', 'Monday 16 November 2026, 23:40 Paris time (Exact)'],
      ['Outlet', 'Hoops Wire'],
      ['Title', 'Le coach met en doute son meneur'],
      ['Published', 'Tuesday 17 November 2026, 02:15 Paris time (Approximate)'],
    ]);
    assertNoBettingWords(textOf(container));
  });

  it('[ALE-08] [IHM-34] links the type to its type sheet and the title of each source to its address', () => {
    shown([EVENT]);

    expect(
      screen.getAllByRole('link').map((link) => [link.textContent, link.getAttribute('href')]),
    ).toStrictEqual([
      ['Public humiliation', '/types/public-humiliation'],
      ['Coach: he is not a closer', 'https://courtside.example.test/closer'],
      ['Le coach met en doute son meneur', 'https://hoops.example.test/meneur'],
    ]);
  });

  describe('its detection confidence', () => {
    it('[ALE-08] shows the lowest confidence as the figure 0, and the figure kept at issue even once the owner has classified the event', () => {
      shown([
        { ...EVENT, detectionConfidenceAtIssue: 0 },
        { ...EVENT, eventId: 34, classificationOrigin: 'user' },
      ]);

      expect(valuesOf('Detection confidence')).toStrictEqual(['0', '86']);
    });

    it('[ALE-08] shows "You" in place of the figure for an event that the owner classified or rescued', () => {
      shown([{ ...EVENT, detectionConfidenceAtIssue: null, classificationOrigin: 'user' }]);

      expect(valuesOf('Detection confidence')).toStrictEqual(['You']);
    });

    it('[ALE-08] leaves the line out when no confidence was kept for an event that the model classified', () => {
      shown([{ ...EVENT, detectionConfidenceAtIssue: null }]);

      expect(valuesOf('Detection confidence')).toStrictEqual([]);
      expect(screen.queryByText('Detection confidence')).not.toBeInTheDocument();
    });
  });

  describe('its sources', () => {
    it('[ALE-08] says that a source has no date, and shows no instant for it', () => {
      shown([withSource({ precision: 'none' })]);

      expect(sourceFacts()).toStrictEqual([
        ['Outlet', 'Courtside Daily'],
        ['Title', 'Coach: he is not a closer'],
        ['Published', 'No date'],
      ]);
    });

    it('[ALE-08] names a source by its address when it has no title, and leaves out an outlet and a publication that the read does not know', () => {
      shown([withSource({ outlet: null, title: null, publishedAt: null, precision: null })]);

      expect(sourceFacts()).toStrictEqual([['Link', 'https://courtside.example.test/closer']]);
      expect(
        screen.getByRole('link', { name: 'https://courtside.example.test/closer' }),
      ).toHaveAttribute('href', 'https://courtside.example.test/closer');
      expect(screen.queryByText('No date')).not.toBeInTheDocument();
    });

    it('[ALE-08] shows no list of sources for an event that has none', () => {
      shown([{ ...EVENT, origin: { kind: 'press', sources: [] } }]);

      expect(screen.queryByText('Sources')).not.toBeInTheDocument();
      expect(screen.getAllByRole('list')).toHaveLength(1);
      expect(valuesOf('Type')).toStrictEqual(['Public humiliation']);
    });
  });

  describe('its lead time', () => {
    it('[ALE-08] counts to the current expected game, not to one that it replaced', () => {
      shown([EVENT], [SUPERSEDED, CURRENT]);

      expect(valuesOf('Before tip-off')).toStrictEqual(['25 h 50']);
    });

    it('[ALE-08] shows none while the expected game is unknown or the sheet has no entry, and keeps the public instant', () => {
      shown([EVENT], [SUPERSEDED, UNKNOWN]);
      shown([EVENT], []);

      expect(valuesOf('Before tip-off')).toStrictEqual([]);
      expect(valuesOf('Reference date')).toHaveLength(2);
    });

    it('[ALE-08] shows the delay to a game far away, and none for an event public at the tip-off or after it', () => {
      const farAway = { ...CURRENT, scheduledStartAt: toEpochMs(Date.UTC(2027, 9, 20, 0, 30)) };

      expect(leadTimes(PUBLIC_AT, farAway)).toStrictEqual(['337 days']);
      expect(leadTimes(TIP_OFF - 60_000, CURRENT)).toStrictEqual(['1 min']);
      expect(leadTimes(TIP_OFF, CURRENT)).toStrictEqual([]);
      expect(leadTimes(TIP_OFF + 60_000, CURRENT)).toStrictEqual([]);
    });

    it('[ALE-08] [CL-ALE-23] counts in whole days, never in hours, to a game whose time is to be determined', () => {
      expect(leadTimes(PUBLIC_AT, TBD)).toStrictEqual(['2 days']);
      expect(leadTimes(Date.UTC(2026, 10, 17, 9), TBD)).toStrictEqual(['1 day']);
      // 02:00 in Paris on the day of the game, four hours before its deemed start.
      expect(leadTimes(Date.UTC(2026, 10, 18, 1), TBD)).toStrictEqual(['same day']);
      // From its deemed start on, the game counts as started.
      expect(leadTimes(TBD_START, TBD)).toStrictEqual([]);
    });

    it("[CL-ALE-23] counts these days from the owner's day, each as one, a day of clock change included", () => {
      const halfPastMidnightInParis = Date.UTC(2026, 10, 16, 23, 30);
      // The US clocks went forward on Sunday 8 March 2026: 47 hours from Saturday to Monday.
      const monday = { ...TBD, scheduledStartAt: toEpochMs(Date.UTC(2026, 2, 9, 4)) };

      expect(leadTimes(halfPastMidnightInParis, TBD)).toStrictEqual(['1 day']);
      expect(leadTimes(halfPastMidnightInParis, TBD, 'America/New_York')).toStrictEqual(['2 days']);
      expect(leadTimes(Date.UTC(2026, 2, 7, 12), monday)).toStrictEqual(['2 days']);
    });
  });

  describe('an event derived from the calendar', () => {
    it('[CL-ALE-13] [ALE-08] shows that it is, with its game and its context, in place of the sources, the public instant, the lead time and the confidence', () => {
      shown([CALENDAR]);

      expect(headings()).toHaveLength(1);
      expect(facts()).toStrictEqual([
        ['Type', "Player's birthday"],
        ['Description', 'The player plays on their birthday.'],
        ['Origin', 'Derived from the calendar'],
        [
          'Derived game',
          'Wednesday 18 November 2026, 01:30 Paris time — Tuesday evening in the US Lakemont Herons at Riverton Foxes',
        ],
        ['Return from injury', 'No (origin: Research)'],
        ['Game stakes', 'High (origin: You)'],
      ]);
    });

    it.each([
      ['home', { homeTeam: null }],
      ['visiting', { awayTeam: null }],
    ])(
      '[CL-ALE-13] shows its game by its date alone when the %s team is not known',
      (_side, team) => {
        shown([{ ...CALENDAR, origin: { kind: 'calendar', game: { ...DERIVED_GAME, ...team } } }]);

        expect(valuesOf('Derived game')).toStrictEqual([
          'Wednesday 18 November 2026, 01:30 Paris time — Tuesday evening in the US',
        ]);
      },
    );

    it('[CL-ALE-13] shows no hour for a game whose time is to be determined', () => {
      const game = { ...DERIVED_GAME, scheduledStartAt: TBD_START, isStartTimeTbd: true };
      shown([{ ...CALENDAR, origin: { kind: 'calendar', game } }]);

      expect(valuesOf('Derived game')).toStrictEqual([
        'Wednesday 18 November 2026, time TBD Lakemont Herons at Riverton Foxes',
      ]);
    });
  });

  describe('a dismissed event', () => {
    it('[ALE-22] stands in the section of the dismissed events, after the others, and in no other place', () => {
      const { textContent } = shown([DISMISSED, EVENT, CALENDAR]);
      const [before, after] = textContent.split('Dismissed event', 2);

      expect(before).toContain(EVENT.description);
      expect(before).toContain(CALENDAR.description);
      expect(before).not.toContain(DISMISSED.description);
      expect(valuesOf('Type')).toStrictEqual([
        'Public humiliation',
        "Player's birthday",
        'Media storm',
      ]);
      // Each event once: the dismissed one, last, is all that its section holds.
      expect(after?.startsWith('TypeMedia storm')).toBe(true);
    });

    it('[ALE-22] shows the date and the reason of its dismissal, which no other event has', () => {
      shown([EVENT, DISMISSED]);

      expect(valuesOf('Dismissed on')).toStrictEqual([
        'Tuesday 17 November 2026, 09:30 Paris time',
      ]);
      expect(valuesOf('Dismissal reason')).toStrictEqual(['Not an event']);
    });

    it('[ALE-22] leaves no empty list of events when every event of the sheet is dismissed', () => {
      shown([DISMISSED]);

      expect(headings()).toStrictEqual(['Dismissed event']);
    });
  });

  it('[ALE-08] shows the events of every section, in the order of the read', () => {
    render(
      <SheetEvents
        sections={[{ events: [EVENT] }, { events: [] }, { events: [CALENDAR] }]}
        expectedGames={[CURRENT]}
        zone={PARIS}
      />,
    );

    expect(valuesOf('Type')).toStrictEqual(['Public humiliation', "Player's birthday"]);
  });

  it('[CL-ALE-16] shows nothing for a sheet that a correction or a merge left without an event', () => {
    expect(shown([])).toBeEmptyDOMElement();
  });

  it('[IHM-15] [CL-IHM-26] opens the definition of each term from its first label only', () => {
    shown([CALENDAR, EVENT, { ...EVENT, eventId: 35 }, DISMISSED]);

    expect(screen.getAllByRole('button').map((button) => button.textContent)).toStrictEqual([
      'Event',
      'Type',
      'Detection confidence',
    ]);
    expect(screen.getByText(definition('detectionConfidence').text)).toBeInTheDocument();
  });

  it.each([
    ['an event with its sources', [EVENT]],
    ['an event without a source', [{ ...EVENT, origin: { kind: 'press', sources: [] } }]],
    ['a calendar-derived event', [CALENDAR]],
    ['dismissed events alone', [DISMISSED]],
    ['events of every kind', [EVENT, CALENDAR, DISMISSED]],
  ] satisfies [string, SheetEventBlock[]][])(
    '[IHM-61] passes axe with %s',
    async (_name, events) => {
      await expect(axe.run(shown(events), WCAG_22_AA)).resolves.toHaveProperty('violations', []);
    },
  );
});
