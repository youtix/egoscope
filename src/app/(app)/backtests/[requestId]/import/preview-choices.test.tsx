import { render, screen, waitFor, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import axe from 'axe-core';
import { describe, expect, it } from 'vitest';

import { toEpochMs, toIsoDate } from '@/lib/time';
import { Button, Form } from '@/lib/ui';
import { formatCount } from '@/lib/wording';

import { PreviewChoices } from './preview-choices';
import { readPreviewForm } from './schema';

import type { SavedEvent } from './preview-duplicates';
import type { AcceptedEvent, CheckedSource, ResearchEvent } from '@/lib/ai-exchange';
import type { CheckDecisions, EventToAdd, PreviewEvent, SpotCheck } from '@/lib/imports';
import type { UserEvent } from '@testing-library/user-event';

type Props = Parameters<typeof PreviewChoices>[0];
type Shown = Readonly<{
  events: readonly PreviewEvent[];
  decisions?: Partial<CheckDecisions>;
  /** Whether the spot check drew the sources that the verdicts are on. */
  isDrawn?: boolean;
  savedEvents?: readonly SavedEvent[];
}>;

// The WCAG 2.2 A and AA rules, as the end-to-end watch runs them (CL-IHM-08).
const WCAG_22_AA = { runOnly: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'] };
// axe reads every element of the fullest preview, which takes seconds on a busy machine.
const WHOLE_PREVIEW_TIMEOUT_MS = 30_000;
const BLOCK_TITLES: Props['blockTitles'] = {
  refused: 'Refused ones',
  ['awaiting_split_choice']: 'Ones to type',
  ['to_add']: 'Ones to add',
  duplicates: 'Repeated ones',
  ['not_recorded']: 'Declined ones',
  ignored: 'Ignored ones',
};
const TYPE_NAMES = {
  'media-storm': 'Media storm',
  'public-feud': 'Public feud',
  'locker-room-feud': 'Locker-room feud',
};
const NOTHING: CheckDecisions = {
  mode: undefined,
  splitChoices: [],
  answers: [],
  declined: [],
  verdicts: [],
};
const DECLINE = "Don't record — sensitive data";
const SAME_FACT_QUESTION = 'Do these two events report the same fact?';
const TYPE_QUESTION = 'The type of this event was split: which new type does it take?';

function source(position: number): CheckedSource {
  const url = `https://press.example/article-${String(position)}`;
  return {
    position,
    url,
    cleanedUrl: url,
    outlet: undefined,
    title: undefined,
    publicationDate: { kind: 'date', on: '2021-01-15' },
    dateWarning: undefined,
  };
}

const ACCEPTED: AcceptedEvent = {
  type: { kind: 'type', typeId: 'public-feud', sheetVersion: 1, toRequalify: false },
  publicDate: { kind: 'date', on: '2021-01-15' },
  description: 'Player A argues with a teammate.',
  sources: [source(1), source(2)],
  context: { injuryReturn: 'unknown', gameStakes: 'unknown', detail: undefined },
  researchConfidence: 'medium',
  unverifiedNote: undefined,
};

function toAdd(position: number, values: Partial<EventToAdd> = {}): EventToAdd {
  return {
    position,
    outcome: 'added',
    eventTypeId: 'public-feud',
    event: ACCEPTED,
    warnings: [],
    keptDistinctFrom: null,
    possibleDuplicates: [],
    flagged: false,
    precedence: 'established',
    season: { kind: 'season', season: '2020-21' },
    ...values,
  };
}

type Duplicate = Extract<PreviewEvent, Readonly<{ outcome: 'duplicate_not_added' }>>;

const duplicate = (position: number, of: Duplicate['of']): PreviewEvent => ({
  position,
  outcome: 'duplicate_not_added',
  of,
  event: ACCEPTED,
  warnings: [],
});
const declined = (position: number): PreviewEvent => ({
  position,
  outcome: 'not_recorded_sensitive_data',
  event: ACCEPTED,
});
const refused = (position: number): PreviewEvent => ({
  position,
  outcome: 'refused',
  refusals: [{ reason: 'public_date_missing' }],
  warnings: [],
});
const ignored = (
  position: number,
  reason: 'type_not_requested' | 'split_type_ignored' = 'split_type_ignored',
): PreviewEvent => ({ position, outcome: 'ignored', reason });
const awaiting = (position: number): PreviewEvent => ({
  position,
  outcome: 'awaiting_split_choice',
  event: {
    ...ACCEPTED,
    type: {
      kind: 'split_choice',
      splitTypeId: 'old-feud',
      resultingTypeIds: ['public-feud', 'locker-room-feud'],
    },
  },
  warnings: [],
});

function saved(playerEventId: number, description = `Saved ${String(playerEventId)}.`): SavedEvent {
  return {
    playerEventId,
    eventTypeId: 'media-storm',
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

const AS_READ: ResearchEvent = {
  eventType: 'old-feud',
  publicDate: { ok: false, error: { kind: 'missing' } },
  description: undefined,
  sources: [],
  context: { injuryReturn: undefined, gameStakes: undefined, detail: undefined },
  researchConfidence: undefined,
  unverifiedNote: undefined,
};

const answer = (
  position: number,
  playerEventId: number,
  given: CheckDecisions['answers'][number]['answer'],
) => ({ position, playerEventId, answer: given });

// One event of every outcome but the declined one, with nothing decided yet.
const UNDECIDED: readonly PreviewEvent[] = [
  ignored(1, 'type_not_requested'),
  refused(2),
  awaiting(3),
  toAdd(4, { flagged: true, possibleDuplicates: [{ playerEventId: 42, answer: null }] }),
  toAdd(5),
  duplicate(6, { playerEventId: 41 }),
  duplicate(7, { position: 5 }),
];
const VERDICTS: CheckDecisions['verdicts'] = [
  { position: 5, sourcePosition: 1, verdict: 'consistent' },
  { position: 5, sourcePosition: 2, verdict: 'inconsistent' },
];
const TYPE_CHOICE = [{ position: 1, choice: { typeId: 'public-feud' } }];
const IGNORED_CHOICE = [{ position: 1, choice: 'ignore' }] as const;
// Every kind of decision, on events that kept their place and on events that lost it.
const FULLEST = {
  events: [
    ...UNDECIDED,
    declined(8),
    duplicate(9, { playerEventId: 41 }),
    ignored(10),
    toAdd(11, { possibleDuplicates: [{ playerEventId: 41, answer: 'distinct_facts' }] }),
    toAdd(12, { keptDistinctFrom: 41 }),
    refused(13),
  ],
  decisions: {
    splitChoices: [
      { position: 10, choice: 'ignore' },
      { position: 11, choice: { typeId: 'locker-room-feud' } },
      { position: 13, choice: { typeId: 'public-feud' } },
    ],
    answers: [
      answer(8, 41, 'keep_as_distinct'),
      answer(9, 41, 'same_fact'),
      answer(9, 42, 'distinct_facts'),
      answer(10, 41, 'distinct_facts'),
      answer(11, 41, 'distinct_facts'),
      answer(11, 41, 'keep_as_distinct'),
      answer(12, 41, 'distinct_facts'),
      answer(12, 41, 'keep_as_distinct'),
      answer(13, 99, 'distinct_facts'),
    ],
    declined: [8],
    verdicts: VERDICTS,
  },
} satisfies Shown;

/** The spot check whose `verdicts` are on the sources drawn. */
function spotCheckOf(verdicts: CheckDecisions['verdicts']): SpotCheck {
  const inconsistent = verdicts.filter(({ verdict }) => verdict === 'inconsistent');
  return {
    sample: verdicts,
    verdicts,
    inconsistentPositions: inconsistent.map(({ position }) => position),
    recommendsCorrection: inconsistent.length > 0,
  };
}

/** The choices in a form, every block folded: `send` gives the decisions that the server reads back. */
function folded({
  events,
  decisions = {},
  isDrawn = true,
  savedEvents = [saved(41), saved(42)],
}: Shown) {
  const user = userEvent.setup();
  const given = { ...NOTHING, ...decisions };
  const received: FormData[] = [];
  const { container } = render(
    <Form
      action={(data) => {
        received.push(data);
      }}
      errorSummaryTitle="Errors"
    >
      <PreviewChoices
        preview={{ events, spotCheck: spotCheckOf(isDrawn ? given.verdicts : []) }}
        readEvents={Array.from({ length: 13 }, () => AS_READ)}
        typeNames={TYPE_NAMES}
        savedEvents={savedEvents}
        decisions={given}
        context={{ writeCount: formatCount, maxSourceLeadDays: 1 }}
        timeZone="America/New_York"
        blockTitles={BLOCK_TITLES}
      />
      <Button type="submit" label="Send" />
    </Form>,
  );
  return {
    user,
    send: async () => {
      await user.click(screen.getByRole('button', { name: 'Send' }));
      await waitFor(() => {
        expect(received).toHaveLength(1);
      });
      const read = readPreviewForm(received[0] ?? new FormData());
      return read.ok ? read.value.decisions : read.error;
    },
    violations: async () => {
      const { violations } = await axe.run(container, WCAG_22_AA);
      return violations;
    },
  };
}

/** Opens every block by its summary, as the owner opens it. */
async function openBlocks(user: UserEvent): Promise<void> {
  for (const summary of screen.getAllByText(/^(?:\w+ ones|Ones to \w+): /u)) {
    await user.click(summary);
  }
}

/** The choices with every block open. */
async function opened(shown: Shown) {
  const view = folded(shown);
  await openBlocks(view.user);
  return view;
}

/** The item of the event at `position`, whose heading names it. */
function item(position: number): HTMLElement {
  const name = `Event ${String(position)}`;
  const found = screen
    .getAllByRole('listitem')
    .find((each) => within(each).queryByRole('heading', { name, level: 3 }) !== null);
  if (found === undefined) {
    throw new Error(`${name} is not shown.`);
  }
  return found;
}

/** The groups and the boxes of the event at `position`, each choice with `*` when it is chosen. */
function choicesOf(position: number): readonly string[] {
  return [
    ...within(item(position)).queryAllByRole<HTMLInputElement>('radio'),
    ...within(item(position)).queryAllByRole<HTMLInputElement>('checkbox'),
  ].map(({ checked, labels }) => `${labels?.[0]?.textContent ?? ''}${checked ? '*' : ''}`);
}

describe('PreviewChoices, sent untouched with every block folded', () => {
  it.each<readonly [string, readonly PreviewEvent[], Partial<CheckDecisions>]>([
    ['nothing decided, over every undecided outcome', UNDECIDED, {}],
    [
      'an event kept as distinct and declined',
      [declined(1)],
      { answers: [answer(1, 41, 'keep_as_distinct')], declined: [1] },
    ],
    [
      'one possible duplicate of each answer',
      [duplicate(1, { playerEventId: 41 })],
      { answers: [answer(1, 41, 'same_fact'), answer(1, 42, 'distinct_facts')] },
    ],
    ['a split type ignored', [ignored(1)], { splitChoices: IGNORED_CHOICE }],
    [
      'a split type ignored, with an answer left from an earlier choice of type',
      [ignored(1)],
      { splitChoices: IGNORED_CHOICE, answers: [answer(1, 41, 'same_fact')] },
    ],
    ['the type given to an event to add', [toAdd(1)], { splitChoices: TYPE_CHOICE }],
    [
      'the type given to a duplicate',
      [duplicate(1, { playerEventId: 41 })],
      { splitChoices: TYPE_CHOICE },
    ],
    ['the type given to a refused event', [refused(1)], { splitChoices: TYPE_CHOICE }],
    [
      'a type given whose name is missing',
      [refused(1)],
      { splitChoices: [{ position: 1, choice: { typeId: 'unnamed-type' } }] },
    ],
    [
      'the two decisions of one pair',
      [toAdd(1, { possibleDuplicates: [{ playerEventId: 41, answer: 'distinct_facts' }] })],
      { answers: [answer(1, 41, 'distinct_facts'), answer(1, 41, 'keep_as_distinct')] },
    ],
    [
      'an answer on a saved event that was deleted meanwhile',
      [toAdd(1)],
      { answers: [answer(1, 99, 'distinct_facts')] },
    ],
    [
      'an answer and a decline left on the duplicate of an earlier event of the result',
      [toAdd(1), duplicate(2, { position: 1 })],
      { answers: [answer(2, 41, 'distinct_facts')], declined: [2] },
    ],
    ['a verdict on each of two drawn sources of one event', [toAdd(5)], { verdicts: VERDICTS }],
    ['every decision at once', FULLEST.events, FULLEST.decisions],
  ])('[IHM-29] gives back %s', async (_what, events, decisions) => {
    const { send } = folded({ events, decisions });

    for (const heading of screen.getAllByText(/^Event \d+$/u)) {
      expect(heading).not.toBeVisible();
    }
    await expect(send()).resolves.toStrictEqual({ ...NOTHING, ...decisions });
  });

  it('[IHM-29] [IMP-11] leaves out what the check does not read: a type no longer offered, a source no longer drawn', async () => {
    const { send } = await opened({
      events: [awaiting(1)],
      decisions: {
        splitChoices: [{ position: 1, choice: { typeId: 'media-storm' } }],
        verdicts: [{ position: 1, sourcePosition: 1, verdict: 'consistent' }],
      },
      isDrawn: false,
    });

    expect(choicesOf(1)).toStrictEqual(['Public feud', 'Locker-room feud', 'Ignore this event']);
    await expect(send()).resolves.toStrictEqual(NOTHING);
  });
});

describe('PreviewChoices, after one change', () => {
  it.each<Readonly<{ ids: string; name: string; sent: Partial<CheckDecisions> }>>([
    {
      ids: '[IMP-26]',
      name: 'Distinct events',
      sent: { answers: [answer(1, 42, 'distinct_facts')] },
    },
    {
      ids: '[IMP-25]',
      name: 'Same fact',
      sent: { answers: [answer(1, 41, 'keep_as_distinct'), answer(1, 42, 'same_fact')] },
    },
    { ids: '[IMP-11] [TAX-30]', name: 'Choose again', sent: { splitChoices: [] } },
    { ids: '[IMP-37]', name: DECLINE, sent: { declined: [] } },
    {
      ids: '[IMP-23]',
      name: 'Inaccessible',
      sent: { verdicts: [{ position: 5, sourcePosition: 1, verdict: 'inaccessible' }] },
    },
  ])('$ids changes one decision by "$name", every other as it was', async ({ name, sent }) => {
    const decisions = {
      splitChoices: TYPE_CHOICE,
      answers: [answer(1, 41, 'keep_as_distinct'), answer(1, 42, 'distinct_facts')],
      declined: [1],
      verdicts: VERDICTS.slice(0, 1),
    };
    const { user, send } = await opened({ events: [declined(1), toAdd(5)], decisions });

    // Both events offer the decline: the block of the declined one comes after the other's.
    await user.click(screen.getAllByLabelText(name).at(-1) ?? document.body);

    await expect(send()).resolves.toStrictEqual({ ...NOTHING, ...decisions, ...sent });
  });
});

describe('PreviewChoices, what it offers', () => {
  it('[IMP-11] [IMP-25] [IMP-26] [IMP-37] [TAX-30] [CL-IMP-28] [CL-IMP-38] offers each undecided event its own choices, none chosen', async () => {
    await opened({ events: UNDECIDED });

    expect(UNDECIDED.map(({ position }) => choicesOf(position))).toStrictEqual([
      [],
      [],
      ['Public feud', 'Locker-room feud', 'Ignore this event'],
      ['Same fact', 'Distinct facts', DECLINE],
      [DECLINE],
      ['Distinct events'],
      [],
    ]);
    expect(within(item(3)).getByRole('radiogroup', { name: TYPE_QUESTION })).toBeVisible();
    expect(within(item(4)).getByRole('radiogroup', { name: SAME_FACT_QUESTION })).toBeVisible();
  });

  it('[IMP-25] [IMP-26] [IMP-37] [TAX-30] shows each decision given, wherever its event went', async () => {
    await opened(FULLEST);

    expect([8, 9, 10, 11, 12, 13].map((position) => choicesOf(position))).toStrictEqual([
      ['Distinct events*', `${DECLINE}*`],
      // "Same fact" made this duplicate: its own question undoes it, not "Distinct events".
      ['Same fact*', 'Distinct facts', 'Same fact', 'Distinct facts*'],
      ['Ignore this event*', 'Choose again', 'Same fact', 'Distinct facts*'],
      [
        'Same fact',
        'Distinct facts*',
        'Locker-room feud*',
        'Choose again',
        'Distinct events*',
        DECLINE,
      ],
      ['Same fact', 'Distinct facts*', 'Distinct events*', DECLINE],
      ['Public feud*', 'Choose again', 'Same fact', 'Distinct facts*'],
    ]);
  });

  it('[IMP-25] asks the question again, with no answer, of a possible duplicate kept as distinct', async () => {
    await opened({
      events: [
        toAdd(1, { possibleDuplicates: [{ playerEventId: 41, answer: 'keep_as_distinct' }] }),
      ],
      decisions: { answers: [answer(1, 41, 'keep_as_distinct')] },
    });

    expect(choicesOf(1)).toStrictEqual([
      'Same fact',
      'Distinct facts',
      'Distinct events*',
      DECLINE,
    ]);
  });

  it('[IMP-23] [IHM-61] marks in words the event of an inconsistent source alone, the spot check after the events', async () => {
    await opened(FULLEST);

    expect(screen.getAllByText('Inconsistent source')).toHaveLength(1);
    expect(within(item(5)).getByText('Inconsistent source')).toBeVisible();
    expect(
      screen.getAllByRole('heading', { level: 2 }).map(({ textContent }) => textContent),
    ).toStrictEqual(['Events of the result', 'Spot check']);
  });
});

describe('PreviewChoices, the pairs no longer drawn', () => {
  it('[IMP-26] [IHM-29] [CL-IHM-26] draws the two events again, and defines "Type" once in the preview', async () => {
    await opened({
      events: [toAdd(1, { keptDistinctFrom: 41 })],
      decisions: { answers: [answer(1, 41, 'keep_as_distinct')] },
    });

    expect(
      within(item(1))
        .getAllByRole('heading', { level: 4 })
        .map(({ textContent }) => textContent),
    ).toStrictEqual(['Event 1 in this result', 'Already saved']);
    expect(within(item(1)).getByText('Saved 41.')).toBeVisible();
    expect(screen.getAllByRole('button', { name: 'Type' })).toHaveLength(1);
  });

  it('[IMP-16] shows the saved event alone beside an ignored one, its description as plain text', async () => {
    const description = 'Saved <b>bold</b> <script>alert(1)</script> https://elsewhere.example/x';
    await opened({
      events: [ignored(1)],
      decisions: { answers: [answer(1, 41, 'distinct_facts')] },
      savedEvents: [saved(41, description)],
    });

    const event = item(1);
    expect(within(event).getByRole('heading', { name: 'Already saved', level: 4 })).toBeVisible();
    expect(within(event).getByText(description)).toBeVisible();
    expect(within(event).queryByRole('link')).not.toBeInTheDocument();
  });

  it('[IHM-29] shows the answer alone once the saved event was deleted', async () => {
    await opened({
      events: [refused(1)],
      decisions: { answers: [answer(1, 99, 'same_fact')] },
    });

    expect(choicesOf(1)).toStrictEqual(['Same fact*', 'Distinct facts']);
    expect(within(item(1)).queryByRole('heading', { level: 4 })).not.toBeInTheDocument();
  });
});

describe('PreviewChoices, as a whole', () => {
  it('[IHM-29] gives each group and each box a name of its own', async () => {
    await opened(FULLEST);

    const groups = screen
      .getAllByRole('radiogroup')
      .map((group) => within(group).getAllByRole<HTMLInputElement>('radio')[0]?.name);
    const boxes = screen.getAllByRole<HTMLInputElement>('checkbox').map(({ name }) => name);
    const names = [...groups, ...boxes];

    expect(names).toHaveLength(22);
    expect(new Set(names).size).toBe(names.length);
  });

  it('[IHM-61] passes the WCAG 2.2 AA rules with every block folded', async () => {
    const { violations } = folded(FULLEST);

    await expect(violations()).resolves.toStrictEqual([]);
  });

  it(
    '[IHM-61] passes the WCAG 2.2 AA rules with every block open',
    { timeout: WHOLE_PREVIEW_TIMEOUT_MS },
    async () => {
      const { violations } = await opened(FULLEST);

      await expect(violations()).resolves.toStrictEqual([]);
    },
  );
});
