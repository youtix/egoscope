import { render, screen } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import axe from 'axe-core';
import { describe, expect, it, vi } from 'vitest';

import { toEpochMs } from '@/lib/time';
import { definition } from '@/lib/wording';

import { MergeScreen } from './merge-screen';

import type { MergeScreenState } from './merge-choice';
import type { TypeDetail } from '@/lib/taxonomy';

// The Server Action stands in for the real one, which actions.test.ts proves.
vi.mock(import('./actions'), () => ({ chooseTypes: vi.fn() }));

// The WCAG 2.2 A and AA rules, as the end-to-end watch runs them (CL-IHM-08).
const WCAG_22_AA = { runOnly: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'] };

const FEUD = { id: 'public-feud', name: 'Public feud' };
const RIFT = { id: 'locker-room-rift', name: 'Locker room rift' };
const STANDOFF = { id: 'contract-standoff', name: 'Contract standoff' };
const CANDIDATES = [FEUD, RIFT, STANDOFF];
const TOO_FEW = 'Choose two types or more to merge.';
const TYPE_GONE = 'One of the chosen types no longer exists: choose the types again.';
// The version, row version and occurrence count of each type, which the chosen state never shows.
const VERSION = 7;
const ROW_VERSION = 9;
const OCCURRENCES = 4;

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

/** A pattern that matches `text` alone, whole. */
const exactly = (text: string): RegExp => {
  const escaped = text.replaceAll(SPECIAL_CHARACTERS, String.raw`\$&`);
  return new RegExp(`^${escaped}$`, 'u');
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

    rerender(<MergeScreen screen={{ ...CLEAN, candidates: [...CANDIDATES], ticked: [] }} />);

    expect(shown()).toStrictEqual({
      ticked: ['merge-type-public-feud'],
      survivor: [STANDOFF.id],
      reasons: [],
    });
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
    // Everything the screen writes, in its order: no state, no version, no count.
    expect(container).toHaveTextContent(
      exactly(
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
        ].join(''),
      ),
    );
    expect(screen.queryByRole('checkbox')).not.toBeInTheDocument();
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
});
