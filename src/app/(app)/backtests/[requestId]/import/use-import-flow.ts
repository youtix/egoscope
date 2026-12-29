'use client';

import { unstable_rethrow } from 'next/navigation';
import { useRef, useState } from 'react';

import { forgetSave, rememberSave } from './saved-result';

import type { SavedResult } from './saved-result';
import type { CheckRefusal, Preview } from '@/lib/imports';
import type { Result } from '@/lib/result';

/** What the flow knows of a preview: its check, a preview or a result refused whole, and the correction message composed from it (CL-IMP-04). */
export type FlowPreview = Readonly<{
  checked: Result<Preview, Extract<CheckRefusal, Readonly<{ kind: 'result_refused' }>>>;
  correctionText: string | undefined;
}>;

/** The request and the pasted text that an action works on. The text is an argument, since a `FormData` rewrites its line breaks on the way to the server. */
export type ImportTarget = Readonly<{ requestId: number; text: string }>;

/** What the owner saw of the preview that he saves: its digest and its counts, which the save compares with its own (CL-IHM-18). */
export type ShownCounts = Readonly<{
  digest: string;
  refused: number;
  flagged: number;
  replacement: Readonly<{ deletedCount: number; correctedCount: number }> | null;
}>;

/** An action refused: its message, and the sentence of each field at fault. */
export type Refused = Readonly<{
  kind: 'refused';
  message: string;
  errors?: Readonly<Record<string, string>>;
}>;

/** What a check or an update answers: a preview to show, or a refusal. */
export type CheckAnswer<S extends FlowPreview> = Readonly<{ kind: 'shown'; shown: S }> | Refused;

/** What a save that saved nothing answers: the preview as it now stands, or a refusal. A save that succeeds redirects. */
export type SaveAnswer<S extends FlowPreview> =
  Readonly<{ kind: 'out_of_date'; shown: S }> | Refused;

/** The three Server Actions of the import screen. */
export type ImportActions<S extends FlowPreview> = Readonly<{
  check: (target: ImportTarget) => Promise<CheckAnswer<S>>;
  update: (target: ImportTarget, formData: FormData) => Promise<CheckAnswer<S>>;
  save: (
    target: ImportTarget & Readonly<{ shown: ShownCounts }>,
    formData: FormData,
  ) => Promise<SaveAnswer<S>>;
}>;

type ActionName = keyof ImportActions<FlowPreview>;

/** What the import screen shows of the flow, and the actions of its forms, each of which settles with its exchange. */
type ImportFlow<S extends FlowPreview> = Readonly<{
  shown: S | null;
  /** Whether the last answer was that of a save whose preview had changed (CL-IHM-18). */
  isOutOfDate: boolean;
  refusal: (Refused & Readonly<{ action: ActionName }>) | null;
  /** The action of the paste area's form, which holds the text in its field `text`. */
  check: (formData: FormData) => Promise<void>;
  update: (formData: FormData) => Promise<void>;
  save: (formData: FormData) => Promise<void>;
}>;

/** A preview with the text it was computed from, which never part. */
type Computed<S extends FlowPreview> = Readonly<{ preview: S; text: string }>;

type FlowState<S extends FlowPreview> = Pick<ImportFlow<S>, 'isOutOfDate' | 'refusal'> &
  Readonly<{ computed: Computed<S> | null }>;

// The field of the paste area's form that holds the pasted text.
const TEXT_FIELD = 'text';

/** The state after an answer to `action`, sent with `text`: a refusal keeps the shown preview (CL-IHM-18). */
function afterAnswer<S extends FlowPreview>(
  previous: FlowState<S>,
  answer: CheckAnswer<S> | SaveAnswer<S>,
  { action, text }: Readonly<{ action: ActionName; text: string }>,
): FlowState<S> {
  if (answer.kind === 'refused') {
    return { ...previous, isOutOfDate: false, refusal: { ...answer, action } };
  }
  return {
    computed: { preview: answer.shown, text },
    isOutOfDate: answer.kind === 'out_of_date',
    refusal: null,
  };
}

/** The digest and the counts that a save sends of the shown preview (CL-IHM-18). */
function countsOf({ digest, tally, replacement }: Preview): ShownCounts {
  return { digest, refused: tally.refused, flagged: tally.flagged, replacement };
}

/**
 * Sends a save with the two values that its redirect would lose in the memory of the tab
 * (CL-IMP-04, IMP-37). An answer or an ordinary error means that nothing was saved, so
 * both forget them; the redirect of a save that succeeded goes on with them kept.
 */
async function sendRemembered<A>(
  requestId: number,
  values: SavedResult,
  send: () => Promise<A>,
): Promise<A> {
  rememberSave(requestId, values);
  try {
    const answer = await send();
    forgetSave();
    return answer;
  } catch (error) {
    unstable_rethrow(error);
    forgetSave();
    throw error;
  }
}

/**
 * The state of the flow, and the two ways of sending an action, which drop an answer that
 * comes too late: that of a check once a later one was sent, and that of an update or a
 * save once a check was sent after it or its preview is no longer the shown one (IMP-03).
 */
function useAnswers<S extends FlowPreview>() {
  const [state, setState] = useState<FlowState<S>>({
    computed: null,
    isOutOfDate: false,
    refusal: null,
  });
  const checksSent = useRef(0);

  const sendCheck = async (text: string, send: () => Promise<CheckAnswer<S>>): Promise<void> => {
    checksSent.current += 1;
    const order = checksSent.current;
    const answer = await send();
    if (checksSent.current === order) {
      setState((previous) => afterAnswer(previous, answer, { action: 'check', text }));
    }
  };

  const sendShown = async (
    action: 'update' | 'save',
    send: (shown: Computed<S>) => Promise<CheckAnswer<S> | SaveAnswer<S>>,
  ): Promise<void> => {
    const { computed } = state;
    if (computed === null) {
      return;
    }
    const { text } = computed;
    const order = checksSent.current;
    const answer = await send(computed);
    if (checksSent.current === order) {
      setState((previous) =>
        previous.computed === computed ? afterAnswer(previous, answer, { action, text }) : previous,
      );
    }
  };

  return { state, sendCheck, sendShown };
}

/**
 * Carries an import from its check to its save in the browser: the shown preview stays
 * with the text it was computed from, which the update and the save send whatever the
 * paste area holds since (IMP-03); a refusal keeps the preview, and a save out of date
 * shows the new one and says so until the next answer (CL-IHM-18). An error of an action,
 * a redirect among them, goes on to the caller.
 */
export function useImportFlow<S extends FlowPreview>(
  requestId: number,
  actions: ImportActions<S>,
): ImportFlow<S> {
  const { state, sendCheck, sendShown } = useAnswers<S>();

  const check = async (formData: FormData): Promise<void> => {
    const text = formData.get(TEXT_FIELD);
    if (typeof text === 'string') {
      await sendCheck(text, async () => actions.check({ requestId, text }));
    }
  };

  const update = async (formData: FormData): Promise<void> =>
    sendShown('update', async ({ text }) => actions.update({ requestId, text }, formData));

  const save = async (formData: FormData): Promise<void> => {
    const preview = state.computed?.preview;
    // A result refused whole has nothing to save.
    if (preview?.checked.ok !== true) {
      return;
    }
    const { value } = preview.checked;
    const values = {
      correctionText: preview.correctionText,
      notRecordedCount: value.tally.notRecorded,
    };
    await sendShown('save', async ({ text }) =>
      sendRemembered(requestId, values, async () =>
        actions.save({ requestId, text, shown: countsOf(value) }, formData),
      ),
    );
  };

  return {
    shown: state.computed?.preview ?? null,
    isOutOfDate: state.isOutOfDate,
    refusal: state.refusal,
    check,
    update,
    save,
  };
}
