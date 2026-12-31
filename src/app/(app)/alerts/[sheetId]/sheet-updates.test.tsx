import { render, screen, within } from '@testing-library/react';
import axe from 'axe-core';
import { describe, expect, it } from 'vitest';

import { alertSheetUpdates } from '@/lib/db';
import { toEpochMs } from '@/lib/time';
import { assertNoBettingWords, definition } from '@/lib/wording';

import { SheetUpdates } from './sheet-updates';

import type { UpdateSection } from './sheet-updates';
import type { SheetUpdate } from '@/lib/alerts';

const WCAG_22_AA = { runOnly: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'] };
const ZONE = 'Europe/Paris';
const SHEET_NUMBER = 12;
const EVENT_ID = 31;
const EVENT = 'An opposing coach says in a press conference that player A cannot close a game.';
const MOVED_EVENT_ID = 32;
// 22:10 Paris time on Tuesday 17 November 2026.
const AT = toEpochMs(Date.UTC(2026, 10, 17, 21, 10));
const INSTANT = 'Tuesday 17 November 2026, 22:10 Paris time';
const REMINDER = 'One case alone proves nothing.';

const SECTIONS: readonly UpdateSection[] = [
  {
    eventTypeId: 'public-humiliation',
    eventTypeName: 'Public humiliation',
    events: [{ eventId: EVENT_ID, description: EVENT }],
  },
  { eventTypeId: 'birthday-game', eventTypeName: 'Birthday game', events: [] },
];

type Kind = SheetUpdate['kind'];
type DetailOf<K extends Kind> = Extract<SheetUpdate, { kind: K }>['detail'];
type Entry = SheetUpdate extends infer Update
  ? Update extends SheetUpdate
    ? Pick<Update, 'kind' | 'detail'>
    : never
  : never;

/** The entry of the kind and the detail, recorded at 22:10, that names no event. */
const updateOf = (
  entry: Entry,
  about: Partial<Omit<SheetUpdate, keyof Entry>> = {},
): SheetUpdate => ({
  id: 1,
  occurredAt: AT,
  playerEventId: null,
  sectionId: null,
  ...about,
  ...entry,
});

const shown = (...updates: readonly SheetUpdate[]) =>
  render(<SheetUpdates sheet={{ number: SHEET_NUMBER, updates, sections: SECTIONS }} zone={ZONE} />)
    .container;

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

/** The entries of the block in their order, each as a person reads it. */
const entriesShown = (): readonly string[] =>
  within(screen.getByRole('list', { name: 'Updates' }))
    .getAllByRole('listitem')
    .map((item) => textOf(item));

/** What the one entry shown says after its instant. */
function saidOf(entry: Entry): string {
  shown(updateOf(entry));
  const [text = ''] = entriesShown();
  expect(text.startsWith(`${INSTANT} `)).toBe(true);
  return text.slice(INSTANT.length + 1);
}

const changedGame = (detail: DetailOf<'expected_game_changed'>): Entry => ({
  kind: 'expected_game_changed',
  detail,
});
const changedOutcome = (detail: DetailOf<'outcome_value_changed'>): Entry => ({
  kind: 'outcome_value_changed',
  detail,
});
const ENTRIES = { fromEntryId: 2, toEntryId: 3 };

// Each kind that has a detail with one that it can hold.
const DETAILED: readonly Entry[] = [
  { kind: 'source_added', detail: { articleId: 906 } },
  changedGame({ ...ENTRIES, reason: 'postponed' }),
  { kind: 'late_mark_changed', detail: { isLate: true } },
  { kind: 'attachment_corrected', detail: { correction: 'player', newSheetId: 13 } },
  { kind: 'status_changed', detail: { from: 'open', to: 'closed' } },
  changedOutcome({ field: 'category', previous: 'refuted' }),
  {
    kind: 'event_no_longer_applies',
    detail: { eventTypeId: 'birthday-game', gameId: 40, reason: 'game_canceled' },
  },
];

/** The entry of the kind whose detail is null: a kind without one, or a detail that cannot be read. */
const bareOf = (kind: Kind): Entry => ({ kind, detail: null });

describe('the updates block of an alert sheet', () => {
  it('[ALE-28] shows no block for a sheet without an update', () => {
    expect(shown()).toBeEmptyDOMElement();
  });

  it("[ALE-28] lists the updates in the order recorded, each with its instant in the owner's zone and the label of its kind", () => {
    const closedAt = toEpochMs(Date.UTC(2026, 10, 18, 8, 10));
    shown(
      updateOf(bareOf('profile_values_entered'), { id: 4 }),
      updateOf(bareOf('caveats_changed'), { id: 9, occurredAt: closedAt }),
      updateOf(bareOf('outcome_recorded'), { id: 7, occurredAt: closedAt }),
    );

    expect(screen.getByRole('heading', { level: 2, name: 'Updates' })).toBeVisible();
    expect(entriesShown()).toStrictEqual([
      `${INSTANT} Profile values entered`,
      'Wednesday 18 November 2026, 09:10 Paris time Caveats changed',
      'Wednesday 18 November 2026, 09:10 Paris time Outcome recorded',
    ]);
  });

  it('[ALE-20] [ALE-21] [ALE-22] [ALE-25] links the event that an entry names by its description, and by "Open the event" once it is no longer on the sheet', () => {
    shown(
      updateOf({ kind: 'source_added', detail: { articleId: 906 } }, { playerEventId: EVENT_ID }),
      updateOf(bareOf('context_corrected'), { id: 2, playerEventId: EVENT_ID }),
      updateOf(bareOf('event_dismissed'), { id: 3, playerEventId: MOVED_EVENT_ID }),
    );

    expect(entriesShown()).toStrictEqual([
      `${INSTANT} Source added ${EVENT}`,
      `${INSTANT} Context corrected ${EVENT}`,
      `${INSTANT} Event dismissed Open the event`,
    ]);
    expect(
      screen.getAllByRole('link').map((link) => [link.textContent, link.getAttribute('href')]),
    ).toStrictEqual([
      [EVENT, '/events/31'],
      [EVENT, '/events/31'],
      ['Open the event', '/events/32'],
    ]);
  });

  it.each([
    {
      name: 'a known game replaced',
      detail: { ...ENTRIES, reason: 'postponed' },
      said: 'Why it changed Postponed',
    },
    {
      name: 'an unknown game that became known',
      detail: { ...ENTRIES, unknownReason: 'offseason' },
      said: 'Why it was unknown Offseason',
    },
    {
      name: 'an unknown game that a moved reference date made known',
      detail: {
        ...ENTRIES,
        unknownReason: 'schedule_not_published',
        reason: 'reference_date_moved',
      },
      said: 'Why it was unknown Schedule not published Why it changed Reference date moved',
    },
    {
      name: 'the start of the same game moved',
      detail: {
        entryId: 2,
        previous: {
          scheduledStartAt: toEpochMs(Date.UTC(2026, 10, 18, 0, 30)),
          isStartTimeTbd: false,
        },
      },
      said: 'Start before this change Wednesday 18 November 2026, 01:30 Paris time — Tuesday evening in the US',
    },
    {
      // the deemed start of a time to be determined: 00:00 US Eastern time of its day
      name: 'the same game whose time was to be determined',
      detail: {
        entryId: 2,
        previous: {
          scheduledStartAt: toEpochMs(Date.UTC(2026, 10, 17, 5, 0)),
          isStartTimeTbd: true,
        },
      },
      said: 'Start before this change Tuesday 17 November 2026, time TBD',
    },
  ] as const)('[ALE-23] [CL-ALE-20] says of $name what its entry holds', ({ detail, said }) => {
    expect(saidOf(changedGame(detail))).toBe(`Expected game changed ${said}`);
  });

  it.each([
    { isLate: true, said: 'Late' },
    { isLate: false, said: 'Produced before tip-off' },
  ])('[ALE-24] says "$said" for a late mark set to $isLate', ({ isLate, said }) => {
    expect(saidOf({ kind: 'late_mark_changed', detail: { isLate } })).toBe(
      `Late mark changed ${said}`,
    );
  });

  it.each([
    { correction: 'player', said: 'The player of the event was corrected.' },
    { correction: 'type', said: 'The type of the event was corrected.' },
    { correction: 'merge', said: 'The event was merged with another event.' },
  ] as const)(
    '[ALE-31] says what a correction of the $correction changed, with no link when it names no other sheet',
    ({ correction, said }) => {
      expect(saidOf({ kind: 'attachment_corrected', detail: { correction } })).toBe(
        `Attachment corrected ${said}`,
      );
      expect(screen.queryAllByRole('link')).toHaveLength(0);
    },
  );

  it('[ALE-31] links the other sheet of a correction, and never the sheet to itself', () => {
    shown(
      updateOf({
        kind: 'attachment_corrected',
        detail: { correction: 'player', newSheetId: 1013 },
      }),
      updateOf(
        {
          kind: 'attachment_corrected',
          detail: { correction: 'merge', newSheetId: SHEET_NUMBER },
        },
        { id: 2 },
      ),
    );

    expect(screen.getAllByRole('link')).toHaveLength(1);
    expect(screen.getByRole('link', { name: 'Sheet no. 1,013' })).toHaveAttribute(
      'href',
      '/alerts/1013',
    );
  });

  it('[ALE-22] [ALE-26] gives the two statuses of a change, with the reason of a cancellation alone', () => {
    shown(
      updateOf({
        kind: 'status_changed',
        detail: { from: 'open', to: 'canceled', cancellationReason: 'all_events_dismissed' },
      }),
      updateOf({ kind: 'status_changed', detail: { from: 'canceled', to: 'open' } }, { id: 2 }),
    );

    expect(entriesShown()).toStrictEqual([
      `${INSTANT} Status changed The sheet went from Open to Canceled. Reason All events dismissed`,
      `${INSTANT} Status changed The sheet went from Canceled to Open.`,
    ]);
  });

  it.each([
    {
      name: 'gap',
      detail: { field: 'gap', previous: { value: 1.07, status: 'provisional' } },
      said: 'Gap +1.07 Provisional',
    },
    {
      name: 'gap of zero',
      detail: { field: 'gap', previous: { value: 0, status: 'final' } },
      said: 'Gap 0.00 Final',
    },
    { name: 'missing gap', detail: { field: 'gap', previous: null }, said: 'Gap No value' },
    {
      name: 'baseline',
      detail: {
        field: 'baseline',
        previous: { mean: 0.58, deviation: 0.15, status: 'provisional' },
      },
      said: 'Season baseline Mean 0.580 SD 0.150 Provisional',
    },
    {
      name: 'baseline without a mean nor a deviation',
      detail: {
        field: 'baseline',
        previous: { mean: null, deviation: null, status: 'insufficient' },
      },
      said: 'Season baseline Mean No value SD No value Insufficient',
    },
    {
      name: 'baseline without a status',
      detail: { field: 'baseline', previous: { mean: 0.58, deviation: 0.15, status: null } },
      said: 'Season baseline Mean 0.580 SD 0.150 No status',
    },
    {
      name: 'missing baseline',
      detail: { field: 'baseline', previous: { mean: null, deviation: null, status: null } },
      said: 'Season baseline No value',
    },
    {
      name: 'category',
      detail: { field: 'category', previous: 'confirmed' },
      said: `Category Confirmed ${REMINDER}`,
    },
    {
      name: 'missing category',
      detail: { field: 'category', previous: null },
      said: 'Category No value',
    },
  ] as const)(
    '[ALE-27] [CL-ALE-12] gives the $name that a change of the outcome replaced',
    ({ detail, said }) => {
      expect(saidOf(changedOutcome(detail))).toBe(
        `Outcome value changed Value before this change ${said}`,
      );
    },
  );

  it('[CL-ALE-13] names the type of a dropped event that a section of the sheet has, with the reason', () => {
    expect(
      saidOf({
        kind: 'event_no_longer_applies',
        detail: { eventTypeId: 'birthday-game', gameId: 40, reason: 'game_canceled' },
      }),
    ).toBe(
      'Event no longer applies Birthday game This event no longer applies: the game was canceled.',
    );
  });

  it('[CL-ALE-13] gives the reason alone when no section of the sheet has the type of the dropped event', () => {
    expect(
      saidOf({
        kind: 'event_no_longer_applies',
        detail: { eventTypeId: 'former-team', gameId: 40, reason: 'player_left_team' },
      }),
    ).toBe(
      'Event no longer applies This event no longer applies: the player is no longer with that team.',
    );
  });

  it.each([
    ['source_added', 'Source added'],
    ['expected_game_changed', 'Expected game changed'],
    ['late_mark_changed', 'Late mark changed'],
    ['attachment_corrected', 'Attachment corrected'],
    ['status_changed', 'Status changed'],
    ['outcome_value_changed', 'Outcome value changed'],
    ['event_no_longer_applies', 'Event no longer applies'],
  ] as const)(
    '[ALE-28] shows an entry of kind %s whose detail cannot be read by its instant, its label and its event alone',
    (kind, name) => {
      shown(updateOf(bareOf(kind), { playerEventId: EVENT_ID }));

      expect(entriesShown()).toStrictEqual([`${INSTANT} ${name} ${EVENT}`]);
    },
  );

  it('[IHM-15] [CL-IHM-26] opens the definition of a field of the outcome from its first label in the block alone', () => {
    const gap = changedOutcome({ field: 'gap', previous: { value: 1.07, status: 'provisional' } });
    shown(
      updateOf(bareOf('outcome_recorded')),
      updateOf(gap, { id: 2 }),
      updateOf(changedOutcome({ field: 'category', previous: null }), { id: 3 }),
      updateOf(gap, { id: 4 }),
    );

    expect(screen.getAllByRole('button').map((button) => button.textContent)).toStrictEqual([
      'Gap',
      'Category',
    ]);
    expect(screen.getByText(definition('normalizedGap').text)).toBeInTheDocument();
  });

  it('[ALE-18] [IHM-61] passes axe and holds no betting word with an entry of each kind', async () => {
    const detailed = new Map(DETAILED.map((entry) => [entry.kind, entry]));
    const { kind: column } = alertSheetUpdates;
    const container = shown(
      ...column.enumValues.map((kind, index) =>
        updateOf(detailed.get(kind) ?? bareOf(kind), { id: index + 1, playerEventId: EVENT_ID }),
      ),
    );

    expect(entriesShown()).toHaveLength(15);
    assertNoBettingWords(container.textContent);
    await expect(axe.run(container, WCAG_22_AA)).resolves.toHaveProperty('violations', []);
  });
});
