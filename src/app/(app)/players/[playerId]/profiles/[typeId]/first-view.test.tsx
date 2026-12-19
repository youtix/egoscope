import { render } from '@testing-library/react';
import { StrictMode } from 'react';
import { renderToString } from 'react-dom/server';
import { beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';

import { FirstView } from './first-view';

import type { FirstViewOutcome } from './first-view-actions';
import type { ReactNode } from 'react';

// The mocked Server Action is a plain function that counts its calls, never a `vi.fn`: the
// spy of `vi.fn` attaches handlers to every Promise that its implementation returns, to fill
// `mock.settledResults`, so a rejection that the component dropped would never escape.
const action = vi.hoisted((): { calls: number; failure: Error | null } => ({
  calls: 0,
  failure: null,
}));

vi.mock(import('./first-view-actions'), () => ({
  recordFirstProfileView: async (): Promise<FirstViewOutcome> => {
    action.calls += 1;
    // The answer comes back after the call, as a request's does.
    await Promise.resolve();
    if (action.failure !== null) {
      throw action.failure;
    }
    return 'recorded';
  },
}));

/** The calls of the action that the renders before it saw, in their order. */
const seenWhileRendering: number[] = [];

/** A component rendered after `FirstView`, which notes the calls made while it renders. */
function CallsWhileRendering(): ReactNode {
  seenWhileRendering.push(action.calls);
  return null;
}

describe('FirstView', () => {
  beforeEach(() => {
    action.calls = 0;
    action.failure = null;
    seenWhileRendering.length = 0;
  });

  it('[IHM-53] records the first profile viewed once per display, never during a render, even when React runs its effect twice', () => {
    const { container, rerender } = render(<FirstView />, { wrapper: StrictMode });
    rerender(<FirstView />);

    expect(action.calls).toBe(1);
    expect(container).toBeEmptyDOMElement();
  });

  it('[IHM-53] calls nothing while the server or the device renders the screen, only once the device shows it', () => {
    expect(renderToString(<FirstView />)).toBe('');
    expect(action.calls).toBe(0);

    render(
      <>
        <FirstView />
        <CallsWhileRendering />
      </>,
    );

    expect([seenWhileRendering, action.calls]).toStrictEqual([[0], 1]);
  });

  it('[IHM-53] ignores a failure of the record, which the next profile shown makes good', async () => {
    // The rejections that nothing handled, as the process reports them.
    const escaped: unknown[] = [];
    const onEscaped = (reason: unknown): void => {
      escaped.push(reason);
    };
    process.on('unhandledRejection', onEscaped);
    onTestFinished(() => {
      process.off('unhandledRejection', onEscaped);
    });
    action.failure = new Error('offline');

    const { container } = render(<FirstView />);
    await vi.waitFor(() => {
      expect(action.calls).toBe(1);
    });
    // The process reports a rejection left unhandled once the microtasks of its turn have
    // run: a timer lets that turn end.
    await new Promise((resolve) => {
      setTimeout(resolve, 0);
    });

    expect(escaped).toStrictEqual([]);
    expect(container).toBeEmptyDOMElement();
  });
});
