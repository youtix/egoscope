'use client';

import { useEffect, useRef } from 'react';

import { StatusPill } from '@/lib/ui';

import type { ReactNode } from 'react';

/**
 * The player's status in the identity block (IHM-22, IHM-61). After a status change,
 * the dialog that made it leaves the page with its button, since the new status no longer
 * offers that change: the new status then takes the focus, so that a screen reader says
 * it and the keyboard goes on from the block rather than from the top of the page. The
 * first render takes no focus.
 */
export function CurrentStatus({ label }: Readonly<{ label: string }>): ReactNode {
  const pillRef = useRef<HTMLSpanElement>(null);
  const shownLabelRef = useRef(label);
  useEffect(() => {
    if (shownLabelRef.current === label) {
      return;
    }
    shownLabelRef.current = label;
    pillRef.current?.focus();
  }, [label]);
  return (
    <span ref={pillRef} tabIndex={-1} className="inline-flex rounded-full">
      <StatusPill label={label} />
    </span>
  );
}
