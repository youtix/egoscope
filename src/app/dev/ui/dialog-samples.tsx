'use client';

import { useActionState, useState } from 'react';

import { ConfirmDialog, Dialog, Form, FormField, Notice, PasteArea } from '@/lib/ui';
import { formatCount } from '@/lib/wording';

import type { ReactNode } from 'react';

// The largest file that the sample paste area reads, in bytes: 64 KiB.
const MAX_FILE_BYTES = 65_536;

// The second question of the confirmation asked twice.
const SECOND_QUESTION = {
  title: 'Erase for good?',
  description: 'Nothing can bring the sample back.',
  confirmLabel: 'Erase for good',
};

type ConfirmationSampleKind = 'once' | 'twice' | 'unavailable';

type ConfirmationProps = Readonly<{ kind: ConfirmationSampleKind }>;

// What each confirmation sample shows. The unavailable one stands for an action that
// needs the server while the phone is offline.
const CONFIRMATION_SAMPLES = {
  once: {
    triggerLabel: 'Archive the sample',
    variant: 'primary',
    title: 'Archive the sample?',
    description: 'It moves to the archived samples.',
    confirmLabel: 'Archive',
    done: 'The sample is archived.',
  },
  twice: {
    triggerLabel: 'Erase the sample',
    variant: 'danger',
    title: 'Erase the sample?',
    description: 'Its notes and its history disappear.',
    confirmLabel: 'Continue',
    done: 'The sample is erased.',
  },
  unavailable: {
    triggerLabel: 'Remove the sample',
    variant: 'danger',
    title: 'Remove the sample?',
    description: 'It disappears from the samples.',
    confirmLabel: 'Remove',
    done: 'The sample is removed.',
  },
} as const;

/**
 * A form guarded by a confirmation, asked once or twice or unavailable, which says
 * when the sample action ran.
 */
function ConfirmationSample({ kind }: ConfirmationProps): ReactNode {
  const sample = CONFIRMATION_SAMPLES[kind];
  const [done, dispatch] = useActionState((): string | undefined => sample.done, undefined);
  return (
    <Form action={dispatch} errorSummaryTitle="The sample action did not run">
      <ConfirmDialog
        triggerLabel={sample.triggerLabel}
        variant={sample.variant}
        title={sample.title}
        description={sample.description}
        confirmLabel={sample.confirmLabel}
        cancelLabel="Keep it"
        {...(kind === 'twice' ? { secondStep: SECOND_QUESTION } : {})}
        {...(kind === 'unavailable'
          ? { disabledReason: 'Removing the sample needs a connection.' }
          : {})}
      >
        {kind === 'twice' && (
          <ul className="list-disc pl-5">
            <li>Its notes</li>
            <li>Its history</li>
          </ul>
        )}
      </ConfirmDialog>
      <Notice tone="success" message={done} />
    </Form>
  );
}

/** A dialog, the confirmations asked once and twice, and one that is unavailable. */
export function DialogSamples(): ReactNode {
  return (
    <div className="flex flex-col gap-6">
      <Dialog
        triggerLabel="Open the dialog"
        title="A sample dialog"
        description="It holds the focus until it closes."
        closeLabel="Close"
      >
        <p>Escape closes it too, and the focus returns to the button that opened it.</p>
      </Dialog>
      <ConfirmationSample kind="once" />
      <ConfirmationSample kind="twice" />
      <ConfirmationSample kind="unavailable" />
    </div>
  );
}

/** The paste area, its text kept by the sample screen as a draft would be. */
export function PasteSample(): ReactNode {
  const [text, setText] = useState('');
  return (
    <FormField name="pasted" label="Pasted text" hint="Paste a JSON text, or pick a text file.">
      <PasteArea
        value={text}
        onValueChange={setText}
        pasteLabel="Paste"
        pasteRefusedMessage="Paste refused: hold a finger on the area, then choose Paste."
        fileLabel="Choose a text file"
        maxFileBytes={MAX_FILE_BYTES}
        fileTooLargeMessage={(sizeBytes) =>
          `This file is ${formatCount(sizeBytes)} bytes, over the 64 KiB limit.`
        }
        fileUnreadableMessage="This file cannot be read as text."
      />
    </FormField>
  );
}
