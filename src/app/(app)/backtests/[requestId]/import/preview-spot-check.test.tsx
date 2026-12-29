import { render, screen, waitFor, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import axe from 'axe-core';
import { describe, expect, it } from 'vitest';

import { Button, Form } from '@/lib/ui';

import { InconsistentSource, PreviewSpotCheck } from './preview-spot-check';

import type { AcceptedEvent, CheckedSource, ExchangeDate } from '@/lib/ai-exchange';
import type { PreviewEvent, SampledSource, SourceVerdict, SpotCheck } from '@/lib/imports';

// The WCAG 2.2 A and AA rules, as the end-to-end watch runs them (CL-IHM-08).
const WCAG_22_AA = { runOnly: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'] };
const ZONE = 'America/New_York';
const DAY: ExchangeDate = { kind: 'date', on: '2021-01-13' };
// 01:30 UTC on 6 March, still the evening of 5 March in New York.
const EVENING: ExchangeDate = {
  kind: 'instant',
  on: '2021-03-06',
  at: Date.UTC(2021, 2, 6, 1, 30),
  offsetMinutes: 0,
};
const UNREADABLE = 'https://press.example:99999/article';
const CORRECT_FIRST =
  'A source is inconsistent with its event: correct the result before you save it.';

const source = (position: number, url: string): CheckedSource => ({
  position,
  url,
  cleanedUrl: url,
  outlet: undefined,
  title: undefined,
  publicationDate: DAY,
  dateWarning: undefined,
});

function eventToAdd(
  position: number,
  facts: Pick<AcceptedEvent, 'publicDate' | 'description' | 'sources'>,
): PreviewEvent {
  return {
    position,
    outcome: 'added',
    eventTypeId: 'media-storm',
    event: {
      type: { kind: 'type', typeId: 'media-storm', sheetVersion: 1, toRequalify: false },
      ...facts,
      context: { injuryReturn: 'unknown', gameStakes: 'unknown', detail: undefined },
      researchConfidence: 'high',
      unverifiedNote: undefined,
    },
    warnings: [],
    keptDistinctFrom: null,
    possibleDuplicates: [],
    flagged: false,
    precedence: 'to_verify',
    season: { kind: 'season', season: '2020-21' },
  };
}

// Event 2 lost its first source: the position of the others is not their rank in the list.
const EVENTS: readonly PreviewEvent[] = [
  { position: 1, outcome: 'ignored', reason: 'type_not_requested' },
  eventToAdd(2, {
    publicDate: DAY,
    description: 'Player A is <b>criticized</b> after a public remark.',
    sources: [source(2, 'https://press.example/second'), source(3, 'https://press.example/third')],
  }),
  eventToAdd(4, {
    publicDate: EVENING,
    description: 'Player A announces a personal decision.',
    sources: [source(1, 'https://press.example/first')],
  }),
];
const SAMPLE: readonly SampledSource[] = [
  { position: 2, sourcePosition: 2 },
  { position: 2, sourcePosition: 3 },
  { position: 4, sourcePosition: 1 },
];

const spotCheck = (
  sample: readonly SampledSource[],
  verdicts: readonly SourceVerdict[] = [],
): SpotCheck => ({ sample, verdicts, inconsistentPositions: [], recommendsCorrection: false });

/** The spot check inside a form, and `submit`, which sends the form and gives the entries that its action receives. */
function shown(check: SpotCheck, events: readonly PreviewEvent[] = EVENTS) {
  type Entries = readonly (readonly [string, FormDataEntryValue])[];
  const user = userEvent.setup();
  const received: Entries[] = [];
  const { container } = render(
    <Form
      action={(data) => {
        received.push([...data]);
      }}
      errorSummaryTitle="Errors"
    >
      <PreviewSpotCheck
        spotCheck={check}
        events={events}
        timeZone={ZONE}
        verdictName={({ position, sourcePosition }) =>
          `v-${String(position)}-${String(sourcePosition)}`
        }
      />
      <Button type="submit" label="Send" />
    </Form>,
  );
  return {
    user,
    submit: async (): Promise<Entries | undefined> => {
      const before = received.length;
      await user.click(screen.getByRole('button', { name: 'Send' }));
      await waitFor(() => {
        expect(received).toHaveLength(before + 1);
      });
      return received.at(-1);
    },
    violations: async (): Promise<readonly unknown[]> => {
      const results = await axe.run(container, WCAG_22_AA);
      return results.violations;
    },
  };
}

const items = (): readonly HTMLElement[] => screen.getAllByRole('listitem');

describe('the spot check of a preview', () => {
  it('[IMP-23] lists each drawn source in order, found by its position, with its event and its link', async () => {
    const { violations } = shown(spotCheck(SAMPLE));

    expect(screen.getByRole('heading', { name: 'Spot check' })).toBeVisible();
    expect(
      items().map((item) => [
        within(item).getByText(/^Event /u).textContent,
        within(item).getByRole('link').textContent,
        within(item).getByRole('link').getAttribute('href'),
      ]),
    ).toStrictEqual([
      ['Event 2, source 2', 'Open source 2 of event 2', 'https://press.example/second'],
      ['Event 2, source 3', 'Open source 3 of event 2', 'https://press.example/third'],
      ['Event 4, source 1', 'Open source 1 of event 4', 'https://press.example/first'],
    ]);
    await expect(violations()).resolves.toStrictEqual([]);
  });

  it("[IMP-23] writes a date alone as it is, and an instant in the owner's zone", () => {
    shown(spotCheck(SAMPLE));

    const [first, second, third] = items();

    expect(first).toHaveTextContent(/^Wednesday 13 January 2021Player A/u);
    expect(second).toHaveTextContent(/^Wednesday 13 January 2021Player A/u);
    expect(third).toHaveTextContent(/^Friday 5 March 2021, 20:30 New York timePlayer A/u);
  });

  it('[IMP-16] shows a description in full as plain text, and opens a link only in a new tab', () => {
    shown(spotCheck(SAMPLE));

    expect(
      screen.getAllByText('Player A is <b>criticized</b> after a public remark.'),
    ).toHaveLength(2);
    for (const link of screen.getAllByRole('link')) {
      expect(link).toHaveAttribute('target', '_blank');
      expect(link).toHaveAttribute('rel', 'noopener noreferrer');
    }
  });

  it('[IMP-23] offers the three verdicts, none chosen, says that they are optional and sends none', async () => {
    const { user, submit } = shown(spotCheck(SAMPLE));
    const groups = screen.getAllByRole('radiogroup');

    expect(
      groups.map((group) =>
        within(group)
          .getAllByRole<HTMLInputElement>('radio')
          .map((radio) => radio.labels?.[0]?.textContent),
      ),
    ).toStrictEqual(SAMPLE.map(() => ['Consistent', 'Inconsistent', 'Inaccessible']));
    expect(
      screen.getByText(
        'Optional: open these sources and say whether each is consistent with its event. You can save without it.',
      ),
    ).toBeVisible();
    for (const group of groups) {
      expect(group).not.toBeRequired();
    }
    await expect(submit()).resolves.toStrictEqual([]);

    const last = screen.getByRole('radiogroup', { name: 'Event 4, source 1' });
    await user.click(within(last).getByRole('radio', { name: 'Inaccessible' }));

    await expect(submit()).resolves.toStrictEqual([['v-4-1', 'inaccessible']]);
  });

  it('[IMP-23] keeps each verdict given, on its own source, until the owner changes it', async () => {
    const { user, submit, violations } = shown(
      spotCheck(SAMPLE, [
        { position: 2, sourcePosition: 3, verdict: 'inconsistent' },
        { position: 4, sourcePosition: 1, verdict: 'consistent' },
      ]),
    );

    await expect(submit()).resolves.toStrictEqual([
      ['v-2-3', 'inconsistent'],
      ['v-4-1', 'consistent'],
    ]);
    await expect(violations()).resolves.toStrictEqual([]);

    const changed = screen.getByRole('radiogroup', { name: 'Event 2, source 3' });
    await user.click(within(changed).getByRole('radio', { name: 'Consistent' }));

    await expect(submit()).resolves.toStrictEqual([
      ['v-2-3', 'consistent'],
      ['v-4-1', 'consistent'],
    ]);
  });

  it('[IMP-23] keeps a verdict on the event it was given for, when the same source of another is drawn', async () => {
    const { submit } = shown(
      spotCheck(
        [
          { position: 1, sourcePosition: 1 },
          { position: 2, sourcePosition: 1 },
        ],
        [{ position: 2, sourcePosition: 1, verdict: 'inconsistent' }],
      ),
      [
        eventToAdd(1, {
          publicDate: DAY,
          description: 'Player A changes agents.',
          sources: [source(1, 'https://press.example/agents')],
        }),
        eventToAdd(2, {
          publicDate: DAY,
          description: 'Player A announces a personal decision.',
          sources: [source(1, 'https://press.example/decision')],
        }),
      ],
    );

    expect(
      within(screen.getByRole('radiogroup', { name: 'Event 2, source 1' })).getByRole('radio', {
        name: 'Inconsistent',
      }),
    ).toBeChecked();
    await expect(submit()).resolves.toStrictEqual([['v-2-1', 'inconsistent']]);
  });

  it('[IMP-23] recommends correcting the result while a source is inconsistent', async () => {
    const { violations } = shown({ ...spotCheck(SAMPLE), recommendsCorrection: true });

    expect(screen.getByRole('status')).toHaveTextContent(CORRECT_FIRST);
    await expect(violations()).resolves.toStrictEqual([]);
  });

  it('[IMP-23] recommends no correction while no source is inconsistent', () => {
    shown(spotCheck(SAMPLE));

    expect(screen.queryByText(CORRECT_FIRST)).not.toBeInTheDocument();
  });

  it('[IMP-23] shows and sends nothing when no source was drawn', async () => {
    const { submit } = shown(spotCheck([]));

    expect(screen.queryByRole('heading')).not.toBeInTheDocument();
    expect(screen.queryByRole('radiogroup')).not.toBeInTheDocument();
    await expect(submit()).resolves.toStrictEqual([]);
  });

  it('[IMP-23] writes as text an address that no link can be made of, and still takes its verdict', async () => {
    const { user, submit, violations } = shown(spotCheck([{ position: 1, sourcePosition: 1 }]), [
      eventToAdd(1, {
        publicDate: DAY,
        description: 'Player A changes agents.',
        sources: [source(1, UNREADABLE)],
      }),
    ]);

    expect(screen.queryByRole('link')).not.toBeInTheDocument();
    expect(screen.getByText(`This address cannot be opened: ${UNREADABLE}`)).toBeVisible();
    await expect(violations()).resolves.toStrictEqual([]);

    await user.click(screen.getByRole('radio', { name: 'Inaccessible' }));

    await expect(submit()).resolves.toStrictEqual([['v-1-1', 'inaccessible']]);
  });

  it.each([
    ['an event that the preview does not hold', { position: 3, sourcePosition: 1 }],
    ['an event that is ignored', { position: 1, sourcePosition: 1 }],
    ['a source that was dropped', { position: 2, sourcePosition: 1 }],
  ])('throws on a drawn source of %s, which is a bug', (_, drawn) => {
    expect(() => shown(spotCheck([drawn]))).toThrow(
      `The preview holds no source 1 of event ${String(drawn.position)}, which its spot check drew.`,
    );
  });
});

describe('the mark of an event with an inconsistent source', () => {
  it('[IMP-23] [IHM-61] is written in words', async () => {
    const { container } = render(<InconsistentSource />);

    expect(screen.getByText('Inconsistent source')).toBeVisible();
    await expect(axe.run(container, WCAG_22_AA)).resolves.toHaveProperty('violations', []);
  });
});
