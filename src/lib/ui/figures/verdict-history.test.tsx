import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import axe from 'axe-core';
import { describe, expect, it } from 'vitest';

import { assertNoBettingWords } from '@/lib/wording';

import { VerdictHistory } from './verdict-history';

import type { VerdictHistoryProps } from './verdict-history';

// The WCAG 2.2 A and AA rules, as the end-to-end watch runs them (CL-IHM-08).
const WCAG_22_AA = { runOnly: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'] };

const LABELS: VerdictHistoryProps['labels'] = {
  before: 'Before',
  after: 'After',
  cause: 'Cause',
};

/** The facts of each change, its date first, as a person reads them. */
const changesOf = (): readonly (readonly string[])[] =>
  screen.getAllByRole('listitem').map((item) => [
    within(item).getByText(/^\d{2}\/\d{2}\/\d{4}, \d{2}:\d{2}$/u).textContent,
    ...within(item)
      .getAllByRole('definition')
      .map((details) => details.textContent),
  ]);

const EMPTY: VerdictHistoryProps['empty'] = {
  title: 'No change recorded yet',
  reason: 'Neither the verdict nor the profile confidence has changed since the first calculation.',
};

/** The labels of the verdict and the profile confidence of a change, each `plain` or not. */
const termsOf = (isPlain: boolean): VerdictHistoryProps['entries'][number]['terms'] => ({
  verdict: { text: 'Verdict', term: 'verdict', plain: isPlain },
  confidence: { text: 'Profile confidence', term: 'profileConfidence', plain: isPlain },
});

/** The history of `entries`. */
const historyOf = (entries: VerdictHistoryProps['entries']): VerdictHistoryProps => ({
  heading: 'Verdict history',
  labels: LABELS,
  entries,
  empty: EMPTY,
});

const TWO_CHANGES = historyOf([
  {
    key: '0',
    changedAt: '01/07/2025, 09:00',
    terms: termsOf(false),
    before: { verdict: 'possible, increase', confidence: 'Medium' },
    after: { verdict: 'inconclusive', confidence: 'Low' },
    cause: 'Parameter change',
  },
  {
    key: '1',
    changedAt: '02/07/2025, 10:15',
    terms: termsOf(true),
    before: { verdict: 'inconclusive', confidence: 'Low' },
    after: { verdict: 'probable, decrease', confidence: 'High' },
    cause: 'New cases',
  },
]);

describe('VerdictHistory', () => {
  it('[SEN-37] lists each change in the order given, with its date, the old and the new verdict and confidence, and its cause', () => {
    render(<VerdictHistory {...TWO_CHANGES} />);

    expect(screen.getByRole('heading', { level: 2, name: 'Verdict history' })).toBeVisible();
    expect(changesOf()).toStrictEqual([
      [
        '01/07/2025, 09:00',
        'Before possible, increaseAfter inconclusive',
        'Before MediumAfter Low',
        'Parameter change',
      ],
      [
        '02/07/2025, 10:15',
        'Before inconclusiveAfter probable, decrease',
        'Before LowAfter High',
        'New cases',
      ],
    ]);
    // The second change writes its terms plain: each fact under its label, the cause last.
    expect(
      within(screen.getAllByRole('listitem')[1] ?? document.body)
        .getAllByRole('term')
        .map((term) => term.textContent),
    ).toStrictEqual(['Verdict', 'Profile confidence', 'Cause']);
  });

  it('[IHM-15] [CL-IHM-26] opens the definitions of the verdict and the profile confidence from each label that is not plain, whichever change holds it', () => {
    render(
      <VerdictHistory
        {...historyOf(
          TWO_CHANGES.entries.map((entry, index) => ({ ...entry, terms: termsOf(index === 0) })),
        )}
      />,
    );

    expect(
      screen.getAllByRole('listitem').map((item) =>
        within(item)
          .queryAllByRole('button')
          .map((button) => button.textContent),
      ),
    ).toStrictEqual([[], ['Verdict', 'Profile confidence']]);
  });

  it('[IHM-15] [CL-IHM-26] opens the definitions of the verdict and the profile confidence from the first change alone when its later ones are plain', async () => {
    const user = userEvent.setup();
    render(<VerdictHistory {...TWO_CHANGES} />);

    expect(screen.getAllByRole('button')).toHaveLength(2);
    expect(screen.getAllByText('Verdict')).toHaveLength(2);
    expect(screen.getAllByText('Profile confidence')).toHaveLength(2);
    await user.tab();
    expect(screen.getByRole('button', { name: 'Verdict' })).toHaveFocus();
    await user.tab();
    expect(screen.getByRole('button', { name: 'Profile confidence' })).toHaveFocus();
  });

  it('[SEN-37] [IHM-56] says why a history without a change is empty', () => {
    render(<VerdictHistory {...historyOf([])} />);

    expect(screen.getByRole('heading', { level: 3, name: EMPTY.title })).toBeVisible();
    expect(screen.getByText(EMPTY.reason)).toBeVisible();
    expect(screen.queryByRole('list')).not.toBeInTheDocument();
  });

  it('fits the outline of its screen: its empty state one level below its own heading', () => {
    render(<VerdictHistory {...historyOf([])} headingLevel="h3" />);

    expect(screen.getByRole('heading', { level: 3, name: 'Verdict history' })).toBeVisible();
    expect(screen.getByRole('heading', { level: 4, name: EMPTY.title })).toBeVisible();
  });

  it.each([
    ['with two changes', TWO_CHANGES],
    ['empty', historyOf([])],
  ])(
    '[IHM-61] passes the WCAG 2.2 AA rules and writes no betting word, %s',
    async (_state, props) => {
      const { container } = render(<VerdictHistory {...props} />);

      assertNoBettingWords(container.textContent);
      await expect(axe.run(container, WCAG_22_AA)).resolves.toHaveProperty('violations', []);
    },
  );
});
