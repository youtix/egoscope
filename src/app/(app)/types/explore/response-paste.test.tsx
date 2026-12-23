import { render, screen, waitFor, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import axe from 'axe-core';
import { IDBFactory } from 'fake-indexeddb';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { draftKey } from '@/lib/device-drafts';
import { fixedClock, formatInstant, installFakeClock, toEpochMs } from '@/lib/time';

import { ResponsePaste } from './response-paste';

import type { ResponseState, ResponseStep, TargetProposal } from './actions';
import type { DraftServer, DraftUpload } from '@/lib/device-drafts';

// The WCAG 2.2 A and AA rules, as the end-to-end watch runs them (CL-IHM-08).
const WCAG_22_AA = { runOnly: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'] };
const START = toEpochMs(Date.UTC(2026, 10, 26, 9, 0));
const ZONE = 'Europe/Paris';
// A limit of 1,000 bytes, so that a file read is ten times that, 10,000 bytes (CL-IMP-27).
const LIMIT_MEGABYTES = 0.001;
const FILE_LIMIT_BYTES = 10_000;
const TOO_LARGE = 'The pasted text is 0.01 MB, over the 0.001 MB limit.';
const RESPONSE =
  '{"format": "egoscope-exploration", "format_version": "1.0", "proposed_types": []}';
const PROPOSAL: TargetProposal = {
  id: 'public-humiliation',
  version: 3,
  sheet: {
    name: 'Public humiliation',
    definition: 'A public mockery of the player.',
    inclusionCriteria: null,
    exclusionCriteria: null,
    datingRule: 'The day of the first report.',
    knownInAdvance: false,
    genericExample: null,
    documentationDifficulty: 'easy',
    cautionNotes: null,
    isIntimateSubject: false,
    coverageThresholdOutlets: null,
    coverageThresholdDays: null,
  },
};
const REWRITTEN: TargetProposal = {
  ...PROPOSAL,
  version: 4,
  sheet: { ...PROPOSAL.sheet, definition: 'A mockery that another device rewrote.' },
};

/** The answer of the form: the preview of a response of no type, beside `proposal`. */
const previewOf = (
  proposal: TargetProposal | null,
  isChangedElsewhere: boolean,
): ResponseState => ({
  target: proposal?.id ?? null,
  previewed: { digest: 'the digest of the text', expectedVersion: proposal?.version ?? null },
  step: {
    kind: 'preview',
    preview: { proposedTypes: [], warnings: [] },
    proposal,
    chosen: [],
    failure: null,
    isChangedElsewhere,
  },
});
const answerOf = (target: string | null, step: ResponseStep): ResponseState => ({
  target,
  previewed: null,
  step,
});

type User = ReturnType<typeof userEvent.setup>;

type FakeServer = {
  held: Map<string, DraftUpload>;
  answers: ResponseState[];
  underWay: number;
  isDiscardRefused: boolean;
  submitted: number;
};

// The server's copies of the drafts, the answers that the form's action gives in turn, the
// calls of the drafts under way, whether the server cannot discard, and the submissions.
const fake = vi.hoisted((): FakeServer => ({
  held: new Map(),
  answers: [],
  underWay: 0,
  isDiscardRefused: false,
  submitted: 0,
}));

/** A call of the drafts, which takes a turn of the event loop as a call over the network does. */
async function overTheNetwork<T>(work: () => T): Promise<T> {
  fake.underWay += 1;
  await new Promise((resolve) => {
    setTimeout(resolve, 0);
  });
  fake.underWay -= 1;
  return work();
}

// The route's draft actions over the copies held, refusing a text over the limit as the server does.
const server: DraftServer = {
  check: async (sent) =>
    overTheNetwork(() => ({
      withdrawnEventCount: 0,
      retentionDays: 7,
      copies: sent.map((target) => ({
        target,
        updatedAt: fake.held.get(draftKey(target))?.updatedAt ?? null,
        requestImported: false,
      })),
    })),
  load: async (target) =>
    overTheNetwork(() => {
      const upload = fake.held.get(draftKey(target));
      return upload === undefined
        ? null
        : { text: upload.text, updatedAt: upload.updatedAt, originDevice: 'Phone' };
    }),
  save: async (upload) =>
    overTheNetwork(() => {
      if (upload.text.length > FILE_LIMIT_BYTES / 10) {
        return { ok: false, error: { kind: 'text_too_large', message: TOO_LARGE } } as const;
      }
      fake.held.set(draftKey(upload.target), upload);
      return {
        ok: true,
        value: { withdrawnEventCount: 0, wasWritten: true, updatedAt: upload.updatedAt },
      } as const;
    }),
  discard: async (target) =>
    overTheNetwork(() => {
      if (fake.isDiscardRefused) {
        throw new Error('The server cannot be reached.');
      }
      fake.held.delete(draftKey(target));
    }),
};

/** The form's action: each submission gets the next answer, or the state it sent. */
async function submit(previous: ResponseState): Promise<ResponseState> {
  fake.submitted += 1;
  await Promise.resolve();
  return fake.answers.shift() ?? previous;
}

/** Shows the response half of the screen for `target`, and the paste area once its draft is read. */
async function open(target: string | null, maxMegabytes = 1): Promise<HTMLElement> {
  render(
    <ResponsePaste
      target={target}
      submit={submit}
      server={server}
      maxMegabytes={maxMegabytes}
      timeZone={ZONE}
    />,
  );
  return screen.findByRole('textbox', { name: 'Pasted text' });
}

/** Pastes the response into the field and checks it. */
async function checkResponse(user: User, field: HTMLElement): Promise<void> {
  await user.click(field);
  await user.paste(RESPONSE);
  await user.click(screen.getByRole('button', { name: 'Check the response' }));
}

describe('ResponsePaste', () => {
  beforeEach(() => {
    fake.held.clear();
    fake.answers.length = 0;
    fake.isDiscardRefused = false;
    fake.submitted = 0;
    const restoreClock = installFakeClock(fixedClock(START));
    vi.stubGlobal('indexedDB', new IDBFactory());
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(true);
    return async () => {
      do {
        await new Promise((resolve) => {
          setTimeout(resolve, 0);
        });
      } while (fake.underWay > 0);
      vi.unstubAllGlobals();
      restoreClock();
    };
  });

  it('[CL-IHM-18] [IHM-15] shows a targeted proposal changed since its preview as it now stands, above the preview', async () => {
    const user = userEvent.setup();
    fake.answers.push(previewOf(PROPOSAL, false), previewOf(REWRITTEN, true));
    const field = await open(PROPOSAL.id);

    await checkResponse(user, field);
    await screen.findByRole('region', { name: 'Public humiliation' });
    const beforeChange = screen.queryAllByText('Changed elsewhere').length;
    await user.click(
      screen.getByRole('button', {
        name: 'Create the ticked proposals and copy the chosen elements',
      }),
    );

    await screen.findByRole('heading', { name: 'Changed elsewhere' });
    const column = screen.getByRole('region', { name: 'Public humiliation' });
    expect([
      beforeChange,
      screen.getAllByRole('heading', { name: 'Current version' }).length,
      screen.getAllByText('A mockery that another device rewrote.').length,
      within(column).queryAllByRole('button', { name: 'Dating rule' }).length,
      screen.getAllByRole('button', { name: 'Dating rule' }).length,
    ]).toStrictEqual([0, 1, 2, 0, 1]);
    expect(
      screen.getByText(
        'This changed on another device or in a scheduled task. Your input is kept below: compare it with the current version, then save again.',
      ),
    ).toBeVisible();
    await expect(axe.run(document.body, WCAG_22_AA)).resolves.toHaveProperty('violations', []);
  });

  it('[IMP-02] [CL-IMP-27] reads a file of up to ten times the limit, refuses one past it, and holds the check of a text over the limit', async () => {
    const user = userEvent.setup();
    const field = await open(null, LIMIT_MEGABYTES);
    const picker = screen.getByLabelText('Choose a text file');

    await user.upload(picker, new File(['x'.repeat(FILE_LIMIT_BYTES + 1)], 'response.json'));
    const refused = await screen.findByText(
      'This file is 0.02 MB, over the 0.001 MB limit: choose a smaller text file.',
    );
    await user.upload(picker, new File(['x'.repeat(FILE_LIMIT_BYTES)], 'response.json'));

    await waitFor(() => {
      expect(field).toHaveValue('x'.repeat(FILE_LIMIT_BYTES));
    });
    expect(refused).toBeInTheDocument();
    await waitFor(() => {
      expect(
        screen.getByRole('button', { name: 'Check the response' }),
      ).toHaveAccessibleDescription(TOO_LARGE);
    });
    // The button says it at once; the server's refusal of the draft comes after its call.
    await waitFor(() => {
      expect(screen.getAllByText(TOO_LARGE)).toHaveLength(2);
    });
    expect(fake.submitted).toBe(0);
  });

  it('[TAX-17] hides the preview of a text changed since its check, and offers the check again', async () => {
    const user = userEvent.setup();
    fake.answers.push(previewOf(null, false));
    const field = await open(null);
    await checkResponse(user, field);
    await screen.findByRole('heading', { name: 'Preview' });

    await user.type(field, ' ');

    expect([
      screen.queryAllByRole('heading', { name: 'Preview' }).length,
      screen.queryAllByRole('button', { name: 'Create the ticked proposals' }).length,
      screen.getAllByRole('button', { name: 'Check the response' }).length,
    ]).toStrictEqual([0, 0, 1]);
  });

  it('[IHM-58] [DSN-32] says that a discard needs the network when the server cannot discard, and keeps the draft', async () => {
    const user = userEvent.setup();
    fake.isDiscardRefused = true;
    const field = await open(null);
    await user.click(field);
    await user.paste(RESPONSE);
    await screen.findByText(`Draft saved at ${formatInstant(START, ZONE, 'short')}`);

    await user.click(screen.getByRole('button', { name: 'Discard draft' }));
    await user.click(
      within(await screen.findByRole('alertdialog')).getByRole('button', {
        name: 'Continue abandoning',
      }),
    );
    await user.click(
      within(
        await screen.findByRole('alertdialog', { name: 'Discard the draft for good?' }),
      ).getByRole('button', { name: 'Discard the draft for good' }),
    );

    expect(
      await screen.findByText(
        'The draft can only be discarded while you are online. Connect, then try again.',
      ),
    ).toBeVisible();
    expect([
      screen.queryAllByText('Preview abandoned: the pasted response is discarded.').length,
      fake.held.has(draftKey({ kind: 'exploration_response', eventTypeId: null })),
    ]).toStrictEqual([0, true]);
    expect(field).toHaveValue(RESPONSE);
  });

  it('[IHM-42] offers no discard and says nothing of an abandon before a draft exists, then says when the draft was saved', async () => {
    const user = userEvent.setup();
    const field = await open(null);
    const before = [
      screen.queryAllByRole('button', { name: 'Discard draft' }).length,
      screen.queryAllByText(/^Draft saved at /u).length,
      screen.queryAllByText('Preview abandoned: the pasted response is discarded.').length,
    ];

    await user.click(field);
    await user.paste(RESPONSE);

    expect(
      await screen.findByText(`Draft saved at ${formatInstant(START, ZONE, 'short')}`),
    ).toBeVisible();
    expect([before, screen.getAllByRole('button', { name: 'Discard draft' }).length]).toStrictEqual(
      [[0, 0, 0], 1],
    );
  });

  it('[TAX-17] says what a confirmation saved: the proposals it created, and the copy of elements only when it made one', async () => {
    const user = userEvent.setup();
    const created = [{ name: 'Locker room feud', href: '/types/locker-room-feud' }] as const;
    fake.answers.push(answerOf(null, { kind: 'created', created, copied: false }));
    const general = await open(null);
    await checkResponse(user, general);
    await screen.findByText('1 proposal created');
    const afterGeneral = [
      screen.getAllByRole('link', { name: 'Locker room feud' }).length,
      screen.queryAllByText('The chosen elements were copied into the proposal.').length,
    ];
    await waitFor(() => {
      expect(general).toHaveValue('');
    });

    fake.answers.push(answerOf(PROPOSAL.id, { kind: 'created', created: [], copied: true }));
    await checkResponse(user, general);

    expect(
      await screen.findByText('The chosen elements were copied into the proposal.'),
    ).toBeVisible();
    expect([afterGeneral, screen.queryAllByText(/proposals? created$/u).length]).toStrictEqual([
      [1, 0],
      0,
    ]);
  });
});
