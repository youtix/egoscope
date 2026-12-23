import { render, screen } from '@testing-library/react';
import axe from 'axe-core';
import { describe, expect, it } from 'vitest';

import { assertNoBettingWords } from '@/lib/wording';
import repository from '@data/project/repository.json';

import { DocumentationBlock } from './documentation-block';

// The WCAG 2.2 A and AA rules, as the end-to-end watch runs them (CL-IHM-08).
const WCAG_22_AA = { runOnly: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'] };

/** The identifiers of the accessibility rules that the page breaks. */
async function accessibilityViolations(): Promise<readonly string[]> {
  const results = await axe.run(document.body, WCAG_22_AA);
  return results.violations.map((violation) => violation.id);
}

describe('DocumentationBlock', () => {
  it('[TRV-79] links to the documentation of the repository, outside the app, and to Method and limits', () => {
    render(<DocumentationBlock />);

    expect(
      screen.getByRole('heading', { level: 2, name: 'Documentation and method' }),
    ).toBeVisible();
    const documentation = screen.getByRole('link', {
      name: 'Documentation (opens outside the app)',
    });
    expect(documentation).toHaveAttribute('href', `${repository.url}/tree/main/docs/guide`);
    expect(documentation).toHaveAttribute('target', '_blank');
    expect(screen.getByRole('link', { name: 'Method and limits' })).toHaveAttribute(
      'href',
      '/method',
    );
  });

  it('[IHM-61] passes the accessibility rules and says no betting word', async () => {
    const { container } = render(<DocumentationBlock />);

    expect(await accessibilityViolations()).toStrictEqual([]);
    assertNoBettingWords(container.textContent);
  });
});
