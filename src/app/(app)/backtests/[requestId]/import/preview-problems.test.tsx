import { render, screen, waitFor, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';

import { toEpochMs } from '@/lib/time';

import {
  BlockingErrors,
  CorrectionMessage,
  RecoveryNotice,
  RequestOffer,
  ResultWarnings,
} from './preview-problems';

import type { ImportPaths } from './preview-problems';
import type { MessageContext, TruncationRecovery } from '@/lib/ai-exchange';
import type { TieOffer } from '@/lib/imports';

const CONTEXT: MessageContext = { writeCount: String, maxSourceLeadDays: 1 };
const PARIS = 'Europe/Paris';
const IMPORT_PATHS: ImportPaths = { 7: '/backtests/7/import', 9: '/backtests/9/import' };
const PERIOD = { startOn: '2019-10-23', endOn: '2021-01-13' };
const GET_THE_REST = 'To get the rest instead, copy the correction message for the AI.';
const CORRECTION = 'Correction request for an Egoscope backtest result\n\n1. Event 4 — public_date';

/** What a recovery says, cut during its events with both lists lost unless told otherwise. */
const recovered = (changes: Partial<TruncationRecovery> = {}): TruncationRecovery => ({
  truncationRecovered: true,
  recoveredEventCount: 37,
  retainedCoverageEmpty: false,
  lostLists: ['unverified_leads', 'limitations'],
  eventsListComplete: false,
  ...changes,
});

/** Renders an offer with the addresses of requests 7 and 9. */
function renderOffer(offer: TieOffer): void {
  render(<RequestOffer offer={offer} importPaths={IMPORT_PATHS} timeZone={PARIS} />);
}

describe('the recovery notice of a cut result', () => {
  it.each([
    {
      name: 'cut during its 38th event',
      recovery: recovered(),
      notice: `The answer stops during event 38. 37 complete events can be recovered: the covered period then ends on Wed 13 Jan 2021, and the leads and limitations are lost. ${GET_THE_REST}`,
    },
    {
      name: 'cut during its second event, its limitations written before the events',
      recovery: recovered({ recoveredEventCount: 1, lostLists: ['unverified_leads'] }),
      notice: `The answer stops during event 2. 1 complete event can be recovered: the covered period then ends on Wed 13 Jan 2021, and the leads are lost. ${GET_THE_REST}`,
    },
    {
      name: 'cut during its events, both lists written before them',
      recovery: recovered({ lostLists: [] }),
      notice: `The answer stops during event 38. 37 complete events can be recovered: the covered period then ends on Wed 13 Jan 2021, and nothing else is lost. ${GET_THE_REST}`,
    },
    {
      name: 'cut after its events, in its limitations',
      recovery: recovered({ eventsListComplete: true, lostLists: ['limitations'] }),
      notice: `The answer stops after its events. Its 37 events are all complete and can be recovered: the covered period stays as declared, and the limitations are lost. ${GET_THE_REST}`,
    },
    {
      name: 'cut after both lists',
      recovery: recovered({ eventsListComplete: true, lostLists: [] }),
      notice:
        'The answer stops after its events. Its 37 events are all complete and can be recovered: the covered period stays as declared, and nothing is lost.',
    },
  ])(
    '[IMP-05] [CL-IMP-18] [CA-IMP-04] says what is recovered and lost of a result $name',
    ({ recovery, notice }) => {
      render(<RecoveryNotice recovery={recovery} coveredPeriod={PERIOD} />);

      expect(screen.getByRole('status')).toHaveTextContent(notice);
    },
  );
});

describe('the problems of the whole result', () => {
  it('[IHM-29] [IMP-20] says each blocking error with its place, what is wrong and how to fix it', () => {
    render(
      <BlockingErrors
        errors={[
          { kind: 'covered_types_invalid' },
          { kind: 'syntax_error', path: ['events', 3, 'sources'] },
        ]}
        context={CONTEXT}
      />,
    );

    expect(screen.getAllByRole('alert').map((alert) => alert.textContent)).toStrictEqual([
      'The covered types are missing or hold none of the requested types. Copy the correction message and send it to the AI.',
      'The result has a JSON syntax error around event 4. Copy the correction message and send it to the AI.',
    ]);
  });

  it('[IHM-29] [IMP-20] words the warnings of a preview, a type outside the request and a lead by its place', () => {
    render(
      <ResultWarnings
        warnings={[
          { kind: 'declared_type_not_requested', detail: ['media-storm'] },
          { kind: 'lead_ignored', detail: 2 },
        ]}
        context={CONTEXT}
        isOpen
      />,
    );

    expect(screen.getByText('2 warnings on the whole result')).toBeVisible();
    expect(screen.getAllByRole('listitem').map((item) => item.textContent)).toStrictEqual([
      'The result declares as covered a type that the request does not hold: media-storm. Nothing to correct: that type is ignored.',
      'Lead 2: this lead is incomplete or too long, and is ignored. Nothing to correct.',
    ]);
    expect(screen.getAllByRole('listitem')[0]).toBeVisible();
  });

  it('[IMP-22] folds the warnings behind their count unless told to open them', () => {
    render(<ResultWarnings warnings={[{ kind: 'version_normalized' }]} context={CONTEXT} />);

    expect(screen.getByText('1 warning on the whole result')).toBeVisible();
    expect(
      screen.getByText(/^The format version is written in another form and read as 1\.0\./u),
    ).not.toBeVisible();
  });
});

describe('what the owner may open instead of a result for another request', () => {
  it('[IMP-07] [CA-IMP-03] links to the import screen of the request that the reference designates', () => {
    renderOffer({ kind: 'open_request', requestId: 9, reference: 'REQ-2026-0009' });

    expect(screen.getByRole('link', { name: 'Open request REQ-2026-0009' })).toHaveAttribute(
      'href',
      '/backtests/9/import',
    );
  });

  it('[IMP-07] [CL-IMP-32] lists the requests of the other player with their status and their creation date in the zone of the owner', () => {
    const request = { kind: 'initial', trigger: 'manual_action', origin: 'manual' } as const;
    renderOffer({
      kind: 'open_player_requests',
      playerId: '8b2e4f6a-1c3d-4a5b-9e7f-0a1b2c3d4e5f',
      requests: [
        {
          ...request,
          id: 9,
          reference: 'REQ-2026-0009',
          status: 'to_do',
          // 00:30 on 18 November in Paris.
          createdAt: toEpochMs(Date.UTC(2026, 10, 17, 23, 30)),
        },
        {
          ...request,
          id: 7,
          reference: 'REQ-2026-0007',
          status: 'imported',
          createdAt: toEpochMs(Date.UTC(2026, 9, 1, 9)),
        },
      ],
    });
    const items = screen.getAllByRole('listitem');

    expect(items.map((item) => item.textContent)).toStrictEqual([
      'Open request REQ-2026-0009To doCreated on Wed 18 Nov 2026',
      'Open request REQ-2026-0007ImportedCreated on Thu 1 Oct 2026',
    ]);
    expect(items.map((item) => within(item).getByRole('link').getAttribute('href'))).toStrictEqual([
      '/backtests/9/import',
      '/backtests/7/import',
    ]);
  });

  it('[IMP-07] says that the other player has no request to open', () => {
    renderOffer({
      kind: 'open_player_requests',
      playerId: '8b2e4f6a-1c3d-4a5b-9e7f-0a1b2c3d4e5f',
      requests: [],
    });

    expect(screen.getByText('This player has no backtest request to open.')).toBeVisible();
    expect(screen.queryByRole('list')).not.toBeInTheDocument();
  });

  it('stops on an offer whose address was not given, a bug of the caller', () => {
    vi.spyOn(console, 'error').mockReturnValue();

    expect(() => {
      renderOffer({ kind: 'open_request', requestId: 12, reference: 'REQ-2026-0012' });
    }).toThrow('No address was given for the import screen of request 12.');
  });
});

describe('the correction message on the screen', () => {
  it('[IHM-43] [IMP-21] copies the whole message in one tap and confirms it', async () => {
    const user = userEvent.setup();
    render(<CorrectionMessage text={CORRECTION} />);

    await user.click(screen.getByRole('button', { name: 'Copy the correction message' }));

    expect(await navigator.clipboard.readText()).toBe(CORRECTION);
    expect(
      await screen.findByText(
        'Correction message copied: paste it into your conversation with the AI.',
      ),
    ).toBeVisible();
  });

  it('[IHM-43] copies from the keyboard, the button being the first stop', async () => {
    const user = userEvent.setup();
    render(<CorrectionMessage text={CORRECTION} />);

    await user.tab();
    await user.keyboard('{Enter}');

    expect(await navigator.clipboard.readText()).toBe(CORRECTION);
  });

  it('[IHM-43] selects the message on the screen when the phone refuses the clipboard, and says how to copy it', async () => {
    const user = userEvent.setup();
    vi.spyOn(navigator.clipboard, 'writeText').mockRejectedValue(
      new DOMException('Refused', 'NotAllowedError'),
    );
    render(<CorrectionMessage text={CORRECTION} />);

    await user.click(screen.getByRole('button', { name: 'Copy the correction message' }));

    expect(
      await screen.findByText(
        'Your phone did not allow copying. The text is selected: press and hold it, then choose Copy.',
      ),
    ).toBeVisible();
    expect(globalThis.getSelection()?.toString()).toBe(CORRECTION);
  });

  it('[IHM-43] gives two messages of one page their own text to select', async () => {
    const user = userEvent.setup();
    vi.spyOn(navigator.clipboard, 'writeText').mockRejectedValue(
      new DOMException('Refused', 'NotAllowedError'),
    );
    render(
      <>
        <CorrectionMessage text="Correct event 3." />
        <CorrectionMessage text="Correct event 8." />
      </>,
    );
    const [first, second] = screen.getAllByRole('button', { name: 'Copy the correction message' });

    await user.click(second ?? document.body);
    await waitFor(() => {
      expect(globalThis.getSelection()?.toString()).toBe('Correct event 8.');
    });
    await user.click(first ?? document.body);
    await waitFor(() => {
      expect(globalThis.getSelection()?.toString()).toBe('Correct event 3.');
    });
  });

  it('[IHM-43] shows the message as written, folded until the owner asks for it all', async () => {
    const user = userEvent.setup();
    render(<CorrectionMessage text={CORRECTION} />);

    expect(screen.getByRole('region', { name: 'Correction message' })).toHaveTextContent(
      CORRECTION,
      { normalizeWhitespace: false },
    );
    await user.click(screen.getByRole('button', { name: 'Show all' }));
    expect(screen.getByRole('button', { name: 'Show less' })).toBeVisible();
  });
});
