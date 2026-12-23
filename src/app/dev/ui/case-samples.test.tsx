import { render, screen, within } from '@testing-library/react';
import axe from 'axe-core';
import { describe, expect, it, vi } from 'vitest';

import { CaseSamples } from './case-samples';

// The gallery's own address, with no parameter, which the filters read.
vi.mock(import('next/navigation'), async (importOriginal) => {
  const navigation = await importOriginal();
  return { ...navigation, useSearchParams: () => new navigation.ReadonlyURLSearchParams() };
});

// The WCAG 2.2 A and AA rules, as the end-to-end watch runs them (CL-IHM-08).
const WCAG_22_AA = { runOnly: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'] };

describe('CaseSamples', () => {
  it('[IHM-24] [IHM-48] [SEN-40] shows the four groups filled, then every group empty', () => {
    render(<CaseSamples />);

    const counts = screen
      .getAllByRole('heading', { level: 4 })
      .map((heading) => heading.textContent);
    // The first heading opens the definition of a valid case, which its text holds too.
    expect(counts[0]).toMatch(/^Valid cases.+1$/u);
    expect(counts.slice(1, 8)).toStrictEqual([
      'Excluded cases1',
      'Cases not measurable1',
      'Cases awaiting their game1',
      'Valid cases0',
      'Excluded cases0',
      'Cases not measurable0',
      'Cases awaiting their game0',
    ]);
    expect(screen.getAllByText('No case in this group.')).toHaveLength(7);
    expect(screen.getByText('Excluded by you')).toBeVisible();
    expect(screen.getAllByText('Wed 25 Nov 2026, time TBD')).toHaveLength(2);
  });

  it('[IHM-46] [IHM-56] shows a filter with its total and its way back, and one that leaves no case', () => {
    render(<CaseSamples />);

    expect(screen.getByText('1 "Tracked" case of 4')).toBeVisible();
    expect(screen.getByText('0 "Tracked" cases of 3')).toBeVisible();
    expect(screen.getByRole('heading', { level: 4, name: 'No case of this origin' })).toBeVisible();
    expect(screen.getAllByRole('link', { name: 'Clear the filters' })).toHaveLength(3);
    expect(
      screen.getAllByRole('search').map((filter) => filter.getAttribute('aria-label')),
    ).toStrictEqual([
      'Sample cases',
      'Sample cases, none yet',
      'Sample cases, filtered',
      'Sample cases, filtered to none',
    ]);
  });

  it('[SEN-37] [IHM-56] shows a history of changes of several causes, and one without a change', () => {
    render(<CaseSamples />);

    expect(
      ['Parameter change', 'New cases', 'Baseline updated'].map(
        (cause) => screen.getAllByText(cause).length,
      ),
    ).toStrictEqual([1, 1, 1]);
    expect(screen.getByRole('heading', { level: 4, name: 'No change recorded yet' })).toBeVisible();
  });

  it('[IHM-15] [CL-IHM-26] opens each definition from the first label of its term alone', () => {
    render(<CaseSamples />);

    for (const name of [
      'Cases',
      'Valid cases',
      'Reference instant',
      'Measured game',
      'Index',
      'Season baseline',
      'Gap',
    ]) {
      expect(screen.getAllByRole('button', { name })).toHaveLength(1);
    }
    const history = within(screen.getByRole('list', { name: 'Verdict history' }));
    expect(history.getAllByRole('listitem')).toHaveLength(3);
    expect(history.queryAllByRole('button')).toStrictEqual([]);
  });

  it('[IHM-61] passes the WCAG 2.2 AA rules', async () => {
    const { container } = render(<CaseSamples />);

    await expect(axe.run(container, WCAG_22_AA)).resolves.toHaveProperty('violations', []);
  });
});
