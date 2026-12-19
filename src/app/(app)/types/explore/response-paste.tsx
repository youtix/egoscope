'use client';

import { useActionState, useEffect, useEffectEvent, useState } from 'react';

import { checkPastedTextSize } from '@/lib/ai-exchange';
import { usePasteDraft } from '@/lib/device-drafts';
import { OnlineOnlySubmit, useOnlineStatus } from '@/lib/offline';
import { formatInstant } from '@/lib/time';
import {
  ChangedElsewhereNotice,
  ConfirmDialog,
  Form,
  FormField,
  Notice,
  PasteArea,
  Skeleton,
  TextLink,
} from '@/lib/ui';
import { formatCount, formatMegabytes, label, sentence } from '@/lib/wording';

import { ProposalSheet, ResponsePreview } from './response-preview';
import { FIELD } from './schema';

import type { ResponseState, ResponseStep } from './actions';
import type { DraftServer, PasteDraft } from '@/lib/device-drafts';
import type { ReactNode } from 'react';

export type ResponsePasteProps = Readonly<{
  /** The targeted proposal whose draft the response goes to, null for the general draft (CL-DSN-17). */
  target: string | null;
  /** The Server Action of the response form, which checks, then confirms (TAX-17). */
  submit: (previous: ResponseState, formData: FormData) => Promise<ResponseState>;
  /** The route's Server Actions for drafts, which `usePasteDraft` calls (IHM-42). */
  server: DraftServer;
  /** The `imports.maxPastedTextMegabytes` parameter (IMP-02, CL-IMP-27). */
  maxMegabytes: number;
  /** The `display.timeZone` setting, in which the draft's last change is written. */
  timeZone: string;
}>;

type RoundProps = ResponsePasteProps & Readonly<{ onAbandoned: () => void }>;

// A file is read up to this many times the limit, so that the field shows its text and the
// size message of the pasted text; a file beyond it is refused unread, with its size.
const FILE_READ_FACTOR = 10;
const BYTES_PER_MEGABYTE = 1_000_000;
const SKELETON_LINES = 4;
const PASTE: ResponseStep = { kind: 'paste' };

/** The words of the form's summary: a refused response, or a refused confirmation. */
function refusalOf(
  step: ResponseStep,
): Readonly<{ errorSummaryTitle: string; message: string | undefined }> {
  if (step.kind === 'refused') {
    return {
      errorSummaryTitle: sentence('taxonomy.exploreCheckFailedTitle'),
      message: step.message,
    };
  }
  const failure = step.kind === 'preview' ? (step.failure ?? undefined) : undefined;
  return { errorSummaryTitle: sentence('taxonomy.exploreCreateFailedTitle'), message: failure };
}

/**
 * What a confirmation saved (TAX-17): the proposals created, if any, with a link to each,
 * and whether the chosen elements were copied into the targeted proposal.
 */
function Created({
  step,
}: Readonly<{ step: Extract<ResponseStep, { kind: 'created' }> }>): ReactNode {
  const k = formatCount(step.created.length);
  return (
    <div className="flex flex-col gap-2">
      <Notice
        tone="success"
        message={step.created.length > 0 ? sentence('taxonomy.exploreCreated', { k }) : undefined}
      />
      <ul className="flex flex-col gap-1">
        {step.created.map((type) => (
          <li key={type.href}>
            <TextLink href={type.href} label={type.name} />
          </li>
        ))}
      </ul>
      <Notice
        tone="success"
        message={step.copied ? sentence('taxonomy.exploreElementsCopied') : undefined}
      />
    </div>
  );
}

/** The discard of both copies of the draft, the abandon of a preview, after two confirmations (TAX-17, IHM-42, IHM-58). */
function DiscardDraft({
  draft,
  isPreview,
  onDiscarded,
}: Readonly<{ draft: PasteDraft; isPreview: boolean; onDiscarded: () => void }>): ReactNode {
  const [message, setMessage] = useState<string | undefined>(undefined);
  const isOffline = useOnlineStatus() === 'offline';
  const discard = async (): Promise<void> => {
    const outcome = await draft.discard();
    if (outcome === 'discarded') {
      onDiscarded();
      return;
    }
    setMessage(sentence('imports.discardNeedsNetwork'));
  };
  return (
    <Form
      action={discard}
      message={message}
      errorSummaryTitle={sentence('imports.discardFailedTitle')}
    >
      <ConfirmDialog
        variant="danger"
        triggerLabel={sentence(
          isPreview ? 'taxonomy.exploreAbandonPreview' : 'imports.discardDraftButton',
        )}
        title={sentence(isPreview ? 'taxonomy.exploreAbandonTitle' : 'imports.discardDraftTitle')}
        description={sentence('taxonomy.exploreAbandonDescription')}
        confirmLabel={sentence('taxonomy.exploreAbandonContinue')}
        cancelLabel={sentence(isPreview ? 'taxonomy.exploreKeepPreview' : 'imports.keepDraft')}
        secondStep={{
          title: sentence('imports.discardDraftSecondTitle'),
          description: sentence('imports.discardDraftSecondDescription'),
          confirmLabel: sentence('imports.discardDraftForGood'),
        }}
        {...(isOffline && { disabledReason: sentence('interface.unavailableOffline') })}
      />
    </Form>
  );
}

/** Why the check waits: an empty field, or a text over the size limit (CL-IMP-27). */
function checkWaits(text: string, maxMegabytes: number): string | undefined {
  if (text === '') {
    return sentence('taxonomy.explorePasteFirst');
  }
  const size = checkPastedTextSize(text, maxMegabytes);
  return size.ok ? undefined : size.error.message;
}

/** The paste area, kept as the draft, with what the device says of its copy (IHM-42, CL-IMP-27). */
function PastedText({
  draft,
  maxMegabytes,
  timeZone,
}: Readonly<{ draft: PasteDraft; maxMegabytes: number; timeZone: string }>): ReactNode {
  const kept =
    draft.updatedAt === null
      ? undefined
      : label('ImportDraftStatus', 'kept', {
          time: formatInstant(draft.updatedAt, timeZone, 'short'),
        });
  return (
    <>
      <FormField name={FIELD.text} label={sentence('imports.pasteAreaLabel')}>
        <PasteArea
          value={draft.text}
          onValueChange={draft.change}
          pasteLabel={sentence('imports.pasteButton')}
          pasteRefusedMessage={sentence('imports.clipboardRefused')}
          fileLabel={sentence('imports.chooseTextFile')}
          maxFileBytes={maxMegabytes * BYTES_PER_MEGABYTE * FILE_READ_FACTOR}
          fileTooLargeMessage={(sizeBytes) =>
            sentence('imports.fileTooLarge', {
              size: formatMegabytes(sizeBytes),
              limit: String(maxMegabytes),
            })
          }
          fileUnreadableMessage={sentence('imports.fileUnreadable')}
        />
      </FormField>
      <Notice tone="danger" message={draft.refusal ?? undefined} />
      <p className="text-sm text-ink-muted">{kept}</p>
    </>
  );
}

/** The preview of the response, after the notice of a targeted proposal changed meanwhile (CL-IHM-18). */
function Previewed({
  step,
}: Readonly<{ step: Extract<ResponseStep, { kind: 'preview' }> }>): ReactNode {
  const { proposal } = step;
  const above = step.isChangedElsewhere ? proposal : null;
  return (
    <>
      {above !== null && (
        <ChangedElsewhereNotice
          title={sentence('interface.changedElsewhereTitle')}
          message={sentence('interface.changedElsewhereMessage')}
          currentVersionTitle={sentence('interface.currentVersionTitle')}
        >
          <ProposalSheet proposal={above} isFirstSheet />
        </ChangedElsewhereNotice>
      )}
      <ResponsePreview
        preview={step.preview}
        proposal={proposal}
        chosen={step.chosen}
        isSheetAbove={above !== null}
      />
    </>
  );
}

type SubmitContext = Readonly<{
  preview: Extract<ResponseStep, { kind: 'preview' }> | null;
  target: string | null;
  text: string;
  maxMegabytes: number;
}>;

/**
 * The submit button of the response form: the check of the pasted text, which waits for a
 * text within the size limit, or the creation from the preview it shows (TAX-17, CL-IMP-27).
 */
function submitOf({
  preview,
  target,
  text,
  maxMegabytes,
}: SubmitContext): Readonly<{ label: string; disabledReason?: string }> {
  if (preview !== null) {
    return {
      label: sentence(
        target === null ? 'taxonomy.exploreCreateTicked' : 'taxonomy.exploreCreateAndCopy',
      ),
    };
  }
  const waits = checkWaits(text, maxMegabytes);
  const check = sentence('taxonomy.exploreCheckResponse');
  return waits === undefined ? { label: check } : { label: check, disabledReason: waits };
}

/** One round of the response form, from the paste to the creation or the abandon. */
function ResponseRound({ onAbandoned, ...props }: RoundProps): ReactNode {
  const { target, submit, server, maxMegabytes } = props;
  const draft = usePasteDraft({ kind: 'exploration_response', eventTypeId: target }, server);
  const [state, dispatch] = useActionState(submit, { target, previewed: null, step: PASTE });
  const [checkedText, setCheckedText] = useState<string | null>(null);
  const forgetDraft = useEffectEvent(() => {
    void draft.saved();
  });
  useEffect(() => {
    if (state.step.kind === 'created') {
      forgetDraft();
    }
  }, [state.step]);
  if (!draft.ready) {
    return <Skeleton label={sentence('imports.loadingDraft')} lines={SKELETON_LINES} />;
  }
  const { step } = state;
  const preview = draft.text === checkedText && step.kind === 'preview' ? step : null;
  const submitting = submitOf({ preview, target, text: draft.text, maxMegabytes });
  return (
    <div className="flex flex-col gap-6">
      <Form
        action={(formData) => {
          setCheckedText(draft.text);
          dispatch(formData);
        }}
        {...refusalOf(step)}
      >
        <PastedText draft={draft} maxMegabytes={maxMegabytes} timeZone={props.timeZone} />
        {preview !== null && <Previewed step={preview} />}
        <OnlineOnlySubmit {...submitting} />
      </Form>
      {step.kind === 'created' && <Created step={step} />}
      {draft.updatedAt !== null && (
        <DiscardDraft draft={draft} isPreview={preview !== null} onDiscarded={onAbandoned} />
      )}
    </div>
  );
}

/**
 * The response half of the exploration screen (IHM-31, IHM-42, IHM-58, TAX-17): the paste
 * area, kept as the draft of the screen's target on the device at once and on the server
 * when online, the check of the pasted text and its preview, the creation of the ticked
 * types, and the abandon, which discards the draft and starts the round again. Offline,
 * the check, the creation and the abandon wait with the reason, and the draft stays.
 */
export function ResponsePaste(props: ResponsePasteProps): ReactNode {
  const [round, setRound] = useState(0);
  return (
    <section aria-label={sentence('taxonomy.exploreResponseTitle')} className="flex flex-col gap-4">
      <h2 className="text-xl font-semibold">{sentence('taxonomy.exploreResponseTitle')}</h2>
      <Notice
        tone="success"
        message={round > 0 ? sentence('taxonomy.exploreAbandoned') : undefined}
      />
      <ResponseRound
        key={round}
        {...props}
        onAbandoned={() => {
          setRound((previous) => previous + 1);
        }}
      />
    </section>
  );
}
