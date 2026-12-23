import { render, screen } from '@testing-library/react';
import axe from 'axe-core';
import { describe, expect, it } from 'vitest';

import { QualificationField } from './qualification-field';

// The WCAG 2.2 A and AA rules, as the end-to-end watch runs them (CL-IHM-08).
const WCAG_22_AA = { runOnly: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'] };

describe('QualificationField', () => {
  it('[TAX-22] chooses the formal preset at first and says why', async () => {
    const { container } = render(<QualificationField preset="formal" />);

    expect(
      screen.getByRole('radiogroup', { name: /^Kind of change/u }),
    ).toHaveAccessibleDescription(
      'Preset as formal: the definition, the criteria, the dating rule and the coverage threshold are unchanged.',
    );
    expect(screen.getByRole('radio', { name: 'Formal change' })).toBeChecked();
    expect(screen.getAllByRole('radio', { checked: true })).toHaveLength(1);
    await expect(axe.run(container, WCAG_22_AA)).resolves.toHaveProperty('violations', []);
  });

  it('[TAX-21] [TAX-22] offers the two qualifications, the three scopes, and the required reason', () => {
    render(<QualificationField preset="substantive" />);

    expect(screen.getAllByRole('radio').map((radio) => radio.getAttribute('value'))).toStrictEqual([
      'formal',
      'substantive',
      'broadens',
      'narrows',
      'both',
    ]);
    expect(screen.getByRole('radio', { name: 'Substantive change' })).toBeChecked();
    expect(
      screen.getByRole('radiogroup', { name: 'Scope of the change' }),
    ).toHaveAccessibleDescription('Needed for a substantive change only.');
    expect(screen.getByRole('textbox', { name: /^Reason for the change/u })).toBeRequired();
    expect(screen.getByRole('radiogroup', { name: /^Kind of change/u })).toBeRequired();
  });
});
