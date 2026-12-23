'use server';

import { eq } from 'drizzle-orm';
import { refresh } from 'next/cache';
import { redirect } from 'next/navigation';

import { requireSession } from '@/lib/auth';
import { acceptSupplement, proposedSupplements } from '@/lib/backtests';
import { eventTypes, getDb } from '@/lib/db';
import { paths } from '@/lib/navigation';
import { ok } from '@/lib/result';
import { requestRun } from '@/lib/scheduler';
import { parseConfirmedPoints, sheetRefusalErrors } from '@/lib/screen-parts';
import { registry } from '@/lib/tasks';
import {
  checklistFor,
  coverageThresholdBounds,
  recordProposedSupplements,
  sheetContent,
  validate,
} from '@/lib/taxonomy';
import { label, sentence } from '@/lib/wording';

import {
  ACCEPTANCE_TARGET,
  CHECKLIST_PREFIX,
  incompleteSheetSentence,
  VALIDATION_TARGET,
} from './schema';

import type {
  AcceptanceState,
  AcceptanceTarget,
  ValidationState,
  ValidationTarget,
} from './schema';
import type { SupplementRefusal } from '@/lib/backtests';
import type { Database, Transaction } from '@/lib/db';
import type { Result } from '@/lib/result';
import type { EventTypeRow, ValidationRefusal } from '@/lib/taxonomy';

/** A refusal written as a message on the whole form, which no box explains. */
const failed = (message: string): ValidationState => ({ status: 'failed', message, errors: {} });

const TYPE_GONE = failed(sentence('taxonomy.validationTypeGone'));
const VALIDATION_UNAVAILABLE = failed(sentence('taxonomy.validationUnavailable'));
const VALIDATION_DONE: ValidationState = { status: 'succeeded' };
const ACCEPTANCE_DONE: AcceptanceState = { status: 'succeeded' };
/** The answer of an acceptance refused with `message`. */
const failedAcceptance = (message: string): AcceptanceState => ({ status: 'failed', message });
const ACCEPTANCE_UNAVAILABLE = failedAcceptance(sentence('backtests.actionUnavailable'));

/** What the checklist form shows of a refusal of `validate` (TAX-01, TAX-12, CL-IHM-18). */
function refusalState(refusal: ValidationRefusal): ValidationState {
  switch (refusal.kind) {
    case 'no_longer_exists': {
      return TYPE_GONE;
    }
    case 'not_proposed': {
      return failed(
        sentence('taxonomy.validationNotProposed', {
          status: label('EventTypeStatus', refusal.status),
        }),
      );
    }
    case 'changed_elsewhere': {
      const { current } = refusal;
      return {
        status: 'changed_elsewhere',
        current: { version: current.rowVersion, sheet: sheetContent(current) },
      };
    }
    case 'incomplete_sheet': {
      return failed(incompleteSheetSentence(refusal.missing));
    }
    case 'unconfirmed_points': {
      return {
        status: 'failed',
        message: undefined,
        errors: sheetRefusalErrors(refusal, {
          prefix: CHECKLIST_PREFIX,
          bounds: coverageThresholdBounds,
        }),
      };
    }
  }
}

/** The calendar derivation of the stored type `typeId`, which decides its dating point (CL-TAX-20). */
async function storedDerivation(
  tx: Transaction,
  typeId: string,
): Promise<Pick<EventTypeRow, 'calendarDerivation'>> {
  const [stored] = await tx
    .select({ calendarDerivation: eventTypes.calendarDerivation })
    .from(eventTypes)
    .where(eq(eventTypes.id, typeId));
  return stored ?? { calendarDerivation: null };
}

/**
 * The composition of a validation (module map section 1.7, TAX-20, CL-BKT-25): the type
 * validated with the points of its stored checklist that the form confirmed, then the
 * supplementary requests proposed for it counted on its version 1, in the transaction
 * `tx`, so that the validation and its count are committed together or not at all.
 */
async function validated(
  tx: Transaction,
  { typeId, expectedVersion }: ValidationTarget,
  formData: FormData,
): Promise<Result<EventTypeRow, ValidationRefusal>> {
  const points = checklistFor(await storedDerivation(tx, typeId));
  const confirmed = parseConfirmedPoints(formData, points, CHECKLIST_PREFIX);
  const validation = await validate(tx, typeId, { confirmed, expectedVersion });
  if (!validation.ok) {
    return validation;
  }
  const proposals = await proposedSupplements(tx, { eventTypeId: typeId });
  await recordProposedSupplements(tx, validation.value.version.id, proposals.length);
  return ok(validation.value.type);
}

/**
 * Sends a device without an open session back to `path`, whose guard sends it to the login
 * page or to "Choose your password" (IHM-10, TRV-58): a Server Action is a public endpoint,
 * so it checks the session before anything else (module map section 1.5).
 */
async function requireOwner(path: ReturnType<typeof paths.validateType>): Promise<void> {
  const session = await requireSession(path);
  if (!session.ok) {
    redirect(path);
  }
}

/** The database of the action, after the session check, or null when it cannot answer. */
async function database(): Promise<Database | null> {
  const opened = await getDb();
  return opened.ok ? opened.db : null;
}

/**
 * Validates a proposal from its screen (TAX-12, TAX-19, TAX-20, CA-TAX-01, CA-TAX-02,
 * CA-TAX-11): for an open session only, with the points of its checklist that the owner
 * confirmed, if it is still at the version the screen showed (CL-IHM-18). The validation and
 * the count of the supplementary requests that it proposes are one transaction; once it is
 * committed, the runs of the work it recorded are asked, the calendar derivation of a
 * calendar-derived type first, then the recalculation (CL-SEN-16), and the screen is read
 * again, with the supplements to accept. A refusal keeps the boxes the owner checked, with
 * what to put right, or the proposal as it now stands.
 */
export async function validateType(
  target: ValidationTarget,
  _previous: ValidationState,
  formData: FormData,
): Promise<ValidationState> {
  const parsed = VALIDATION_TARGET.safeParse(target);
  if (!parsed.success) {
    return TYPE_GONE;
  }
  await requireOwner(paths.validateType(parsed.data.typeId));
  const db = await database();
  if (db === null) {
    return VALIDATION_UNAVAILABLE;
  }
  const result = await db.transaction(async (tx) => validated(tx, parsed.data, formData));
  if (!result.ok) {
    return refusalState(result.error);
  }
  if (result.value.calendarDerivation !== null) {
    await requestRun(db, registry(), 'calendar-derivation');
  }
  await requestRun(db, registry(), 'recalculation');
  refresh();
  return VALIDATION_DONE;
}

/** What an acceptance form shows of a refusal, as the backtest block of a player writes it (BKT-01, BKT-05, CL-BKT-10, CL-BKT-25). */
function acceptanceRefusal(refusal: SupplementRefusal): AcceptanceState {
  switch (refusal) {
    case 'player_not_found': {
      return failedAcceptance(sentence('backtests.playerNotFound'));
    }
    case 'player_withdrawn': {
      return failedAcceptance(sentence('backtests.playerWithdrawn'));
    }
    case 'not_proposed': {
      return failedAcceptance(sentence('backtests.supplementNotProposed'));
    }
    case 'career_not_started': {
      return failedAcceptance(sentence('backtests.careerNotStarted'));
    }
  }
}

/**
 * Accepts the supplementary request proposed to one player for the validated type, by the
 * owner's own act (BKT-05, CL-BKT-25, CL-BKT-26, CA-TAX-11): for an open session only, in one
 * transaction, which creates his supplement to do and journals it; the screen is then read
 * again. A player gone or withdrawn meanwhile, or a supplement no longer proposed, asks for
 * the screen to be read again; a player whose career has not started yet has nothing to
 * research.
 */
export async function acceptTypeSupplement(target: AcceptanceTarget): Promise<AcceptanceState> {
  const parsed = ACCEPTANCE_TARGET.safeParse(target);
  if (!parsed.success) {
    return acceptanceRefusal('not_proposed');
  }
  const { typeId, playerId } = parsed.data;
  await requireOwner(paths.validateType(typeId));
  const db = await database();
  if (db === null) {
    return ACCEPTANCE_UNAVAILABLE;
  }
  const accepted = await db.transaction(async (tx) =>
    acceptSupplement(tx, { proposal: 'type', eventTypeId: typeId, playerId }),
  );
  if (!accepted.ok) {
    return acceptanceRefusal(accepted.error);
  }
  refresh();
  return ACCEPTANCE_DONE;
}
