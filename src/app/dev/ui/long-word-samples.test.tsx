import { render, screen, waitFor, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';

import { definition } from '@/lib/wording';

import { LongWordSamples } from './long-word-samples';

const WORD = 'Telecommunications';
const WORD_TEXTS = 15;

describe('LongWordSamples', () => {
  it.each([
    ['box', 'checkbox', { name: WORD, checked: false }],
    ['choice', 'radio', { name: WORD, checked: false }],
    ['switch', 'switch', { name: WORD, checked: false }],
    ['button', 'button', { name: WORD }],
    ['unavailable button', 'button', { name: 'Not yet', description: WORD }],
    ['unavailable confirmation', 'button', { name: 'Not now', description: WORD }],
    ['term', 'button', { name: definition('precedence').label }],
    ['tab', 'tab', { name: WORD, selected: true }],
    ['column header', 'columnheader', { name: WORD }],
    ['cell', 'cell', { name: WORD }],
    ['empty state', 'heading', { level: 3, name: WORD }],
    ['one-word button', 'button', { name: 'Unbroken' }],
  ])(
    'shows the long word in each component, in its first state: the %s',
    (_what, role, options) => {
      render(<LongWordSamples />);

      expect(screen.getByRole(role, options)).toBeInTheDocument();
    },
  );

  it('shows the long word in each component, in its first state: the pill, the banner and no error', () => {
    render(<LongWordSamples />);

    // The banner is the one region that announces itself; the pill has no role.
    expect(screen.getByRole('status')).toHaveTextContent(WORD);
    // The label of the box, the choice, the switch, the button, the pill, the banner and the
    // tab, the two reasons, the header and the cell in both forms of the table, and the title
    // and the reason of the empty state.
    expect(screen.getAllByText(WORD)).toHaveLength(WORD_TEXTS);
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('writes the long word as the error of the box once the form is checked', async () => {
    const user = userEvent.setup();
    render(<LongWordSamples />);

    await user.click(screen.getByRole('button', { name: 'Check the long word' }));

    const summary = await screen.findByRole('alert', { name: 'The long word was not accepted' });
    expect(within(summary).getByRole('link', { name: WORD })).toBeVisible();
    await waitFor(() => {
      expect(summary).toHaveFocus();
    });
    const box = screen.getByRole('checkbox', { name: WORD });
    expect(box).toBeInvalid();
    expect(box).toHaveAccessibleDescription(WORD);
  });
});
