import { render, screen } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { forgetSave, rememberSave } from './saved-result';
import { SavedSummary } from './saved-summary';

import type { SavedSummaryProps } from './saved-summary';
import type { ReactElement } from 'react';

const REQUEST_ID = 14;
const FIRST_IMPORT = 41;
const SECOND_IMPORT = 42;
const NOT_KEPT =
  'The app keeps no copy of the correction message: paste the result and check it again to get it.';
const NOT_RECORDED = 'Not recorded: sensitive data';
const COPY = { name: 'Copy the correction message' };

/** The summary of the import `importId`, with one refusal that remains. */
function summaryOf(importId: number, requestId = REQUEST_ID): ReactElement {
  const summary: SavedSummaryProps['summary'] = {
    importId,
    sequenceNumber: 1,
    player: { id: 'player-1', displayName: 'Marlon Quist', path: '/players/player-1' },
    tally: {
      added: 5,
      addedWithWarning: 0,
      duplicatesNotAdded: 0,
      sourcesAttached: 0,
      ignored: 0,
      refused: 1,
      deletedByReplacement: 0,
    },
    types: [],
    supplement: null,
    remainingRefusals: [
      { position: 3, eventTypeAsRead: null, dateAsRead: null, reason: 'public_date_missing' },
    ],
    statistics: { kind: 'finished', seasonsTotal: 14 },
    isRecalculating: false,
    day: '2026-11-18',
  };
  return (
    <SavedSummary
      requestId={requestId}
      summary={summary}
      timeZone="Europe/Paris"
      acceptAction={vi.fn<SavedSummaryProps['acceptAction']>()}
    />
  );
}

/** What the copy button of the summary puts on the clipboard. */
async function copied(): Promise<string> {
  const user = userEvent.setup();
  await user.click(screen.getByRole('button', COPY));
  return navigator.clipboard.readText();
}

/** The count of the events not recorded, as the tally shows it. */
const notRecorded = (): string | null | undefined =>
  screen.getByText(NOT_RECORDED).nextElementSibling?.textContent;

/** Whether the summary shows each value of a save, and says that the message is no longer held. */
const shown = () => ({
  message: screen.queryByRole('button', COPY) !== null,
  count: screen.queryByText(NOT_RECORDED) !== null,
  notKept: screen.queryByText(NOT_KEPT) !== null,
});
const NEITHER = { message: false, count: false, notKept: true };

describe('the summary with what the tab remembers', () => {
  beforeEach(() => {
    forgetSave();
  });

  it('[CL-IMP-04] [IMP-37] [IMP-35] gives the correction message and the count not recorded of the save just made', async () => {
    rememberSave(REQUEST_ID, { correctionText: 'Correct event 3.', notRecordedCount: 2 });
    render(summaryOf(FIRST_IMPORT));

    expect(notRecorded()).toBe('2');
    expect(await copied()).toBe('Correct event 3.');
    expect(screen.queryByText(NOT_KEPT)).not.toBeInTheDocument();
  });

  it('[CL-IMP-04] [IMP-37] gives neither to a summary that is merely opened', () => {
    render(summaryOf(FIRST_IMPORT));

    expect(shown()).toStrictEqual(NEITHER);
  });

  it('[CL-IMP-04] [IMP-37] gives neither to another import of the request, opened after the summary of the save', () => {
    rememberSave(REQUEST_ID, { correctionText: 'Correct event 3.', notRecordedCount: 2 });
    const { rerender } = render(summaryOf(SECOND_IMPORT));

    rerender(summaryOf(FIRST_IMPORT));

    expect(shown()).toStrictEqual(NEITHER);
  });

  it('[CL-IMP-04] [IMP-37] gives neither to the summary of another request', () => {
    rememberSave(REQUEST_ID, { correctionText: 'Correct event 3.', notRecordedCount: 2 });
    render(summaryOf(FIRST_IMPORT, REQUEST_ID + 1));

    expect(shown()).toStrictEqual(NEITHER);
  });

  it('[CL-IMP-04] [IMP-37] keeps the values of a summary rendered again while a second save is under way, and gives the new ones to the second summary', async () => {
    rememberSave(REQUEST_ID, { correctionText: 'Correct event 3.', notRecordedCount: 2 });
    const { rerender } = render(summaryOf(FIRST_IMPORT));

    rememberSave(REQUEST_ID, { correctionText: 'Correct event 8.', notRecordedCount: 4 });
    rerender(summaryOf(FIRST_IMPORT));

    expect(notRecorded()).toBe('2');
    expect(await copied()).toBe('Correct event 3.');

    rerender(summaryOf(SECOND_IMPORT));

    expect(notRecorded()).toBe('4');
    expect(await copied()).toBe('Correct event 8.');
  });
});
