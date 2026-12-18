import { useActionState } from 'react';

import { NOTHING_SENT, VERSION_FIELD } from './form-fields';

import type { SaveState } from './form-fields';

/** A Server Action that saves one display setting. */
export type SettingAction = (previous: SaveState, formData: FormData) => Promise<SaveState>;

/**
 * The state of a form of the display settings and the dispatch that sends `action` the
 * form with the version of the setting it saves (CL-IHM-18): the one that the screen read,
 * `version`, or once a save was refused because the setting changed elsewhere, the version
 * of the setting as it then stood, which the form shows beside the owner's kept input.
 */
export function useSettingAction(
  action: SettingAction,
  version: number,
): readonly [SaveState, (formData: FormData) => void] {
  const [state, dispatch] = useActionState(async (previous: SaveState, formData: FormData) => {
    formData.set(VERSION_FIELD, String(previous.current?.version ?? version));
    return action(previous, formData);
  }, NOTHING_SENT);
  return [state, dispatch];
}
