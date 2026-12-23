import { render, screen } from '@testing-library/react';
import axe from 'axe-core';
import { describe, expect, it } from 'vitest';

import { toEpochMs } from '@/lib/time';
import { assertNoBettingWords } from '@/lib/wording';

import { TrendNotices } from './trend-summary-notices';

import type { TrendDetail } from '@/lib/sensitivity';

// The WCAG 2.2 A and AA rules, as the end-to-end watch runs them (CL-IHM-08).
const WCAG_22_AA = { runOnly: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'] };
// The calculation of the values, Friday 20 November 2026 at 09:15 in Paris.
const COMPUTED_AT = toEpochMs(Date.UTC(2026, 10, 20, 8, 15));
const LAST_VALUES = 'Last complete values of Fri 20 Nov 2026, 09:15';

/** Renders the notices of a trend, checks them against axe and the banned words, and gives their texts. */
async function shownFor(
  notices: TrendDetail['notices'],
  warnings: TrendDetail['warnings'] = [],
  zone = 'Europe/Paris',
): Promise<readonly string[]> {
  const { container } = render(
    <TrendNotices trend={{ notices, warnings, values: { computedAt: COMPUTED_AT } }} zone={zone} />,
  );
  assertNoBettingWords(container.textContent);
  await expect(axe.run(container, WCAG_22_AA)).resolves.toHaveProperty('violations', []);
  return Array.from(container.children, ({ textContent }) => textContent);
}

describe('TrendNotices', () => {
  it('[SEN-30] [IHM-48] shows nothing for a trend whose values are final, nor for one below its case threshold', async () => {
    expect(await shownFor([])).toStrictEqual([]);
    expect(await shownFor(['below_threshold'])).toStrictEqual([]);
  });

  it('[SEN-19] marks the trend of a withdrawn type as archived, with no date', async () => {
    expect(await shownFor(['archived'])).toStrictEqual(['Archived']);
  });

  it('[IHM-48] [SEN-36] marks a recalculation and a wait for statistics, each beside the date of the last complete values, written once for both', async () => {
    expect(await shownFor(['recalculating'])).toStrictEqual([
      'Recalculation in progress',
      LAST_VALUES,
    ]);
    expect(await shownFor(['awaiting_statistics'])).toStrictEqual([
      'Awaiting statistics',
      LAST_VALUES,
    ]);
    expect(await shownFor(['recalculating', 'awaiting_statistics'])).toStrictEqual([
      'Recalculation in progress',
      'Awaiting statistics',
      LAST_VALUES,
    ]);
  });

  it("[CL-TRV-02] writes the date of the last complete values in the owner's zone", async () => {
    expect(await shownFor(['recalculating'], [], 'America/New_York')).toContain(
      'Last complete values of Fri 20 Nov 2026, 03:15',
    );
  });

  it('[SEN-46] [CL-SEN-13] warns of the criterion switched off for the type, and of no other kind', async () => {
    const shown = await shownFor(
      [],
      [
        { kind: 'all_excluded_for_unusual_stakes' },
        { kind: 'confounder_not_separable', criterion: 'injury_return' },
      ],
    );

    expect(shown).toHaveLength(1);
    expect(
      screen.getByText(
        'Criterion switched off for this type: Return from injury. The effect cannot be separated from it.',
      ),
    ).toBeVisible();
  });
});
