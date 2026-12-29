import { render, screen, within } from '@testing-library/react';
import axe from 'axe-core';
import { describe, expect, it } from 'vitest';

import { SharedNames } from './shared-names';

import type { SharedName } from './shared-names';

// The WCAG 2.2 A and AA rules, as the end-to-end watch runs them (CL-IHM-08).
const WCAG_22_AA = { runOnly: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'] };
const WARNING = 'Some of his names are also names of other followed players.';
const SHARED: readonly SharedName[] = [
  { text: 'The Anchor', displayName: 'Milo Tarrant', page: '/players/milo' },
  { text: 'Varga', displayName: 'Teodor Varga', page: '/players/teodor' },
];

describe('SharedNames', () => {
  it('[JOU-09] warns that names are shared, and gives each one with a link to the other player', async () => {
    const { container } = render(<SharedNames sharedNames={SHARED} />);

    const items = screen.getAllByRole('listitem');
    const links = items.map((item) => within(item).getByRole('link'));
    expect(screen.getByRole('status')).toHaveTextContent(WARNING);
    expect(items.map((item) => item.firstElementChild?.textContent)).toStrictEqual([
      'The Anchor',
      'Varga',
    ]);
    expect(links.map((link) => [link.textContent, link.getAttribute('href')])).toStrictEqual([
      ['Shared with Milo Tarrant', '/players/milo'],
      ['Shared with Teodor Varga', '/players/teodor'],
    ]);
    await expect(axe.run(container, WCAG_22_AA)).resolves.toHaveProperty('violations', []);
  });

  it('[JOU-09] keeps the empty region of the warning, without a list, when no name is shared', async () => {
    const { container } = render(<SharedNames sharedNames={[]} />);

    expect(screen.getByRole('status')).toBeEmptyDOMElement();
    expect(screen.queryByRole('list')).not.toBeInTheDocument();
    await expect(axe.run(container, WCAG_22_AA)).resolves.toHaveProperty('violations', []);
  });

  it('[JOU-09] writes the warning in the region that was already there, so that it is announced', () => {
    const { rerender } = render(<SharedNames sharedNames={[]} />);
    const region = screen.getByRole('status');

    rerender(<SharedNames sharedNames={SHARED} />);

    expect(screen.getByRole('status')).toBe(region);
    expect(region).toHaveTextContent(WARNING);
  });
});
