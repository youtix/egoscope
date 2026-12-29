import { render, screen, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';

import { PreviewSummary } from './preview-summary';

import type { PreviewSummaryProps } from './preview-summary';

type SummaryPreview = PreviewSummaryProps['preview'];

// CA-IMP-11: 16 events, of which 10 valid, 2 valid with a warning, 3 duplicates and 1 refused.
const TALLY: SummaryPreview['tally'] = {
  added: 12,
  addedWithWarning: 2,
  flagged: 0,
  duplicates: 3,
  sourcesAttached: 4,
  ignored: 0,
  refused: 1,
  awaitingSplitChoice: 0,
  notRecorded: 0,
  awaitingAnswers: 0,
};
const PREVIEW: SummaryPreview = {
  request: {
    id: 7,
    reference: 'REQ-2026-0007',
    status: 'to_do',
    player: { id: '8b2e4f6a-1c3d-4a5b-9e7f-0a1b2c3d4e5f', displayName: 'Ansel Varga' },
  },
  mode: 'first_import',
  formatVersion: '1.0',
  events: [{ position: 1, outcome: 'ignored', reason: 'type_not_requested' }],
  tally: TALLY,
  noNewEvent: false,
  replacement: null,
};
const RESULT_NAME = 'A. Varga';
const NO_NEW_EVENT = 'no new event';
const EMPTY_RESULT =
  'This result holds no event. An empty history over several seasons is unusual for a much-covered player: check that the research covered the whole period.';
// The facts and the tally that every summary shows, as they read on the screen.
const FACTS = [
  ['Player', 'Ansel Varga'],
  ['Player named in the result', RESULT_NAME],
  ['Reference', 'REQ-2026-0007'],
  ['Mode', 'First import'],
  ['Format version', '1.0'],
];
const COUNTS = [
  ['To add', '12, of which 2 with a warning'],
  ['Duplicate, not added', '3'],
  ['Sources added to existing events', '4'],
  ['Ignored', '0'],
  ['Refused', '1'],
];

/** Renders the summary of a preview that differs from `PREVIEW` by `changes`. */
function renderSummary(
  changes: Partial<SummaryPreview> = {},
  resultPlayerName: string | undefined = RESULT_NAME,
): void {
  render(
    <PreviewSummary preview={{ ...PREVIEW, ...changes }} resultPlayerName={resultPlayerName} />,
  );
}

/** Each term of the summary with its value, in the order of the page. */
function shownFacts(): readonly (readonly string[])[] {
  const values = screen.getAllByRole('definition').map((value) => value.textContent);
  // The label alone of a term that opens its definition, whose text follows it in the page.
  const terms = screen
    .getAllByRole('term')
    .map((term) => within(term).queryByRole('button')?.textContent ?? term.textContent);
  return terms.map((term, index) => [term, values[index] ?? '']);
}

describe('the summary of an import preview', () => {
  it('[IMP-22] [IHM-29] shows both players, the reference, the mode and the format version, then the tally', () => {
    renderSummary();

    expect(screen.getByRole('heading', { name: 'Preview' })).toBeVisible();
    expect(shownFacts()).toStrictEqual([...FACTS, ...COUNTS]);
  });

  it('[IMP-22] counts the events that await a choice of type and those declined as sensitive data, once there are some', () => {
    renderSummary({ tally: { ...TALLY, awaitingSplitChoice: 2, notRecorded: 1 } });

    expect(shownFacts().slice(FACTS.length)).toStrictEqual([
      ...COUNTS,
      ['Awaiting a choice of type', '2'],
      ['Not recorded: sensitive data', '1'],
    ]);
  });

  it('[IMP-22] [IMP-29] counts what a replacement deletes, the events corrected by hand among them', () => {
    renderSummary({
      mode: 'replacement',
      replacement: { deletedCount: 1204, correctedCount: 3 },
    });

    expect(shownFacts()).toContainEqual(['Mode', 'Replace existing']);
    expect(shownFacts().at(-1)).toStrictEqual([
      'Existing events deleted',
      '1,204, of which 3 corrected by hand',
    ]);
  });

  it('[IMP-22] [IMP-28] says "no new event" for an addition that adds none', () => {
    renderSummary({ mode: 'addition', noNewEvent: true });

    expect(shownFacts()).toContainEqual(['Mode', 'Add to existing']);
    expect(screen.getByText(NO_NEW_EVENT)).toBeVisible();
    expect(screen.queryByText(EMPTY_RESULT)).not.toBeInTheDocument();
  });

  it('[IMP-22] says that an empty history over several seasons is unusual, for a result without any event alone', () => {
    renderSummary({ events: [] });

    expect(screen.getByRole('status')).toHaveTextContent(EMPTY_RESULT);
    expect(screen.queryByText(NO_NEW_EVENT)).not.toBeInTheDocument();
  });

  it('[IHM-29] says that the result names no player, rather than leave the comparison out', () => {
    render(<PreviewSummary preview={PREVIEW} resultPlayerName={undefined} />);

    expect(shownFacts()).toContainEqual(['Player named in the result', 'not provided']);
  });

  it('[IMP-16] writes the name that the result gives as plain text, markup and address included', () => {
    const written = '<a href="https://www.media-national.example/a">Ansel Varga</a>';
    renderSummary({}, written);

    expect(shownFacts()).toContainEqual(['Player named in the result', written]);
    expect(screen.queryByRole('link')).not.toBeInTheDocument();
  });

  it('[IHM-15] opens the definition of a player from the first label of the term', () => {
    renderSummary();

    expect(screen.getByRole('button', { name: 'Player' })).toHaveAttribute(
      'popovertarget',
      screen.getByText('An NBA player you put on the follow list.').id,
    );
  });
});
