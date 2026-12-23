'use client';

import { useActionState } from 'react';

import { OnlineOnlySubmit } from '@/lib/offline';
import { SheetFields } from '@/lib/screen-parts';
import { Form } from '@/lib/ui';
import { sentence } from '@/lib/wording';

import { ChangedSheetNotice } from './changed-sheet-notice';
import { ModificationResult } from './modification-result';
import { QualificationField } from './qualification-field';
import { NOTHING_SENT } from './schema';

import type { EditAction } from './proposal-form';
import type { ResultLinks } from './schema';
import type { SheetDefaults } from '@/lib/screen-parts';
import type { CoverageThresholdBounds } from '@/lib/taxonomy';
import type { ReactNode } from 'react';

export type ModificationFormProps = Readonly<{
  /** The modification, `modifyType` with its type and the version the screen rendered. */
  action: EditAction;
  /** The sheet in force, as the screen read it. */
  defaults: SheetDefaults;
  /** The addresses that the result of a save links to (TAX-25, IHM-56). */
  links: ResultLinks;
  /** The bounds of the coverage threshold (CL-TAX-14). */
  bounds: CoverageThresholdBounds;
  /** False for a calendar-derived type, which stays known in advance (CL-TAX-20). */
  showsKnownInAdvance: boolean;
}>;

/**
 * The modification of a validated sheet (TAX-21, TAX-22): its complete sheet, without the
 * switched-off criterion, which another form changes (CL-TAX-17), nor the "derived from the
 * calendar" mark, which no form offers (CL-TAX-20). A first submit asks for the preset
 * qualification and writes nothing; the form then shows the qualification, the scope and
 * the reason, which the second submit saves with the sheet. Then the result of the save,
 * or the sheet as it now stands beside the kept input when it changed elsewhere
 * (CL-IHM-18). Its submits need the server (IHM-58).
 */
export function ModificationForm({
  action,
  defaults,
  links,
  bounds,
  showsKnownInAdvance,
}: ModificationFormProps): ReactNode {
  const [state, dispatch] = useActionState(action, NOTHING_SENT);
  return (
    <Form
      action={dispatch}
      errors={state.errors}
      message={state.message}
      errorSummaryTitle={sentence('taxonomy.changeNotSaved')}
    >
      <ModificationResult result={state.result} links={links} />
      <ChangedSheetNotice current={state.current} />
      <SheetFields
        prefix=""
        defaults={defaults}
        bounds={bounds}
        isComplete
        showsKnownInAdvance={showsKnownInAdvance}
      />
      {state.preset !== undefined && <QualificationField preset={state.preset} />}
      <div>
        <OnlineOnlySubmit
          label={sentence(
            state.preset === undefined ? 'taxonomy.qualifyChange' : 'taxonomy.saveChange',
          )}
        />
      </div>
    </Form>
  );
}
