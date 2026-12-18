import { useActionState } from 'react';

import { NOTHING_SENT, VERSION_FIELD } from './form-fields';

import type { SaveState } from './form-fields';

/** A Server Action that saves one display setting. */
export type SettingAction = (previous: SaveState, formData: FormData) => Promise<SaveState>;

/**
 * The state of a form of the display settings and the dispatch that sends `action` the
 * form with the version of the setting it saves (CL-IHM-18): the one that the screen read,
 * `version`, or once a save was refused because the setting changed elsewhere, the version
 * of the setting as it then stood, which the form shows beside the owner's kept input until
 * a save succeeds, through any refusal in between.
 */
export function useSettingAction(
  action: SettingAction,
  version: number,
): readonly [SaveState, (formData: FormData) => void] {
  const [state, dispatch] = useActionState(async (previous: SaveState, formData: FormData) => {
    formData.set(VERSION_FIELD, String(previous.current?.version ?? version));
    const next = await action(previous, formData);
    // Until a save succeeds, the setting changed elsewhere stays the one that stands, so a
    // later refusal keeps it shown and its version for the next save.
    return next.saved === true || previous.current === undefined
      ? next
      : { current: previous.current, ...next };
  }, NOTHING_SENT);
  return [state, dispatch];
}
