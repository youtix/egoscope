import { render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { ListSamples } from './content-samples';

// The query string of the address that the lists read.
const address = vi.hoisted(() => ({ query: '' }));

vi.mock(import('next/navigation'), async (importOriginal) => {
  const navigation = await importOriginal();
  return {
    ...navigation,
    useSearchParams: () => new navigation.ReadonlyURLSearchParams(address.query),
  };
});

/** The filters of the two lists, on the address whose query string is `query`. */
function listsOn(query: string): Readonly<{ samples: HTMLElement; closed: HTMLElement }> {
  address.query = query;
  render(<ListSamples />);
  return {
    samples: screen.getByRole('search', { name: 'Samples' }),
    closed: screen.getByRole('search', { name: 'Closed samples' }),
  };
}

describe('ListSamples', () => {
  beforeEach(() => {
    address.query = '';
  });

  it('[IHM-18] shows each list unfiltered on the gallery with no parameter', () => {
    const { samples, closed } = listsOn('');

    expect(samples).toHaveFormValues({ state: 'open', q: '' });
    expect(closed).toHaveFormValues({ closedState: 'closed' });
  });

  it('[IHM-18] shows the state and the name that the address applies to the first list', () => {
    const { samples, closed } = listsOn('state=closed&q=north');

    expect(samples).toHaveFormValues({ state: 'closed', q: 'north' });
    expect(closed).toHaveFormValues({ closedState: 'closed' });
  });

  it('[IHM-18] shows the state that the address applies to the closed list', () => {
    const { samples, closed } = listsOn('closedState=open');

    expect(closed).toHaveFormValues({ closedState: 'open' });
    expect(samples).toHaveFormValues({ state: 'open', q: '' });
  });
});
