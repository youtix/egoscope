import { io } from 'next/cache';
import { notFound } from 'next/navigation';

import { getDb } from '@/lib/db';
import { paths } from '@/lib/navigation';
import { getParam } from '@/lib/params';
import { coverageThresholdBounds, getType } from '@/lib/taxonomy';
import { Card, DefinitionList, EmptyState, GlossaryTerm, LinkButton } from '@/lib/ui';
import { sentence } from '@/lib/wording';

import { switchCriterion } from './criterion-actions';
import { CriterionForm } from './criterion-form';
import { modifyType } from './modification-actions';
import { ModificationForm } from './modification-form';
import { saveProposal } from './proposal-actions';
import { ProposalForm } from './proposal-form';

import type { SheetDefaults } from '@/lib/screen-parts';
import type { TypeDetail } from '@/lib/taxonomy';
import type { ReactNode } from 'react';

/**
 * Whether the switched-off criterion of `type` may be co-occurring cases: while the
 * parameter `sensitivity.coOccurringCasesDoubtful` counts them as doubtful, or when the
 * type already holds that criterion, which it may keep (ADR 0016, CL-TAX-17). Every form of
 * the screen that offers the criterion reads it here.
 */
function isCoOccurringOffered(type: TypeDetail, isCoOccurringDoubtful: boolean): boolean {
  return isCoOccurringDoubtful || type.switchedOffCriterion === 'co_occurring';
}

/** The values the fields of the sheet start with: the sheet in force and its criterion. */
function defaultsOf(type: TypeDetail): SheetDefaults {
  return { ...type.sheet, switchedOffCriterion: type.switchedOffCriterion };
}

/**
 * The lead above the form, whose two terms are their first labels on the screen and open
 * their definitions (IHM-15, CL-IHM-26): what a save of the sheet does, and which changes
 * are preset as substantive (TAX-20, TAX-22, H-TAX-08).
 */
function Lead({ isProposal }: Readonly<{ isProposal: boolean }>): ReactNode {
  return (
    <DefinitionList
      items={[
        {
          term: <GlossaryTerm term="typeSheet" />,
          key: 'typeSheet',
          details: sentence(
            isProposal ? 'taxonomy.editLeadProposal' : 'taxonomy.editLeadValidated',
          ),
        },
        {
          term: <GlossaryTerm term="datingRule" />,
          key: 'datingRule',
          details: sentence('taxonomy.editLeadDatingRule'),
        },
      ]}
    />
  );
}

/** Why a rejected or withdrawn type offers no edit, and the way back to its sheet (TAX-13, TAX-31). */
function NoEdit({ type }: Readonly<{ type: TypeDetail }>): ReactNode {
  return (
    <EmptyState
      title={sentence('taxonomy.noEditTitle')}
      reason={sentence(
        type.status === 'rejected' ? 'taxonomy.noEditRejected' : 'taxonomy.noEditWithdrawn',
      )}
      action={
        <LinkButton
          href={paths.typeSheet(type.id)}
          label={sentence('taxonomy.validationOpenTypeSheet')}
        />
      }
    />
  );
}

/**
 * The forms of `type`: the free edit of a proposal, with its switched-off criterion (TAX-20,
 * ADR 0016), or the qualified modification of a validated sheet (TAX-21, TAX-22) and, below it,
 * the switch of its criterion (CL-TAX-17); each starts from the version that fills its fields
 * (CL-IHM-18), and neither form of a sheet shows the known-in-advance mark of a
 * calendar-derived type, which stays known in advance (CL-TAX-20). An accepted switch mounts
 * the modification again, by its key, so that it saves from the new version.
 */
function SheetForm({
  type,
  isCoOccurringShown,
}: Readonly<{ type: TypeDetail; isCoOccurringShown: boolean }>): ReactNode {
  const isKnownInAdvanceShown = type.calendarDerivation === null;
  const links = {
    typeSheet: paths.typeSheet(type.id),
    eventsToReview: paths.eventsToReview(type.id),
  };
  return type.status === 'proposed' ? (
    <ProposalForm
      action={saveProposal.bind(null, type.id)}
      version={type.rowVersion}
      defaults={defaultsOf(type)}
      links={links}
      bounds={coverageThresholdBounds}
      offersCoOccurring={isCoOccurringShown}
      showsKnownInAdvance={isKnownInAdvanceShown}
    />
  ) : (
    <>
      <ModificationForm
        key={type.switchedOffCriterion ?? ''}
        action={modifyType.bind(null, type.id)}
        version={type.rowVersion}
        defaults={defaultsOf(type)}
        links={links}
        bounds={coverageThresholdBounds}
        showsKnownInAdvance={isKnownInAdvanceShown}
      />
      <CriterionForm
        action={switchCriterion.bind(null, type.id)}
        version={type.rowVersion}
        criterion={type.switchedOffCriterion}
        offersCoOccurring={isCoOccurringShown}
      />
    </>
  );
}

/**
 * The edit screen of the type `typeId`, read at the time of the request (TAX-01, TAX-20,
 * TAX-21, TAX-22): a proposal or a validated sheet under its name, with the lead and its
 * forms; a rejected or withdrawn type says why it offers no edit; an unknown type is the
 * screen of an item that no longer exists (CL-IHM-19). A server without a database is a
 * deployment fault, which the error screen shows.
 */
export async function EditScreen({ typeId }: Readonly<{ typeId: string }>): Promise<ReactNode> {
  await io();
  const database = await getDb();
  if (!database.ok) {
    throw new Error(`The server cannot read the type to edit: ${database.error.kind}.`);
  }
  const [type, isCoOccurringDoubtful] = await Promise.all([
    getType(database.db, typeId),
    getParam(database.db, 'sensitivity.coOccurringCasesDoubtful'),
  ]);
  if (type === null) {
    notFound();
  }
  if (type.status === 'rejected' || type.status === 'withdrawn') {
    return <NoEdit type={type} />;
  }
  return (
    <Card title={type.sheet.name}>
      <div className="flex flex-col gap-6">
        <Lead isProposal={type.status === 'proposed'} />
        <SheetForm
          type={type}
          isCoOccurringShown={isCoOccurringOffered(type, isCoOccurringDoubtful)}
        />
      </div>
    </Card>
  );
}
