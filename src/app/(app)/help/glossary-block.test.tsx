import { render, screen } from '@testing-library/react';
import axe from 'axe-core';
import { describe, expect, it } from 'vitest';

import { assertNoBettingWords, glossaryListing } from '@/lib/wording';

import { GlossaryBlock } from './glossary-block';

// The WCAG 2.2 A and AA rules, as the end-to-end watch runs them (CL-IHM-08).
const WCAG_22_AA = { runOnly: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'] };
const TERM_COUNT = 62;

/** The identifiers of the accessibility rules that the page breaks. */
async function accessibilityViolations(): Promise<readonly string[]> {
  const results = await axe.run(document.body, WCAG_22_AA);
  return results.violations.map((violation) => violation.id);
}

describe('GlossaryBlock', () => {
  it('[IHM-15] lists every term of glossary section 7.7 in its order, each under its name with its one-sentence definition', () => {
    render(<GlossaryBlock />);

    const terms = screen.getAllByRole('term').map((term) => term.textContent);
    const definitions = screen.getAllByRole('definition').map((entry) => entry.textContent);
    expect(terms).toHaveLength(TERM_COUNT);
    expect(terms).toStrictEqual(glossaryListing().map(({ name }) => name));
    expect(definitions).toStrictEqual(glossaryListing().map(({ text }) => text));
  });

  it('[IHM-15] names the short forms by their term, with the sentence of section 7.7 word for word', () => {
    render(<GlossaryBlock />);

    const names = screen.getAllByRole('term').map((term) => term.textContent);
    const definitions = screen.getAllByRole('definition').map((entry) => entry.textContent);
    expect(definitions[names.indexOf('Normalized gap')]).toBe(
      "How far the measured game's performance index is from the season mean, in season standard deviations.",
    );
    expect(screen.queryByText('Gap')).not.toBeInTheDocument();
    expect(screen.getByText('Plausible range')).toBeVisible();
    expect(screen.queryByText('Range')).not.toBeInTheDocument();
  });

  it('[IHM-15] shows the definitions as plain text, with no tap target of the glossary term', () => {
    render(<GlossaryBlock />);

    expect(screen.queryByRole('button')).not.toBeInTheDocument();
  });

  it('[IHM-61] passes the accessibility rules and says no betting word in any of the 62 names or definitions', async () => {
    const { container } = render(<GlossaryBlock />);

    expect(await accessibilityViolations()).toStrictEqual([]);
    assertNoBettingWords(container.textContent);
  });
});
