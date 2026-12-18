// The facts that touch the ego without a validated type, handed to the taxonomy as type
// proposals and occurrences (DET-34, DET-35, TAX-18): detection never writes a type, a
// sheet or a version. Internal to the module, for the classification of the queue; split
// from proposals.ts, which applies the owner's decisions on the proposals, for its size.
import 'server-only';

import { eq } from 'drizzle-orm';

import { articleParts, articles, classificationFacts, classificationResults } from '@/lib/db';
import { emit } from '@/lib/outbox';
import { err, ok } from '@/lib/result';
import { addOccurrence, getType, receiveDetectionProposal } from '@/lib/taxonomy';
import { toEpochMs } from '@/lib/time';
import { sentence } from '@/lib/wording';

import { deriveArticleStatus } from './article-status';

import type { ArticleRow, ArticleStatusRefusal } from '@/lib/collection';
import type { Transaction } from '@/lib/db';
import type { Result } from '@/lib/result';
import type {
  DetectedFact,
  EntryRefusal,
  InvalidProposalFields,
  ReceivedFact,
} from '@/lib/taxonomy';

type ProcessingStatus = ArticleRow['processingStatus'];

/**
 * A new-type fact of a classification result (DET-16, DET-34): the suggested name and
 * definition and the justification, each null where the text checks of CL-DET-18
 * replaced it by « texte non conservé ».
 */
type NewTypeFact = Readonly<{
  kind: 'new_type';
  classificationResultId: number;
  suggestedTypeName: string | null;
  suggestedTypeDefinition: string | null;
  justification: string | null;
}>;

/**
 * A fact that the model matched to the entry `eventTypeId` of the do-not-repropose list,
 * a pending proposal, a rejected or a withdrawn type (DET-14, DET-34), with its
 * justification, null where CL-DET-18 replaced it.
 */
type KnownEntryFact = Readonly<{
  kind: 'known_entry';
  classificationResultId: number;
  eventTypeId: string;
  justification: string | null;
}>;

/** A fact that touches the ego without a validated type (DET-34). */
type ProposalFact = NewTypeFact | KnownEntryFact;

/**
 * What became of a fact handed over (DET-34, DET-55, CL-DET-25): its row, the type it
 * belongs to, what it adds to the run's counters, one proposal transmitted or one
 * occurrence added, and the state its article was given.
 */
type HandedOverFact = Readonly<{
  factId: number;
  eventTypeId: string;
  proposalsSubmitted: number;
  occurrencesAdded: number;
  articleStatus: ProcessingStatus;
}>;

/** Why a fact was not handed over: the taxonomy refused it, or its article's state was not written. */
type HandOverRefusal =
  | InvalidProposalFields
  | EntryRefusal
  | Readonly<{ kind: 'article_status_refused'; refusal: ArticleStatusRefusal }>;

/** The pass that hands the fact over, for the fact it emits (TEL-19). */
type HandOverOptions = Readonly<{ passId?: string }>;

// The outcome of a fact of a pending proposal, and of one of a rejected or withdrawn type (DET-34).
export const LINKED = { outcome: 'linked_to_proposal', notRelevantReason: null } as const;
const TYPE_CLOSED = {
  outcome: 'not_relevant',
  notRelevantReason: 'type_rejected_or_withdrawn',
} as const;

/** A text of the model, or the « texte non conservé » mention that replaced it (CL-DET-18). */
const kept = (text: string | null): string => text ?? sentence('notifications.textNotKept');

/**
 * The fact of the result `classificationResultId` as the taxonomy takes it (TAX-18,
 * CL-DET-19): the part's player, the article's link, outlet, title and retained
 * publication instant with its precision, and `justification`; with the article's id.
 */
async function detectedFactOf(
  tx: Transaction,
  classificationResultId: number,
  justification: string | null,
): Promise<Readonly<{ articleId: number; fact: DetectedFact }>> {
  const [row] = await tx
    .select({
      articleId: articles.id,
      playerId: articleParts.playerId,
      url: articles.link,
      outlet: articles.outletName,
      title: articles.title,
      publishedAt: articles.retainedPublishedAt,
      publicationPrecision: articles.retainedPublishedAtPrecision,
    })
    .from(classificationResults)
    .innerJoin(articleParts, eq(articleParts.id, classificationResults.articlePartId))
    .innerJoin(articles, eq(articles.id, articleParts.articleId))
    .where(eq(classificationResults.id, classificationResultId));
  if (row === undefined) {
    throw new Error(`No classification result has the id ${String(classificationResultId)}.`);
  }
  const { articleId, playerId, publishedAt, ...reference } = row;
  const article = { ...reference, publishedAt: toEpochMs(publishedAt.getTime()) };
  return { articleId, fact: { playerId, article, justification: kept(justification) } };
}

/**
 * The outcome of a fact of the entry `typeId` of the do-not-repropose list (DET-34):
 * linked while it is a pending proposal, else not relevant « type rejeté ou retiré ».
 */
export async function entryOutcome(
  tx: Transaction,
  typeId: string,
): Promise<typeof LINKED | typeof TYPE_CLOSED> {
  const entry = await getType(tx, typeId);
  return entry?.status === 'proposed' ? LINKED : TYPE_CLOSED;
}

/** Hands `fact` to the taxonomy: a new proposal for a new-type fact, an occurrence of its entry otherwise. */
async function receive(
  tx: Transaction,
  fact: ProposalFact,
  detected: DetectedFact,
): Promise<Result<ReceivedFact, InvalidProposalFields | EntryRefusal>> {
  if (fact.kind === 'known_entry') {
    return addOccurrence(tx, fact.eventTypeId, detected);
  }
  return receiveDetectionProposal(tx, {
    name: kept(fact.suggestedTypeName),
    definition: kept(fact.suggestedTypeDefinition),
    fact: detected,
  });
}

/** The type that a fact handed over belongs to, and the outcome that its status gives the fact (DET-34). */
type FactLink = Readonly<{ typeId: string; outcome: typeof LINKED | typeof TYPE_CLOSED }>;

/**
 * Stores `fact` as a fact of the type `link.typeId`, its texts null where they were
 * replaced (CL-DET-18), with the outcome `link.outcome` (DET-34); gives its id.
 */
async function insertFact(tx: Transaction, fact: ProposalFact, link: FactLink): Promise<number> {
  const { classificationResultId, kind, justification } = fact;
  const suggested =
    fact.kind === 'new_type'
      ? {
          suggestedTypeName: fact.suggestedTypeName,
          suggestedTypeDefinition: fact.suggestedTypeDefinition,
        }
      : {};
  const [row] = await tx
    .insert(classificationFacts)
    .values({
      classificationResultId,
      kind,
      eventTypeId: link.typeId,
      justification,
      ...suggested,
      ...link.outcome,
    })
    .returning({ id: classificationFacts.id });
  if (row === undefined) {
    throw new Error('The insert of a classification fact returned no row.');
  }
  return row.id;
}

/**
 * Hands `fact`, which touches the ego without a validated type, to the taxonomy in the
 * caller's transaction `tx` (DET-34, DET-35, CL-DET-18, CL-DET-19, TAX-18): it creates no
 * event and no type. A new-type fact becomes a new proposal, through
 * `taxonomy.receiveDetectionProposal`, with the part's player, the suggested name and
 * definition, the justification as the reason why no validated type fits and the
 * article's link, outlet, title and retained publication instant, each replaced text
 * given as « texte non conservé »; the one `type_proposal_new` fact is emitted for the
 * pass `options.passId` when the taxonomy reports a new proposal, and never for an
 * occurrence (TEL-14). A known-entry fact becomes an occurrence of its entry, through
 * `taxonomy.addOccurrence`, with its justification. The fact is stored linked to the
 * proposal while its type is a pending proposal, and not relevant « type rejeté ou
 * retiré » when it is a rejected or withdrawn type; the article's state is then derived
 * again. Refused, before any write, as the taxonomy refuses the proposal or the entry;
 * a refusal of the article's state leaves the caller to roll back.
 */
export async function handOverFact(
  tx: Transaction,
  fact: ProposalFact,
  options: HandOverOptions = {},
): Promise<Result<HandedOverFact, HandOverRefusal>> {
  const { articleId, fact: detected } = await detectedFactOf(
    tx,
    fact.classificationResultId,
    fact.justification,
  );
  const received = await receive(tx, fact, detected);
  if (!received.ok) {
    return received;
  }
  const { typeId, created } = received.value;
  if (created) {
    await emit(tx, { kind: 'type_proposal_new', eventTypeId: typeId }, options.passId);
  }
  // A new proposal is pending: only an entry that already existed has its status read.
  const outcome = created ? LINKED : await entryOutcome(tx, typeId);
  const factId = await insertFact(tx, fact, { typeId, outcome });
  const derived = await deriveArticleStatus(tx, articleId);
  if (!derived.ok) {
    return err({ kind: 'article_status_refused', refusal: derived.error });
  }
  return ok({
    factId,
    eventTypeId: typeId,
    proposalsSubmitted: created ? 1 : 0,
    occurrencesAdded: created ? 0 : 1,
    articleStatus: derived.value,
  });
}
