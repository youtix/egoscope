import { render, screen, within } from '@testing-library/react';
import axe from 'axe-core';
import { describe, expect, it } from 'vitest';

import { DefinitionList } from '@/lib/ui';

import { erasedItems, sentMessageCount } from './preview-lines';

import type { PreviewLine } from '@/lib/withdrawal';

// The WCAG 2.2 A and AA rules, as the end-to-end watch runs them (CL-IHM-08).
const WCAG_22_AA = { runOnly: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'] };

const sheets = (erasedCount: number, keptCount: number): PreviewLine => ({
  kind: 'alertSheets',
  erasedCount,
  keptCount,
});
const articles = (erasedCount: number, keptCount: number): PreviewLine => ({
  kind: 'articles',
  erasedCount,
  keptCount,
});
const messages = (sentCount: number): PreviewLine => ({ kind: 'messages', sentCount });

/** The facts that `lines` give, each as the label of its term and the text of its details. */
function facts(lines: readonly PreviewLine[]): readonly (readonly [string, string])[] {
  const { unmount } = render(<DefinitionList items={erasedItems(lines)} />);
  const details = screen.queryAllByRole('definition');
  const read = screen
    .queryAllByRole('term')
    .map(
      (term, index) =>
        [within(term).getByRole('button').textContent, details[index]?.textContent ?? ''] as const,
    );
  unmount();
  return read;
}

describe('erasedItems', () => {
  it('[DSN-27] gives no fact without a line of the sheets or of the articles', () => {
    expect(facts([])).toStrictEqual([]);
    expect(facts([messages(4)])).toStrictEqual([]);
  });

  it('[DSN-27] [DSN-28] gives the sheets erased whole, then those kept, each number with its sentence', () => {
    expect(facts([sheets(3, 0)])).toStrictEqual([
      ['Alert sheet', '3 sheets erased whole, with their entries in the alert history.'],
    ]);
    expect(facts([sheets(0, 1)])).toStrictEqual([
      ['Alert sheet', '1 sheet kept for another event, without the parts about what is erased.'],
    ]);
    expect(facts([sheets(1, 2)])).toStrictEqual([
      [
        'Alert sheet',
        '1 sheet erased whole, with its entry in the alert history. 2 sheets kept for another event, without the parts about what is erased.',
      ],
    ]);
  });

  it('[DSN-27] [DSN-28] gives the articles erased, then those kept for another event', () => {
    expect(facts([articles(1, 0)])).toStrictEqual([['Article', '1 article erased.']]);
    expect(facts([articles(0, 2)])).toStrictEqual([
      ['Article', '2 articles kept for another event.'],
    ]);
    expect(facts([articles(1200, 1)])).toStrictEqual([
      ['Article', '1,200 articles erased. 1 article kept for another event.'],
    ]);
  });

  it('[DSN-27] gives no fact for a line whose numbers are both zero', () => {
    expect(facts([sheets(0, 0), articles(0, 0)])).toStrictEqual([]);
  });

  it('[CL-DSN-23] gives the sheets then the articles, whatever the order of the lines, and passes axe', async () => {
    const lines = [articles(4, 1), messages(3), sheets(2, 1)];

    expect(facts(lines).map(([term]) => term)).toStrictEqual(['Alert sheet', 'Article']);
    const { container } = render(<DefinitionList items={erasedItems(lines)} />);
    const { violations } = await axe.run(container, WCAG_22_AA);
    expect(violations).toStrictEqual([]);
  });
});

describe('sentMessageCount', () => {
  it('[DSN-28] [CL-DSN-19] gives the number of messages already sent, zero without their line', () => {
    expect(sentMessageCount([sheets(1, 0), messages(7), articles(1, 0)])).toBe(7);
    expect(sentMessageCount([sheets(1, 0), articles(1, 0)])).toBe(0);
    expect(sentMessageCount([])).toBe(0);
  });
});
