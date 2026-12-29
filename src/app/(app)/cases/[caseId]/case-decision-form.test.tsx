import { act, render, screen, waitFor, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import axe from 'axe-core';
import { asc, eq } from 'drizzle-orm';
import { describe, expect, it, onTestFinished, vi } from 'vitest';

import {
  caseReviewFlags,
  cases,
  createTestDatabase,
  recalculationJobs,
  serveTestDatabase,
  transaction,
} from '@/lib/db';
import { acknowledgeReviewFlag, excludeCase } from '@/lib/sensitivity';
import { applySeed, DATABASE_TEST_TIMEOUT_MS } from '@/lib/testing';
import { fixedClock, installFakeClock, toEpochMs } from '@/lib/time';
import { assertNoBettingWords } from '@/lib/wording';

import { CaseBlock } from './case-block';
import { CaseDecisionForm, ReviewFlagForms } from './case-decision-form';

import type { CaseDecisionState, CaseDecisionTarget, ReviewFlagTarget } from './case-block-actions';
import type { DecisionKind } from './case-decision-fields';
import type { Database } from '@/lib/db';
import type { ActionState } from '@/lib/result';

// The WCAG 2.2 A and AA rules, as the end-to-end watch runs them (CL-IHM-08).
const WCAG_22_AA = { runOnly: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'] };
const CASE_ID = 41;
const VERSION = 3;
const IDLE: CaseDecisionState = { status: 'idle' };
const EXCLUDE = 'Exclude the case';
const REINSTATE = 'Reinstate the case';
const KEEP = 'Keep as it is';
const RECALCULATING = 'Recalculation in progress';
const NO_PERFORMANCE =
  'No reason concerns his performance: a case is never excluded or reinstated because of how he played.';
const NO_DECISION =
  'No decision is possible on this case as it stands: only a measured case can be excluded, and only an excluded one reinstated.';
const OFFLINE_REASON = 'Unavailable offline: connect to the internet to do this.';
const COMMENT_MISSING = 'Write a comment: this reason requires one.';
const EXCLUDED: CaseDecisionState = { status: 'succeeded', message: 'The case is excluded.' };
const CHANGED: CaseDecisionState = {
  status: 'changed_elsewhere',
  message: 'This changed on another device.',
  current: {
    version: 5,
    facts: [
      ['Status', 'Measured'],
      ['Manual decision', 'Reinstate'],
    ],
  },
};
const NEW_TEAM = 'First game with a new team';
const EJECTED = 'Ejected during the game';
// Friday 20 November 2026, 09:00 Paris time.
const AT = toEpochMs(Date.UTC(2026, 10, 20, 8));
const OTHER_PLAYER = '9b0f6f0e-5c0b-4d43-9a3e-0d7d2f6b1c11';

/** `value`, which the test expects to be there. */
function present<T>(value: T | null | undefined): T {
  if (value === null || value === undefined) {
    throw new Error('Expected a value.');
  }
  return value;
}

/** The device losing or finding its connection, as the browser says it. */
function connection(isOnline: boolean): void {
  vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(isOnline);
  act(() => {
    globalThis.dispatchEvent(new Event(isOnline ? 'online' : 'offline'));
  });
}

/** Checks that `element` breaks no WCAG 2.2 AA rule and holds no betting word (CL-IHM-08, IHM-04). */
async function expectSound(element: HTMLElement): Promise<void> {
  const results = await axe.run(element, WCAG_22_AA);
  expect(results.violations).toStrictEqual([]);
  assertNoBettingWords(element.textContent);
}

/** The decision form of the case, whose action answers with each of `answers` in turn, and what it received. */
function decisionForm(kind: DecisionKind, answers: readonly CaseDecisionState[] = []) {
  const sent: { target: CaseDecisionTarget; fields: Readonly<Record<string, unknown>> }[] = [];
  const action = async (target: CaseDecisionTarget, data: FormData) => {
    sent.push({ target, fields: Object.fromEntries(data) });
    await Promise.resolve();
    return answers[sent.length - 1] ?? IDLE;
  };
  const at = (shown: DecisionKind, version: number) => (
    <CaseDecisionForm action={action} caseId={CASE_ID} kind={shown} version={version} />
  );
  const view = render(at(kind, VERSION));
  return {
    container: view.container,
    sent,
    readAgain: (shown: DecisionKind, version: number) => {
      view.rerender(at(shown, version));
    },
  };
}

const reasonsShown = () =>
  within(screen.getByRole('radiogroup', { name: 'Reason' }))
    .getAllByRole('radio')
    .map((radio) =>
      radio instanceof HTMLInputElement ? present(radio.labels)[0]?.textContent : '',
    );
const comment = () => screen.getByRole('textbox', { name: 'Comment' });
const button = (name: string) => screen.getByRole('button', { name });

/** "Keep as it is" on the flag labeled `flag`. */
const keep = (flag: string) =>
  within(screen.getByRole('group', { name: flag })).getByRole('button', { name: KEEP });

/** A served database with the paused player of five valid cases, and the first of them. */
async function servedCase(): Promise<Readonly<{ db: Database; row: typeof cases.$inferSelect }>> {
  onTestFinished(installFakeClock(fixedClock(AT)));
  const database = await createTestDatabase();
  onTestFinished(database.close);
  onTestFinished(serveTestDatabase(database));
  const { db } = database;
  const seeded = await applySeed(db, {
    scenarios: ['own-player-with-cases'],
    instance: '188785e9f1',
  });
  expect(seeded.ok).toBe(true);
  const [row] = await db.select().from(cases).orderBy(asc(cases.id));
  return { db, row: present(row) };
}

/** The block of case `caseId`, rendered as the page renders it, in place of the one shown before. */
async function openCase(caseId: number): Promise<HTMLElement> {
  document.body.replaceChildren();
  const { container } = render(await CaseBlock({ caseId: String(caseId) }));
  return container;
}

/** Excludes the case of `row`, whose recalculation then waits for its run (SEN-17). */
async function excludeNow(row: typeof cases.$inferSelect): Promise<void> {
  const { id, rowVersion } = row;
  const decision = { reason: 'playing_time', comment: '', expectedVersion: rowVersion };
  const decided = await transaction(async (tx) => excludeCase(tx, id, decision));
  expect(decided.ok).toBe(true);
}

describe('CaseDecisionForm', () => {
  it.each<[DecisionKind, string, readonly string[], string]>([
    [
      'exclude',
      EXCLUDE,
      [
        'Playing time',
        'Return from injury',
        'Unusual stakes',
        'Opponent strength',
        'Other confounding factor',
      ],
      'Required for the reason "Other confounding factor": say in a few words why.',
    ],
    [
      'reinstate',
      REINSTATE,
      ['Incorrect context indication', 'Criterion unsuited to this case'],
      'Required for the reason "Criterion unsuited to this case": say in a few words why.',
    ],
  ])(
    '[CA-IHM-21] [SEN-17] [IHM-25] offers to %s with the reasons of that decision alone, says that none concerns performance and which one requires a comment',
    async (...[kind, submit, reasons, hint]) => {
      const { container } = decisionForm(kind);

      expect(reasonsShown()).toStrictEqual(reasons);
      const group = screen.getByRole('radiogroup', { name: 'Reason' });
      expect(group).toBeRequired();
      expect(group).toHaveAccessibleDescription(NO_PERFORMANCE);
      expect(comment()).toHaveAccessibleDescription(hint);
      expect(screen.getAllByRole('button').map((shown) => shown.textContent)).toStrictEqual([
        submit,
      ]);
      await expectSound(container);
    },
  );

  it('[SEN-17] [CL-IHM-18] sends the case, the decision, the version shown, the reason and the comment', async () => {
    const user = userEvent.setup();
    const { sent } = decisionForm('exclude', [EXCLUDED]);

    await user.click(screen.getByRole('radio', { name: 'Other confounding factor' }));
    await user.type(comment(), 'A family matter.');
    await user.click(button(EXCLUDE));

    await screen.findByText('The case is excluded.');
    expect(sent).toStrictEqual([
      {
        target: { caseId: CASE_ID, kind: 'exclude', expectedVersion: VERSION },
        fields: { reason: 'other_confounding_factor', comment: 'A family matter.' },
      },
    ]);
  });

  it('[IHM-62] [SEN-17] keeps the input of a refused decision, with the error beside the comment and in the summary', async () => {
    const user = userEvent.setup();
    const { container } = decisionForm('exclude', [
      {
        status: 'failed',
        message: COMMENT_MISSING,
        fieldErrors: { comment: [COMMENT_MISSING] },
      },
    ]);

    await user.click(screen.getByRole('radio', { name: 'Other confounding factor' }));
    await user.type(comment(), '  ');
    await user.click(button(EXCLUDE));

    const summary = await screen.findByRole('alert', { name: 'The case was not excluded' });
    expect(within(summary).getByRole('link', { name: COMMENT_MISSING })).toBeVisible();
    expect(comment()).toBeInvalid();
    expect(comment()).toHaveValue('  ');
    expect(screen.getByRole('radio', { name: 'Other confounding factor' })).toBeChecked();
    await expectSound(container);
  });

  it('[CL-IHM-34] says in the summary what refuses the whole decision, under the title of that decision', async () => {
    const user = userEvent.setup();
    const message = 'The status of this case is now "Measured".';
    decisionForm('reinstate', [{ status: 'failed', message, fieldErrors: {} }]);

    await user.click(screen.getByRole('radio', { name: 'Incorrect context indication' }));
    await user.click(button(REINSTATE));

    const summary = await screen.findByRole('alert', { name: 'The case was not reinstated' });
    expect(within(summary).getByText(message)).toBeVisible();
    expect(within(summary).queryAllByRole('link')).toStrictEqual([]);
  });

  it('[CL-IHM-18] shows the case as it now stands after a change elsewhere, keeps the input, and decides next on that version', async () => {
    const user = userEvent.setup();
    const { container, sent } = decisionForm('exclude', [CHANGED, EXCLUDED]);

    await user.click(screen.getByRole('radio', { name: 'Playing time' }));
    await user.type(comment(), 'Foul trouble.');
    await user.click(button(EXCLUDE));

    await screen.findByText('This changed on another device.');
    const facts = [...screen.getAllByRole('term'), ...screen.getAllByRole('definition')];
    expect(facts.map((fact) => fact.textContent)).toStrictEqual([
      'Status',
      'Manual decision',
      'Measured',
      'Reinstate',
    ]);
    expect(screen.getByRole('radio', { name: 'Playing time' })).toBeChecked();
    expect(comment()).toHaveValue('Foul trouble.');
    await expectSound(container);

    await user.click(button(EXCLUDE));

    await screen.findByText('The case is excluded.');
    expect(screen.queryByText('This changed on another device.')).not.toBeInTheDocument();
    expect(sent.map(({ target }) => target.expectedVersion)).toStrictEqual([VERSION, 5]);
  });

  it('[SEN-17] [CL-IHM-18] after a decision, keeps its answer readable, empties the fields and offers the opposite one', async () => {
    const user = userEvent.setup();
    const { container, readAgain } = decisionForm('exclude', [EXCLUDED]);

    await user.click(screen.getByRole('radio', { name: 'Unusual stakes' }));
    await user.type(comment(), 'A final.');
    await user.click(button(EXCLUDE));
    await screen.findByText('The case is excluded.');
    readAgain('reinstate', VERSION + 1);

    expect(screen.getByText('The case is excluded.')).toBeVisible();
    expect(reasonsShown()).toStrictEqual([
      'Incorrect context indication',
      'Criterion unsuited to this case',
    ]);
    for (const radio of screen.getAllByRole('radio')) {
      expect(radio).not.toBeChecked();
    }
    expect(comment()).toHaveValue('');
    await expectSound(container);
  });

  it('[SEN-17] [CL-IHM-18] takes the opposite decision on the version read again', async () => {
    const user = userEvent.setup();
    const { sent, readAgain } = decisionForm('exclude', [EXCLUDED]);

    await user.click(screen.getByRole('radio', { name: 'Unusual stakes' }));
    await user.click(button(EXCLUDE));
    await screen.findByText('The case is excluded.');
    readAgain('reinstate', VERSION + 1);
    await user.click(screen.getByRole('radio', { name: 'Incorrect context indication' }));
    await user.click(button(REINSTATE));

    await waitFor(() => {
      expect(sent).toHaveLength(2);
    });
    expect(sent[1]).toStrictEqual({
      target: { caseId: CASE_ID, kind: 'reinstate', expectedVersion: VERSION + 1 },
      fields: { reason: 'incorrect_context_indication', comment: '' },
    });
  });

  it('[IHM-58] is unavailable offline, says why, and comes back with the connection', async () => {
    const { container } = decisionForm('exclude');
    connection(false);

    expect(button(EXCLUDE)).toBeDisabled();
    expect(screen.getByText(OFFLINE_REASON)).toBeVisible();
    await expectSound(container);

    connection(true);
    expect(button(EXCLUDE)).toBeEnabled();
  });
});

describe('ReviewFlagForms', () => {
  const FLAGS = [
    { id: 7, label: NEW_TEAM },
    { id: 9, label: EJECTED },
  ] as const;

  /** The forms of FLAGS, whose action answers with `answer`, and what it received. */
  function flagForms(answer: ActionState) {
    const action = vi
      .fn<(target: ReviewFlagTarget) => Promise<ActionState>>()
      .mockResolvedValue(answer);
    const of = (flags: readonly (typeof FLAGS)[number][]) => (
      <ReviewFlagForms action={action} caseId={CASE_ID} flags={flags} />
    );
    const view = render(of(FLAGS));
    return {
      container: view.container,
      action,
      readAgain: (flags: readonly (typeof FLAGS)[number][]) => {
        view.rerender(of(flags));
      },
    };
  }

  it('[SEN-16] [CL-SEN-11] offers to keep the case as it is on each flag, and says so once the last is gone', async () => {
    const user = userEvent.setup();
    const { container, action, readAgain } = flagForms({
      status: 'succeeded',
      message: 'The case is kept.',
    });
    expect(
      screen.getAllByRole('group').map((group) => group.getAttribute('aria-label')),
    ).toStrictEqual([NEW_TEAM, EJECTED]);
    await expectSound(container);

    await user.click(keep(EJECTED));

    await screen.findByText('The case is kept.');
    expect(action.mock.calls).toStrictEqual([[{ caseId: CASE_ID, flagId: 9 }]]);
    readAgain([]);
    expect(screen.getByText('The case is kept.')).toBeVisible();
    expect(screen.queryByRole('button', { name: KEEP })).not.toBeInTheDocument();
    await expectSound(container);
  });

  it('[CL-IHM-19] shows a refusal on the flag it concerns alone', async () => {
    const user = userEvent.setup();
    const { container } = flagForms({
      status: 'failed',
      message: 'This item no longer exists',
      fieldErrors: {},
    });

    await user.click(keep(EJECTED));

    const alert = await screen.findByRole('alert', { name: 'The case was not kept as it is' });
    expect(alert).toHaveTextContent('This item no longer exists');
    expect(screen.getByRole('group', { name: EJECTED })).toContainElement(alert);
    expect(screen.getAllByRole('alert')).toHaveLength(1);
    await expectSound(container);
  });

  it('[SEN-16] shows nothing on a case without a flag to look at', () => {
    const { container } = render(<ReviewFlagForms action={vi.fn()} caseId={CASE_ID} flags={[]} />);

    expect(container).toBeEmptyDOMElement();
  });

  it('[IHM-58] is unavailable offline, and says why', () => {
    flagForms(IDLE);
    connection(false);

    expect(keep(NEW_TEAM)).toBeDisabled();
    expect(
      within(screen.getByRole('group', { name: NEW_TEAM })).getByText(OFFLINE_REASON),
    ).toBeVisible();
    connection(true);
  });
});

describe('the decisions of the case block', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  it('[SEN-17] offers the exclusion of a measured case, without a notice', async () => {
    const { row } = await servedCase();
    const container = await openCase(row.id);

    const card = screen.getByRole('region', { name: 'Your decision' });
    expect(within(card).getByRole('button', { name: EXCLUDE })).toBeVisible();
    expect(within(card).queryByText(NO_DECISION)).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: REINSTATE })).not.toBeInTheDocument();
    expect(screen.queryByText(RECALCULATING)).not.toBeInTheDocument();
    await expectSound(container);
  });

  it('[SEN-17] [CL-SEN-16] offers the reinstatement as soon as the case is excluded, with the notice until its job is over', async () => {
    const { db, row } = await servedCase();
    await excludeNow(row);
    const container = await openCase(row.id);

    expect(button(REINSTATE)).toBeVisible();
    expect(screen.queryByRole('button', { name: EXCLUDE })).not.toBeInTheDocument();
    expect(screen.getByText(RECALCULATING)).toBeVisible();
    await expectSound(container);

    await db.delete(recalculationJobs).where(eq(recalculationJobs.cause, 'manual_decision'));
    await openCase(row.id);
    expect(screen.queryByText(RECALCULATING)).not.toBeInTheDocument();
  });

  it('[CL-SEN-16] shows the notice for a job of its player, not for one of another player and another type', async () => {
    const { db, row } = await servedCase();
    const job = { cause: 'recalculation', recordedAt: new Date(AT) } as const;
    const change = { ...job, scope: 'event_or_case_change' } as const;

    await db
      .insert(recalculationJobs)
      .values({ ...change, playerIds: [OTHER_PLAYER], eventTypeIds: ['another-type'] });
    await openCase(row.id);
    expect(screen.queryByText(RECALCULATING)).not.toBeInTheDocument();

    await db
      .insert(recalculationJobs)
      .values({ ...change, playerIds: [row.playerId], eventTypeIds: [row.eventTypeId] });
    await openCase(row.id);
    expect(screen.getByText(RECALCULATING)).toBeVisible();
  });

  it.each([
    ['not measurable', { status: 'not_measurable', statusReason: 'box_score_incomplete' }],
    ['awaiting its game', { status: 'awaiting_game', statusReason: 'game_not_played_yet' }],
  ] as const)(
    '[SEN-17] [IHM-25] [CL-SEN-16] offers no decision on a case %s, says why, and still says that its profile is recalculated',
    async (_name, state) => {
      const { db, row } = await servedCase();
      await db.update(cases).set(state).where(eq(cases.id, row.id));
      await db.insert(recalculationJobs).values({ scope: 'full', cause: 'recalculation' });

      const container = await openCase(row.id);

      const card = screen.getByRole('region', { name: 'Your decision' });
      expect(within(card).getByText(NO_DECISION)).toBeVisible();
      expect(within(card).queryAllByRole('button')).toStrictEqual([]);
      expect(within(card).queryAllByRole('radio')).toStrictEqual([]);
      expect(screen.getByText(RECALCULATING)).toBeVisible();
      await expectSound(container);
    },
  );

  it('[SEN-16] [CL-SEN-11] offers to keep the case as it is on a flag not looked at yet, and keeps the flag on the case once it is', async () => {
    const { db, row } = await servedCase();
    const [flag] = await db
      .insert(caseReviewFlags)
      .values({
        caseId: row.id,
        flag: 'first_game_with_new_team',
        measuredGameId: present(row.measuredGameId),
        raisedAt: new Date(AT),
      })
      .returning({ id: caseReviewFlags.id });
    await openCase(row.id);
    expect(
      within(screen.getByRole('group', { name: NEW_TEAM })).getByRole('button', { name: KEEP }),
    ).toBeVisible();

    const kept = await transaction(async (tx) => acknowledgeReviewFlag(tx, present(flag).id));
    expect(kept.ok).toBe(true);
    await openCase(row.id);

    expect(screen.queryByRole('button', { name: KEEP })).not.toBeInTheDocument();
    expect(screen.getByRole('region', { name: 'Flagged for review' })).toHaveTextContent(NEW_TEAM);
  });
});
