import { act, render, screen, waitFor, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import axe from 'axe-core';
import { describe, expect, it, onTestFinished, vi } from 'vitest';

import { definition } from '@/lib/wording';

import { HistoricalEditBlock } from './historical-edit-block';

import type { EditState, EventEdit } from './historical-edit-fields';

type Action = (previous: EditState, formData: FormData) => Promise<EditState>;

// The WCAG 2.2 A and AA rules, as the end-to-end watch runs them (CL-IHM-08).
const WCAG_22_AA = { runOnly: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'] };
const OFFLINE_REASON = 'Unavailable offline: connect to the internet to do this.';
const STORED_LINK = 'https://news.example.com/2024/11/20/storm';
const ADDED_LINK = 'https://daily.example.org/storm';
const THIRD_LINK = 'https://weekly.example.net/storm';
const DESCRIPTION = 'A media storm after a heated post-game interview.';
const TOO_MANY_SOURCES =
  'This change is refused: an event keeps at most 5 sources. Remove one, then save again.';
const NO_DESCRIPTION =
  'This change is refused: the description is missing. Correct the description, then save again.';
const CHANGED_ELSEWHERE =
  'This changed on another device or in a scheduled task. Your input is kept below: compare it with the current version, then save again.';

const HISTORICAL: EventEdit = {
  origin: 'historical',
  version: 3,
  types: [
    { value: 'media-storm', label: 'Media storm' },
    { value: 'trade-rumor', label: 'Trade rumor' },
  ],
  typeId: 'media-storm',
  publicDate: { on: '2024-11-20', time: '', zone: '' },
  description: DESCRIPTION,
  sources: [
    {
      url: STORED_LINK,
      outlet: 'News',
      title: 'Storm',
      published: { on: '2024-11-20', time: '', zone: '' },
    },
  ],
  context: { injuryReturn: 'unknown', gameStakes: 'unknown' },
  researchConfidence: 'high',
  unverifiedNote: '',
  zoneName: 'Paris time',
};
const CALENDAR: EventEdit = {
  origin: 'calendar',
  version: 2,
  context: { injuryReturn: 'no', gameStakes: 'high' },
};

/** The device losing its connection, as the browser says it. */
function goOffline(): void {
  vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
  act(() => {
    globalThis.dispatchEvent(new Event('offline'));
  });
}

/**
 * Shows every definition, closed or not: jsdom has no popover API and hides each
 * behind its agent stylesheet's `[popover]:not(:popover-open):not(dialog[open]) {
 * display: none }`, and this rule shows it, to see what names a field while it shows.
 */
function showDefinitions(): void {
  const rule = document.createElement('style');
  rule.textContent = '[popover] { display: block !important; }';
  document.head.append(rule);
  onTestFinished(() => {
    rule.remove();
  });
}

/** The group of fields named `name`: the public date, a source, its publication date. */
function group(name: string, scope: HTMLElement = document.body): HTMLElement {
  return within(scope).getByRole('group', { name });
}

/** The posted values of the first save. */
function posted(action: ReturnType<typeof vi.fn<Action>>): Record<string, unknown> {
  const [, formData] = action.mock.calls[0] ?? [];
  return Object.fromEntries(formData?.entries() ?? []);
}

/** An action that refuses the save, with messages in the summary and beside two fields. */
function refusingAction() {
  return vi.fn<Action>().mockResolvedValue({
    status: 'failed',
    message: TOO_MANY_SOURCES,
    fieldErrors: { description: [NO_DESCRIPTION], 'sources.0.url': ['First.', 'Second.'] },
    version: 3,
  });
}

/** An action that answers first that the event changed elsewhere, at version 4, then saves. */
function changedElsewhereAction() {
  return vi
    .fn<Action>()
    .mockResolvedValueOnce({
      status: 'changed_elsewhere',
      message: CHANGED_ELSEWHERE,
      current: [
        ['Type', 'Trade rumor'],
        ['Description', 'Another description.'],
      ],
      version: 4,
    })
    .mockResolvedValueOnce({ status: 'idle', version: 4 });
}

describe('HistoricalEditBlock', () => {
  it('[IMP-32] [CL-IMP-31] posts every corrected field of a historical event, a time of 00:00 in a named zone, and the version it showed', async () => {
    const user = userEvent.setup();
    const action = vi.fn<Action>().mockResolvedValue({ status: 'idle', version: 3 });
    render(<HistoricalEditBlock edit={HISTORICAL} action={action} />);

    await user.selectOptions(screen.getByLabelText('Type'), 'Trade rumor');
    await user.type(within(group('Public date')).getByLabelText('Time'), '00:00');
    await user.type(within(group('Public date')).getByLabelText('Time zone'), 'America/New_York');
    await user.selectOptions(screen.getByLabelText('Return from injury'), 'Yes');
    await user.selectOptions(screen.getByLabelText('Research confidence'), 'Medium');
    await user.type(screen.getByLabelText('Unverified note'), 'The hour is not confirmed.');
    await user.click(screen.getByRole('button', { name: 'Save the correction' }));

    expect(action).toHaveBeenCalledOnce();
    expect(action.mock.calls[0]?.[0]).toStrictEqual({ status: 'idle', version: 3 });
    expect(posted(action)).toStrictEqual({
      eventType: 'trade-rumor',
      publicDate: '2024-11-20',
      publicTime: '00:00',
      publicZone: 'America/New_York',
      description: DESCRIPTION,
      'sources.0.url': STORED_LINK,
      'sources.0.outlet': 'News',
      'sources.0.title': 'Storm',
      'sources.0.date': '2024-11-20',
      'sources.0.time': '',
      'sources.0.zone': '',
      injuryReturn: 'yes',
      gameStakes: 'unknown',
      researchConfidence: 'medium',
      unverifiedNote: 'The hour is not confirmed.',
    });
  });

  it('[CL-IMP-31] says that a time is read in the owner’s zone unless another is named', () => {
    render(<HistoricalEditBlock edit={HISTORICAL} action={vi.fn<Action>()} />);

    expect(within(group('Public date')).getByLabelText('Time zone')).toHaveAccessibleDescription(
      'For a time, a zone such as America/New_York. Leave empty for Paris time.',
    );
    expect(within(group('Public date')).getByLabelText('Time')).toHaveAccessibleDescription(
      'Optional, written HH:MM. 00:00 is a time like any other.',
    );
  });

  it('[CL-IMP-31] opens on a phone a keyboard that has the colon of a time, not a digits-only pad', () => {
    render(<HistoricalEditBlock edit={HISTORICAL} action={vi.fn<Action>()} />);

    for (const scope of [group('Public date'), group('Published', group('Source 1'))]) {
      expect(within(scope).getByLabelText('Time')).not.toHaveAttribute('inputmode');
    }
  });

  it('[IMP-32] keeps one source at least, and says so', async () => {
    render(<HistoricalEditBlock edit={HISTORICAL} action={vi.fn<Action>()} />);

    expect(screen.getByRole('button', { name: 'Remove source 1' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Remove source 1' })).toHaveAccessibleDescription(
      'An event keeps at least one source.',
    );
    await expect(axe.run(document.body, WCAG_22_AA)).resolves.toHaveProperty('violations', []);
  });

  it('[IMP-32] adds a source and removes another, each under fields of its own', async () => {
    const user = userEvent.setup();
    const action = vi.fn<Action>().mockResolvedValue({ status: 'idle', version: 3 });
    render(<HistoricalEditBlock edit={HISTORICAL} action={action} />);

    await user.click(screen.getByRole('button', { name: 'Add a source' }));
    const added = group('Source 2');
    await user.type(within(added).getByLabelText('Link'), ADDED_LINK);
    await user.type(within(group('Published', added)).getByLabelText('Date'), '2024-11-21');
    await user.click(screen.getByRole('button', { name: 'Remove source 1' }));

    expect(screen.queryByRole('group', { name: 'Source 2' })).not.toBeInTheDocument();
    expect(within(group('Source 1')).getByLabelText('Link')).toHaveValue(ADDED_LINK);

    await user.click(screen.getByRole('button', { name: 'Save the correction' }));

    expect(posted(action)).toMatchObject({
      'sources.1.url': ADDED_LINK,
      'sources.1.outlet': '',
      'sources.1.date': '2024-11-21',
    });
    expect(posted(action)).not.toHaveProperty(['sources.0.url']);
  });

  it('[IMP-32] posts each added source under fields of its own, none lost', async () => {
    const user = userEvent.setup();
    const action = vi.fn<Action>().mockResolvedValue({ status: 'idle', version: 3 });
    render(<HistoricalEditBlock edit={HISTORICAL} action={action} />);

    await user.click(screen.getByRole('button', { name: 'Add a source' }));
    await user.click(screen.getByRole('button', { name: 'Add a source' }));
    await user.type(within(group('Source 2')).getByLabelText('Link'), ADDED_LINK);
    await user.type(within(group('Source 3')).getByLabelText('Link'), THIRD_LINK);
    await user.click(screen.getByRole('button', { name: 'Save the correction' }));

    const formData = action.mock.calls[0]?.[1];
    expect(formData?.getAll('sources.0.url')).toStrictEqual([STORED_LINK]);
    expect(formData?.getAll('sources.1.url')).toStrictEqual([ADDED_LINK]);
    expect(formData?.getAll('sources.2.url')).toStrictEqual([THIRD_LINK]);
  });

  it('[IMP-32] removes the source whose button the owner pressed, and posts the others', async () => {
    const user = userEvent.setup();
    const action = vi.fn<Action>().mockResolvedValue({ status: 'idle', version: 3 });
    render(<HistoricalEditBlock edit={HISTORICAL} action={action} />);

    await user.click(screen.getByRole('button', { name: 'Add a source' }));
    await user.click(screen.getByRole('button', { name: 'Add a source' }));
    await user.type(within(group('Source 2')).getByLabelText('Link'), ADDED_LINK);
    await user.type(within(group('Source 3')).getByLabelText('Link'), THIRD_LINK);
    await user.click(screen.getByRole('button', { name: 'Remove source 2' }));

    expect(within(group('Source 2')).getByLabelText('Link')).toHaveValue(THIRD_LINK);
    await user.click(screen.getByRole('button', { name: 'Save the correction' }));

    expect(Object.entries(posted(action)).filter(([name]) => name.endsWith('.url'))).toStrictEqual([
      ['sources.0.url', STORED_LINK],
      ['sources.2.url', THIRD_LINK],
    ]);
  });

  it('[IMP-32] [CL-IMP-37] shows a refused save in its summary and beside each field', async () => {
    const user = userEvent.setup();
    render(<HistoricalEditBlock edit={HISTORICAL} action={refusingAction()} />);

    await user.clear(screen.getByLabelText('Description'));
    await user.click(screen.getByRole('button', { name: 'Save the correction' }));

    const summary = await screen.findByRole('alert', { name: 'The correction was not saved' });
    expect(summary).toHaveTextContent(TOO_MANY_SOURCES);
    expect(screen.getByLabelText('Description')).toHaveAccessibleDescription(NO_DESCRIPTION);
    expect(within(group('Source 1')).getByLabelText('Link')).toHaveAccessibleDescription(
      'First. Second.',
    );
    await expect(axe.run(document.body, WCAG_22_AA)).resolves.toHaveProperty('violations', []);
  });

  it('[IMP-32] keeps the input of a refused save, marked where it is refused', async () => {
    const user = userEvent.setup();
    render(<HistoricalEditBlock edit={HISTORICAL} action={refusingAction()} />);

    await user.clear(screen.getByLabelText('Description'));
    await user.click(screen.getByRole('button', { name: 'Save the correction' }));

    await screen.findByRole('alert', { name: 'The correction was not saved' });
    await waitFor(() => {
      expect(screen.getByLabelText('Description')).toBeInvalid();
    });
    expect(screen.getByLabelText('Description')).toHaveValue('');
    expect(within(group('Source 1')).getByLabelText('Link')).toHaveValue(STORED_LINK);
  });

  it('[CL-IHM-18] shows the current version of an event changed elsewhere', async () => {
    const user = userEvent.setup();
    render(<HistoricalEditBlock edit={HISTORICAL} action={changedElsewhereAction()} />);

    await user.click(screen.getByRole('button', { name: 'Save the correction' }));

    const notice = await screen.findByRole('alert');
    expect(within(notice).getByRole('heading', { name: 'Changed elsewhere' })).toBeVisible();
    expect(notice).toHaveTextContent(CHANGED_ELSEWHERE);
    expect(within(notice).getByRole('heading', { name: 'Current version' })).toBeVisible();
    expect(
      within(notice)
        .getAllByRole('definition')
        .map((details) => details.textContent),
    ).toStrictEqual(['Trade rumor', 'Another description.']);
    await expect(axe.run(document.body, WCAG_22_AA)).resolves.toHaveProperty('violations', []);
  });

  it('[CL-IHM-18] keeps the input of an event changed elsewhere, and saves next with the current version', async () => {
    const user = userEvent.setup();
    const action = changedElsewhereAction();
    render(<HistoricalEditBlock edit={HISTORICAL} action={action} />);

    await user.type(screen.getByLabelText('Unverified note'), 'Mine.');
    await user.click(screen.getByRole('button', { name: 'Save the correction' }));
    await screen.findByRole('alert');
    await user.click(screen.getByRole('button', { name: 'Save the correction' }));

    expect(screen.getByLabelText('Unverified note')).toHaveValue('Mine.');
    expect(action.mock.calls.map(([previous]) => previous.version)).toStrictEqual([3, 4]);
  });

  it('[IHM-58] [CL-IHM-18] disables the save offline, with its reason, and sends nothing', async () => {
    const user = userEvent.setup();
    const action = vi.fn<Action>();
    render(<HistoricalEditBlock edit={HISTORICAL} action={action} />);
    goOffline();

    await user.click(screen.getByRole('button', { name: 'Save the correction' }));

    expect(screen.getByRole('button', { name: 'Save the correction' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Save the correction' })).toHaveAccessibleDescription(
      OFFLINE_REASON,
    );
    expect(action).not.toHaveBeenCalled();
    await expect(axe.run(document.body, WCAG_22_AA)).resolves.toHaveProperty('violations', []);
  });

  it('[CL-IHM-21] [DSN-07] gives a calendar-derived event its two context indications alone, and posts them', async () => {
    const user = userEvent.setup();
    const action = vi.fn<Action>().mockResolvedValue({ status: 'idle', version: 2 });
    render(<HistoricalEditBlock edit={CALENDAR} action={action} />);

    expect(screen.getAllByRole('combobox')).toHaveLength(2);
    expect(screen.queryByRole('textbox')).not.toBeInTheDocument();

    await user.selectOptions(screen.getByLabelText('Game stakes'), 'Normal');
    await user.click(screen.getByRole('button', { name: 'Save the correction' }));

    expect(action.mock.calls[0]?.[0]).toStrictEqual({ status: 'idle', version: 2 });
    expect(posted(action)).toStrictEqual({ injuryReturn: 'no', gameStakes: 'normal' });
    await expect(axe.run(document.body, WCAG_22_AA)).resolves.toHaveProperty('violations', []);
  });

  it('[CL-IHM-21] shows nothing of this block for a detected event', () => {
    const { container } = render(
      <HistoricalEditBlock edit={{ origin: 'detected' }} action={vi.fn<Action>()} />,
    );

    expect(container).toBeEmptyDOMElement();
  });

  it('[IHM-15] gives a historical event its definition at its first label', async () => {
    render(<HistoricalEditBlock edit={HISTORICAL} action={vi.fn<Action>()} />);

    expect(screen.getAllByRole('button', { name: 'Historical event' })).toHaveLength(1);
    expect(screen.getByRole('heading', { level: 2, name: 'Historical event' })).toBeVisible();
    expect(screen.getAllByText(definition('historicalEvent').text)).toHaveLength(1);
    await expect(axe.run(document.body, WCAG_22_AA)).resolves.toHaveProperty('violations', []);
  });

  it('[IHM-15] [CL-IHM-26] opens the definitions of the type and of the research confidence beside their labels, each field keeping its label alone as its name', async () => {
    showDefinitions();
    render(<HistoricalEditBlock edit={HISTORICAL} action={vi.fn<Action>()} />);

    expect(screen.getByRole('button', { name: 'Type' })).toHaveAttribute(
      'popovertarget',
      screen.getByText(definition('eventType').text).id,
    );
    expect(screen.getByRole('button', { name: 'Research confidence' })).toHaveAttribute(
      'popovertarget',
      screen.getByText(definition('researchConfidence').text).id,
    );
    expect(screen.getByRole('combobox', { name: 'Type' })).toHaveAccessibleName('Type');
    expect(screen.getByRole('combobox', { name: 'Research confidence' })).toHaveAccessibleName(
      'Research confidence',
    );
    await expect(axe.run(document.body, WCAG_22_AA)).resolves.toHaveProperty('violations', []);
  });

  it('[IHM-15] sends nothing on a click of a definition button', async () => {
    const user = userEvent.setup();
    const action = vi.fn<Action>();
    render(<HistoricalEditBlock edit={HISTORICAL} action={action} />);

    await user.click(screen.getByRole('button', { name: 'Type' }));
    await user.click(screen.getByRole('button', { name: 'Research confidence' }));

    expect(action).not.toHaveBeenCalled();
  });

  it('[CL-IHM-26] [CL-IHM-18] leaves the notice of an event changed elsewhere plain, the field "Type" keeping its definition', async () => {
    const user = userEvent.setup();
    render(<HistoricalEditBlock edit={HISTORICAL} action={changedElsewhereAction()} />);

    await user.click(screen.getByRole('button', { name: 'Save the correction' }));

    const notice = await screen.findByRole('alert');
    expect(within(notice).getAllByRole('term')[0]).toHaveTextContent(/^Type$/u);
    expect(within(notice).queryByRole('button')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Type' })).toBeVisible();
  });

  it('[CL-IHM-26] gives a calendar-derived event neither definition button, having neither field', () => {
    render(<HistoricalEditBlock edit={CALENDAR} action={vi.fn<Action>()} />);

    expect(screen.queryByRole('button', { name: 'Type' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Research confidence' })).not.toBeInTheDocument();
  });

  it('[IHM-61] passes the WCAG 2.2 AA rules as it opens, with an empty source added', async () => {
    const user = userEvent.setup();
    render(<HistoricalEditBlock edit={HISTORICAL} action={vi.fn<Action>()} />);

    await user.click(screen.getByRole('button', { name: 'Add a source' }));

    expect(group('Source 2')).toBeVisible();
    await expect(axe.run(document.body, WCAG_22_AA)).resolves.toHaveProperty('violations', []);
  });
});
