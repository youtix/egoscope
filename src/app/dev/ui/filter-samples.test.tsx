import { render, screen, waitFor, within } from '@testing-library/react';
import axe from 'axe-core';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { FilterSample } from './filter-samples';

// The query string of the address that the sample reads.
const address = vi.hoisted(() => ({ query: '' }));

vi.mock(import('next/navigation'), async (importOriginal) => {
  const navigation = await importOriginal();
  return {
    ...navigation,
    useSearchParams: () => new navigation.ReadonlyURLSearchParams(address.query),
  };
});

// The WCAG 2.2 A and AA rules, as the end-to-end watch runs them (CL-IHM-08).
const WCAG_22_AA = { runOnly: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'] };

const APPLIED = 'source=north-coast&title=&from=2026-11-18&to=2026-11-20&late=on';
const ENDS_BEFORE_START = 'source=&title=&from=2026-11-20&to=2026-11-18';
const END_ERROR = 'Choose an end date on or after the start date.';

/** The sample's filter, on the address whose query string is `query`. */
function sampleOn(query: string): HTMLElement {
  address.query = query;
  render(<FilterSample />);
  return screen.getByRole('search', { name: 'Sample runs' });
}

describe('FilterSample', () => {
  beforeEach(() => {
    address.query = '';
  });

  it('[IHM-18] shows every field empty on the gallery with no parameter, with no way back', () => {
    const filter = sampleOn('');

    expect(filter).toHaveFormValues({ source: '', title: '', from: '', to: '', late: false });
    expect(within(filter).queryByRole('link')).not.toBeInTheDocument();
    expect(within(filter).queryByRole('alert')).not.toBeInTheDocument();
  });

  it('[IHM-18] [IHM-49] shows the values that the address applies, and the way back', () => {
    const filter = sampleOn(APPLIED);

    expect(filter).toHaveFormValues({
      source: 'north-coast',
      title: '',
      from: '2026-11-18',
      to: '2026-11-20',
      late: true,
    });
    expect(within(filter).getByRole('link', { name: 'Clear the filters' })).toHaveAttribute(
      'href',
      '/dev/ui',
    );
    expect(within(filter).queryByRole('alert')).not.toBeInTheDocument();
  });

  it('[IHM-18] offers the way back while a title alone applies', () => {
    const filter = sampleOn('title=rookie');

    expect(within(filter).getByRole('link', { name: 'Clear the filters' })).toBeVisible();
  });

  it('[TRV-72] [IHM-61] refuses a period that ends before it starts, on its end date', async () => {
    const filter = sampleOn(ENDS_BEFORE_START);

    const summary = within(filter).getByRole('alert', { name: 'The filters were not applied' });
    await waitFor(() => {
      expect(summary).toHaveFocus();
    });
    expect(
      within(summary)
        .getAllByRole('link')
        .map((link) => link.textContent),
    ).toStrictEqual([END_ERROR]);
    expect(within(filter).getByLabelText('End date')).toHaveAttribute('aria-invalid', 'true');
    expect(within(filter).getByLabelText('End date')).toHaveAccessibleDescription(END_ERROR);
    expect(within(filter).getByLabelText('Start date')).not.toHaveAttribute('aria-invalid');
  });

  it('[TRV-72] [IHM-61] refuses each date that is not one, in its own words', () => {
    const filter = sampleOn('from=2026-02-30&to=18%2F11%2F2026');

    const summary = within(filter).getByRole('alert', { name: 'The filters were not applied' });
    expect(
      within(summary)
        .getAllByRole('link')
        .map((link) => link.textContent),
    ).toStrictEqual([
      'Enter a date that exists on the calendar.',
      'Enter the date in full, or leave it empty.',
    ]);
  });

  it.each([
    ['with no parameter', ''],
    ['filtered', APPLIED],
    ['refused', ENDS_BEFORE_START],
  ])('[IHM-61] passes the WCAG 2.2 AA rules %s', async (_state, query) => {
    sampleOn(query);

    await expect(axe.run(document.body, WCAG_22_AA)).resolves.toHaveProperty('violations', []);
  });
});
