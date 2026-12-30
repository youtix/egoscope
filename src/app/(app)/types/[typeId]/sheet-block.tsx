import 'server-only';

import { io } from 'next/cache';
import { notFound } from 'next/navigation';
import { cache } from 'react';

import { proposedSupplements } from '@/lib/backtests';
import { eventTypes, getDb } from '@/lib/db';
import { paths } from '@/lib/navigation';
import { getParam } from '@/lib/params';
import { checklistFor, getType } from '@/lib/taxonomy';
import { formatZoneStatement } from '@/lib/time';
import { Button, Card, GlossaryTerm, LinkButton, Notice } from '@/lib/ui';
import { sentence, valueLabel } from '@/lib/wording';

import { RejectDecision, ReopenDecision, WithdrawDecision } from './decision-dialogs';
import { reactivateTypeAction } from './reactivation-actions';
import { ReactivateDecision } from './reactivation-form';
import { rejectType, reopenType } from './sheet-block-actions';
import { IllustrationSources, SheetFacts } from './sheet-facts';
import { acceptAllSheetSupplements } from './supplement-accept-all-actions';
import { acceptSheetSupplement } from './supplement-actions';
import { SupplementsSection } from './supplements-section';
import { withdrawTypeAction } from './withdrawal-actions';

import type { Database } from '@/lib/db';
import type { TypeDetail } from '@/lib/taxonomy';
import type { ReactNode } from 'react';

/** The database of the type sheet and the owner's zone, read once for the header and the block (IHM-14, CL-IHM-04). */
const screenContext = cache(async (): Promise<Readonly<{ db: Database; zone: string }>> => {
  const database = await getDb();
  if (!database.ok) {
    throw new Error(`The type sheet cannot reach the database: ${database.error.kind}.`);
  }
  return { db: database.db, zone: await getParam(database.db, 'display.timeZone') };
});

// The reasons of the closed list of a rejection, each with its label, in their order (TAX-13).
const REJECTION_REASONS = eventTypes.rejectionReason.enumValues.map((reason) => ({
  value: reason,
  label: valueLabel('TypeRejectionReason', reason),
}));

/** The statement at the top of the type sheet of the zone its times are written in, "Times in Paris time" (CL-IHM-04). */
export async function sheetZoneStatement(): Promise<string> {
  const { zone } = await screenContext();
  return formatZoneStatement(zone);
}

/** The links of a proposal: validate it, or edit its sheet (TAX-10, TAX-12). */
function ProposalLinks({ typeId }: Readonly<{ typeId: string }>): ReactNode {
  return (
    <div className="flex flex-wrap gap-3">
      <LinkButton
        href={paths.validateType(typeId)}
        label={sentence('taxonomy.validateTypeAction')}
      />
      <LinkButton href={paths.editTypeSheet(typeId)} label={sentence('interface.editTypeSheet')} />
    </div>
  );
}

/**
 * The links of a validated type: edit its sheet, review its events, its general trend, and
 * split it, never a calendar-derived type, which takes part in no split (CL-TAX-20).
 */
function ValidatedLinks({ type }: Readonly<{ type: TypeDetail }>): ReactNode {
  const { id } = type;
  return (
    <div className="flex flex-wrap gap-3">
      <LinkButton href={paths.editTypeSheet(id)} label={sentence('interface.editTypeSheet')} />
      <LinkButton href={paths.eventsToReview(id)} label={sentence('taxonomy.reviewTypeEvents')} />
      <LinkButton href={paths.generalTrend(id)} label={sentence('sensitivity.openGeneralTrend')} />
      {type.calendarDerivation === null && (
        <LinkButton href={paths.splitType(id)} label={sentence('taxonomy.splitThisType')} />
      )}
    </div>
  );
}

/**
 * Says that the full derivation of a calendar-derived type started, while its last change of
 * status is its reactivation, whose form is gone by then with its answer (TAX-32, CL-TAX-20).
 */
function DerivationNotice({ type }: Readonly<{ type: TypeDetail }>): ReactNode {
  const isReactivated = type.transitions.at(-1)?.from === 'withdrawn';
  return isReactivated && type.calendarDerivation !== null ? (
    <Notice tone="info" message={sentence('taxonomy.reactivationDerivationStarted')} />
  ) : null;
}

/** The card of the decisions of a type. */
function DecisionsCard({ children }: Readonly<{ children: ReactNode }>): ReactNode {
  return (
    <Card title={sentence('taxonomy.decisionsTitle')}>
      <div className="flex flex-col gap-6">{children}</div>
    </Card>
  );
}

/**
 * The reactivation of a withdrawn type through its checklist, unavailable with its reason
 * for a type that a merge absorbed or a split replaced (TAX-32, CL-TAX-11).
 */
function Reactivation({ type }: Readonly<{ type: TypeDetail }>): ReactNode {
  const { id, rowVersion, withdrawalReasonKind } = type;
  if (withdrawalReasonKind === 'merged_into' || withdrawalReasonKind === 'split_into') {
    return (
      <Button
        label={sentence('taxonomy.reactivateType')}
        disabledReason={
          withdrawalReasonKind === 'merged_into'
            ? sentence('taxonomy.mergedTypeNotReactivated')
            : sentence('taxonomy.splitTypeNotReactivated')
        }
      />
    );
  }
  return (
    <ReactivateDecision
      typeId={id}
      version={rowVersion}
      action={reactivateTypeAction}
      points={checklistFor(type)}
    />
  );
}

/**
 * The decision and the links that the status of `type` offers, with the version that the
 * page shows (TAX-10, TAX-13, TAX-14, TAX-31, TAX-32, CL-IHM-18).
 */
function Decisions({ type }: Readonly<{ type: TypeDetail }>): ReactNode {
  const target = { typeId: type.id, version: type.rowVersion };
  switch (type.status) {
    case 'proposed': {
      return (
        <DecisionsCard>
          <RejectDecision
            {...target}
            action={rejectType}
            reasons={REJECTION_REASONS}
            hasSources={type.illustrationSources.length > 0}
          />
          <ProposalLinks typeId={type.id} />
        </DecisionsCard>
      );
    }
    case 'rejected': {
      return (
        <DecisionsCard>
          <ReopenDecision {...target} action={reopenType} />
        </DecisionsCard>
      );
    }
    case 'validated': {
      return (
        <DecisionsCard>
          <DerivationNotice type={type} />
          <WithdrawDecision {...target} action={withdrawTypeAction} />
          <ValidatedLinks type={type} />
        </DecisionsCard>
      );
    }
    case 'withdrawn': {
      return (
        <DecisionsCard>
          <Reactivation type={type} />
        </DecisionsCard>
      );
    }
  }
}

/**
 * The sheet of a type (IHM-31, TAX-01, TAX-03, TAX-08, TAX-10, SEN-19): its facts, a
 * proposal's illustration sources in their stored order (CL-TAX-16), then the decisions
 * and links that its status allows: reject and the links to validate and edit for a
 * proposal; reopen for a rejected type; withdraw and the links to edit, review the events,
 * the trend and split, never split for a calendar-derived type, for a validated type;
 * reactivate for a withdrawn type (TAX-32, CL-TAX-20). Under them, for a validated research
 * type alone, the supplements proposed for it (BKT-05, CL-BKT-25), which are read for no
 * other type. An unknown type is a missing page (CL-IHM-19).
 */
export async function SheetBlock({ typeId }: Readonly<{ typeId: string }>): Promise<ReactNode> {
  // The sheet is read at the time of the request, never in a prerender.
  await io();
  const { db, zone } = await screenContext();
  const type = await getType(db, typeId);
  if (type === null) {
    notFound();
  }
  const proposals =
    type.status === 'validated' && type.calendarDerivation === null
      ? await proposedSupplements(db, { eventTypeId: type.id })
      : null;
  return (
    <>
      <Card title={<GlossaryTerm term="typeSheet" />}>
        <SheetFacts type={type} zone={zone} />
      </Card>
      {type.illustrationSources.length > 0 && (
        <Card title={sentence('taxonomy.illustrationSources')}>
          <p className="text-ink-muted">{sentence('taxonomy.illustrationSourcesHint')}</p>
          <IllustrationSources sources={type.illustrationSources} zone={zone} />
        </Card>
      )}
      <Decisions type={type} />
      {proposals !== null && (
        <SupplementsSection
          typeId={type.id}
          proposals={proposals}
          action={acceptSheetSupplement}
          acceptAllAction={acceptAllSheetSupplements}
        />
      )}
    </>
  );
}
