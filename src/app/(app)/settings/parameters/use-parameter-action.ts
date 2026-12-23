import { useActionState } from 'react';

import { KEY_FIELD, NOTHING_SENT, VERSION_FIELD } from './schema';

import type { SaveState } from './schema';

/** A Server Action that saves a parameter or restores its default. */
export type ParameterAction = (previous: SaveState, formData: FormData) => Promise<SaveState>;

/**
 * The state of a form of the parameters screen and the dispatch that sends `action` the
 * form with the key of the parameter it changes, `key`, and the version of its setting
 * (CL-IHM-18): the one that the screen read, `version`, or once a submission was refused
 * because the setting changed elsewhere, the version of the setting as it then stood, which
 * the form shows beside the owner's kept input until a submission succeeds, through any
 * refusal in between, unless the screen has read a newer version since.
 */
export function useParameterAction(
  action: ParameterAction,
  key: string,
  version: number,
): readonly [SaveState, (formData: FormData) => void] {
  const [state, dispatch] = useActionState(async (previous: SaveState, formData: FormData) => {
    formData.set(KEY_FIELD, key);
    // A version never comes back (`Setting.version`), so the larger one is the newer: a
    // refusal's version until the screen reads a newer one, after a save of the other form.
    formData.set(VERSION_FIELD, String(Math.max(previous.current?.version ?? version, version)));
    const next = await action(previous, formData);
    // Until a submission succeeds, the setting changed elsewhere stays the one that stands,
    // so a later refusal keeps it shown and its version for the next submission.
    return next.saved === true || previous.current === undefined
      ? next
      : { current: previous.current, ...next };
  }, NOTHING_SENT);
  return [state, dispatch];
}
