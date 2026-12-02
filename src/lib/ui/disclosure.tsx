import { ChevronIcon } from './icons';

import type { ReactNode } from 'react';

export type DisclosureProps = Readonly<{
  /** What the block holds, from @/lib/wording, with any figure written into it by its formatters. */
  summary: string;
  /** What shows once the block is open. */
  children: ReactNode;
  /** Whether the block starts open. Absent, it starts closed. */
  defaultOpen?: boolean;
}>;

/**
 * A block that shows something on demand, such as the content of a change or the
 * detail of a table row, built on the native `<details>` and `<summary>`: it opens
 * and closes without script, in a Server Component, before the page's code has loaded
 * and offline. The summary is a touch target whose text wraps (IHM-60, IHM-61), and
 * the open or closed state shows by a chevron that turns, not by color alone
 * (IHM-61). The summary takes a string, so that it never holds a second control.
 */
export function Disclosure({ summary, children, defaultOpen = false }: DisclosureProps): ReactNode {
  return (
    <details open={defaultOpen} className="group">
      <summary className="flex min-h-touch cursor-pointer list-none items-center justify-between gap-2 font-medium wrap-anywhere [&::-webkit-details-marker]:hidden">
        {summary}
        <span className="inline-flex transition-transform group-open:rotate-180">
          <ChevronIcon />
        </span>
      </summary>
      <div className="pt-2">{children}</div>
    </details>
  );
}
