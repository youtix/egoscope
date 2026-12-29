'use client';

import { useState } from 'react';

import { OnlineOnlySubmit, useOnlineStatus } from '@/lib/offline';
import { formatInstant } from '@/lib/time';
import { Checkbox, ConfirmDialog } from '@/lib/ui';
import { formatCount, sentence } from '@/lib/wording';

import type { Preview } from '@/lib/imports';
import type { ConfirmationStep } from '@/lib/ui';
import type { ReactNode, SyntheticEvent } from 'react';

/** What the save reads of a preview. */
type SavedPreview = Pick<
  Preview,
  | 'request'
  | 'mode'
  | 'tally'
  | 'confirmations'
  | 'cancellation'
  | 'attachment'
  | 'replacement'
  | 'recovery'
>;

export type PreviewSaveProps = Readonly<{
  /** The shown preview; null for a result refused whole. */
  preview: SavedPreview | null;
  /** The name under which the form sends each box, "on" when it is checked. */
  names: Readonly<{ partialImport: string; canceledRequest: string; attachment: string }>;
  /** The owner's zone, in which the date of a cancellation is written. */
  timeZone: string;
  /** The links to the player's other requests, beside the attachment; null when there is none. */
  otherRequests: ReactNode;
}>;

type GatesProps = PreviewSaveProps & Readonly<{ preview: SavedPreview }>;

const NONE_CHECKED: ReadonlySet<string> = new Set();

/** The names of the boxes checked inside `scope`. */
function checkedNames(scope: HTMLElement): ReadonlySet<string> {
  const boxes = scope.querySelectorAll<HTMLInputElement>('input[type="checkbox"]:checked');
  return new Set(Array.from(boxes, ({ name }) => name));
}

/** The names of the boxes that this preview asks the owner to check (IMP-07, IMP-08, IMP-24). */
function neededNames(
  { confirmations }: SavedPreview,
  names: PreviewSaveProps['names'],
): readonly string[] {
  return [
    ...(confirmations.includes('partial_import') ? [names.partialImport] : []),
    ...(confirmations.includes('canceled_request') ? [names.canceledRequest] : []),
    ...(confirmations.includes('attachment') ? [names.attachment] : []),
  ];
}

/**
 * Why the result cannot be saved now, the first reason that applies: offline (IHM-58), an
 * event without its type, a possible duplicate without its answer (IMP-25), a box still to
 * check; undefined once it can.
 */
function reasonOf(
  { tally }: SavedPreview,
  { isOffline, isConfirmed }: Readonly<{ isOffline: boolean; isConfirmed: boolean }>,
): string | undefined {
  if (isOffline) {
    return sentence('interface.unavailableOffline');
  }
  if (tally.awaitingSplitChoice > 0) {
    return sentence('imports.saveGateAwaitingTypes', { n: formatCount(tally.awaitingSplitChoice) });
  }
  if (tally.awaitingAnswers > 0) {
    return sentence('imports.saveGateAwaitingAnswers', { n: formatCount(tally.awaitingAnswers) });
  }
  return isConfirmed ? undefined : sentence('imports.saveGateUnconfirmed');
}

/**
 * The label of the save: the recovery of a cut result before all, since the click accepts it
 * (IMP-05, CL-IMP-18), then the partial import (IMP-24).
 */
function labelOf({ recovery, tally }: SavedPreview): string {
  if (recovery !== undefined) {
    return recovery.recoveredEventCount > 0
      ? sentence('imports.saveRecoveredEvents', { k: formatCount(recovery.recoveredEventCount) })
      : sentence('imports.saveRecoveredResult');
  }
  return tally.refused > 0
    ? sentence('imports.saveGateAccepted')
    : sentence('imports.saveGateSave');
}

/** The second question of a replacement: what it deletes, and the corrections lost with it (IMP-29). */
function replacementStep({
  deletedCount,
  correctedCount,
}: NonNullable<SavedPreview['replacement']>): ConfirmationStep {
  const n = formatCount(deletedCount);
  return {
    title: sentence('imports.saveGateReplaceTitle'),
    description:
      correctedCount > 0
        ? sentence('imports.saveGateReplaceCorrected', { n, k: formatCount(correctedCount) })
        : sentence('imports.saveGateReplace', { n }),
    confirmLabel: sentence('imports.saveGateReplaceConfirm'),
  };
}

/** The boxes that a preview asks to check before its save, each shown only when it is asked. */
function ConfirmationBoxes({
  preview: { request, tally, confirmations, cancellation, attachment },
  names,
  timeZone,
  otherRequests,
}: GatesProps): ReactNode {
  return (
    <>
      {confirmations.includes('partial_import') && (
        <Checkbox
          name={names.partialImport}
          label={sentence('imports.saveGatePartialImport', { n: formatCount(tally.refused) })}
        />
      )}
      {confirmations.includes('canceled_request') && cancellation !== null && (
        <Checkbox
          name={names.canceledRequest}
          label={sentence('imports.saveGateCanceledRequest', {
            date: formatInstant(cancellation.at, timeZone, 'full'),
          })}
        />
      )}
      {confirmations.includes('attachment') && (
        <fieldset className="flex flex-col gap-2">
          <legend className="font-semibold">
            {attachment?.isFormerIdentifier === true
              ? sentence('imports.saveGateFormerIdentifier')
              : sentence('imports.saveGateNotNamed')}
          </legend>
          <Checkbox
            name={names.attachment}
            label={sentence('imports.saveGateAttach', { reference: request.reference })}
          />
          {otherRequests}
        </fieldset>
      )}
    </>
  );
}

/**
 * The save behind its dialog: how many events it adds and how many of them match a
 * withdrawal, which recording them takes back (CL-IMP-28), then, for a replacement, what it
 * deletes (IMP-29).
 */
function ConfirmedSave({
  preview: { tally, replacement },
  label,
  reason,
}: Readonly<{ preview: SavedPreview; label: string; reason: string | undefined }>): ReactNode {
  return (
    <ConfirmDialog
      variant={replacement === null ? 'primary' : 'danger'}
      triggerLabel={label}
      title={sentence('imports.saveGateTitle')}
      description={sentence('imports.saveGateAdds', { n: formatCount(tally.added) })}
      confirmLabel={replacement === null ? label : sentence('imports.saveGateReplaceContinue')}
      cancelLabel={sentence('imports.saveGateBack')}
      {...(replacement !== null && { secondStep: replacementStep(replacement) })}
      {...(reason !== undefined && { disabledReason: reason })}
    >
      {tally.flagged > 0 && (
        <p>{sentence('imports.saveGateWithdrawals', { n: formatCount(tally.flagged) })}</p>
      )}
    </ConfirmDialog>
  );
}

/** The boxes and the save of a result that can be saved, once its choices are made. */
function SaveGates(props: GatesProps): ReactNode {
  const { preview, names } = props;
  const [checked, setChecked] = useState(NONE_CHECKED);
  const isOffline = useOnlineStatus() === 'offline';
  const isConfirmed = neededNames(preview, names).every((name) => checked.has(name));
  const reason = reasonOf(preview, { isOffline, isConfirmed });
  const label = labelOf(preview);
  const hasDialog = preview.mode === 'replacement' || preview.tally.flagged > 0;
  return (
    <div
      className="flex flex-col gap-6"
      onChange={(event: SyntheticEvent<HTMLDivElement>) => {
        setChecked(checkedNames(event.currentTarget));
      }}
    >
      <ConfirmationBoxes {...props} />
      {hasDialog ? (
        <ConfirmedSave preview={preview} label={label} reason={reason} />
      ) : (
        <OnlineOnlySubmit label={label} {...(reason !== undefined && { disabledReason: reason })} />
      )}
    </div>
  );
}

/**
 * The save of an import preview (IHM-29): unavailable, with one written reason, offline
 * (IHM-58), while the whole result is refused (IMP-09), while an event awaits its type or an
 * answer, and until each box is checked: the partial import (IMP-24), the canceled request
 * (IMP-08), the attachment (IMP-07, CL-IMP-32). A preview with events once withdrawn or a
 * replacement reaches the save only through a dialog that gives their counts, which the
 * action therefore takes as confirmed (CL-IMP-28, IMP-29). It stands in the `Form` of the
 * preview, whose action is the save, and a new `key` brings its boxes back unchecked.
 */
export function PreviewSave({ preview, ...props }: PreviewSaveProps): ReactNode {
  return preview === null ? (
    <OnlineOnlySubmit
      label={sentence('imports.saveGateSave')}
      disabledReason={sentence('imports.saveGateRefused')}
    />
  ) : (
    <SaveGates {...props} preview={preview} />
  );
}
