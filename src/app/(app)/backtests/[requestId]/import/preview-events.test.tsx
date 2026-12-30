import { render, screen, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import axe from 'axe-core';
import { describe, expect, it, vi } from 'vitest';

import { toEpochMs, toIsoDate } from '@/lib/time';
import { definition, formatCount } from '@/lib/wording';

import { PreviewEvents } from './preview-events';

import type { SavedEvent } from './preview-duplicates';
import type { EventBlock } from './preview-events';
import type { AcceptedEvent, CheckedSource, ResearchEvent } from '@/lib/ai-exchange';
import type { EventToAdd, PreviewEvent } from '@/lib/imports';

type Props = Parameters<typeof PreviewEvents>[0];

// The WCAG 2.2 A and AA rules, as the end-to-end watch runs them (CL-IHM-08).
const WCAG_22_AA = { runOnly: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'] };
// Titles of the test's own: the component knows none.
const BLOCK_TITLES: Readonly<Record<EventBlock, string>> = {
  refused: 'Refused ones',
  ['awaiting_split_choice']: 'Ones to type',
  ['to_add']: 'Ones to add',
  duplicates: 'Repeated ones',
  ['not_recorded']: 'Declined ones',
  ignored: 'Ignored ones',
};
const RULES_REMINDER =
  'Only reading can check the descriptions: each names nobody but the player, gives no private, health or legal detail, and holds no quotation and no judgment. If one does not comply, have the AI correct it before you save.';
const PRESS_REMINDER =
  'Only published press articles are admitted as sources, which the app cannot always check.';
const CHECKS_REMINDER =
  'These checks do not show that an article exists or says what the result claims.';
const FLAG = 'Matches an event you withdrew';

function source(position: number, values: Partial<CheckedSource> = {}): CheckedSource {
  const url = `https://press.example/article-${String(position)}`;
  return {
    position,
    url,
    cleanedUrl: url,
    outlet: undefined,
    title: undefined,
    publicationDate: { kind: 'date', on: '2021-01-15' },
    dateWarning: undefined,
    ...values,
  };
}

function accepted(values: Partial<AcceptedEvent> = {}): AcceptedEvent {
  return {
    type: { kind: 'type', typeId: 'media-storm', sheetVersion: 1, toRequalify: false },
    publicDate: { kind: 'date', on: '2021-01-15' },
    description: 'A national outlet questions the role of the player.',
    sources: [source(1)],
    context: { injuryReturn: 'unknown', gameStakes: 'unknown', detail: undefined },
    researchConfidence: 'medium',
    unverifiedNote: undefined,
    ...values,
  };
}

function toAdd(position: number, values: Partial<EventToAdd> = {}): EventToAdd {
  return {
    position,
    outcome: 'added',
    eventTypeId: 'media-storm',
    event: accepted(),
    warnings: [],
    keptDistinctFrom: null,
    possibleDuplicates: [],
    flagged: false,
    precedence: 'established',
    season: { kind: 'season', season: '2020-21' },
    ...values,
  };
}

function saved(playerEventId: number, description: string): SavedEvent {
  return {
    playerEventId,
    eventTypeId: 'public-feud',
    referenceDate: { on: toIsoDate('2021-01-14'), at: null },
    description,
    sources: [
      {
        ...source(1),
        sourceId: playerEventId,
        outlet: null,
        title: null,
        publicationDate: { on: toIsoDate('2021-01-14'), at: null },
        addedByImportId: null,
        addedAt: toEpochMs(0),
        linkStatus: null,
        linkCheckedAt: null,
        spotCheckVerdict: null,
      },
    ],
  };
}

function asRead(eventType: string): ResearchEvent {
  const on = '2021-01-15';
  return {
    eventType,
    publicDate: { ok: true, text: on, date: { kind: 'date', on }, warning: undefined },
    description: undefined,
    sources: [],
    context: { injuryReturn: undefined, gameStakes: undefined, detail: undefined },
    researchConfidence: undefined,
    unverifiedNote: undefined,
  };
}

const IGNORED: PreviewEvent = { position: 1, outcome: 'ignored', reason: 'type_not_requested' };
const FULL = toAdd(2, {
  event: accepted({
    // 02:30 UTC on 16 January, the evening before in New York.
    publicDate: {
      kind: 'instant',
      on: '2021-01-15',
      at: Date.UTC(2021, 0, 16, 2, 30),
      offsetMinutes: -300,
    },
    // Oldest first: the third source of the pasted text comes before the first.
    sources: [
      source(3, { outlet: 'The Example Press', title: 'A role in question' }),
      source(1, { publicationDate: { kind: 'date', on: '2021-01-16' } }),
    ],
    context: { injuryReturn: 'no', gameStakes: 'high', detail: 'The next game decided a title.' },
    researchConfidence: 'high',
    unverifiedNote: 'The hour of the report could not be checked.',
  }),
});
const AWAITING: PreviewEvent = {
  position: 3,
  outcome: 'awaiting_split_choice',
  event: accepted({
    type: {
      kind: 'split_choice',
      splitTypeId: 'old-feud',
      resultingTypeIds: ['public-feud', 'locker-room-feud'],
    },
  }),
  warnings: [],
};
const SAVED_DUPLICATE: PreviewEvent = {
  position: 4,
  outcome: 'duplicate_not_added',
  of: { playerEventId: 41 },
  event: accepted({ description: 'The feud, reported again.' }),
  warnings: [],
};
const RESULT_DUPLICATE: PreviewEvent = {
  position: 5,
  outcome: 'duplicate_not_added',
  of: { position: 2 },
  event: accepted({ description: 'The storm, reported again.' }),
  warnings: [],
};
const DECLINED: PreviewEvent = {
  position: 6,
  outcome: 'not_recorded_sensitive_data',
  event: accepted(),
};
const REFUSED: PreviewEvent = {
  position: 7,
  outcome: 'refused',
  refusals: [{ reason: 'public_date_nonexistent' }],
  warnings: [{ kind: 'confidence_defaulted' }],
};
const FLAGGED = toAdd(8, {
  outcome: 'added_with_warning',
  warnings: [{ kind: 'shared_link', otherPosition: 2 }],
  keptDistinctFrom: 41,
  possibleDuplicates: [
    { playerEventId: 52, answer: null },
    { playerEventId: 51, answer: 'keep_as_distinct' },
  ],
  flagged: true,
  precedence: 'to_verify',
});
const EVERY_OUTCOME = [
  IGNORED,
  FULL,
  AWAITING,
  SAVED_DUPLICATE,
  RESULT_DUPLICATE,
  DECLINED,
  REFUSED,
  FLAGGED,
];
const PROPS: Omit<Props, 'events'> = {
  readEvents: [
    asRead('trade-rumor'),
    asRead('media-storm'),
    asRead('old-feud'),
    asRead('public-feud'),
    asRead('media-storm'),
    asRead('media-storm'),
    {
      ...asRead('public-feud'),
      publicDate: { ok: false, error: { kind: 'nonexistent', text: '2021-02-30' } },
    },
    asRead('media-storm'),
  ],
  typeNames: {
    'media-storm': 'Media storm',
    'public-feud': 'Public feud',
    'locker-room-feud': 'Locker-room feud',
  },
  savedEvents: [saved(41, 'Saved 41.'), saved(51, 'Saved 51.'), saved(52, 'Saved 52.')],
  context: { writeCount: formatCount, maxSourceLeadDays: 1 },
  timeZone: 'America/New_York',
  blockTitles: BLOCK_TITLES,
};

/** A text that would be markup, a script and a link if it were not plain text, told apart by `name`. */
function hostile(name: string): string {
  return `${name} <b>bold</b> <script>alert(1)</script> **strong** https://elsewhere.example/${name}`;
}

/** The summaries of the blocks, in their order. */
function summaries(): readonly string[] {
  return screen.getAllByText(/ ones|^Ones /u).map(({ textContent }) => textContent);
}

/** The preview of `events`, every block opened by its summary, as the owner opens it. */
async function opened(events: readonly PreviewEvent[], props: Partial<Props> = {}) {
  const user = userEvent.setup();
  const view = render(<PreviewEvents {...PROPS} events={events} {...props} />);
  for (const summary of summaries()) {
    await user.click(screen.getByText(summary));
  }
  return view;
}

/** The items of a list, the outer ones first, that hold what `find` finds. */
function itemsWith(find: (each: HTMLElement) => HTMLElement | null): readonly HTMLElement[] {
  return screen.getAllByRole('listitem').filter((each) => find(each) !== null);
}

/** The item of the event at `position`, whose heading names it. */
function item(position: number): HTMLElement {
  const name = `Event ${String(position)}`;
  const [found] = itemsWith((each) => within(each).queryByRole('heading', { name, level: 3 }));
  if (found === undefined) {
    throw new Error(`${name} is not shown.`);
  }
  return found;
}

/** The labels of an event's facts in their order, those of its sources and pairs among them. */
function labels(position: number): readonly string[] {
  return within(item(position))
    .getAllByRole('term')
    .map((term) => term.firstChild?.textContent ?? '');
}

/** The first value under `label` in the event at `position`. */
function value(position: number, label: string): string {
  const all = within(item(position)).getAllByRole('definition');
  return all[labels(position).indexOf(label)]?.textContent ?? '';
}

describe('PreviewEvents', () => {
  it('[IMP-19] [IHM-29] shows every event under its outcome, the blocks folded in their order with their numbers of events', async () => {
    render(<PreviewEvents {...PROPS} events={EVERY_OUTCOME} />);

    expect(screen.getByRole('heading', { name: 'Events of the result', level: 2 })).toBeVisible();
    expect(summaries()).toStrictEqual([
      'Refused ones: 1 event',
      'Ones to type: 1 event',
      'Ones to add: 2 events',
      'Repeated ones: 2 events',
      'Declined ones: 1 event',
      'Ignored ones: 1 event',
    ]);
    expect(screen.getByText('Event 2')).not.toBeVisible();

    await userEvent.click(screen.getByText('Ones to add: 2 events'));

    expect(screen.getByText('Event 2')).toBeVisible();
    expect(screen.getByText('Event 7')).not.toBeVisible();
  });

  it('[IMP-19] [IMP-20] heads each event by its position, in the order of the result inside its block', async () => {
    await opened(EVERY_OUTCOME);

    expect(
      screen.getAllByRole('heading', { level: 3 }).map(({ textContent }) => textContent),
    ).toStrictEqual([
      'Event 7',
      'Event 3',
      'Event 2',
      'Event 8',
      'Event 4',
      'Event 5',
      'Event 6',
      'Event 1',
    ]);
  });

  it('[IMP-19] shows no block without an event, and nothing for a result without any', () => {
    const { container, rerender } = render(<PreviewEvents {...PROPS} events={[IGNORED]} />);
    expect(summaries()).toStrictEqual(['Ignored ones: 1 event']);

    rerender(<PreviewEvents {...PROPS} events={[]} />);

    expect(container).toBeEmptyDOMElement();
  });

  it("[IMP-20] [CL-IMP-02] writes each refusal, warning and ignore reason in the import's own message, and nothing else of a refused or ignored event", async () => {
    await opened(EVERY_OUTCOME);

    expect(item(7)).toHaveTextContent(
      /^Event 7Event 7 \(public-feud, 2021-02-30\): this date does not exist\. Give the public date as YYYY-MM-DD\.Event 7 \(public-feud, 2021-02-30\): the research confidence is missing or not high, medium or low\. Nothing to correct: it is set to low\.$/u,
    );
    expect(item(1)).toHaveTextContent(
      /^Event 1Event 1 \(trade-rumor, 2021-01-15\): this type is not part of the request\. Nothing to correct: request a backtest of this type to add its events\.$/u,
    );
    expect(value(8, 'Import warnings')).toBe(
      'Event 8 (media-storm, 2021-01-15): this event cites the same link as event 2. Check that the two events are distinct facts.',
    );
  });

  it('[IMP-19] [IMP-22] [IHM-29] [CL-IHM-04] shows the facts of an event to add, its context detail said not to be kept, its date in the zone given', async () => {
    await opened([FULL]);

    const values = within(item(2)).getAllByRole('definition');
    expect(labels(2).map((label, index) => [label, values[index]?.textContent])).toStrictEqual([
      ['Public date', 'Friday 15 January 2021, 21:30 New York time'],
      ['Type', 'Media storm'],
      ['Description', 'A national outlet questions the role of the player.'],
      ['Sources', expect.stringMatching(/^Source 3Outlet.*Source 1Published/u)],
      ['Outlet', 'The Example Press'],
      ['Title', 'A role in question'],
      ['Published', 'Fri 15 Jan 2021'],
      ['Link', 'https://press.example/article-3'],
      ['Published', 'Sat 16 Jan 2021'],
      ['Link', 'https://press.example/article-1'],
      ['Return from injury', 'No'],
      ['Game stakes', 'High'],
      ['Context detail, not kept', 'The next game decided a title.'],
      ['Research confidence', 'High'],
      ['Not verified', 'The hour of the report could not be checked.'],
      ['Precedence', 'Established'],
    ]);
  });

  it('[IMP-11] [IMP-22] says that an event of a split type awaits its type, and names those it may take', async () => {
    await opened([AWAITING]);

    expect(value(3, 'Type')).toBe('Awaiting your choice: Public feud, Locker-room feud');
    expect(labels(3)).not.toContain('Precedence');
  });

  it('[CL-IMP-28] says of a flagged event that it matches a withdrawn one, and nothing more', async () => {
    const plain = { ...FLAGGED, flagged: false };
    const { unmount } = await opened([plain]);
    const without = item(8).textContent;
    unmount();

    await opened([FLAGGED]);

    expect(within(item(8)).getByText(FLAG)).toBeVisible();
    expect(item(8).textContent.replace(FLAG, '')).toBe(without);
    expect(without).not.toContain('withdr');
  });

  it('[DSN-24] [IMP-14] [IMP-17] reminds once, above the blocks, of what only reading can check', () => {
    render(<PreviewEvents {...PROPS} events={EVERY_OUTCOME} />);

    for (const reminder of [RULES_REMINDER, PRESS_REMINDER, CHECKS_REMINDER]) {
      expect(screen.getByText(reminder)).toBeVisible();
      expect(
        screen
          .getByText(reminder)
          .compareDocumentPosition(screen.getByText('Refused ones: 1 event')),
      ).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
    }
  });

  it('[IMP-13] [IMP-16] shows every text of the result in full as plain text, without markup or a link', async () => {
    const event = accepted({
      description: hostile('description'),
      unverifiedNote: hostile('note'),
      context: { injuryReturn: 'no', gameStakes: 'normal', detail: hostile('detail') },
      sources: [source(1, { outlet: hostile('outlet'), title: hostile('title') })],
    });
    await opened([toAdd(2, { event })]);

    expect(
      ['Description', 'Not verified', 'Context detail, not kept', 'Outlet', 'Title'].map((label) =>
        value(2, label),
      ),
    ).toStrictEqual(
      ['description', 'note', 'detail', 'outlet', 'title'].map((name) => hostile(name)),
    );
    expect(screen.queryByText('bold')).not.toBeInTheDocument();
    expect(screen.getAllByRole('link').map(({ textContent }) => textContent)).toStrictEqual([
      'https://press.example/article-1',
    ]);
  });

  it("[IMP-16] opens a source only by the owner's tap, in a new tab, and shows an address that no browser can parse as text", async () => {
    const unparsable = 'https://sports.example:99999/a';
    const sources = [source(1), source(2, { url: unparsable })];
    await opened([toAdd(2, { event: accepted({ sources }) })]);

    const link = screen.getByRole('link');
    expect(link).toHaveAttribute('href', 'https://press.example/article-1');
    expect(link).toHaveAttribute('target', '_blank');
    expect(link).toHaveAttribute('rel', 'noopener noreferrer');
    expect(screen.getByText(unparsable)).toBeVisible();
  });

  it('[IMP-26] shows a duplicate beside the saved event it repeats, its own facts written once', async () => {
    await opened([SAVED_DUPLICATE]);

    expect(
      within(item(4))
        .getAllByRole('heading', { level: 4 })
        .map(({ textContent }) => textContent),
    ).toStrictEqual(['Event 4 in this result', 'Already saved']);
    expect(within(item(4)).getAllByText('The feud, reported again.')).toHaveLength(1);
    expect(within(item(4)).getByText('Saved 41.')).toBeVisible();
    expect(labels(4).slice(-3)).toStrictEqual([
      'Return from injury',
      'Game stakes',
      'Research confidence',
    ]);
  });

  it('[IMP-25] [CL-IMP-38] shows a duplicate beside the earlier event of the result, found by its position and not by its rank, without an answer', async () => {
    const renderAnswer = vi.fn(() => <p>An answer</p>);
    // Event 2 is the first of the list.
    await opened([FULL, RESULT_DUPLICATE], { renderAnswer });

    const [, earlier] = itemsWith((each) =>
      within(each).queryByRole('heading', { name: 'Event 2 in this result' }),
    );
    expect(earlier).toHaveTextContent('A national outlet questions the role of the player.');
    expect(renderAnswer).not.toHaveBeenCalled();
  });

  it('[IMP-25] shows each possible duplicate beside the event, in order, its answer under its own pair, and no pair for the event it was kept distinct from', async () => {
    await opened([FLAGGED], {
      renderAnswer: (event, id) => (
        <fieldset>
          <legend>{`Answer ${String(event.position)}, ${String(id)}`}</legend>
        </fieldset>
      ),
    });

    const pairs = [52, 51].map((id) =>
      itemsWith((each) =>
        within(each).queryByRole('group', { name: `Answer 8, ${String(id)}` }),
      ).at(-1),
    );
    expect(pairs[0]).toHaveTextContent(
      /Event 8 in this result.*Already saved.*Saved 52\..*Answer/u,
    );
    expect(pairs[0]).not.toHaveTextContent('Saved 51.');
    expect(pairs[1]).toHaveTextContent(
      /Event 8 in this result.*Already saved.*Saved 51\..*Answer/u,
    );
    expect(item(8)).toHaveTextContent(/Saved 52\..*Saved 51\./u);
    expect(item(8)).not.toHaveTextContent('Saved 41.');
  });

  it("[IMP-22] renders the choices of every event inside its own item, and the answers of the pairs with a saved event, with the event and the saved event's identifier", async () => {
    const renderChoices = vi.fn((event: PreviewEvent) => (
      <fieldset>
        <legend>{`Choice ${String(event.position)}`}</legend>
      </fieldset>
    ));
    const renderAnswer = vi.fn(() => null);
    await opened(EVERY_OUTCOME, { renderChoices, renderAnswer });

    for (const event of EVERY_OUTCOME) {
      const { position } = event;
      const name = `Choice ${String(position)}`;
      expect(within(item(position)).getByRole('group', { name })).toBeVisible();
      // The last thing of the item, after its heading and its lines.
      expect(item(position).textContent.endsWith(name)).toBe(true);
      expect(renderChoices).toHaveBeenCalledWith(event);
    }
    expect(renderChoices).toHaveBeenCalledTimes(EVERY_OUTCOME.length);
    expect(renderAnswer.mock.calls).toStrictEqual([
      [FLAGGED, 52],
      [FLAGGED, 51],
      [SAVED_DUPLICATE, 41],
    ]);
  });

  it('[IMP-22] leaves nothing in the place of the choices and the answers when they are absent', async () => {
    const { container } = await opened(EVERY_OUTCOME);

    expect(screen.queryByRole('group', { name: /Choice|Answer/u })).not.toBeInTheDocument();
    const written = new XMLSerializer().serializeToString(container);
    expect(written).toContain('</li>');
    expect(written).not.toMatch(/<(?<tag>div|li|p|span|ul)[^>]*><\/\k<tag>>/u);
  });

  it.each([
    { what: 'every outcome', events: EVERY_OUTCOME, typed: 3, added: 2 },
    { what: 'none awaiting its type', events: [FULL, SAVED_DUPLICATE], typed: 2, added: 2 },
    { what: 'a duplicate first', events: [SAVED_DUPLICATE, DECLINED], typed: 4, added: null },
  ])(
    '[IHM-15] [CL-IHM-26] opens each definition once, from the first label shown, with $what',
    async ({ events, typed, added }) => {
      await opened(events);

      const terms = [
        ['eventType', typed],
        ['researchConfidence', typed],
        ...(added === null ? [] : [['precedence', added] as const]),
      ] as const;
      expect(screen.getAllByRole('button')).toHaveLength(terms.length);
      for (const [term, position] of terms) {
        const { label, text } = definition(term);
        const button = within(item(position)).getByRole('button', { name: label });
        expect(button).toHaveAttribute('popovertarget', screen.getByText(text).id);
        // No label of the term comes before the button, in its item nor above it.
        expect(button).toContainElement(screen.getAllByText(label)[0] ?? null);
      }
    },
  );

  it.each([
    { props: { typeNames: {} }, event: FULL, lacking: 'the name of the type media-storm' },
    { props: { readEvents: [] }, event: IGNORED, lacking: 'event 1 as read' },
    { props: { savedEvents: [] }, event: SAVED_DUPLICATE, lacking: 'the saved event 41' },
    { props: {}, event: RESULT_DUPLICATE, lacking: 'event 2, which another one repeats' },
  ])('refuses a preview that lacks $lacking, a bug', ({ props, event, lacking }) => {
    expect(() => render(<PreviewEvents {...PROPS} events={[event]} {...props} />)).toThrow(
      `The import preview lacks ${lacking}, which its check always gives.`,
    );
  });

  it('[IHM-61] passes the WCAG 2.2 AA rules, folded and with every block open', async () => {
    const { container, unmount } = render(<PreviewEvents {...PROPS} events={EVERY_OUTCOME} />);
    await expect(axe.run(container, WCAG_22_AA)).resolves.toHaveProperty('violations', []);
    unmount();

    const view = await opened(EVERY_OUTCOME);

    await expect(axe.run(view.container, WCAG_22_AA)).resolves.toHaveProperty('violations', []);
  });
});
