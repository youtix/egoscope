'use client';

import { unstable_rethrow } from 'next/navigation';
import { useActionState, useEffect, useRef, useState } from 'react';

import { sentence } from '@/lib/wording';

import { ResearchResultPasteArea } from './paste-area';
import { forgetSave, savedResult } from './saved-result';
import { useImportFlow } from './use-import-flow';

import type { FlowPreview, ImportActions } from './use-import-flow';
import type { DraftServer } from '@/lib/device-drafts';
import type { FieldErrors } from '@/lib/ui';
import type { ReactNode } from 'react';

type ActionName = keyof ImportActions<FlowPreview>;

/** Why the last action did nothing: the refusal it answered, or its failure without an answer. */
type ActionRefusal = Readonly<{ action: ActionName; message: string; errors?: FieldErrors }>;

/** What the form of a preview needs from the flow. */
type PreviewFlow = Readonly<{
  /** Whether the preview replaces one that a save found out of date (CL-IHM-18). */
  isOutOfDate: boolean;
  /** Why the last update or save did nothing; a refused check is never here. */
  refusal: Readonly<{ action: 'update' | 'save'; message: string; errors?: FieldErrors }> | null;
  updateAction: (formData: FormData) => void;
  saveAction: (formData: FormData) => void;
}>;

export type ImportScreenProps<S extends FlowPreview> = Readonly<{
  requestId: number;
  maxMegabytes: number;
  timeZone: string;
  draftServer: DraftServer;
  actions: ImportActions<S>;
  /** The saved import that the address names, or null. */
  savedImportId: number | null;
  /** The summary of that import; null without one. */
  summary: ReactNode;
  renderPreview: (shown: S, flow: PreviewFlow) => ReactNode;
}>;

// The imports whose summary has already left this tab's screen once. The memory of the tab
// goes on answering for the last import saved, but the text on the device may since be
// another one, pasted after that save (IHM-42).
const importsAlreadyShown = new Set<number>();

/**
 * Whether this tab has just saved the import, which the screen shows for the first time.
 * An import already shown does not ask the memory of the tab, whose values may be those of
 * a second save on its way (CL-IMP-04).
 */
function isFirstShownAfterSave(requestId: number, importId: number | null): boolean {
  return (
    importId !== null &&
    !importsAlreadyShown.has(importId) &&
    savedResult({ requestId, importId }) !== null
  );
}

/** Whether the import of the address was just saved here, asked once, when the screen opens on it (IHM-42, CL-IMP-04). */
function useIsJustSaved(requestId: number, savedImportId: number | null): boolean {
  const [isJustSaved] = useState(() => isFirstShownAfterSave(requestId, savedImportId));
  useEffect(() => {
    if (savedImportId === null) {
      forgetSave();
      return;
    }
    return () => {
      importsAlreadyShown.add(savedImportId);
    };
  }, [savedImportId]);
  return isJustSaved;
}

/**
 * The flow with its three actions made for `Form`. Each has an action state of its own, so
 * that none waits behind another, and throws a redirect at the next render, where the
 * router expects it. Any other error is the refusal of its action until the flow takes an
 * answer, whatever its action; the flow keeps the preview and its text meanwhile (IMP-03).
 */
function useScreenFlow<S extends FlowPreview>(requestId: number, actions: ImportActions<S>) {
  const flow = useImportFlow(requestId, actions);
  const { shown, isOutOfDate, refusal } = flow;
  const [failedAction, setFailedAction] = useState<ActionName | null>(null);
  const [answered, setAnswered] = useState({ shown, refusal });
  if (answered.shown !== shown || answered.refusal !== refusal) {
    setAnswered({ shown, refusal });
    setFailedAction(null);
  }

  const reportingFailure =
    (action: ActionName) =>
    async (_state: null, formData: FormData): Promise<null> => {
      try {
        await flow[action](formData);
      } catch (error) {
        unstable_rethrow(error);
        setFailedAction(action);
      }
      return null;
    };
  const [, checkAction] = useActionState(reportingFailure('check'), null);
  const [, updateAction] = useActionState(reportingFailure('update'), null);
  const [, saveAction] = useActionState(reportingFailure('save'), null);

  const lastRefusal: ActionRefusal | null =
    failedAction === null
      ? refusal
      : { action: failedAction, message: sentence('backtests.actionUnavailable') };
  return { shown, isOutOfDate, refusal: lastRefusal, checkAction, updateAction, saveAction };
}

/** The refusal of an update or of a save, for the form of the preview; null for that of a check. */
function previewRefusal(refusal: ActionRefusal | null): PreviewFlow['refusal'] {
  return refusal === null || refusal.action === 'check'
    ? null
    : { ...refusal, action: refusal.action };
}

/**
 * The place of the preview, which takes the focus at each new one, since the button that
 * asked for it is gone or far above. A screen that returns with the same preview, whose
 * effects run again, takes none.
 */
function NewPreview({
  shown,
  children,
}: Readonly<{ shown: FlowPreview; children: ReactNode }>): ReactNode {
  const sectionRef = useRef<HTMLElement>(null);
  const focusedRef = useRef<FlowPreview | null>(null);
  useEffect(() => {
    if (focusedRef.current === shown) {
      return;
    }
    focusedRef.current = shown;
    sectionRef.current?.focus();
  }, [shown]);
  return (
    <section ref={sectionRef} tabIndex={-1} aria-label={sentence('imports.importScreenPreview')}>
      {children}
    </section>
  );
}

/** The screen on one address, whose state never passes to another. */
function ScreenOfAddress<S extends FlowPreview>({
  requestId,
  maxMegabytes,
  timeZone,
  draftServer,
  actions,
  savedImportId,
  summary,
  renderPreview,
}: ImportScreenProps<S>): ReactNode {
  const isJustSaved = useIsJustSaved(requestId, savedImportId);
  const { shown, isOutOfDate, refusal, checkAction, updateAction, saveAction } = useScreenFlow(
    requestId,
    actions,
  );
  const checkRefusal = refusal?.action === 'check' ? refusal : null;
  return (
    <div className="flex flex-col gap-6">
      {shown === null && summary}
      <ResearchResultPasteArea
        requestId={requestId}
        server={draftServer}
        maxMegabytes={maxMegabytes}
        timeZone={timeZone}
        checkAction={checkAction}
        errors={checkRefusal?.errors}
        message={checkRefusal?.message}
        isJustSaved={isJustSaved}
      />
      {shown !== null && (
        <NewPreview shown={shown}>
          {renderPreview(shown, {
            isOutOfDate,
            refusal: previewRefusal(refusal),
            updateAction,
            saveAction,
          })}
        </NewPreview>
      )}
    </div>
  );
}

/**
 * The import screen in the browser (IHM-28, IHM-29): the summary of the import that the
 * address names, until a new preview shows; the paste area, always; and the preview of the
 * result checked, which `renderPreview` writes. A refused check shows in the paste area, a
 * refused update or save goes to the preview, and each keeps the preview and the pasted
 * text (IMP-03, CL-IHM-18). Each saved import has a screen of its own: Next.js may keep
 * this component when a save changes the address, and the old preview would hide the
 * summary of the import just saved.
 */
export function ImportScreen<S extends FlowPreview>(props: ImportScreenProps<S>): ReactNode {
  return <ScreenOfAddress key={props.savedImportId} {...props} />;
}
