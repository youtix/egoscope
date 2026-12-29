'use client';

import { useEffect, useEffectEvent, useRef } from 'react';

import type { PasteDraft } from '@/lib/device-drafts';

/**
 * Forgets the device's copy of `draft` once this tab has saved its import, the server copy
 * having gone with the save (IHM-42, DSN-32): once, as soon as the draft is ready, since a
 * contact still running would write the copy again. While `isJustSaved` stays true, nothing
 * pasted afterwards is forgotten, not even when Next.js hides the screen and shows it again,
 * which runs every effect again: the ref outlives that, and only a prop back to false arms
 * it for another save.
 */
export function useForgetSavedDraft(draft: PasteDraft, isJustSaved: boolean): void {
  const forgotten = useRef(false);
  const isDue = isJustSaved && draft.ready;
  const forget = useEffectEvent(() => {
    void draft.saved();
  });

  useEffect(() => {
    if (isDue && !forgotten.current) {
      forget();
    }
    forgotten.current = isDue;
  }, [isDue]);
}
