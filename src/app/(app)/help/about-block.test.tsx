import { render, screen } from '@testing-library/react';
import axe from 'axe-core';
import { describe, expect, it, vi } from 'vitest';

import { deploymentId } from '@/lib/env';
import { STATS_SOURCE_ATTRIBUTION } from '@/lib/stats-source';
import { assertNoBettingWords } from '@/lib/wording';

import { AboutBlock } from './about-block';

vi.mock(import('@/lib/env'), async (importOriginal) => ({
  ...(await importOriginal()),
  deploymentId: vi.fn(),
}));

// The WCAG 2.2 A and AA rules, as the end-to-end watch runs them (CL-IHM-08).
const WCAG_22_AA = { runOnly: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'] };
const DEPLOYMENT = 'dpl_invented123';

/** The text of the definition under the term `name`. */
function detailsOf(name: string): string | null {
  return screen.getByText(name).nextElementSibling?.textContent ?? null;
}

/** The identifiers of the accessibility rules that the page breaks. */
async function accessibilityViolations(): Promise<readonly string[]> {
  const results = await axe.run(document.body, WCAG_22_AA);
  return results.violations.map((violation) => violation.id);
}

describe('AboutBlock', () => {
  it('[TRV-79] shows the deployment identifier of the host as the version', () => {
    vi.mocked(deploymentId).mockReturnValue(DEPLOYMENT);

    render(<AboutBlock />);

    expect(screen.getByRole('heading', { level: 2, name: 'About Egoscope' })).toBeVisible();
    expect(detailsOf('Version')).toBe(DEPLOYMENT);
  });

  it('[TRV-79] says that the host gives no version when it gives none, and shows no number instead', () => {
    vi.mocked(deploymentId).mockReturnValue(undefined);

    render(<AboutBlock />);

    expect(detailsOf('Version')).toBe('Your host gives no version for this deployment.');
    expect(screen.queryByText('0.0.0')).not.toBeInTheDocument();
  });

  it('[TRV-79] shows the attribution that the license of the statistics source requires, word for word', () => {
    vi.mocked(deploymentId).mockReturnValue(DEPLOYMENT);

    render(<AboutBlock />);

    expect(detailsOf('Data source')).toBe(
      'NBA game data: SportsDataverse hoopR NBA data, compiled from ESPN, licensed CC BY 4.0 (https://creativecommons.org/licenses/by/4.0/). Egoscope computes its own indices from it.',
    );
    expect(STATS_SOURCE_ATTRIBUTION).toBe(detailsOf('Data source'));
  });

  it('[IHM-61] passes the accessibility rules and says no betting word with a version', async () => {
    vi.mocked(deploymentId).mockReturnValue(DEPLOYMENT);

    const { container } = render(<AboutBlock />);

    expect(await accessibilityViolations()).toStrictEqual([]);
    assertNoBettingWords(container.textContent);
  });

  it('[IHM-61] passes the accessibility rules and says no betting word with no version', async () => {
    vi.mocked(deploymentId).mockReturnValue(undefined);

    const { container } = render(<AboutBlock />);

    expect(await accessibilityViolations()).toStrictEqual([]);
    assertNoBettingWords(container.textContent);
  });
});
