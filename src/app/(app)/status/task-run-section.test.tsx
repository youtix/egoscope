import { act, render, screen, waitFor, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import axe from 'axe-core';
import { describe, expect, it, vi } from 'vitest';

import { RunTaskSection } from './task-run-section';

import type { RunTaskState } from './task-run-actions';
import type { RunTaskAction } from './task-run-section';

// The WCAG 2.2 A and AA rules, as the end-to-end watch runs them (CL-IHM-08).
const WCAG_22_AA = { runOnly: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'] };
const REQUESTED =
  'Data purge: run requested. It starts now, or as soon as the work in progress ends. Open this screen again to see its result.';
const WAITS = 'Data purge is already running: your run starts when that one ends.';
const CHOOSE = 'Choose one of the tasks of the list.';
const UNAVAILABLE = 'The app cannot start a task right now: try again in a few minutes.';

const IDLE: RunTaskState = { status: 'idle' };

/** The section with three tasks, whose action answers `answer` and records what it was sent. */
function shown(answer = IDLE) {
  const sent: (readonly (readonly [string, unknown])[])[] = [];
  const run = vi.fn<RunTaskAction>(async (_previous, formData) => {
    sent.push([...formData]);
    await Promise.resolve();
    return answer;
  });
  const view = render(
    <RunTaskSection tasks={['statistics-update', 'purge', 'backup']} run={run} />,
  );
  return { ...view, sent, user: userEvent.setup() };
}

/** The device losing or finding its connection, as the browser says it. */
function connection(isOnline: boolean): void {
  vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(isOnline);
  act(() => {
    globalThis.dispatchEvent(new Event(isOnline ? 'online' : 'offline'));
  });
}

/** Expects no WCAG 2.2 AA violation in `element`. */
async function expectAccessible(element: Element): Promise<void> {
  const { violations } = await axe.run(element, WCAG_22_AA);
  expect(violations).toStrictEqual([]);
}

const taskList = () => screen.getByRole('combobox', { name: 'Task' });
const runNow = () => screen.getByRole('button', { name: 'Run now' });

describe('RunTaskSection', () => {
  it('[TRV-33] [IHM-70] offers the active tasks by their names, in their order, none chosen at first', async () => {
    const { container } = shown();

    expect(screen.getByRole('heading', { level: 2, name: 'Run a task' })).toBeVisible();
    expect(
      screen.getByText(
        'A task that you run by hand does the same work at once, and its next scheduled run stays as planned.',
      ),
    ).toBeVisible();
    expect(
      within(taskList())
        .getAllByRole('option')
        .map((option) => option.textContent),
    ).toStrictEqual(['Choose a task', 'Schedule and statistics update', 'Data purge', 'Backup']);
    expect(taskList()).toHaveValue('');
    expect(runNow()).toBeEnabled();
    await expectAccessible(container);
  });

  it.each([
    ['[TRV-33] says that the run is requested', REQUESTED],
    ['[CA-TRV-08] says that the run waits for the one in progress', WAITS],
  ])('%s, once the key of the task chosen is sent', async (_title, message) => {
    const { container, sent, user } = shown({ status: 'succeeded', message });
    // The region is there before any answer, so that a screen reader hears the message.
    expect(screen.getByRole('status')).toBeEmptyDOMElement();

    await user.selectOptions(taskList(), 'Data purge');
    await user.click(runNow());

    await waitFor(() => {
      expect(screen.getByRole('status')).toHaveTextContent(message);
    });
    expect(sent).toStrictEqual([[['task', 'purge']]]);
    await expectAccessible(container);
  });

  it('[TRV-33] writes the refusal of a press without a choice beside the list and in the summary', async () => {
    const { container, sent, user } = shown({
      status: 'failed',
      message: CHOOSE,
      fieldErrors: { task: [CHOOSE] },
    });

    await user.click(runNow());

    const summary = await screen.findByRole('alert');
    expect(within(summary).getByText('The task was not started')).toBeVisible();
    expect(within(summary).getByRole('link', { name: CHOOSE })).toBeVisible();
    // Once in the summary and once beside the list, never as the message of the form too.
    expect(screen.getAllByText(CHOOSE)).toHaveLength(2);
    expect(taskList()).toHaveAccessibleDescription(CHOOSE);
    expect(sent).toStrictEqual([[['task', '']]]);
    await expectAccessible(container);
  });

  it('[TRV-33] writes a refusal of the whole form in the summary, and keeps the task chosen', async () => {
    const { container, user } = shown({
      status: 'failed',
      message: UNAVAILABLE,
      fieldErrors: {},
    });

    await user.selectOptions(taskList(), 'Backup');
    await user.click(runNow());

    const summary = await screen.findByRole('alert');
    expect(within(summary).getByText('The task was not started')).toBeVisible();
    expect(within(summary).getByText(UNAVAILABLE)).toBeVisible();
    await waitFor(() => {
      expect(summary).toHaveFocus();
    });
    expect(taskList()).toHaveValue('backup');
    expect(screen.getByRole('status')).toBeEmptyDOMElement();
    await expectAccessible(container);
  });

  it('[IHM-58] [IHM-70] offline, says why nothing can be run and sends nothing, then comes back with the network', async () => {
    const { container, sent, user } = shown();
    await user.selectOptions(taskList(), 'Data purge');

    connection(false);
    await user.click(runNow());

    expect(runNow()).toBeDisabled();
    expect(runNow()).toHaveAccessibleDescription(
      'Unavailable offline: connect to the internet to do this.',
    );
    expect(sent).toStrictEqual([]);
    await expectAccessible(container);

    connection(true);

    expect(runNow()).toBeEnabled();
    expect(taskList()).toHaveValue('purge');
  });
});
