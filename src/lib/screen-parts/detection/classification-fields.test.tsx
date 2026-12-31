import { render, screen, waitFor, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import axe from 'axe-core';
import { useActionState } from 'react';
import { describe, expect, it, vi } from 'vitest';

import { Button, Form } from '@/lib/ui';

import { ClassificationProposalFields, ClassificationTypeField } from './classification-fields';
import { classificationChoiceOf, classificationProposalOf } from './classification-form-data';

import type {
  AttachableEvent,
  ClassificationDefaults,
  ClassificationProposal,
} from './classification-fields';
import type { FieldErrors } from '@/lib/ui';
import type { ReactNode } from 'react';

// The WCAG 2.2 A and AA rules, as the end-to-end watch runs them (CL-IHM-08).
const WCAG_22_AA = { runOnly: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'] };
const SAVE = 'Save the classification';
const PLAYER = 'Ansel Varga';
const TYPE_NAME = 'Public humiliation';
const TYPE_LABEL = 'Type of event for Ansel Varga';
const ATTACH = `Attach the article to an event of the type ${TYPE_NAME} for ${PLAYER}, or create a new one`;
const HISTORICAL = `A distinct fact for ${PLAYER}, or give it up`;
const NEW_EVENT_LABEL = 'Create a new event';
const DISTINCT_LABEL = 'The fact is distinct';
const GIVE_UP_LABEL = 'Give up this fact';
const ONLY_NEW = 'Answer only if you create a new event.';
const SAME_FACT_TEXT =
  'A historical event already reports this fact, dated Sat 14 Nov 2026: Booed off the court.';
const MARK =
  'If a new event is created, it carries the mark: Possible duplicate of a historical event.';

const TYPES = [
  { value: 'public-humiliation', label: TYPE_NAME },
  { value: 'trade-rumor', label: 'Trade rumor' },
];
const TYPE_IDS = TYPES.map(({ value }) => value);

const DETECTED: AttachableEvent = {
  eventId: 12,
  description: 'Mocked by a coach.',
  reference: 'Wed 18 Nov 2026, 14:00',
  status: 'detected',
  isAlreadyAttached: false,
};
const DISMISSED: AttachableEvent = {
  eventId: 9,
  description: 'Waved away a fan.',
  reference: 'Tue 17 Nov 2026',
  status: 'dismissed',
  isAlreadyAttached: true,
};
const SAME_FACT = { eventId: 4, description: 'Booed off the court.', reference: 'Sat 14 Nov 2026' };

const NOTHING: ClassificationProposal = {
  attachable: [],
  sameFact: null,
  isPossibleDuplicate: false,
};
const NO_DEFAULTS: ClassificationDefaults = { attachTo: null, historical: null };
const NO_ERRORS: FieldErrors = {};

type Sent = (formData: FormData) => FieldErrors;
const accept: Sent = () => NO_ERRORS;

/** A form around parts, whose action answers as a Server Action would. */
function Around({
  respond = accept,
  children,
}: Readonly<{ respond?: Sent; children: ReactNode }>): ReactNode {
  const [errors, dispatch] = useActionState(
    (_previous: FieldErrors, formData: FormData): FieldErrors => respond(formData),
    NO_ERRORS,
  );
  return (
    <Form action={dispatch} errors={errors} errorSummaryTitle="The classification was not saved">
      {children}
      <Button type="submit" label={SAVE} />
    </Form>
  );
}

/** The errors that the type field's reading answers. */
const typeErrors =
  (isNoEventOffered: boolean): Sent =>
  (formData) => {
    const result = classificationChoiceOf(formData, 'a', {
      typeIds: TYPE_IDS,
      offersNoEvent: isNoEventOffered,
    });
    return result.ok ? NO_ERRORS : result.error;
  };

function TypeForm({
  offersNoEvent = true,
  playerName = PLAYER,
  defaultValue = null,
  respond,
}: Readonly<{
  offersNoEvent?: boolean;
  playerName?: string | null;
  defaultValue?: string | null;
  respond?: Sent;
}>): ReactNode {
  return (
    <Around respond={respond ?? typeErrors(offersNoEvent)}>
      <ClassificationTypeField
        fieldKey="a"
        playerName={playerName}
        types={TYPES}
        offersNoEvent={offersNoEvent}
        defaultValue={defaultValue}
      />
    </Around>
  );
}

/** The errors that the proposals' reading answers, as the action would ask it. */
const proposalErrors =
  (proposal: ClassificationProposal): Sent =>
  (formData) => {
    const result = classificationProposalOf(formData, 'a', {
      asksAttachment: proposal.attachable.length > 0,
      asksHistorical: proposal.sameFact !== null,
    });
    return result.ok ? NO_ERRORS : result.error;
  };

function ProposalForm({
  proposal = NOTHING,
  defaults = NO_DEFAULTS,
  respond,
}: Readonly<{
  proposal?: ClassificationProposal;
  defaults?: ClassificationDefaults;
  respond?: Sent;
}>): ReactNode {
  return (
    <Around respond={respond ?? proposalErrors(proposal)}>
      <ClassificationProposalFields
        fieldKey="a"
        playerName={PLAYER}
        typeName={TYPE_NAME}
        proposal={proposal}
        defaults={defaults}
      />
    </Around>
  );
}

const save = async (): Promise<void> => {
  await userEvent.click(screen.getByRole('button', { name: SAVE }));
};

/** The labels of the radio buttons that are checked. */
const checked = (): readonly string[] =>
  screen
    .queryAllByRole<HTMLInputElement>('radio')
    .filter((radio) => radio.checked)
    .map((radio) => radio.labels?.[0]?.textContent ?? '');

/** The texts of the options of the type field. */
const typeOptions = (): readonly (string | null)[] =>
  within(screen.getByRole('combobox'))
    .getAllByRole('option')
    .map((option) => option.textContent);

describe('the type field', () => {
  it('[DET-13] offers the types given and "No event", with none chosen at first', () => {
    render(<TypeForm />);

    expect(screen.getByRole('combobox', { name: TYPE_LABEL })).toHaveValue('');
    expect(screen.getByRole('combobox')).toBeRequired();
    expect(typeOptions()).toStrictEqual(['Choose a type', TYPE_NAME, 'Trade rumor', 'No event']);
  });

  it('[DET-49] offers no "No event" where the caller offers none', () => {
    render(<TypeForm offersNoEvent={false} />);

    expect(typeOptions()).toStrictEqual(['Choose a type', TYPE_NAME, 'Trade rumor']);
  });

  it('[DET-49] names the fact without a player while none is chosen', () => {
    render(<TypeForm playerName={null} />);

    expect(
      screen.getByRole('combobox', { name: 'Type of event that the article reports' }),
    ).toBeInTheDocument();
  });

  it('[DET-13] shows the value chosen before', () => {
    render(<TypeForm defaultValue="no_event" />);

    expect(screen.getByRole('combobox')).toHaveValue('no_event');
  });

  it('[DET-13] refuses a missing choice beside the field, and keeps a choice made', async () => {
    render(<TypeForm />);

    await save();

    await waitFor(() => {
      expect(screen.getByRole('combobox')).toHaveAccessibleDescription(
        'Choose what the article reports from the list.',
      );
    });
    expect(screen.getByRole('combobox')).toBeInvalid();

    await userEvent.selectOptions(screen.getByRole('combobox'), 'trade-rumor');
    await save();

    await waitFor(() => {
      expect(screen.getByRole('combobox')).toBeValid();
    });
    expect(screen.getByRole('combobox')).toHaveValue('trade-rumor');
  });

  it('[DET-13] has no accessibility violation, at first and once refused', async () => {
    const { container } = render(<TypeForm />);
    const first = await axe.run(container, WCAG_22_AA);
    await save();
    await screen.findByRole('alert');
    const refused = await axe.run(container, WCAG_22_AA);

    expect([...first.violations, ...refused.violations]).toStrictEqual([]);
  });
});

describe('the proposals', () => {
  const EVENTS: ClassificationProposal = { ...NOTHING, attachable: [DETECTED, DISMISSED] };

  it('[DET-28] offers each event with its description, date and status, then a new one', () => {
    render(<ProposalForm proposal={EVENTS} />);

    const group = screen.getByRole('radiogroup', { name: ATTACH });
    expect(group).toBeRequired();
    expect(
      within(group)
        .getAllByRole<HTMLInputElement>('radio')
        .map((radio) => [radio.value, radio.labels?.[0]?.textContent]),
    ).toStrictEqual([
      ['event-12', 'Mocked by a coach. (dated Wed 18 Nov 2026, 14:00, Detected)'],
      [
        'event-9',
        'Waved away a fan. (dated Tue 17 Nov 2026, Dismissed, already attached to this article)',
      ],
      ['new', NEW_EVENT_LABEL],
    ]);
    expect(checked()).toStrictEqual([]);
  });

  it('[DET-28] refuses a missing choice beside the field, and keeps the one made', async () => {
    render(<ProposalForm proposal={EVENTS} />);

    await save();

    const group = screen.getByRole('radiogroup', { name: ATTACH });
    await waitFor(() => {
      expect(group).toHaveAccessibleDescription(
        'Choose the event that the article joins, or a new event.',
      );
    });

    await userEvent.click(screen.getByRole('radio', { name: NEW_EVENT_LABEL }));
    await save();

    await waitFor(() => {
      expect(group).not.toHaveAccessibleDescription();
    });
    expect(checked()).toStrictEqual([NEW_EVENT_LABEL]);
  });

  it('[DET-28] says that a new event is created, and asks nothing, without events', () => {
    render(<ProposalForm />);

    expect(
      screen.getByText(
        `No detected event of the type ${TYPE_NAME} for ${PLAYER} can be joined: a new event is created.`,
      ),
    ).toBeInTheDocument();
    expect(screen.queryByRole('radio')).not.toBeInTheDocument();
  });

  it('[DET-58] shows the historical event and both answers, none chosen, without events', () => {
    render(<ProposalForm proposal={{ ...NOTHING, sameFact: SAME_FACT }} />);

    expect(
      screen.getByText(
        `No detected event of the type ${TYPE_NAME} for ${PLAYER} can be joined: a new event is created only if you state that the fact is distinct.`,
      ),
    ).toBeInTheDocument();
    const group = screen.getByRole('radiogroup', { name: HISTORICAL });
    expect(group).toBeRequired();
    expect(group).toHaveAccessibleDescription(SAME_FACT_TEXT);
    expect(
      within(group)
        .getAllByRole<HTMLInputElement>('radio')
        .map((radio) => [radio.value, radio.labels?.[0]?.textContent]),
    ).toStrictEqual([
      ['distinct', DISTINCT_LABEL],
      ['give_up', GIVE_UP_LABEL],
    ]);
    expect(checked()).toStrictEqual([]);
  });

  it('[DET-58] requires the historical answer without events, beside the field', async () => {
    render(<ProposalForm proposal={{ ...NOTHING, sameFact: SAME_FACT }} />);
    const group = screen.getByRole('radiogroup', { name: HISTORICAL });

    await save();

    await waitFor(() => {
      expect(group).toHaveAccessibleDescription(
        `${SAME_FACT_TEXT} State that the fact is distinct, or give it up.`,
      );
    });
  });

  it('[DET-58] asks the historical answer only of a new event, beside events to join', async () => {
    const respond = vi.fn(proposalErrors({ ...EVENTS, sameFact: SAME_FACT }));
    render(<ProposalForm proposal={{ ...EVENTS, sameFact: SAME_FACT }} respond={respond} />);

    const historical = screen.getByRole('radiogroup', { name: HISTORICAL });
    expect(historical).not.toBeRequired();
    expect(historical).toHaveAccessibleDescription(`${ONLY_NEW} ${SAME_FACT_TEXT}`);

    await userEvent.click(screen.getByRole('radio', { name: /Mocked by a coach/u }));
    await save();

    await waitFor(() => {
      expect(respond).toHaveBeenCalledOnce();
    });
    expect(respond).toHaveLastReturnedWith(NO_ERRORS);

    await userEvent.click(screen.getByRole('radio', { name: NEW_EVENT_LABEL }));
    await save();

    await waitFor(() => {
      expect(historical).toHaveAccessibleDescription(
        `${ONLY_NEW} ${SAME_FACT_TEXT} State that the fact is distinct, or give it up.`,
      );
    });
  });

  it('[DET-58] [CL-DET-10] says the mark of a possible duplicate, and asks nothing', () => {
    render(<ProposalForm proposal={{ ...NOTHING, isPossibleDuplicate: true }} />);

    expect(screen.getByRole('status')).toHaveTextContent(MARK);
    expect(screen.queryByRole('radio')).not.toBeInTheDocument();
  });

  it('[DET-58] [CL-DET-10] says no mark when the fact is no possible duplicate', () => {
    render(<ProposalForm />);

    expect(screen.getByRole('status')).toBeEmptyDOMElement();
  });

  it('[DET-28] [DET-58] shows the answers chosen before', () => {
    render(
      <ProposalForm
        proposal={{ ...EVENTS, sameFact: SAME_FACT }}
        defaults={{ attachTo: 9, historical: 'give_up' }}
      />,
    );

    expect(checked()).toStrictEqual([expect.stringContaining('Waved away a fan.'), GIVE_UP_LABEL]);
  });

  it('[DET-28] shows a new event chosen before', () => {
    render(<ProposalForm proposal={EVENTS} defaults={{ attachTo: 'new', historical: null }} />);

    expect(checked()).toStrictEqual([NEW_EVENT_LABEL]);
  });

  it('[DET-28] [DET-58] keeps no choice made for other events or another historical event', async () => {
    const first = { ...EVENTS, sameFact: SAME_FACT };
    const other = {
      ...NOTHING,
      attachable: [{ ...DETECTED, eventId: 30 }],
      sameFact: { ...SAME_FACT, eventId: 31 },
    };
    const { rerender } = render(<ProposalForm proposal={first} />);
    await userEvent.click(screen.getByRole('radio', { name: NEW_EVENT_LABEL }));
    await userEvent.click(screen.getByRole('radio', { name: DISTINCT_LABEL }));

    rerender(<ProposalForm proposal={{ ...first }} />);
    expect(checked()).toStrictEqual([NEW_EVENT_LABEL, DISTINCT_LABEL]);

    rerender(<ProposalForm proposal={other} />);
    expect(checked()).toStrictEqual([]);
  });

  it('[DET-28] [DET-58] [CL-DET-10] has no accessibility violation, at first and once refused', async () => {
    const { container } = render(
      <ProposalForm proposal={{ ...EVENTS, sameFact: SAME_FACT, isPossibleDuplicate: true }} />,
    );
    const first = await axe.run(container, WCAG_22_AA);
    await save();
    await screen.findByRole('alert');
    const refused = await axe.run(container, WCAG_22_AA);

    expect([...first.violations, ...refused.violations]).toStrictEqual([]);
  });
});

describe('two players in one form', () => {
  it('[DET-13] keeps their fields apart and names each in the errors', async () => {
    const sent: (string | undefined)[] = [];
    const respond: Sent = (formData) => {
      const results = [
        ['a', PLAYER],
        ['b', 'Dorian Pike'],
      ].map(([key = '', playerName = '']) =>
        classificationChoiceOf(formData, key, {
          typeIds: TYPE_IDS,
          offersNoEvent: true,
          playerName,
        }),
      );
      sent.push(...results.map((result) => (result.ok ? result.value.kind : undefined)));
      return Object.fromEntries(
        results.flatMap((result) => (result.ok ? [] : Object.entries(result.error))),
      );
    };
    render(
      <Around respond={respond}>
        {['a', 'b'].map((key) => (
          <ClassificationTypeField
            key={key}
            fieldKey={key}
            playerName={key === 'a' ? PLAYER : 'Dorian Pike'}
            types={TYPES}
            offersNoEvent
            defaultValue={null}
          />
        ))}
      </Around>,
    );

    await save();

    const summary = await screen.findByRole('alert');
    expect(
      within(summary)
        .getAllByRole('link')
        .map((link) => link.textContent),
    ).toStrictEqual([
      'Choose what the article reports about Ansel Varga from the list.',
      'Choose what the article reports about Dorian Pike from the list.',
    ]);

    await userEvent.selectOptions(screen.getByRole('combobox', { name: TYPE_LABEL }), 'no_event');
    await save();

    await waitFor(() => {
      expect(sent).toStrictEqual([undefined, undefined, 'no_event', undefined]);
    });
  });
});
