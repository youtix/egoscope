'use client';

import { useState } from 'react';

import { OnlineOnlySubmit } from '@/lib/offline';
import { Form } from '@/lib/ui';
import { sentence, valueLabel } from '@/lib/wording';

import { PreviewChoices } from './preview-choices';
import { ModeChoice } from './preview-decisions';
import { PREVIEW_FIELDS } from './preview-fields';
import { RequestOffer } from './preview-problems';
import { PreviewSave } from './preview-save';

import type { ImportPaths } from './preview-problems';
import type { Preview } from '@/lib/imports';
import type { FieldErrors } from '@/lib/ui';
import type { ComponentProps, ReactNode, SyntheticEvent } from 'react';

type ChoicesProps = ComponentProps<typeof PreviewChoices>;
type ModeChoiceProps = ComponentProps<typeof ModeChoice>;

type PreviewFormProps = Omit<ChoicesProps, 'preview' | 'blockTitles'> &
  Readonly<{
    preview: Preview;
    importPaths: ImportPaths;
    /** The parts without a field that stand between the mode and the events. */
    detail: ReactNode;
    /** Why the last update or save did nothing; null when none was refused. */
    refusal: Readonly<{ action: 'update' | 'save'; message: string; errors?: FieldErrors }> | null;
    updateAction: (formData: FormData) => void;
    saveAction: (formData: FormData) => void;
  }>;

const MODE_LABELS: ModeChoiceProps['labels'] = {
  addition: valueLabel('ImportMode', 'addition'),
  replacement: valueLabel('ImportMode', 'replacement'),
};
const BLOCK_TITLES: ChoicesProps['blockTitles'] = {
  refused: valueLabel('ImportOutcome', 'refused'),
  ['awaiting_split_choice']: sentence('imports.awaitingTypeChoice'),
  ['to_add']: sentence('imports.eventsToAdd'),
  duplicates: valueLabel('ImportOutcome', 'duplicate_not_added'),
  ['not_recorded']: valueLabel('ImportOutcome', 'not_recorded_sensitive_data'),
  ignored: valueLabel('ImportOutcome', 'ignored'),
};

/** Whether a mode is one that the owner chooses; a first import is not (IMP-28). */
function isChoosable(mode: Preview['mode']): mode is ModeChoiceProps['chosen'] {
  return mode === 'addition' || mode === 'replacement';
}

/** The choice between the modes offered; nothing for a first import (IMP-28, IMP-29). */
function Mode({ mode, offeredModes }: Pick<Preview, 'mode' | 'offeredModes'>): ReactNode {
  return isChoosable(mode) ? (
    <ModeChoice
      name={PREVIEW_FIELDS.mode}
      offered={offeredModes.filter((offered) => isChoosable(offered))}
      labels={MODE_LABELS}
      chosen={mode}
    />
  ) : null;
}

/** The links to the player's other requests, which the result may be for; null without one (IMP-07, CL-IMP-32). */
function otherRequestsOf({
  preview: { attachment, request },
  importPaths,
  timeZone,
}: PreviewFormProps): ReactNode {
  if (attachment === null || attachment.otherRequests.length === 0) {
    return null;
  }
  return (
    <RequestOffer
      offer={{
        kind: 'open_player_requests',
        playerId: request.player.id,
        requests: attachment.otherRequests,
      }}
      importPaths={importPaths}
      timeZone={timeZone}
    />
  );
}

/** Whether a radio button or a box inside `scope` differs from what the preview was computed with. */
function hasChangedChoice(scope: HTMLElement): boolean {
  return [...scope.querySelectorAll('input')].some(
    ({ checked, defaultChecked }) => checked !== defaultChecked,
  );
}

/** The form of one preview, whose fields, boxes and changed choice last as long as it does. */
function FormOfPreview(props: PreviewFormProps): ReactNode {
  const { preview, readEvents, typeNames, savedEvents, decisions, context, timeZone } = props;
  const { detail, refusal, updateAction, saveAction } = props;
  const [hasChanged, setHasChanged] = useState(false);
  return (
    <Form
      action={hasChanged ? updateAction : saveAction}
      errors={refusal?.errors}
      message={refusal?.message}
      errorSummaryTitle={
        refusal?.action === 'update'
          ? sentence('imports.previewFormNotUpdated')
          : sentence('imports.previewFormNotSaved')
      }
    >
      <div
        className="flex flex-col gap-6"
        onChange={(event: SyntheticEvent<HTMLDivElement>) => {
          setHasChanged(hasChangedChoice(event.currentTarget));
        }}
      >
        <Mode mode={preview.mode} offeredModes={preview.offeredModes} />
        {detail}
        <PreviewChoices
          preview={preview}
          readEvents={readEvents}
          typeNames={typeNames}
          savedEvents={savedEvents}
          decisions={decisions}
          context={context}
          timeZone={timeZone}
          blockTitles={BLOCK_TITLES}
        />
      </div>
      {hasChanged ? (
        <div className="flex flex-col gap-2">
          <p>{sentence('imports.previewFormChanged')}</p>
          <OnlineOnlySubmit label={sentence('imports.previewFormUpdate')} />
        </div>
      ) : (
        <PreviewSave
          preview={preview}
          names={PREVIEW_FIELDS}
          timeZone={timeZone}
          otherRequests={otherRequestsOf(props)}
        />
      )}
    </Form>
  );
}

/**
 * The form of an import preview (IMP-22, IHM-29): the mode, the parts to read, every choice
 * on an event or a source, then the save. Once a choice differs from the one that the
 * preview was computed with, "Update the preview" takes the place of the save, its
 * confirmations included, so that no save carries a choice that its preview does not know; a
 * choice put back brings the save back, to confirm again. A new preview, told by its digest
 * and by its decisions, since two sets of decisions can give one digest, starts its fields
 * and its confirmations afresh; a refusal keeps them as they are (CL-IHM-18).
 */
export function PreviewForm(props: PreviewFormProps): ReactNode {
  const { preview, decisions } = props;
  return <FormOfPreview key={JSON.stringify([preview.digest, decisions])} {...props} />;
}
