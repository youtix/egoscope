import { render, screen } from '@testing-library/react';
import axe from 'axe-core';
import { describe, expect, it } from 'vitest';

import { ModificationResult } from './modification-result';

import type { ResearchEffects, ResultLinks, SaveResult } from './schema';

// The WCAG 2.2 A and AA rules, as the end-to-end watch runs them (CL-IHM-08).
const WCAG_22_AA = { runOnly: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'] };
const TYPE_ID = 'practice-walkout';
const SHEET_LINK = 'Open the type sheet';
const REVIEW_LINK = 'Review the events to requalify';
const LINKS: ResultLinks = {
  typeSheet: '/types/practice-walkout',
  eventsToReview: '/types/practice-walkout/review-events',
};

/** A substantive change of a research type to version 3, with its broadening and narrowing. */
function research(
  broadening: ResearchEffects['broadening'],
  narrowing: { markedToRequalify: number } | null,
): SaveResult {
  return {
    kind: 'substantive_change',
    typeId: TYPE_ID,
    versionNumber: 3,
    effects: { kind: 'research', broadening, narrowing },
  };
}

/** The paragraphs that the result shows below its announcement, in their order. */
function lines(): string[] {
  const [announcement] = screen.getAllByRole('status');
  return screen
    .queryAllByRole('paragraph')
    .filter((line) => announcement?.contains(line) === false)
    .map((line) => line.textContent);
}

describe('ModificationResult', () => {
  it('[TAX-20] keeps its region empty until a save is accepted', () => {
    render(<ModificationResult links={LINKS} result={undefined} />);

    expect(screen.getByRole('status')).toHaveTextContent('');
    expect(screen.queryByRole('link')).not.toBeInTheDocument();
  });

  it('[TAX-22] says that a formal change kept the version, and links to the sheet', async () => {
    const { container } = render(
      <ModificationResult links={LINKS} result={{ kind: 'formal_change', typeId: TYPE_ID }} />,
    );

    expect(screen.getByRole('status')).toHaveTextContent(
      'Formal change saved, without a new version.',
    );
    expect(screen.getByRole('link', { name: SHEET_LINK })).toHaveAttribute(
      'href',
      '/types/practice-walkout',
    );
    await expect(axe.run(container, WCAG_22_AA)).resolves.toHaveProperty('violations', []);
  });

  it('[TAX-24] [BKT-05] gives the count of the supplementary requests that a broadening proposed, by formatCount', async () => {
    const { container } = render(
      <ModificationResult links={LINKS} result={research({ supplementsProposed: 1204 }, null)} />,
    );

    expect(screen.getByRole('status')).toHaveTextContent('Substantive change saved as version 3.');
    expect(lines()).toContain(
      '1,204 supplementary requests proposed for the players whose backtest does not cover the broadened type.',
    );
    expect(screen.queryByRole('link', { name: REVIEW_LINK })).not.toBeInTheDocument();
    await expect(axe.run(container, WCAG_22_AA)).resolves.toHaveProperty('violations', []);
  });

  it('[TAX-24] [CA-TAX-13] lists the players of a broadening below its count, above the events of a narrowing', () => {
    const line = {
      playerId: 'a',
      player: 'Abel Quinto',
      playerPage: '/players/a',
      offer: { action: 'create' },
      warning: 'incomplete_profile',
    } as const;
    render(
      <ModificationResult
        links={LINKS}
        result={research({ supplementsProposed: 1, lines: [line] }, { markedToRequalify: 2 })}
      />,
    );

    expect(lines()).toStrictEqual([
      '1 supplementary request proposed for the players whose backtest does not cover the broadened type.',
      'The imported backtest of these players does not cover this type as its sheet now defines it: each line says how to research it.',
      'Abel Quinto',
      '2 events to requalify under the new version.',
    ]);
    expect(screen.getByRole('listitem')).toHaveTextContent(/Incomplete profile$/u);
  });

  it('[TAX-24] [TAX-25] gives both effects of a change that broadens and narrows, one request and no event', () => {
    render(
      <ModificationResult
        links={LINKS}
        result={research({ supplementsProposed: 1 }, { markedToRequalify: 0 })}
      />,
    );

    expect(lines()).toStrictEqual([
      '1 supplementary request proposed for the players whose backtest does not cover the broadened type.',
      '0 events to requalify under the new version.',
    ]);
    expect(screen.getByRole('link', { name: REVIEW_LINK })).toHaveAttribute(
      'href',
      '/types/practice-walkout/review-events',
    );
  });

  it('[CL-TAX-20] says that the calendar derivation runs again for a calendar-derived type', async () => {
    const { container } = render(
      <ModificationResult
        links={LINKS}
        result={{
          kind: 'substantive_change',
          typeId: 'birthday',
          versionNumber: 2,
          effects: { kind: 'calendar_derivation' },
        }}
      />,
    );

    expect(lines()).toStrictEqual([
      'The derivation from the calendar runs again, giving every event of the type the new version.',
    ]);
    expect(screen.queryByRole('link', { name: REVIEW_LINK })).not.toBeInTheDocument();
    await expect(axe.run(container, WCAG_22_AA)).resolves.toHaveProperty('violations', []);
  });

  it('[TAX-20] says that a proposal was saved, still without a version', () => {
    render(
      <ModificationResult links={LINKS} result={{ kind: 'proposal_saved', typeId: TYPE_ID }} />,
    );

    expect(screen.getByRole('status')).toHaveTextContent(
      'Proposal saved. It still has no version.',
    );
    expect(lines()).toStrictEqual([]);
  });
});
