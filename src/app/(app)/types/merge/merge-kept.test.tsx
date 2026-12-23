import { render, screen } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';

import { FormField, Textarea } from '@/lib/ui';

import { MergeKept } from './merge-kept';

/** The chosen types as one read of the address gives them: a title and a field of the form. */
const chosen = (title: string) => (
  <FormField name="definition" label={title}>
    <Textarea />
  </FormField>
);

describe('MergeKept', () => {
  it('[TAX-27] shows the first step for an address whose choice never held', () => {
    render(<MergeKept chosen={undefined}>First step</MergeKept>);

    expect(screen.getByText('First step')).toBeInTheDocument();
  });

  it('[TAX-27] [IHM-04] shows the chosen types of the latest read that found them, with what was typed, once a later one finds none', async () => {
    const user = userEvent.setup();
    const { rerender } = render(<MergeKept chosen={chosen('Read first')}>{undefined}</MergeKept>);
    await user.type(screen.getByRole('textbox'), 'A quarrel.');

    rerender(<MergeKept chosen={chosen('Read again')}>{undefined}</MergeKept>);
    rerender(<MergeKept chosen={undefined}>First step</MergeKept>);

    expect(screen.getByRole('textbox', { name: 'Read again' })).toHaveValue('A quarrel.');
    expect(screen.queryByText('First step')).not.toBeInTheDocument();
  });

  it('[TAX-27] forgets the chosen types under another key, that of another choice', () => {
    const { rerender } = render(
      <MergeKept key="one" chosen={chosen('Read first')}>
        {undefined}
      </MergeKept>,
    );

    rerender(
      <MergeKept key="other" chosen={undefined}>
        First step
      </MergeKept>,
    );

    expect(screen.getByText('First step')).toBeInTheDocument();
    expect(screen.queryByRole('textbox')).not.toBeInTheDocument();
  });
});
