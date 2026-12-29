import { render, screen, waitFor, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import axe from 'axe-core';
import { describe, expect, it } from 'vitest';

import { Button, Form } from '@/lib/ui';

import {
  DeclineSensitive,
  DistinctEvents,
  DuplicateAnswer,
  ModeChoice,
  SplitTypeChoice,
} from './preview-decisions';

import type { ReactElement } from 'react';

// The WCAG 2.2 A and AA rules, as the end-to-end watch runs them (CL-IHM-08).
const WCAG_22_AA = { runOnly: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'] };
// The labels that the form gives the modes: the component writes none of its own.
const MODE_LABELS = { addition: 'Label of addition', replacement: 'Label of replacement' };
const BOTH_MODES = ['addition', 'replacement'] as const;
const TYPES = [
  { typeId: 'media-storm', name: 'Media storm' },
  { typeId: 'ignore', name: 'Ignored by the press' },
] as const;
const DECLINE = "Don't record — sensitive data";

/** `choice` inside a form, and `submit`, which sends the form and gives the entries that its action receives. */
function shown(choice: ReactElement) {
  type Entries = readonly (readonly [string, FormDataEntryValue])[];
  const user = userEvent.setup();
  const received: Entries[] = [];
  const inForm = (content: ReactElement): ReactElement => (
    <Form
      action={(data) => {
        received.push([...data]);
      }}
      errorSummaryTitle="Errors"
    >
      {content}
      <Button type="submit" label="Send" />
    </Form>
  );
  const { container, rerender } = render(inForm(choice));
  return {
    container,
    user,
    submit: async (): Promise<Entries | undefined> => {
      const before = received.length;
      await user.click(screen.getByRole('button', { name: 'Send' }));
      await waitFor(() => {
        expect(received).toHaveLength(before + 1);
      });
      return received.at(-1);
    },
    showAgain: (content: ReactElement) => {
      rerender(inForm(content));
    },
    violations: async (): Promise<readonly unknown[]> => {
      const results = await axe.run(container, WCAG_22_AA);
      return results.violations;
    },
  };
}

/** The options of the one question shown, each with whether it is chosen. */
function options(legend: string): readonly (readonly [string | undefined, boolean])[] {
  return within(screen.getByRole('radiogroup', { name: legend }))
    .getAllByRole<HTMLInputElement>('radio')
    .map((radio) => [radio.labels?.[0]?.textContent, radio.checked] as const);
}

describe('the mode of an import', () => {
  const LEGEND = 'How do you want to import this result?';

  it('[IMP-28] offers the two modes with the one it is given chosen, and sends the choice', async () => {
    const { user, submit, violations } = shown(
      <ModeChoice name="m" offered={BOTH_MODES} labels={MODE_LABELS} chosen="addition" />,
    );

    expect(options(LEGEND)).toStrictEqual([
      ['Label of addition', true],
      ['Label of replacement', false],
    ]);
    await expect(submit()).resolves.toStrictEqual([['m', 'addition']]);
    await expect(violations()).resolves.toStrictEqual([]);

    await user.click(screen.getByRole('radio', { name: 'Label of replacement' }));

    await expect(submit()).resolves.toStrictEqual([['m', 'replacement']]);
  });

  it('[IMP-28] shows a replacement already chosen, the second mode offered, and sends it untouched', async () => {
    const { submit } = shown(
      <ModeChoice name="m" offered={BOTH_MODES} labels={MODE_LABELS} chosen="replacement" />,
    );

    expect(options(LEGEND)).toStrictEqual([
      ['Label of addition', false],
      ['Label of replacement', true],
    ]);
    await expect(submit()).resolves.toStrictEqual([['m', 'replacement']]);
  });

  it('[IMP-28] keeps the order of the modes offered, whichever is chosen', async () => {
    const { submit } = shown(
      <ModeChoice
        name="m"
        offered={['replacement', 'addition']}
        labels={MODE_LABELS}
        chosen="addition"
      />,
    );

    expect(options(LEGEND)).toStrictEqual([
      ['Label of replacement', false],
      ['Label of addition', true],
    ]);
    await expect(submit()).resolves.toStrictEqual([['m', 'addition']]);
  });

  it('[IMP-28] shows and sends nothing while a single mode, or none, is offered', async () => {
    const { submit, showAgain } = shown(
      <ModeChoice name="m" offered={['addition']} labels={MODE_LABELS} chosen="addition" />,
    );

    expect(screen.queryByRole('radiogroup')).not.toBeInTheDocument();
    await expect(submit()).resolves.toStrictEqual([]);

    showAgain(<ModeChoice name="m" offered={[]} labels={MODE_LABELS} chosen="addition" />);

    expect(screen.queryByRole('radiogroup')).not.toBeInTheDocument();
  });
});

describe('the type of an event whose type was split', () => {
  const LEGEND = 'The type of this event was split: which new type does it take?';

  it('[IMP-11] [TAX-30] offers each resulting type or to ignore the event, none chosen and nothing sent', async () => {
    const { submit, violations } = shown(
      <SplitTypeChoice name="s" types={TYPES} chosen={undefined} />,
    );

    expect(options(LEGEND)).toStrictEqual([
      ['Media storm', false],
      ['Ignored by the press', false],
      ['Ignore this event', false],
    ]);
    await expect(submit()).resolves.toStrictEqual([]);
    await expect(violations()).resolves.toStrictEqual([]);
  });

  it.each([
    ['Media storm', 'type:media-storm'],
    // A type whose identifier is "ignore" is a type, never the event ignored.
    ['Ignored by the press', 'type:ignore'],
    ['Ignore this event', 'ignore'],
  ])('[IMP-11] [TAX-30] sends the choice "%s" as "%s"', async (name, value) => {
    const { user, submit } = shown(<SplitTypeChoice name="s" types={TYPES} chosen={undefined} />);

    await user.click(screen.getByRole('radio', { name }));

    await expect(submit()).resolves.toStrictEqual([['s', value]]);
  });

  it.each([
    [{ typeId: 'media-storm' }, 'Media storm', 'type:media-storm'],
    [{ typeId: 'ignore' }, 'Ignored by the press', 'type:ignore'],
    // The preview no longer names the type once it is chosen: its identifier stands for it.
    [{ typeId: 'public-feud' }, 'public-feud', 'type:public-feud'],
    ['ignore', 'Ignore this event', 'ignore'],
  ] as const)(
    '[IMP-11] [TAX-30] shows the choice made, %o, with "Choose again", which sends no decision',
    async (chosen, name, value) => {
      const { user, submit, violations } = shown(
        <SplitTypeChoice name="s" types={TYPES} chosen={chosen} />,
      );

      expect(options(LEGEND)).toStrictEqual([
        [name, true],
        ['Choose again', false],
      ]);
      await expect(submit()).resolves.toStrictEqual([['s', value]]);
      await expect(violations()).resolves.toStrictEqual([]);

      await user.click(screen.getByRole('radio', { name: 'Choose again' }));

      await expect(submit()).resolves.toStrictEqual([['s', '']]);
    },
  );

  it('[TAX-30] brings the whole question back, none chosen, once the choice is taken back', async () => {
    const { user, submit, showAgain } = shown(
      <SplitTypeChoice name="s" types={TYPES} chosen={{ typeId: 'media-storm' }} />,
    );
    await user.click(screen.getByRole('radio', { name: 'Choose again' }));

    showAgain(<SplitTypeChoice name="s" types={TYPES} chosen={undefined} />);

    expect(options(LEGEND)).toStrictEqual([
      ['Media storm', false],
      ['Ignored by the press', false],
      ['Ignore this event', false],
    ]);
    await expect(submit()).resolves.toStrictEqual([]);
  });
});

describe('the answers on duplicates', () => {
  const LEGEND = 'Do these two events report the same fact?';

  it('[IMP-25] asks whether a possible duplicate is the same fact, with no answer chosen or sent', async () => {
    const { user, submit, violations } = shown(<DuplicateAnswer name="d" chosen={undefined} />);

    expect(options(LEGEND)).toStrictEqual([
      ['Same fact', false],
      ['Distinct facts', false],
    ]);
    await expect(submit()).resolves.toStrictEqual([]);
    await expect(violations()).resolves.toStrictEqual([]);

    await user.click(screen.getByRole('radio', { name: 'Same fact' }));

    await expect(submit()).resolves.toStrictEqual([['d', 'same_fact']]);
  });

  it.each([
    ['same_fact', 'Distinct facts', 'distinct_facts'],
    ['distinct_facts', 'Same fact', 'same_fact'],
  ] as const)(
    '[IMP-25] keeps the answer "%s" until the owner chooses "%s"',
    async (chosen, other, otherValue) => {
      const { user, submit, violations } = shown(<DuplicateAnswer name="d" chosen={chosen} />);

      await expect(submit()).resolves.toStrictEqual([['d', chosen]]);
      await expect(violations()).resolves.toStrictEqual([]);

      await user.click(screen.getByRole('radio', { name: other }));

      await expect(submit()).resolves.toStrictEqual([['d', otherValue]]);
    },
  );

  it('[IMP-26] offers "Distinct events" for the duplicate of a saved event, not chosen, and says what it does', async () => {
    const { user, submit, violations } = shown(<DistinctEvents name="e" isChosen={false} />);
    const box = screen.getByRole('checkbox', { name: 'Distinct events' });

    expect(box).not.toBeChecked();
    expect(box).toHaveAccessibleDescription('Adds this event all the same, beside the saved one.');
    await expect(submit()).resolves.toStrictEqual([]);
    await expect(violations()).resolves.toStrictEqual([]);

    await user.click(box);

    await expect(submit()).resolves.toStrictEqual([['e', 'on']]);
  });

  it('[IMP-26] keeps "Distinct events" chosen until the owner takes it back', async () => {
    const { user, submit, violations } = shown(<DistinctEvents name="e" isChosen />);

    await expect(submit()).resolves.toStrictEqual([['e', 'on']]);
    await expect(violations()).resolves.toStrictEqual([]);

    await user.click(screen.getByRole('checkbox', { name: 'Distinct events' }));

    await expect(submit()).resolves.toStrictEqual([]);
  });
});

describe('the event not recorded as sensitive data', () => {
  it('[IMP-37] [CL-IMP-28] is offered for that only reason, in these words alone', async () => {
    const { container, violations } = shown(<DeclineSensitive name="x" isChosen={false} />);

    expect(screen.getAllByRole('checkbox')).toHaveLength(1);
    // Nothing else is written: no other reason, and nothing about the game that followed.
    expect(container).toHaveTextContent(new RegExp(`^${DECLINE}Send$`, 'u'));
    await expect(violations()).resolves.toStrictEqual([]);
  });

  it('[IMP-37] [CL-IMP-28] is never chosen beforehand, and sent only once the owner chooses it', async () => {
    const { user, submit } = shown(<DeclineSensitive name="x" isChosen={false} />);
    const box = screen.getByRole('checkbox', { name: DECLINE });

    expect(box).not.toBeChecked();
    await expect(submit()).resolves.toStrictEqual([]);

    await user.click(box);

    await expect(submit()).resolves.toStrictEqual([['x', 'on']]);
  });

  it('[IMP-37] stays chosen until the owner takes it back', async () => {
    const { user, submit, violations } = shown(<DeclineSensitive name="x" isChosen />);

    await expect(submit()).resolves.toStrictEqual([['x', 'on']]);
    await expect(violations()).resolves.toStrictEqual([]);

    await user.click(screen.getByRole('checkbox', { name: DECLINE }));

    await expect(submit()).resolves.toStrictEqual([]);
  });
});
