import { NOT_KEPT_ATTRIBUTE } from './screen-copies';

import type { ReactNode } from 'react';

// The mark, an empty attribute, which the worker finds in the screen that it loads.
const MARK = { [NOT_KEPT_ATTRIBUTE]: '' };

/**
 * The mark of a screen of which the device keeps no copy, though its address is one that
 * stays readable offline: a backtest request no longer to do, or a closed alert sheet. The
 * screen renders it in that state, and the worker deletes its copy as it loads it, at once
 * or at the next connection (IHM-57, CL-IHM-15). It shows nothing.
 */
export function NotKeptOffline(): ReactNode {
  return <span hidden {...MARK} />;
}
