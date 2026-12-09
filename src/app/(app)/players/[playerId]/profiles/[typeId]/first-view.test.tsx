import { render } from '@testing-library/react';
import { StrictMode } from 'react';
import { describe, expect, it, vi } from 'vitest';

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
    const failure = vi.mocked(recordFirstProfileView).mockRejectedValue(new Error('offline'));

    render(<FirstView />);

    // A rejection that the screen let through would fail the run as unhandled.
    await vi.waitFor(() => {
      expect(failure).toHaveBeenCalledOnce();
    });
  });
});
