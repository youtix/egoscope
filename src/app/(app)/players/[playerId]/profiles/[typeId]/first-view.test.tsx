import { render } from '@testing-library/react';
import { StrictMode } from 'react';
import { describe, expect, it, onTestFinished, vi } from 'vitest';

import { FirstView } from './first-view';
import { recordFirstProfileView } from './first-view-actions';

vi.mock(import('./first-view-actions'), () => ({ recordFirstProfileView: vi.fn() }));

describe('FirstView', () => {
  it('[IHM-53] records the first profile viewed once per display, never during a render, even when React runs its effect twice', () => {
    vi.mocked(recordFirstProfileView).mockResolvedValue('recorded');

    const { container, rerender } = render(<FirstView />, { wrapper: StrictMode });
    rerender(<FirstView />);

    expect(recordFirstProfileView).toHaveBeenCalledOnce();
    expect(container).toBeEmptyDOMElement();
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
    vi.mocked(recordFirstProfileView).mockRejectedValue(new Error('offline'));

    const { container } = render(<FirstView />);
    await vi.waitFor(() => {
      expect(recordFirstProfileView).toHaveBeenCalledOnce();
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
