import { act, render, screen, waitFor, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import axe from 'axe-core';
import { describe, expect, it, vi } from 'vitest';

import { toEpochMs } from '@/lib/time';
import { Form } from '@/lib/ui';

import { PreviewSave } from './preview-save';

import type { PreviewSaveProps } from './preview-save';
import type { UserEvent } from '@testing-library/user-event';
import type { ReactNode } from 'react';

type ShownPreview = NonNullable<PreviewSaveProps['preview']>;
type Confirmations = ShownPreview['confirmations'];

// The WCAG 2.2 A and AA rules, as the end-to-end watch runs them (CL-IHM-08).
const WCAG_22_AA = { runOnly: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'] };
const NAMES = { partialImport: 'box-a', canceledRequest: 'box-b', attachment: 'box-c' };
const OFFLINE = 'Unavailable offline: connect to the internet to do this.';
const REFUSED_WHOLE =
  'The whole result is refused, so nothing can be saved: do what its error message says first.';
const AWAITING_TYPES = '2 events await their type: choose each first.';
const AWAITING_ANSWERS = '3 events await your answer on a possible duplicate: give each first.';
const UNCONFIRMED = 'Check each box above to confirm, then save.';
const PARTIAL =
  '2 refused events will be missing from the backtest until they are corrected and imported again';
const CANCELED =
  'This request was canceled on Tuesday 17 November 2026, 19:30 New York time: import anyway?';
const ATTACH = 'Attach this result to request BT-2026-014';
const NOT_NAMED = 'This result does not clearly name this request and its player.';
const FORMER = 'This result carries the identifier of a player whose data were deleted.';
const ADDS = 'This save adds 5 events.';
const WITHDRAWALS =
  '2 of the events to record match an event you withdrew. Recording them takes those withdrawals back.';
const ALL_BOXES: Confirmations = ['canceled_request', 'partial_import', 'attachment'];
const TALLY: ShownPreview['tally'] = {
  added: 5,
  addedWithWarning: 0,
  flagged: 0,
  duplicates: 0,
  sourcesAttached: 0,
  ignored: 0,
  refused: 0,
  awaitingSplitChoice: 0,
  notRecorded: 0,
  awaitingAnswers: 0,
};
const REPLACEMENT = {
  mode: 'replacement',
  confirmations: ['replacement'],
  replacement: { deletedCount: 7, correctedCount: 3 },
} as const;

type Changes = Partial<Omit<ShownPreview, 'tally'>> &
  Readonly<{ tally?: Partial<ShownPreview['tally']> }>;

/** A first import of five events that asks nothing, with `changes`. */
function previewWith({ tally, ...changes }: Changes = {}): ShownPreview {
  return {
    request: {
      id: 14,
      reference: 'BT-2026-014',
      status: 'to_do',
      player: { id: 'a0d3c1de-0000-4000-8000-000000000001', displayName: 'Marlon Quist' },
    },
    mode: 'first_import',
    confirmations: [],
    cancellation: null,
    attachment: null,
    replacement: null,
    recovery: undefined,
    ...changes,
    tally: { ...TALLY, ...tally },
  };
}

/** What a recovered cut says, with this number of events recovered. */
function recoveryOf(recoveredEventCount: number): NonNullable<ShownPreview['recovery']> {
  return {
    truncationRecovered: true,
    recoveredEventCount,
    retainedCoverageEmpty: false,
    eventsListComplete: false,
    lostLists: [],
  };
}

/** What a preview asks when each of the three boxes is needed. */
const THREE_BOXES: Changes = {
  tally: { refused: 2 },
  confirmations: ALL_BOXES,
  cancellation: {
    at: toEpochMs(Date.UTC(2026, 10, 18, 0, 30)),
    reasonCode: null,
    reasonText: null,
  },
  attachment: { otherRequests: [], isFormerIdentifier: false },
};

/** The save of `preview` in the form of the preview, and the entries of each submission. */
function shown(preview: ShownPreview | null, otherRequests: ReactNode = null) {
  const sent: (readonly (readonly [string, FormDataEntryValue])[])[] = [];
  const { container } = render(
    <Form
      action={(formData) => {
        sent.push([...formData]);
      }}
      errorSummaryTitle="The import was not saved"
    >
      <PreviewSave
        preview={preview}
        names={NAMES}
        timeZone="America/New_York"
        otherRequests={otherRequests}
      />
    </Form>,
  );
  return { container, sent, user: userEvent.setup() };
}

const button = (name: string): HTMLElement => screen.getByRole('button', { name });
const box = (name: string): HTMLElement => screen.getByRole('checkbox', { name });

/** The save, under its label, with this one reason written under it. */
const heldBack = (name: string, description: string): HTMLElement =>
  screen.getByRole('button', { name, description });

/** Opens the dialog of the save, and gives it. */
async function openDialog(user: UserEvent, label = 'Save'): Promise<HTMLElement> {
  await user.click(button(label));
  return screen.findByRole('alertdialog');
}

async function expectDialogClosed(): Promise<void> {
  await waitFor(() => {
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
  });
}

/** The device losing or finding its connection, as the browser says it. */
function connection(isOnline: boolean): void {
  vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(isOnline);
  act(() => {
    globalThis.dispatchEvent(new Event(isOnline ? 'online' : 'offline'));
  });
}

/** Expects no violation of the WCAG 2.2 AA rules in `element`. */
async function expectAccessible(element: Element): Promise<void> {
  const { violations } = await axe.run(element, WCAG_22_AA);
  expect(violations).toStrictEqual([]);
}

describe('the reason that holds the save back', () => {
  it('[IHM-29] saves at once a preview that asks nothing', async () => {
    const { container, sent, user } = shown(previewWith());

    expect(screen.queryByRole('checkbox')).not.toBeInTheDocument();
    await expectAccessible(container);
    await user.click(button('Save'));

    expect(sent).toStrictEqual([[]]);
  });

  it('[IHM-29] saves a result that adds nothing, which records its coverage', async () => {
    const { sent, user } = shown(previewWith({ tally: { added: 0 } }));

    await user.click(button('Save'));

    expect(sent).toHaveLength(1);
  });

  it('[IHM-29] [IMP-09] keeps the save of a result refused whole unavailable, in a form or not', async () => {
    const { container, sent, user } = shown(null);

    expect(heldBack('Save', REFUSED_WHOLE)).toBeDisabled();
    expect(screen.queryByRole('checkbox')).not.toBeInTheDocument();
    await user.click(button('Save'));

    expect(sent).toStrictEqual([]);
    await expectAccessible(container);
  });

  it('[IMP-09] shows the same reason outside a form', () => {
    render(<PreviewSave preview={null} names={NAMES} timeZone="UTC" otherRequests={null} />);

    expect(heldBack('Save', REFUSED_WHOLE)).toBeDisabled();
  });

  it('[IHM-58] writes the offline reason before the refusal of the whole result', () => {
    shown(null);

    connection(false);

    expect(heldBack('Save', OFFLINE)).toBeDisabled();
  });

  it.each<readonly [string, Changes, string]>([
    ['the types awaited', { tally: { awaitingSplitChoice: 2 } }, AWAITING_TYPES],
    [
      'the one type awaited',
      { tally: { awaitingSplitChoice: 1 } },
      '1 event awaits its type: choose it first.',
    ],
    ['the answers awaited', { tally: { awaitingAnswers: 3 } }, AWAITING_ANSWERS],
    [
      'the one answer awaited',
      { tally: { awaitingAnswers: 1 } },
      '1 event awaits your answer on a possible duplicate: give it first.',
    ],
    [
      'the types before the answers',
      { tally: { awaitingSplitChoice: 2, awaitingAnswers: 3 } },
      AWAITING_TYPES,
    ],
    [
      'the answers before a missing confirmation',
      { ...THREE_BOXES, tally: { awaitingAnswers: 3 } },
      AWAITING_ANSWERS,
    ],
  ])('[IHM-29] says %s', async (_, changes, reason) => {
    const { container, sent, user } = shown(previewWith(changes));

    expect(heldBack('Save', reason)).toBeDisabled();
    await user.click(button('Save'));

    expect(sent).toStrictEqual([]);
    await expectAccessible(container);
  });

  it('[IHM-58] offline, says so before any other reason, and saves again once online', async () => {
    const { sent, user } = shown(previewWith({ tally: { awaitingSplitChoice: 2 } }));

    connection(false);
    expect(heldBack('Save', OFFLINE)).toBeDisabled();
    connection(true);

    expect(heldBack('Save', AWAITING_TYPES)).toBeDisabled();
    await user.click(button('Save'));
    expect(sent).toStrictEqual([]);
  });

  it.each<readonly [string, Changes, string]>([
    ['a choice awaited', { tally: { flagged: 2, awaitingAnswers: 3 } }, AWAITING_ANSWERS],
    [
      'a box unchecked',
      { ...REPLACEMENT, ...THREE_BOXES, confirmations: ['replacement', 'attachment'], tally: {} },
      UNCONFIRMED,
    ],
  ])('[IHM-29] keeps the dialog closed for %s', async (_, changes, reason) => {
    const { user } = shown(previewWith(changes));

    expect(heldBack('Save', reason)).toBeDisabled();
    await user.click(button('Save'));

    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
  });
});

describe('the label of the save', () => {
  it.each<readonly [string, string, Changes]>([
    ['[IMP-24]', 'Save accepted events', { tally: { refused: 2 } }],
    [
      '[IMP-05] [CL-IMP-18]',
      'Save 37 recovered events',
      { tally: { refused: 2 }, recovery: recoveryOf(37) },
    ],
    ['[IMP-05] [CL-IMP-18]', 'Save 1 recovered event', { recovery: recoveryOf(1) }],
    [
      '[IMP-05] [CL-IMP-18]',
      'Save the recovered result',
      { tally: { refused: 2 }, recovery: recoveryOf(0) },
    ],
  ])('%s reads "%s"', (_, label, changes) => {
    shown(previewWith(changes));

    expect(screen.getAllByRole('button').map(({ textContent }) => textContent)).toStrictEqual([
      label,
    ]);
  });
});

describe('the boxes of the save', () => {
  it.each<Readonly<{ title: string; changes: Changes; label: string; name: string; save: string }>>(
    [
      {
        title: '[IMP-24] the partial import',
        changes: { tally: { refused: 2 }, confirmations: ['partial_import'] },
        label: PARTIAL,
        name: 'box-a',
        save: 'Save accepted events',
      },
      {
        title: '[IMP-24] the partial import of one refused event',
        changes: { tally: { refused: 1 }, confirmations: ['partial_import'] },
        label:
          '1 refused event will be missing from the backtest until it is corrected and imported again',
        name: 'box-a',
        save: 'Save accepted events',
      },
      {
        title: '[IMP-08] the canceled request, dated in the zone given,',
        changes: { ...THREE_BOXES, tally: {}, confirmations: ['canceled_request'] },
        label: CANCELED,
        name: 'box-b',
        save: 'Save',
      },
      {
        title: '[IMP-07] [CL-IMP-32] the attachment',
        changes: { ...THREE_BOXES, tally: {}, confirmations: ['attachment'] },
        label: ATTACH,
        name: 'box-c',
        save: 'Save',
      },
    ],
  )('$title is confirmed by one box, sent under its name', async ({ changes, ...expected }) => {
    const { label, name, save } = expected;
    const { container, sent, user } = shown(previewWith(changes));

    expect(screen.getAllByRole('checkbox')).toStrictEqual([box(label)]);
    expect(box(label)).not.toBeChecked();
    expect(heldBack(save, UNCONFIRMED)).toBeDisabled();
    await expectAccessible(container);

    await user.click(box(label));
    await expectAccessible(container);
    await user.click(button(save));

    expect(sent).toStrictEqual([[[name, 'on']]]);
  });

  it('[IMP-24] [IMP-08] [IMP-07] waits for the last of three boxes, and again once one is unchecked', async () => {
    const { container, sent, user } = shown(previewWith(THREE_BOXES));
    const save = 'Save accepted events';

    await user.click(box(PARTIAL));
    await user.click(box(ATTACH));
    expect(heldBack(save, UNCONFIRMED)).toBeDisabled();
    await user.click(box(CANCELED));
    expect(button(save)).toBeEnabled();
    await expectAccessible(container);
    await user.click(box(PARTIAL));
    expect(heldBack(save, UNCONFIRMED)).toBeDisabled();
    await user.click(box(PARTIAL));
    await user.click(button(save));

    expect(sent).toHaveLength(1);
    expect(new Map(sent[0])).toStrictEqual(
      new Map([
        ['box-a', 'on'],
        ['box-b', 'on'],
        ['box-c', 'on'],
      ]),
    );
  });

  it('[IMP-08] asks nothing for a request canceled once and imported since', () => {
    shown(previewWith({ ...THREE_BOXES, tally: {}, confirmations: [] }));

    expect(screen.queryByRole('checkbox')).not.toBeInTheDocument();
    expect(button('Save')).toBeEnabled();
  });

  it('[IMP-07] [CL-IMP-32] shows the links to the other requests beside the attachment', async () => {
    const { container } = shown(
      previewWith({ ...THREE_BOXES, tally: {}, confirmations: ['attachment'] }),
      <a href="/backtests/9/import">BT-2026-009</a>,
    );
    const group = screen.getByRole('group', { name: NOT_NAMED });

    expect(within(group).getByRole('checkbox', { name: ATTACH })).toBeVisible();
    expect(within(group).getByRole('link', { name: 'BT-2026-009' })).toHaveAttribute(
      'href',
      '/backtests/9/import',
    );
    await expectAccessible(container);
  });

  it('[IMP-07] [CL-IMP-32] says that the identifier is of a player whose data were deleted', () => {
    const attachment = { otherRequests: [], isFormerIdentifier: true };
    shown(previewWith({ confirmations: ['attachment'], attachment }));
    const group = screen.getByRole('group', { name: FORMER });

    expect(within(group).getByRole('checkbox', { name: ATTACH })).toBeVisible();
    expect(screen.queryByText(NOT_NAMED)).not.toBeInTheDocument();
    expect(screen.queryByRole('link')).not.toBeInTheDocument();
  });

  it('[IHM-29] the keyboard reaches the boxes, then the save, and Enter in a box sends nothing before', async () => {
    const { sent, user } = shown(previewWith(THREE_BOXES));

    for (const label of [PARTIAL, CANCELED, ATTACH]) {
      await user.tab();
      expect(box(label)).toHaveFocus();
      await user.keyboard('{Enter}');
      expect(sent).toStrictEqual([]);
      await user.keyboard(' ');
      expect(box(label)).toBeChecked();
    }
    await user.tab();
    expect(button('Save accepted events')).toHaveFocus();
    await user.keyboard('{Enter}');

    expect(sent).toHaveLength(1);
  });
});

describe('the dialog of the save', () => {
  it('[CL-IMP-28] [IMP-37] says how many events match a withdrawal, then saves', async () => {
    const { sent, user } = shown(previewWith({ tally: { flagged: 2 } }));

    const dialog = await openDialog(user);
    expect(dialog).toHaveAccessibleName('Save this import?');
    expect(dialog).toHaveAccessibleDescription(ADDS);
    expect(within(dialog).getByText(WITHDRAWALS)).toBeVisible();
    await expectAccessible(dialog);
    expect(sent).toStrictEqual([]);
    await user.click(within(dialog).getByRole('button', { name: 'Save' }));

    await expectDialogClosed();
    expect(sent).toStrictEqual([[]]);
  });

  it('[CL-IMP-28] writes one event and one withdrawal in the singular', async () => {
    const { user } = shown(previewWith({ tally: { added: 1, flagged: 1 } }));

    const dialog = await openDialog(user);

    expect(dialog).toHaveAccessibleDescription('This save adds 1 event.');
    expect(
      within(dialog).getByText(
        '1 of the events to record matches an event you withdrew. Recording it takes that withdrawal back.',
      ),
    ).toBeVisible();
  });

  it('[IMP-29] asks twice for a replacement, the second time with what it deletes', async () => {
    const { sent, user } = shown(previewWith(REPLACEMENT));

    const dialog = await openDialog(user);
    expect(dialog).toHaveAccessibleDescription(ADDS);
    await user.click(within(dialog).getByRole('button', { name: 'Continue to the replacement' }));
    expect(dialog).toHaveAccessibleName('Replace the recorded events?');
    expect(dialog).toHaveAccessibleDescription(
      'This replacement deletes 7 historical events. 3 were corrected by hand: their corrections are lost. This cannot be undone.',
    );
    await expectAccessible(dialog);
    await user.click(within(dialog).getByRole('button', { name: 'Replace and save' }));

    await expectDialogClosed();
    expect(sent).toStrictEqual([[]]);
  });

  it.each([
    [
      { deletedCount: 1, correctedCount: 1 },
      'This replacement deletes 1 historical event. 1 was corrected by hand: its corrections are lost. This cannot be undone.',
    ],
    [
      { deletedCount: 7, correctedCount: 0 },
      'This replacement deletes 7 historical events. None was corrected by hand. This cannot be undone.',
    ],
  ])('[IMP-29] writes the replacement %o', async (replacement, description) => {
    const { user } = shown(previewWith({ ...REPLACEMENT, replacement }));

    const dialog = await openDialog(user);
    expect(within(dialog).queryByText(/withdrew/u)).not.toBeInTheDocument();
    await user.click(within(dialog).getByRole('button', { name: 'Continue to the replacement' }));

    expect(dialog).toHaveAccessibleDescription(description);
  });

  it('[IMP-29] [CL-IMP-28] gives both counts, and sends nothing when either step is canceled', async () => {
    const { sent, user } = shown(previewWith({ ...REPLACEMENT, tally: { flagged: 2 } }));

    const first = await openDialog(user);
    expect(within(first).getByText(WITHDRAWALS)).toBeVisible();
    await user.click(within(first).getByRole('button', { name: 'Back to the preview' }));
    await expectDialogClosed();
    const second = await openDialog(user);
    await user.click(within(second).getByRole('button', { name: 'Continue to the replacement' }));
    expect(second).toHaveAccessibleDescription(/^This replacement deletes 7 historical events\./u);
    await user.click(within(second).getByRole('button', { name: 'Back to the preview' }));
    await expectDialogClosed();

    expect(sent).toStrictEqual([]);
  });

  it('[IMP-24] [CL-IMP-28] sends the boxes with a save confirmed by the dialog, and Enter in one does not', async () => {
    const { sent, user } = shown(
      previewWith({ tally: { refused: 2, flagged: 2 }, confirmations: ['partial_import'] }),
    );

    await user.click(box(PARTIAL));
    await user.keyboard('{Enter}');
    expect(sent).toStrictEqual([]);
    const dialog = await openDialog(user, 'Save accepted events');
    await user.click(within(dialog).getByRole('button', { name: 'Save accepted events' }));

    await expectDialogClosed();
    expect(sent).toStrictEqual([[['box-a', 'on']]]);
  });

  it('[IHM-58] closes when the connection is lost, with nothing sent', async () => {
    const { sent, user } = shown(previewWith(REPLACEMENT));
    await openDialog(user);

    connection(false);

    await expectDialogClosed();
    expect(heldBack('Save', OFFLINE)).toBeDisabled();
    expect(sent).toStrictEqual([]);
  });
});
