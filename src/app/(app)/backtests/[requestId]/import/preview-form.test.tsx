import { act, render, screen, waitFor, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import axe from 'axe-core';
import { describe, expect, it, vi } from 'vitest';

import { readResult } from '@/lib/ai-exchange';
import { toEpochMs, toIsoDate } from '@/lib/time';
import { definition } from '@/lib/wording';
import wholeResult from '@data/fixtures/ai-exchange/research-result/recovery/result.json';

import { PreviewView } from './preview-view';
import { readPreviewForm } from './schema';

import type { SavedEvent } from './preview-duplicates';
import type { PreviewViewProps } from './preview-view';
import type { AcceptedEvent } from '@/lib/ai-exchange';
import type { CheckDecisions, EventToAdd, Preview, PreviewEvent } from '@/lib/imports';
import type { UserEvent } from '@testing-library/user-event';

// The WCAG 2.2 A and AA rules, as the end-to-end watch runs them (CL-IHM-08).
const WCAG_22_AA = { runOnly: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'] };
// The composed preview takes seconds to click through and to check on a busy machine.
const WHOLE_PREVIEW_TIMEOUT_MS = 30_000;

const UPDATE = 'Update the preview';
const CHANGED = 'A choice has changed: update the preview to see what a save would do.';
const SAVE = 'Save accepted events';
const OFFLINE = 'Unavailable offline: connect to the internet to do this.';
const NOT_UPDATED = 'The preview was not updated';
const NOT_SAVED = 'The result was not saved';
const ADD = 'Add to existing';
const REPLACE = 'Replace existing';
const DECLINE = "Don't record — sensitive data";
const PARTIAL =
  '1 refused event will be missing from the backtest until it is corrected and imported again';
const CANCELED =
  'This request was canceled on Wednesday 18 November 2026, 01:30 Paris time: import anyway?';
const ATTACH = 'Attach this result to request BT-2026-014';
const BOXES = [PARTIAL, CANCELED, ATTACH];
const MODE_QUESTION = 'How do you want to import this result?';

const ACCEPTED: AcceptedEvent = {
  type: { kind: 'type', typeId: 'public-feud', sheetVersion: 1, toRequalify: false },
  publicDate: { kind: 'date', on: '2021-01-15' },
  description: 'Player A argues with a teammate.',
  sources: [
    {
      position: 1,
      url: 'https://press.example/article',
      cleanedUrl: 'https://press.example/article',
      outlet: undefined,
      title: undefined,
      publicationDate: { kind: 'date', on: '2021-01-15' },
      dateWarning: undefined,
    },
  ],
  context: { injuryReturn: 'unknown', gameStakes: 'unknown', detail: undefined },
  researchConfidence: 'medium',
  unverifiedNote: undefined,
};

const TO_ADD: Omit<EventToAdd, 'position'> = {
  outcome: 'added',
  eventTypeId: 'public-feud',
  event: ACCEPTED,
  warnings: [],
  keptDistinctFrom: null,
  possibleDuplicates: [],
  flagged: false,
  precedence: 'established',
  season: { kind: 'season', season: '2020-21' },
};

function saved(playerEventId: number): SavedEvent {
  return {
    playerEventId,
    eventTypeId: 'public-feud',
    referenceDate: { on: toIsoDate('2021-01-14'), at: null },
    description: `Saved ${String(playerEventId)}.`,
    sources: [],
  };
}

const AWAITING: PreviewEvent = {
  position: 3,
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
};
const EVENTS: readonly PreviewEvent[] = [
  { position: 1, outcome: 'ignored', reason: 'type_not_requested' },
  { position: 2, outcome: 'refused', refusals: [{ reason: 'public_date_missing' }], warnings: [] },
  { ...TO_ADD, position: 3 },
  {
    ...TO_ADD,
    position: 4,
    possibleDuplicates: [{ playerEventId: 42, answer: 'distinct_facts' }],
  },
  { ...TO_ADD, position: 5 },
  {
    position: 6,
    outcome: 'duplicate_not_added',
    of: { playerEventId: 41 },
    event: ACCEPTED,
    warnings: [],
  },
  { position: 7, outcome: 'not_recorded_sensitive_data', event: ACCEPTED },
  { position: 8, outcome: 'ignored', reason: 'split_type_ignored' },
];
// Every kind of decision, each on an event of EVENTS.
const DECISIONS: CheckDecisions = {
  mode: 'addition',
  splitChoices: [{ position: 8, choice: 'ignore' }],
  answers: [{ position: 4, playerEventId: 42, answer: 'distinct_facts' }],
  declined: [7],
  verdicts: [{ position: 5, sourcePosition: 1, verdict: 'consistent' }],
};
const NOTHING_CONFIRMED = { partialImport: false, canceledRequest: false, attachment: false };

const PERIOD = { startOn: toIsoDate('2020-12-22'), endOn: toIsoDate('2021-05-16') };

// An addition that holds every outcome but an event without its type, asks the three boxes
// and could otherwise be saved.
const PREVIEW = {
  request: {
    id: 14,
    reference: 'BT-2026-014',
    status: 'canceled',
    player: { id: 'a0d3c1de-0000-4000-8000-000000000001', displayName: 'Marlon Quist' },
  },
  cancellation: {
    at: toEpochMs(Date.UTC(2026, 10, 18, 0, 30)),
    reasonCode: null,
    reasonText: null,
  },
  attachment: { otherRequests: [], isFormerIdentifier: false },
  formatVersion: '1.0',
  mode: 'addition',
  offeredModes: ['addition', 'replacement'],
  coverage: {
    retainedPeriods: [{ eventTypeId: 'public-feud', ...PERIOD }],
    coverageGaps: [{ eventTypeId: 'locker-room-feud', ...PERIOD }],
  },
  replacement: null,
  resultWarnings: [{ kind: 'version_normalized' }],
  events: EVENTS,
  tally: {
    added: 3,
    addedWithWarning: 0,
    flagged: 0,
    duplicates: 1,
    sourcesAttached: 1,
    ignored: 2,
    refused: 1,
    awaitingSplitChoice: 0,
    notRecorded: 1,
    awaitingAnswers: 0,
  },
  noNewEvent: false,
  distribution: [
    { eventTypeId: 'public-feud', seasons: [{ season: '2020-21', count: 3 }], toConfirm: [] },
  ],
  spotCheck: {
    sample: [{ position: 5, sourcePosition: 1 }],
    verdicts: DECISIONS.verdicts,
    inconsistentPositions: [],
    recommendsCorrection: false,
  },
  leadsAndLimitations: { leadCounts: {}, limitations: ['Local outlets.'], warnings: [] },
  recovery: undefined,
  confirmations: ['canceled_request', 'partial_import', 'attachment'],
  textDigest: 'text',
  digest: 'first',
} satisfies Preview;
// The same preview once nothing is refused, canceled or to attach: its save asks nothing.
const FREE = {
  ...PREVIEW,
  tally: { ...PREVIEW.tally, refused: 0 },
  attachment: null,
  confirmations: [],
} satisfies Preview;

/** The reading of the result, whose three events stand, again and again, for those of the preview as read. */
function reading(): PreviewViewProps['reading'] {
  const read = readResult(JSON.stringify(wholeResult), ['public-humiliation', 'media-storm']);
  const events = read.ok ? read.result.events : [];
  return read.ok
    ? { ...read, result: { ...read.result, events: [...events, ...events, ...events] } }
    : read;
}

/** The view of `preview` with what each action receives; `show` renders it again with `changes`. */
function shown(preview: Preview = PREVIEW) {
  const updates: FormData[] = [];
  const saves: FormData[] = [];
  const props: PreviewViewProps = {
    checked: { ok: true, value: preview },
    reading: reading(),
    correctionText: undefined,
    maxSourceLeadDays: 1,
    timeZone: 'Europe/Paris',
    importPaths: {},
    typeNames: { 'public-feud': 'Public feud', 'locker-room-feud': 'Locker-room feud' },
    savedEvents: [saved(41), saved(42)],
    decisions: DECISIONS,
    isOutOfDate: false,
    refusal: null,
    updateAction: (formData) => {
      updates.push(formData);
    },
    saveAction: (formData) => {
      saves.push(formData);
    },
  };
  const { container, rerender } = render(<PreviewView {...props} />);
  return {
    container,
    updates,
    saves,
    user: userEvent.setup(),
    show: (changes: Partial<PreviewViewProps>) => {
      rerender(<PreviewView {...props} {...changes} />);
    },
  };
}

const button = (name: string): HTMLElement => screen.getByRole('button', { name });
const box = (name: string): HTMLElement => screen.getByRole('checkbox', { name });

/** The button `name`, with this one reason written under it. */
const heldBack = (name: string, description: string): HTMLElement =>
  screen.getByRole('button', { name, description });

/** What ends the form: its button, and whether each box to confirm is checked. */
const ending = () => ({
  buttons: [UPDATE, SAVE].filter((name) => screen.queryByRole('button', { name }) !== null),
  confirmed: screen
    .queryAllByRole<HTMLInputElement>('checkbox')
    .filter(({ labels }) => BOXES.includes(labels?.[0]?.textContent ?? ''))
    .map(({ checked }) => checked),
});
const SAVE_AFRESH = { buttons: [SAVE], confirmed: [false, false, false] };
const UPDATE_ALONE = { buttons: [UPDATE], confirmed: [] };

/** Opens every block of events by its summary, as the owner opens it. */
async function openBlocks(user: UserEvent): Promise<void> {
  for (const summary of screen.getAllByText(/: \d+ events?$/u)) {
    await user.click(summary);
  }
}

async function confirmAll(user: UserEvent): Promise<void> {
  for (const name of BOXES) {
    await user.click(box(name));
  }
}

/** The choice `name` of the group that asks `question`. */
const choice = (question: string, name: string): HTMLElement =>
  within(screen.getByRole('radiogroup', { name: question })).getByRole('radio', { name });

const DUPLICATE_QUESTION = 'Do these two events report the same fact?';
const SPLIT_QUESTION = 'The type of this event was split: which new type does it take?';
/** The box that declines event 7, whose block comes after those of the events to add. */
const declineOfSeven = (): HTMLElement =>
  screen.getAllByRole('checkbox', { name: DECLINE }).at(-1) ?? document.body;

// What is chosen on every event but the possible duplicate, in the order of `chosen`.
const OTHERS_CHOSEN = ['Ignore this event', 'Consistent', DECLINE];

/** The label of every radio button and box chosen on the screen, in folded blocks too. */
function chosen(): readonly string[] {
  const options = { hidden: true, checked: true };
  return [
    ...screen.queryAllByRole<HTMLInputElement>('radio', options),
    ...screen.queryAllByRole<HTMLInputElement>('checkbox', options),
  ].map(({ labels }) => labels?.[0]?.textContent ?? '');
}

/** What the server reads in the one form that an action received, or why it refuses it. */
async function readBack(received: readonly FormData[]) {
  await waitFor(() => {
    expect(received).toHaveLength(1);
  });
  const read = readPreviewForm(received[0] ?? new FormData());
  return read.ok ? read.value : read.error;
}

/** Whether each element stands before the next one on the page. */
function areInOrder(elements: readonly HTMLElement[]): boolean {
  return elements.slice(1).every((element, index) => {
    const position = elements[index]?.compareDocumentPosition(element) ?? 0;
    return (position & Node.DOCUMENT_POSITION_FOLLOWING) !== 0;
  });
}

async function expectAccessible(element: Element): Promise<void> {
  const { violations } = await axe.run(element, WCAG_22_AA);
  expect(violations).toStrictEqual([]);
}

describe('the form of a preview', { timeout: WHOLE_PREVIEW_TIMEOUT_MS }, () => {
  it('[IMP-22] [CL-IHM-26] shows every part of a result that holds every outcome, in order, each term with one definition', async () => {
    const { container, user } = shown({
      ...PREVIEW,
      events: EVENTS.map((event) => (event.position === 3 ? AWAITING : event)),
      tally: { ...PREVIEW.tally, added: 2, awaitingSplitChoice: 1 },
    });
    await openBlocks(user);

    const parts = [
      screen.getByRole('heading', { name: 'Preview' }),
      screen.getByRole('radiogroup', { name: MODE_QUESTION }),
      button('Coverage'),
      screen.getByRole('heading', { name: 'Gaps' }),
      screen.getByText('1 warning on the whole result'),
      screen.getByText('Leads and limitations'),
      screen.getByRole('heading', { name: 'Events of the result' }),
      screen.getByText('Refused: 1 event'),
      screen.getByText('Awaiting a choice of type: 1 event'),
      screen.getByText('To add: 2 events'),
      screen.getByText('Duplicate, not added: 1 event'),
      screen.getByText('Not recorded: sensitive data: 1 event'),
      screen.getByText('Ignored: 2 events'),
      screen.getByRole('heading', { name: 'Spot check' }),
      ...BOXES.map((name) => box(name)),
      button(SAVE),
    ];
    expect(areInOrder(parts)).toBe(true);
    const terms = [
      'followedPlayer',
      'coverage',
      'eventType',
      'researchConfidence',
      'precedence',
    ] as const;
    for (const term of terms) {
      const { label, text } = definition(term);
      expect(button(label)).toHaveAttribute('popovertarget', screen.getByText(text).id);
    }
    await expectAccessible(container);
  });

  it('[IMP-27] [IMP-26] offers no "Distinct events" on a detected event, even sent by hand, and keeps the question on a possible duplicate', () => {
    const { show } = shown(FREE);
    const distinct = () => screen.queryByLabelText('Distinct events');
    expect(distinct()).toBeInTheDocument();
    const state = { detectedStatus: 'dismissed', sources: [] } as const;
    const referenceDate = { at: toEpochMs(0), precision: 'exact' } as const;
    const answer = { position: 6, playerEventId: 41, answer: 'keep_as_distinct' } as const;
    show({
      savedEvents: [41, 42].map((id) => ({ ...saved(id), ...state, referenceDate })),
      decisions: { ...DECISIONS, answers: [...DECISIONS.answers, answer] },
    });
    expect(distinct()).not.toBeInTheDocument();
    expect(screen.getByText(DUPLICATE_QUESTION)).toBeInTheDocument();
  });
});

describe('the save of an untouched preview', { timeout: WHOLE_PREVIEW_TIMEOUT_MS }, () => {
  it('[IHM-29] [IMP-07] [IMP-08] [IMP-24] sends every decision and the boxes confirmed to the save alone', async () => {
    const { updates, saves, user } = shown();
    await confirmAll(user);
    expect(ending()).toStrictEqual({ buttons: [SAVE], confirmed: [true, true, true] });

    await user.click(button(SAVE));

    await expect(readBack(saves)).resolves.toStrictEqual({
      decisions: DECISIONS,
      confirmed: { partialImport: true, canceledRequest: true, attachment: true },
    });
    expect([...(saves[0] ?? [])]).toStrictEqual([
      ['mode', 'addition'],
      ['answer:4:42', 'distinct_facts'],
      ['declined:7', 'on'],
      ['split-choice:8', 'ignore'],
      ['verdict:5:1', 'consistent'],
      ['partial-import', 'on'],
      ['canceled-request', 'on'],
      ['attachment', 'on'],
    ]);
    expect(updates).toHaveLength(0);
  });

  it.each<readonly [string, Pick<Preview, 'mode' | 'offeredModes'>]>([
    ['a first import', { mode: 'first_import', offeredModes: ['first_import'] }],
    ['the only mode offered', { mode: 'addition', offeredModes: ['addition'] }],
    [
      'a mode beside one that is never chosen',
      { mode: 'addition', offeredModes: ['first_import', 'addition'] },
    ],
  ])('[IMP-28] asks and sends no mode for %s', async (_, modes) => {
    const { saves, user } = shown({ ...FREE, ...modes });

    expect(screen.queryByRole('radiogroup', { name: MODE_QUESTION })).not.toBeInTheDocument();
    await user.click(button('Save'));

    await expect(readBack(saves)).resolves.toStrictEqual({
      decisions: { ...DECISIONS, mode: undefined },
      confirmed: NOTHING_CONFIRMED,
    });
  });
});

describe('a changed choice', { timeout: WHOLE_PREVIEW_TIMEOUT_MS }, () => {
  it.each([
    {
      ids: '[IHM-29] [IMP-28] [IMP-29]',
      what: 'the mode',
      change: () => choice(MODE_QUESTION, REPLACE),
      putBack: () => choice(MODE_QUESTION, ADD),
      sent: { mode: 'replacement' },
    },
    {
      ids: '[IHM-29] [IMP-25]',
      what: 'an answer',
      change: () => choice(DUPLICATE_QUESTION, 'Same fact'),
      putBack: () => choice(DUPLICATE_QUESTION, 'Distinct facts'),
      sent: { answers: [{ position: 4, playerEventId: 42, answer: 'same_fact' }] },
    },
    {
      ids: '[IHM-29] [IMP-26]',
      what: 'a box checked',
      change: () => box('Distinct events'),
      putBack: () => box('Distinct events'),
      sent: {
        answers: [
          ...DECISIONS.answers,
          { position: 6, playerEventId: 41, answer: 'keep_as_distinct' },
        ],
      },
    },
    {
      ids: '[IHM-29] [IMP-37]',
      what: 'a box unchecked',
      change: declineOfSeven,
      putBack: declineOfSeven,
      sent: { declined: [] },
    },
    {
      ids: '[IHM-29] [IMP-11]',
      what: '"Choose again"',
      change: () => choice(SPLIT_QUESTION, 'Choose again'),
      putBack: () => choice(SPLIT_QUESTION, 'Ignore this event'),
      sent: { splitChoices: [] },
    },
    {
      ids: '[IHM-29] [IMP-23]',
      what: 'a verdict',
      change: () => choice('Event 5, source 1', 'Inaccessible'),
      putBack: () => choice('Event 5, source 1', 'Consistent'),
      sent: { verdicts: [{ position: 5, sourcePosition: 1, verdict: 'inaccessible' }] },
    },
  ])(
    '$ids puts the update in the place of the save for $what, until it is put back',
    async ({ change, putBack, sent }) => {
      const { updates, saves, user } = shown();
      await openBlocks(user);
      await confirmAll(user);

      await user.click(change());
      expect(screen.getByText(CHANGED)).toBeVisible();
      expect(ending()).toStrictEqual(UPDATE_ALONE);

      await user.click(putBack());
      expect(ending()).toStrictEqual(SAVE_AFRESH);

      await user.click(change());
      await user.click(button(UPDATE));
      await expect(readBack(updates)).resolves.toStrictEqual({
        decisions: { ...DECISIONS, ...sent },
        confirmed: NOTHING_CONFIRMED,
      });
      expect(saves).toHaveLength(0);
    },
  );

  it('[IHM-58] [IHM-61] leaves the update unavailable offline, with its reason', async () => {
    const { container, updates, user } = shown();
    await user.click(choice(MODE_QUESTION, REPLACE));
    await expectAccessible(container);

    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
    act(() => {
      globalThis.dispatchEvent(new Event('offline'));
    });

    expect(heldBack(UPDATE, OFFLINE)).toBeDisabled();
    await user.click(button(UPDATE));
    expect(updates).toHaveLength(0);
    await expectAccessible(container);
  });
});

describe('a refusal', { timeout: WHOLE_PREVIEW_TIMEOUT_MS }, () => {
  it.each([
    { action: 'update', title: NOT_UPDATED, label: UPDATE, mode: REPLACE, boxes: [] },
    { action: 'save', title: NOT_SAVED, label: SAVE, mode: ADD, boxes: BOXES },
  ] as const)(
    '[CL-IHM-18] [IHM-61] of the $action says so, takes the focus and keeps every choice and box',
    async ({ action, title, label, mode, boxes }) => {
      const { container, user, show } = shown();
      await (action === 'update' ? user.click(choice(MODE_QUESTION, REPLACE)) : confirmAll(user));
      await user.click(button(label));

      // The refusal comes with the same decisions, in an object of their own.
      show({
        decisions: structuredClone(DECISIONS),
        refusal: {
          action,
          message: 'Nothing was done.',
          errors: { mode: 'This mode is no longer offered.' },
        },
      });

      const summary = screen.getByRole('alert', { name: title });
      await waitFor(() => {
        expect(summary).toHaveFocus();
      });
      expect(within(summary).getByText('Nothing was done.')).toBeVisible();
      expect(
        within(summary).getByRole('link', { name: 'This mode is no longer offered.' }),
      ).toBeVisible();
      expect(chosen()).toStrictEqual([mode, 'Distinct facts', ...OTHERS_CHOSEN, ...boxes]);
      expect(button(label)).toBeEnabled();
      await expectAccessible(container);
    },
  );
});

describe('a new preview', { timeout: WHOLE_PREVIEW_TIMEOUT_MS }, () => {
  it.each([
    { what: 'another digest', digest: 'second', answer: 'distinct_facts', shows: 'Distinct facts' },
    { what: 'other decisions alone', digest: 'first', answer: 'same_fact', shows: 'Same fact' },
  ] as const)(
    '[IHM-29] [CL-IHM-18] of $what shows its own decisions, with the save in its place and its boxes empty',
    async ({ digest, answer, shows }) => {
      const { user, show } = shown();
      const expectAfresh = (given: string): void => {
        expect(chosen()).toStrictEqual([ADD, given, ...OTHERS_CHOSEN]);
        expect(ending()).toStrictEqual(SAVE_AFRESH);
      };
      await confirmAll(user);
      expect(button(SAVE)).toBeEnabled();

      show({
        checked: { ok: true, value: { ...PREVIEW, digest } },
        decisions: { ...DECISIONS, answers: [{ position: 4, playerEventId: 42, answer }] },
      });
      expectAfresh(shows);

      await user.click(choice(MODE_QUESTION, REPLACE));
      expect(button(UPDATE)).toBeEnabled();
      show({});
      expectAfresh('Distinct facts');
    },
  );
});
