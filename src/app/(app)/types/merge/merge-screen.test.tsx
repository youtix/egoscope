import { render, screen } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import axe from 'axe-core';
import { describe, expect, it, vi } from 'vitest';

import { toEpochMs } from '@/lib/time';
import { definition } from '@/lib/wording';

import { MergeScreen } from './merge-screen';

import type { MergeScreenState } from './merge-choice';
import type { SaveState } from './schema';
import type { TypeDetail } from '@/lib/taxonomy';
import type { UserEvent } from '@testing-library/user-event';

// The Server Actions stand in for the real ones, which actions.test.ts and
// save-actions.test.ts prove.
const harness = vi.hoisted(() => ({
  saveMerge: vi.fn<(previous: SaveState, formData: FormData) => Promise<SaveState>>(),
}));
vi.mock(import('./actions'), () => ({ chooseTypes: vi.fn() }));
vi.mock(import('./save-actions'), () => ({ saveMerge: harness.saveMerge }));

// The WCAG 2.2 A and AA rules, as the end-to-end watch runs them (CL-IHM-08).
const WCAG_22_AA = { runOnly: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'] };

const FEUD = { id: 'public-feud', name: 'Public feud' };
const RIFT = { id: 'locker-room-rift', name: 'Locker room rift' };
const STANDOFF = { id: 'contract-standoff', name: 'Contract standoff' };
const RUMOR = { id: 'trade-rumor', name: 'Trade rumor' };
const CANDIDATES = [FEUD, RIFT, STANDOFF];
const TOO_FEW = 'Choose two types or more to merge.';
const TYPE_GONE = 'One of the chosen types no longer exists: choose the types again.';
// The version, row version and occurrence count of each type, which the chosen state never shows.
const VERSION = 7;
const ROW_VERSION = 9;
const OCCURRENCES = 4;
// The points of the checklist of a research type (CL-TAX-20).
const RESEARCH_POINTS = 8;

/** A validated research type as `getType` reads it, by its identifier and name. */
function detail({ id, name }: Readonly<{ id: string; name: string }>): TypeDetail {
  return {
    id,
    status: 'validated',
    origin: 'scoping',
    currentVersionNumber: VERSION,
    calendarDerivation: null,
    switchedOffCriterion: null,
    rejectionReason: null,
    rejectionComment: null,
    withdrawalReasonKind: null,
    withdrawalReason: null,
    noFitReason: null,
    rowVersion: ROW_VERSION,
    createdAt: toEpochMs(Date.UTC(2026, 9, 1)),
    sheet: {
      name,
      definition: 'A public quarrel of the player.',
      inclusionCriteria: 'Two outlets report it.',
      exclusionCriteria: 'A joke.',
      datingRule: 'The day of the first article.',
      knownInAdvance: false,
      genericExample: 'A player answers his coach in the press.',
      documentationDifficulty: 'medium',
      cautionNotes: null,
      isIntimateSubject: false,
      coverageThresholdOutlets: null,
      coverageThresholdDays: null,
    },
    mergedInto: null,
    mergedFrom: [],
    splitFrom: null,
    splitInto: [],
    transitions: [],
    occurrenceCount: OCCURRENCES,
    illustrationSources: [],
  };
}

// The characters that a pattern reads as more than themselves.
const SPECIAL_CHARACTERS = /[.*+?^${}()|[\]\\]/gu;

/** A pattern that matches a content that starts with `text`. */
const startingWith = (text: string): RegExp => {
  const escaped = text.replaceAll(SPECIAL_CHARACTERS, String.raw`\$&`);
  return new RegExp(`^${escaped}`, 'u');
};

// The first step of the address without a parameter.
const CLEAN = {
  kind: 'choose',
  candidates: CANDIDATES,
  ticked: [],
  survivor: undefined,
  message: undefined,
} as const satisfies MergeScreenState;

/** What the first step shows: the ticked boxes, the surviving type chosen and the reason. */
const shown = () => ({
  ticked: screen
    .queryAllByRole('checkbox', { checked: true })
    .map((box) => box.getAttribute('name')),
  survivor: screen
    .queryAllByRole('radio', { checked: true })
    .map((radio) => radio.getAttribute('value')),
  reasons: screen.queryAllByRole('alert').map((alert) => alert.textContent),
});

/** The screen in `state`. */
const renderScreen = (state: MergeScreenState) => render(<MergeScreen screen={state} />);

// The rift and the feud differ by all that the form takes from one of them: the row version and
// the sheet. The rift has a threshold, which `validatedSheets` would write at the end of its
// dating rule (CL-TAX-14).
const FEUD_ROW_VERSION = 5;
const RIFT_READ: TypeDetail = {
  ...detail(RIFT),
  sheet: { ...detail(RIFT).sheet, coverageThresholdOutlets: 3, coverageThresholdDays: 2 },
};
const FEUD_READ: TypeDetail = {
  ...detail(FEUD),
  rowVersion: FEUD_ROW_VERSION,
  sheet: {
    ...detail(FEUD).sheet,
    definition: 'A feud that lasts.',
    datingRule: 'The day of the first insult.',
  },
};

/** The rift, which survives, and the feud, as one read of the address finds them. */
const chosenState = (rift: Partial<TypeDetail> = {}): MergeScreenState => ({
  kind: 'chosen',
  chosen: { survivor: { ...RIFT_READ, ...rift }, absorbed: [FEUD_READ] },
});

const MERGE = 'Merge these types';
const CHOICE = 'rift and feud';
const TYPED = 'Any quarrel.';
// The types as the first render read them.
const TYPES_READ = {
  survivor: { typeId: RIFT.id, name: RIFT.name, expectedVersion: ROW_VERSION },
  absorbed: [{ typeId: FEUD.id, name: FEUD.name, expectedVersion: FEUD_ROW_VERSION }],
};

const EVENTS_TO_REVIEW = 3;

const definitionField = () => screen.getByRole('textbox', { name: /^Definition/u });

/** Types another definition over the one that the form shows. */
async function typeDefinition(user: UserEvent): Promise<void> {
  await user.clear(definitionField());
  await user.type(definitionField(), TYPED);
}

/**
 * Sends the form of the merge, which the save answers as done, with `eventsToReview`, and waits
 * for the result.
 */
async function save(user: UserEvent, eventsToReview: number | null = null): Promise<void> {
  harness.saveMerge.mockReset().mockImplementation(async ({ types }) => {
    await Promise.resolve();
    return {
      types,
      status: 'saved',
      survivorName: 'Public rift',
      versionNumber: VERSION + 1,
      eventsToReview,
    };
  });
  await user.click(screen.getByRole('button', { name: MERGE }));
  await screen.findByText('Public feud is merged into Public rift.');
}

describe('MergeScreen', () => {
  it('[TAX-27] shows the first step under the heading Merge', async () => {
    const { container } = renderScreen({
      kind: 'choose',
      candidates: CANDIDATES,
      ticked: [],
      survivor: undefined,
      message: undefined,
    });

    expect(screen.getByRole('heading', { level: 1, name: 'Merge' })).toBeInTheDocument();
    expect(screen.getAllByRole('checkbox')).toHaveLength(CANDIDATES.length);
    expect(screen.getByRole('radiogroup', { name: 'Surviving type' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Choose these types' })).toBeInTheDocument();
    await expect(axe.run(container, WCAG_22_AA)).resolves.toHaveProperty('violations', []);
  });

  it('[TAX-27] shows the reason of a choice that no longer holds above the first step', async () => {
    const { container } = renderScreen({
      kind: 'choose',
      candidates: CANDIDATES,
      ticked: ['public-feud'],
      survivor: 'public-feud',
      message: TOO_FEW,
    });

    expect(screen.getByRole('alert', { name: 'These types were not chosen' })).toHaveTextContent(
      TOO_FEW,
    );
    expect(screen.getByRole('checkbox', { name: 'Public feud' })).toBeChecked();
    expect(screen.getByRole('radio', { name: 'Public feud' })).toBeChecked();
    await expect(axe.run(container, WCAG_22_AA)).resolves.toHaveProperty('violations', []);
  });

  // The router keeps one instance of the page for /types/merge, whatever its parameters.
  it('[TAX-27] shows nothing of a refused address once the address names no choice', () => {
    const { rerender } = renderScreen({
      ...CLEAN,
      ticked: [FEUD.id],
      survivor: FEUD.id,
      message: TOO_FEW,
    });

    rerender(<MergeScreen screen={CLEAN} />);

    expect(shown()).toStrictEqual({ ticked: [], survivor: [], reasons: [] });
  });

  it('[TAX-27] shows the reason of a refused address reached from the first step, and what it still offers ticked', () => {
    const { rerender } = renderScreen(CLEAN);

    rerender(
      <MergeScreen screen={{ ...CLEAN, ticked: [FEUD.id], survivor: FEUD.id, message: TOO_FEW }} />,
    );

    expect(shown()).toStrictEqual({
      ticked: ['merge-type-public-feud'],
      survivor: [FEUD.id],
      reasons: [expect.stringContaining(TOO_FEW)],
    });
  });

  it('[TAX-27] follows an address that differs by its ticked types, its surviving type or its reason alone', () => {
    const first = { ...CLEAN, ticked: [FEUD.id], survivor: FEUD.id, message: TOO_FEW };
    const { rerender } = renderScreen(first);

    const otherTypes = { ...first, ticked: [RIFT.id] };
    rerender(<MergeScreen screen={otherTypes} />);
    expect(shown().ticked).toStrictEqual(['merge-type-locker-room-rift']);

    const otherSurvivor = { ...otherTypes, survivor: RIFT.id };
    rerender(<MergeScreen screen={otherSurvivor} />);
    expect(shown().survivor).toStrictEqual([RIFT.id]);

    rerender(<MergeScreen screen={{ ...otherSurvivor, message: TYPE_GONE }} />);
    expect(shown().reasons).toStrictEqual([expect.stringContaining(TYPE_GONE)]);
  });

  it('[TAX-27] keeps what the owner ticked when the same address is read again', async () => {
    const user = userEvent.setup();
    const { rerender } = renderScreen(CLEAN);
    await user.click(screen.getByRole('checkbox', { name: 'Public feud' }));
    await user.click(screen.getByRole('radio', { name: 'Contract standoff' }));

    const kept = {
      ticked: ['merge-type-public-feud'],
      survivor: [STANDOFF.id],
      reasons: [],
    };
    rerender(<MergeScreen screen={{ ...CLEAN, candidates: [...CANDIDATES], ticked: [] }} />);
    expect(shown()).toStrictEqual(kept);

    // A type validated elsewhere meanwhile: one more candidate.
    rerender(<MergeScreen screen={{ ...CLEAN, candidates: [...CANDIDATES, RUMOR] }} />);
    expect(screen.getAllByRole('checkbox')).toHaveLength(CANDIDATES.length + 1);
    expect(shown()).toStrictEqual(kept);
  });

  it('[IHM-56] [TAX-27] says why no merge can be chosen with fewer than two types, and leads to the Types screen', async () => {
    const { container } = renderScreen({ kind: 'none_to_merge' });

    expect(
      screen.getByRole('heading', { level: 2, name: 'No types to merge' }),
    ).toBeInTheDocument();
    expect(
      screen.getByText(
        'A merge needs two validated types or more that are not derived from the calendar. Validate a type on the Types screen to merge it.',
      ),
    ).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Open the types' })).toHaveAttribute('href', '/types');
    expect(screen.queryByRole('checkbox')).not.toBeInTheDocument();
    await expect(axe.run(container, WCAG_22_AA)).resolves.toHaveProperty('violations', []);
  });

  it('[TAX-27] shows the chosen types by name, each a link to its sheet, the surviving type first, and the link that changes the choice', async () => {
    const { container } = renderScreen({
      kind: 'chosen',
      chosen: { survivor: detail(RIFT), absorbed: [detail(FEUD), detail(STANDOFF)] },
    });

    expect(
      screen.getAllByRole('link').map((link) => [link.textContent, link.getAttribute('href')]),
    ).toStrictEqual([
      ['Locker room rift', '/types/locker-room-rift'],
      ['Public feud', '/types/public-feud'],
      ['Contract standoff', '/types/contract-standoff'],
      ['Change the choice', '/types/merge'],
    ]);
    expect(screen.getAllByRole('listitem').map((item) => item.textContent)).toStrictEqual([
      'Public feud',
      'Contract standoff',
    ]);
    // Everything the screen writes above the form, in its order: no state, no version, no count.
    expect(container).toHaveTextContent(
      startingWith(
        [
          'Merge',
          'Chosen types',
          definition('eventType').text,
          'Surviving type',
          'Locker room rift',
          'Absorbed types',
          'Public feud',
          'Contract standoff',
          'Change the choice',
          // The first words of the form.
          definition('typeSheet').label,
        ].join(''),
      ),
    );
    expect(screen.queryByRole('checkbox', { name: 'Public feud' })).not.toBeInTheDocument();
    await expect(axe.run(container, WCAG_22_AA)).resolves.toHaveProperty('violations', []);
  });

  it('[IHM-15] opens the definition of an event type from the title of the chosen types', () => {
    renderScreen({
      kind: 'chosen',
      chosen: { survivor: detail(RIFT), absorbed: [detail(FEUD)] },
    });

    expect(screen.getByRole('heading', { level: 2, name: 'Chosen types' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Chosen types' })).toHaveTextContent('Chosen types');
    expect(screen.getAllByText(definition('eventType').text)).toHaveLength(1);
  });

  it('[TAX-27] [CL-TAX-14] starts the merged sheet from the sheet of the surviving type, its dating rule as stored, without the sentence of its threshold', () => {
    render(<MergeScreen screen={chosenState()} addressChoice={CHOICE} />);

    expect(definitionField()).toHaveValue('A public quarrel of the player.');
    expect(screen.getByRole('textbox', { name: /^Dating rule/u })).toHaveValue(
      'The day of the first article.',
    );
  });

  it('[TAX-27] [CL-IHM-18] sends each type at its own version, then shows the card and the result together, which leads to the surviving type', async () => {
    const user = userEvent.setup();
    const { container } = render(<MergeScreen screen={chosenState()} addressChoice={CHOICE} />);
    expect(screen.getAllByRole('checkbox', { name: /\.$/u })).toHaveLength(RESEARCH_POINTS);

    await save(user, EVENTS_TO_REVIEW);

    expect(harness.saveMerge.mock.calls[0]?.[0]).toStrictEqual({
      types: TYPES_READ,
      status: 'idle',
    });
    expect(
      screen.getAllByRole('link').map((link) => [link.textContent, link.getAttribute('href')]),
    ).toStrictEqual([
      ['Locker room rift', '/types/locker-room-rift'],
      ['Public feud', '/types/public-feud'],
      ['Change the choice', '/types/merge'],
      ['Type sheet', '/types/locker-room-rift'],
      ['Events to review', '/types/locker-room-rift/review-events'],
    ]);
    await expect(axe.run(container, WCAG_22_AA)).resolves.toHaveProperty('violations', []);
  });

  // The route is read again when the owner returns to the app: a version that the form took
  // from there would hide the change that its save must refuse.
  it('[CL-IHM-18] [IHM-04] keeps what was typed, and the versions first read, through a read that finds the type changed', async () => {
    const user = userEvent.setup();
    const { rerender } = render(<MergeScreen screen={chosenState()} addressChoice={CHOICE} />);
    await typeDefinition(user);

    const { sheet } = RIFT_READ;
    const changed = chosenState({
      rowVersion: ROW_VERSION + 1,
      sheet: { ...sheet, definition: 'Changed elsewhere.' },
    });
    rerender(<MergeScreen screen={changed} addressChoice={CHOICE} />);

    expect(definitionField()).toHaveValue(TYPED);
    await save(user);
    expect(harness.saveMerge.mock.calls[0]?.[0].types).toStrictEqual(TYPES_READ);
    expect(harness.saveMerge.mock.calls[0]?.[1].get('definition')).toBe(TYPED);
  });

  it.each<[string, MergeScreenState]>([
    ['no longer holds', { ...CLEAN, ticked: [RIFT.id], survivor: RIFT.id, message: TOO_FEW }],
    ['leaves nothing to merge', { kind: 'none_to_merge' }],
  ])(
    '[TAX-27] [IHM-04] keeps the sheet being typed, then the result, when a later read finds that the choice %s',
    async (_what, later) => {
      const user = userEvent.setup();
      const { rerender } = render(<MergeScreen screen={chosenState()} addressChoice={CHOICE} />);
      await typeDefinition(user);

      rerender(<MergeScreen screen={later} addressChoice={CHOICE} />);
      expect(definitionField()).toHaveValue(TYPED);

      await save(user);
      rerender(<MergeScreen screen={{ ...later }} addressChoice={CHOICE} />);
      expect(screen.getByText('Public feud is merged into Public rift.')).toBeInTheDocument();
      expect(screen.getByRole('heading', { name: 'Chosen types' })).toBeInTheDocument();
    },
  );

  it('[TAX-27] starts afresh for another choice, and shows the first step for an address without one', async () => {
    const user = userEvent.setup();
    const { rerender } = render(<MergeScreen screen={chosenState()} addressChoice={CHOICE} />);
    await typeDefinition(user);

    rerender(<MergeScreen screen={chosenState()} addressChoice="another choice" />);
    expect(definitionField()).toHaveValue('A public quarrel of the player.');

    rerender(<MergeScreen screen={CLEAN} />);
    expect(screen.getAllByRole('checkbox')).toHaveLength(CANDIDATES.length);
    expect(screen.queryByRole('button', { name: MERGE })).not.toBeInTheDocument();
  });
});
