'use client';

import { useEffect, useRef } from 'react';

import { recordFirstProfileView } from './first-view-actions';

/** Records the first profile viewed, and ignores a failure of the record. */
async function recordQuietly(): Promise<void> {
  try {
    await recordFirstProfileView();
  } catch {
    // A failure, offline included, is made good by the next profile shown; client code
    // does not log.
  }
}

/**
 * Records the first profile viewed once the device shows a profile detail, never during a
 * render or a prerender (IHM-53): one call of the Server Action per display, whose failure
 * the screen ignores.
 */
export function FirstView(): null {
  const calledRef = useRef(false);
  useEffect(() => {
    if (calledRef.current) {
      return;
    }
    calledRef.current = true;
    void recordQuietly();
  }, []);
  return null;
}
