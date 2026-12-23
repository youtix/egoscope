import { render, screen, within } from '@testing-library/react';
import axe from 'axe-core';
import { describe, expect, it } from 'vitest';

import { RecognizedPlayers } from './recognized-players';

import type { RecognizedPlayer } from '@/lib/detection';

// The WCAG 2.2 A and AA rules, as the end-to-end watch runs them (CL-IHM-08).
const WCAG_22_AA = { runOnly: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'] };
const FOUND: RecognizedPlayer = {
  playerId: '3f2b8c1e-5d4a-4e6f-9a7b-1c2d3e4f5a6b',
  displayName: 'Corvin Ashdale',
  recognizedBy: 'prefilter',
  notRelevantReason: null,
};
const ADDED: RecognizedPlayer = {
  playerId: '9b7a1c3d-2e4f-4a6b-8c5d-0e1f2a3b4c5d',
  displayName: 'Dorian Wexley',
  recognizedBy: 'owner',
  notRelevantReason: 'no_followed_player',
};

const THIRD: RecognizedPlayer = {
  playerId: '1c2d3e4f-5a6b-4c7d-8e9f-0a1b2c3d4e5f',
  displayName: 'Ansel Varga',
  recognizedBy: 'prefilter',
  notRelevantReason: null,
};

describe('RecognizedPlayers', () => {
  it('[DET-54] [DET-49] lists each player in the order given, linked to his page, with who recognized him and the reason of his part when it is not relevant', async () => {
    const { container } = render(
      <RecognizedPlayers players={[FOUND, ADDED]} processingStatus="attached" />,
    );

    expect(screen.getByRole('heading', { level: 2, name: 'Recognized players' })).toBeVisible();
    const lines = screen.getAllByRole('listitem');
    expect(lines.map((line) => line.textContent)).toStrictEqual([
      'Corvin AshdaleFound by the prefilter',
      'Dorian WexleyAdded by youNot relevant: No followed player',
    ]);
    expect(lines.map((line) => within(line).getByRole('link').getAttribute('href'))).toStrictEqual([
      `/players/${FOUND.playerId}`,
      `/players/${ADDED.playerId}`,
    ]);
    await expect(axe.run(container, WCAG_22_AA)).resolves.toHaveProperty('violations', []);
  });

  it('[DET-54] keeps the order of the parts, whatever the names and the identifiers are', () => {
    render(<RecognizedPlayers players={[ADDED, THIRD, FOUND]} processingStatus="attached" />);

    expect(screen.getAllByRole('listitem').map((line) => line.textContent)).toStrictEqual([
      'Dorian WexleyAdded by youNot relevant: No followed player',
      'Ansel VargaFound by the prefilter',
      'Corvin AshdaleFound by the prefilter',
    ]);
  });

  it.each([
    [
      'to_analyze',
      'The daily detection has not read this article yet. Its players appear here once it has.',
    ],
    ['not_relevant', 'The prefilter found no followed player in this article.'],
  ] as const)(
    '[DET-54] [IHM-56] [CL-DET-01] says why an article that is %s has no recognized player',
    async (processingStatus, reason) => {
      const { container } = render(
        <RecognizedPlayers players={[]} processingStatus={processingStatus} />,
      );

      expect(screen.getByRole('heading', { name: 'No recognized player' })).toBeVisible();
      expect(screen.getByText(reason)).toBeVisible();
      expect(screen.queryByRole('list')).not.toBeInTheDocument();
      await expect(axe.run(container, WCAG_22_AA)).resolves.toHaveProperty('violations', []);
    },
  );
});
