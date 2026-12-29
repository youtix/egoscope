import 'server-only';

import { notFound } from 'next/navigation';

import { proposedSupplements } from '@/lib/backtests';
import { getDb } from '@/lib/db';
import { paths } from '@/lib/navigation';
import { checklistFor, getType, missingSheetElements } from '@/lib/taxonomy';
import { Card, LinkButton, Notice, PageHeader } from '@/lib/ui';
import { label, sentence } from '@/lib/wording';

import { acceptAllTypeSupplements } from './accept-all-actions';
import { acceptTypeSupplement, validateType } from './actions';
import { ChecklistForm, SheetElements } from './checklist-form';
import { incompleteSheetSentence } from './schema';
import { SupplementsStep } from './supplements-step';

import type { SupplementProposal } from '@/lib/backtests';
import type { TypeDetail } from '@/lib/taxonomy';
import type { ReactNode } from 'react';

/** A proposal, which this screen validates once its sheet is complete and its checklist confirmed. */
function Proposal({ type }: Readonly<{ type: TypeDetail }>): ReactNode {
  const missing = missingSheetElements(type.sheet);
  if (missing.length > 0) {
    return (
      <div className="flex flex-col gap-4">
        <Notice tone="warning" message={incompleteSheetSentence(missing)} />
        <LinkButton
          href={paths.editTypeSheet(type.id)}
          label={sentence('interface.editTypeSheet')}
        />
      </div>
    );
  }
  return (
    <>
      <Card title={sentence('taxonomy.validationSheetTitle')}>
        <SheetElements sheet={type.sheet} />
      </Card>
      <ChecklistForm
        action={validateType}
        typeId={type.id}
        version={type.rowVersion}
        points={checklistFor(type)}
      />
    </>
  );
}

/**
 * A validated type: the derivation that a calendar-derived type started (CL-TAX-19,
 * CL-TAX-20), or the supplementary requests that a research type proposes (TAX-20, BKT-05),
 * then the link to its sheet (TAX-12).
 */
function Validated({
  type,
  proposals,
}: Readonly<{ type: TypeDetail; proposals: readonly SupplementProposal[] }>): ReactNode {
  return (
    <>
      <Notice tone="success" message={sentence('taxonomy.typeValidated')} />
      {type.calendarDerivation === null ? (
        <SupplementsStep
          action={acceptTypeSupplement}
          acceptAllAction={acceptAllTypeSupplements}
          typeId={type.id}
          proposals={proposals}
        />
      ) : (
        <Notice tone="info" message={sentence('taxonomy.validationDerivationStarted')} />
      )}
      <LinkButton
        href={paths.typeSheet(type.id)}
        label={sentence('taxonomy.validationOpenTypeSheet')}
      />
    </>
  );
}

/** The state of the type: a proposal to validate, validated, or rejected or withdrawn. */
function Body({
  type,
  proposals,
}: Readonly<{ type: TypeDetail; proposals: readonly SupplementProposal[] }>): ReactNode {
  switch (type.status) {
    case 'proposed': {
      return <Proposal type={type} />;
    }
    case 'validated': {
      return <Validated type={type} proposals={proposals} />;
    }
    case 'rejected':
    case 'withdrawn': {
      return (
        <Notice
          tone="info"
          message={sentence('taxonomy.validationNotProposed', {
            status: label('EventTypeStatus', type.status),
          })}
        />
      );
    }
  }
}

/** Whether `type` is a validated research type, which proposes supplementary requests (CL-TAX-20). */
const isValidatedResearchType = (type: TypeDetail): boolean =>
  type.status === 'validated' && type.calendarDerivation === null;

/**
 * The validation screen of the type `typeId` (TAX-01, TAX-12, TAX-19, TAX-20, CA-TAX-01,
 * CA-TAX-02, CA-TAX-11): a proposal whose sheet lacks an element names each one, with the
 * way to the sheet's editing; a complete one shows its sheet and its clean-and-datable
 * checklist to confirm point by point. Once validated, a research type lists the
 * supplementary requests that it proposes, and a calendar-derived type says that its
 * derivation started; a rejected or withdrawn type says that it is no longer a proposal. An
 * unknown type is the "not found" screen (CL-IHM-19), and a server without a database a
 * deployment fault, which the error screen shows.
 */
export async function ValidationScreen({
  typeId,
}: Readonly<{ typeId: string }>): Promise<ReactNode> {
  const database = await getDb();
  if (!database.ok) {
    throw new Error(`The server cannot read the type to validate: ${database.error.kind}.`);
  }
  const type = (await getType(database.db, typeId)) ?? notFound();
  const proposals = isValidatedResearchType(type)
    ? await proposedSupplements(database.db, { eventTypeId: type.id })
    : [];
  return (
    <div className="flex flex-col gap-6">
      <PageHeader title={sentence('interface.validation')} description={type.sheet.name} />
      <Body type={type} proposals={proposals} />
    </div>
  );
}
