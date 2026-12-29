import { render, screen } from '@testing-library/react';
import axe from 'axe-core';
import { describe, expect, it } from 'vitest';

import { assertNoBettingWords } from '@/lib/wording';

import { MergeResult } from './merge-result';

// The WCAG 2.2 A and AA rules, as the end-to-end watch runs them (CL-IHM-08).
const WCAG_22_AA = { runOnly: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'] };

/** The result of a merge of two types into the rift, with `eventsToReview`. */
const renderResult = (eventsToReview: number | null) =>
  render(
    <MergeResult
      saved={{ survivorName: 'Public rift', versionNumber: 4, eventsToReview }}
      absorbed={[
        { typeId: 'public-feud', name: 'Public feud' },
        { typeId: 'contract-standoff', name: 'Contract standoff' },
      ]}
      typeSheetPath="/types/locker-room-rift"
      eventsToReviewPath="/types/locker-room-rift/review-events"
    />,
  );

/** Every link, by its words and its address. */
const links = () =>
  screen.getAllByRole('link').map((link) => [link.textContent, link.getAttribute('href')]);

describe('MergeResult', () => {
  it('[TAX-27] [TAX-26] names each absorbed type merged into the surviving one, and its new version, with the link to its sheet', async () => {
    const { container } = renderResult(null);

    expect(screen.getAllByRole('listitem').map((item) => item.textContent)).toStrictEqual([
      'Public feud is merged into Public rift.',
      'Contract standoff is merged into Public rift.',
    ]);
    expect(screen.getByText('The sheet of Public rift is now at version 4.')).toBeInTheDocument();
    expect(links()).toStrictEqual([['Type sheet', '/types/locker-room-rift']]);
    expect(container).not.toHaveTextContent('to review');
    await expect(axe.run(container, WCAG_22_AA)).resolves.toHaveProperty('violations', []);
    assertNoBettingWords(container.textContent);
  });

  it.each([
    [0, 'Public rift now has 0 events to review.'],
    [1, 'Public rift now has 1 event to review.'],
    [3, 'Public rift now has 3 events to review.'],
  ])(
    '[TAX-27] [TAX-25] counts the %i events to review of a sheet that does not cover the union, with the link to them',
    async (count, written) => {
      const { container } = renderResult(count);

      expect(screen.getByText(written)).toBeInTheDocument();
      expect(links()).toStrictEqual([
        ['Type sheet', '/types/locker-room-rift'],
        ['Events to review', '/types/locker-room-rift/review-events'],
      ]);
      await expect(axe.run(container, WCAG_22_AA)).resolves.toHaveProperty('violations', []);
      assertNoBettingWords(container.textContent);
    },
  );
});
