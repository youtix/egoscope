import { render, screen, within } from '@testing-library/react';
import axe from 'axe-core';
import { describe, expect, it } from 'vitest';

import { toEpochMs } from '@/lib/time';

import { TrackingCategory } from './tracking-block-category';

import type { CategoryChange, TrackedCase } from '@/lib/tracking';

const WCAG_22_AA = { runOnly: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'] };
const ZONE = 'Europe/Paris';

// Saturday 21 November 2026, 04:00 Paris time: a neutral category on a provisional gap.
const PROVISIONAL: CategoryChange = {
  changedAt: toEpochMs(Date.UTC(2026, 10, 21, 3)),
  category: 'neutral',
  normalizedGap: 0.1,
  gapStatus: 'provisional',
};
// Sunday 22 November 2026, 10:00: confirmed once the gap is final.
const CONFIRMED: CategoryChange = {
  changedAt: toEpochMs(Date.UTC(2026, 10, 22, 9)),
  category: 'confirmed',
  normalizedGap: 0.6,
  gapStatus: 'final',
};
// Monday 23 November 2026, 10:00: the case left the measured status.
const LEFT: CategoryChange = {
  changedAt: toEpochMs(Date.UTC(2026, 10, 23, 9)),
  category: null,
  normalizedGap: null,
  gapStatus: null,
};

type Tracked = Pick<TrackedCase, 'category' | 'categoryHistory'>;
type Fact = readonly [string, string];

/** The facts of the block in their order: the label, and the text of the value. */
function factsOf(view: HTMLElement): readonly Fact[] {
  const values = within(view).queryAllByRole('definition');
  return within(view)
    .queryAllByRole('term')
    .map((term, index): Fact => [term.textContent, values[index]?.textContent ?? '']);
}

/** The block of a tracked case's category. */
const shown = (tracked: Tracked) =>
  render(<TrackingCategory tracked={tracked} zone={ZONE} />).container;

describe('the category of a tracked case', () => {
  it('[SUI-22] shows the category with its history, each change with its date and its gap, a provisional one marked and a final one named', () => {
    const container = shown({ category: 'confirmed', categoryHistory: [PROVISIONAL, CONFIRMED] });

    expect(screen.getByText('Confirmed', { selector: 'span span' })).toBeVisible();
    expect(factsOf(container)).toStrictEqual([
      ['Sat 21 Nov 2026, 04:00', 'Neutral+0.10 Provisional'],
      ['Sun 22 Nov 2026, 10:00', 'Confirmed+0.60 Final'],
    ]);
    expect(screen.getByRole('heading', { level: 3 })).toHaveTextContent('Category history');
    expect(screen.queryByText('Provisional', { exact: true })).not.toBeInTheDocument();
  });

  it('[IHM-15] [IHM-61] names the part by its glossary term, which opens its definition', () => {
    shown({ category: 'confirmed', categoryHistory: [CONFIRMED] });

    expect(screen.getByRole('region', { name: 'Category' })).toBeVisible();
    expect(screen.getByRole('button', { name: 'Category' })).toBeVisible();
  });

  it('[SUI-22] [SEN-37] marks the current category provisional while the gap of its last change is', () => {
    const container = shown({ category: 'neutral', categoryHistory: [PROVISIONAL] });

    expect(screen.getByText('Neutral', { selector: 'span span' })).toBeVisible();
    expect(screen.getByText('Provisional', { exact: true })).toBeVisible();
    expect(factsOf(container)).toStrictEqual([
      ['Sat 21 Nov 2026, 04:00', 'Neutral+0.10 Provisional'],
    ]);
  });

  it('[SUI-21] [SUI-22] says that a case that left the measured status has no category, and keeps the changes that led there', () => {
    const container = shown({ category: null, categoryHistory: [PROVISIONAL, LEFT] });

    expect(factsOf(container)).toStrictEqual([
      ['Sat 21 Nov 2026, 04:00', 'Neutral+0.10 Provisional'],
      ['Mon 23 Nov 2026, 10:00', 'None, the case left the measured status'],
    ]);
    expect(screen.queryByText('Provisional', { exact: true })).not.toBeInTheDocument();
    expect(
      screen.getAllByText('None, the case left the measured status', { exact: true }),
    ).toHaveLength(2);
  });

  it('[SUI-22] shows a current category with no history without the heading of the history', () => {
    const container = shown({ category: 'refuted', categoryHistory: [] });

    expect(screen.getByText('Refuted', { selector: 'span span' })).toBeVisible();
    expect(screen.queryByRole('heading', { level: 3 })).not.toBeInTheDocument();
    expect(factsOf(container)).toStrictEqual([]);
  });

  it('[SUI-22] shows nothing for a case with no category and no change', () => {
    expect(shown({ category: null, categoryHistory: [] })).toBeEmptyDOMElement();
  });

  it('[IHM-61] passes axe in each state', async () => {
    const states: readonly Tracked[] = [
      { category: 'confirmed', categoryHistory: [PROVISIONAL, CONFIRMED] },
      { category: 'neutral', categoryHistory: [PROVISIONAL] },
      { category: null, categoryHistory: [PROVISIONAL, LEFT] },
    ];
    const { container } = render(
      <>
        {states.map((state) => (
          <TrackingCategory key={state.category ?? 'none'} tracked={state} zone={ZONE} />
        ))}
      </>,
    );

    await expect(axe.run(container, WCAG_22_AA)).resolves.toHaveProperty('violations', []);
  });
});
