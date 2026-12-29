'use client';

import { useActionState } from 'react';

import { OnlineOnlySubmit } from '@/lib/offline';
import { SheetFields } from '@/lib/screen-parts';
import { Form } from '@/lib/ui';
import { sentence } from '@/lib/wording';

import { ChangedSheetNotice } from './changed-sheet-notice';
import { ModificationResult } from './modification-result';

import type { EditState, ResultLinks } from './schema';
import type { SheetDefaults } from '@/lib/screen-parts';
import type { CoverageThresholdBounds } from '@/lib/taxonomy';
import type { ReactNode } from 'react';

/** A Server Action of the edit screen, its type bound. */
export type EditAction = (previous: EditState, formData: FormData) => Promise<EditState>;

export type ProposalFormProps = Readonly<{
  /** The save of the proposal, `saveProposal` with its type. */
  action: EditAction;
  /** The version of the sheet that `defaults` holds, which the first save sends (CL-IHM-18). */
  version: number;
  /** The sheet as the screen read it, with its switched-off criterion. */
  defaults: SheetDefaults;
  /** The addresses that the result of a save links to (TAX-25, IHM-56). */
  links: ResultLinks;
  /** The bounds of the coverage threshold (CL-TAX-14). */
  bounds: CoverageThresholdBounds;
  /** Whether co-occurring cases may be switched off (ADR 0016, CL-TAX-17). */
  offersCoOccurring: boolean;
  /** False for a calendar-derived type, which stays known in advance (CL-TAX-20). */
  showsKnownInAdvance: boolean;
}>;

/**
 * The edit of a proposal (TAX-01, TAX-20): every element of its sheet, both marks, the
 * coverage threshold and the switched-off criterion, saved as they are, with no version;
 * the result of a save, or the sheet as it now stands beside the kept input when it changed
 * elsewhere. The state of the action holds the version that a save sends, so that a screen
 * rendered again around the kept input never passes it off as current (CL-IHM-18, IHM-04).
 * Its submit needs the server (IHM-58).
 */
export function ProposalForm({
  action,
  version,
  defaults,
  links,
  bounds,
  offersCoOccurring,
  showsKnownInAdvance,
}: ProposalFormProps): ReactNode {
  const [state, dispatch] = useActionState(action, { version });
  return (
    <Form
      action={dispatch}
      errors={state.errors}
      message={state.message}
      errorSummaryTitle={sentence('taxonomy.proposalNotSaved')}
    >
      <ModificationResult result={state.result} links={links} />
      <ChangedSheetNotice current={state.current} />
      <SheetFields
        prefix=""
        defaults={defaults}
        bounds={bounds}
        isComplete={false}
        criterion={{ offersCoOccurring }}
        showsKnownInAdvance={showsKnownInAdvance}
      />
      <div>
        <OnlineOnlySubmit label={sentence('taxonomy.saveProposal')} />
      </div>
    </Form>
  );
}
