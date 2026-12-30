// What a script of the fake language model says, and the answer written from it in the
// format of the classification (detection.md section 5.2). The port may not import the
// pure core, which holds that format: a contract test of `testing` checks each kind.
import { z } from 'zod';

import type { RequestArticle } from './types';

/** A fact the fake reports for one player of an article, `event` naming the recent event it is attached to. */
export type ScriptedFact = Readonly<{
  player: string;
  type: string;
  confidence: number;
  description: string;
  justification: string;
  event: string | null;
}>;

/**
 * What the fake answers for one article: its facts, none for an article without a fact;
 * a new type proposal; a fact without one of its fields; or output that breaks the schema.
 */
export type ScriptedPart =
  | Readonly<{ kind: 'facts'; facts: readonly ScriptedFact[] }>
  | Readonly<{ kind: 'proposal'; player: string; name: string; definition: string }>
  | Readonly<{ kind: 'missing_field'; fact: ScriptedFact; field: keyof ScriptedFact }>
  | Readonly<{ kind: 'schema_breaking' }>;

// The keys that name an article and a player, in the request (section 5.1) and the answer.
const ARTICLE_ID = 'article_id';
const PLAYER_ID = 'player_id';

const SENT_PLAYER = z.object({ [PLAYER_ID]: z.string() });
const SENT_ARTICLE = z.object({
  [ARTICLE_ID]: z.string(),
  title: z.string(),
  players: z.array(SENT_PLAYER),
});
const SENT_REQUEST = z.object({ articles: z.array(SENT_ARTICLE) });

// An article that the fake answers: its title, none for a plain text, and its players.
type SentArticle = Readonly<{ id: string; title: string | null; players: readonly string[] }>;

// What a script says of one player, `player` null for a fact scripted without it.
type Named = Readonly<{
  player: string | null;
  validatedTypeFacts: readonly object[];
  newTypeFacts: readonly object[];
}>;

const NO_FACT: ScriptedPart = { kind: 'facts', facts: [] };
const NO_CONTEXT: unknown = JSON.parse('{"injury_return":"unknown","game_stakes":"unknown"}');
const PROPOSAL_JUSTIFICATION = 'No validated type covers what the article reports.';

function parsedJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

// The articles of a text of the port: those of a classification request, or else the text
// as one article, under the port's identifier, with no title and no known player.
function sentArticles({ id, text }: RequestArticle): readonly SentArticle[] {
  const request = SENT_REQUEST.safeParse(parsedJson(text));
  if (!request.success) {
    return [{ id, title: null, players: [] }];
  }
  return request.data.articles.map((article) => ({
    id: article[ARTICLE_ID],
    title: article.title,
    players: article.players.map((player) => player[PLAYER_ID]),
  }));
}

// The key of a validated-type fact that writes each scripted field but the player.
const WRITTEN_BY: Readonly<Record<Exclude<keyof ScriptedFact, 'player'>, string>> = {
  type: 'event_type',
  confidence: 'detection_confidence',
  description: 'description',
  justification: 'justification',
  event: 'player_event_id',
};

// An object of an answer, its members given as pairs, since its keys are in snake case.
const objectOf = (members: readonly (readonly [string, unknown])[]): object =>
  Object.fromEntries(members);

// A validated-type fact, without the key that writes the scripted field `missing`.
function validatedTypeFact(fact: ScriptedFact, missing?: keyof ScriptedFact): object {
  const dropped = missing === undefined || missing === 'player' ? null : WRITTEN_BY[missing];
  const members: readonly (readonly [string, unknown])[] = [
    [WRITTEN_BY.type, fact.type],
    [WRITTEN_BY.confidence, fact.confidence],
    [WRITTEN_BY.description, fact.description],
    ['novelty', fact.event === null ? 'new_fact' : 'known_event'],
    [WRITTEN_BY.event, fact.event],
    ['timing_hint', null],
    ['context', NO_CONTEXT],
    [WRITTEN_BY.justification, fact.justification],
  ];
  return objectOf(members.filter(([key]) => key !== dropped));
}

function namedBy(part: Exclude<ScriptedPart, { kind: 'schema_breaking' }>): readonly Named[] {
  switch (part.kind) {
    case 'facts': {
      return part.facts.map((fact) => ({
        player: fact.player,
        validatedTypeFacts: [validatedTypeFact(fact)],
        newTypeFacts: [],
      }));
    }
    case 'proposal': {
      const fact = objectOf([
        ['suggested_name', part.name],
        ['suggested_definition', part.definition],
        ['justification', PROPOSAL_JUSTIFICATION],
      ]);
      return [{ player: part.player, validatedTypeFacts: [], newTypeFacts: [fact] }];
    }
    case 'missing_field': {
      const { fact, field } = part;
      const player = field === 'player' ? null : fact.player;
      const validatedTypeFacts = [validatedTypeFact(fact, field)];
      return [{ player, validatedTypeFacts, newTypeFacts: [] }];
    }
  }
}

// The part of one player in a result, without its identifier for a null `player`.
function playerPart(player: string | null, named: readonly Named[]): object {
  const own = named.filter((entry) => entry.player === player);
  return objectOf([
    ...(player === null ? [] : [[PLAYER_ID, player] as const]),
    ['validated_type_facts', own.flatMap((entry) => entry.validatedTypeFacts)],
    ['known_entry_facts', []],
    ['new_type_facts', own.flatMap((entry) => entry.newTypeFacts)],
    ['calendar_facts', []],
  ]);
}

// An article's result: a part for each of its players. When the script names a player who
// was not sent, or a fact without its player, only the parts that it names: empty parts for
// the others would answer "no fact" and hide the fault.
function resultText({ id, players }: SentArticle, part: ScriptedPart): string {
  if (part.kind === 'schema_breaking') {
    return `{"article_id":${JSON.stringify(id)},"players":[`;
  }
  const named = namedBy(part);
  const scripted = [...new Set(named.map(({ player }) => player))];
  const isAllSent = scripted.every((player) => player !== null && players.includes(player));
  const parts = (isAllSent ? players : scripted).map((player) => playerPart(player, named));
  return JSON.stringify({ [ARTICLE_ID]: id, players: parts });
}

// The script of an article: the one filed under its identifier, else under its title.
function scriptOf(
  scripts: ReadonlyMap<string, ScriptedPart>,
  { id, title }: SentArticle,
): ScriptedPart {
  return scripts.get(id) ?? (title === null ? undefined : scripts.get(title)) ?? NO_FACT;
}

/**
 * The text that the fake answers for the articles of a request (DET-12, DET-16): one result
 * per article, in their order, as `scripts`, keyed by identifier or title, says.
 */
export function answerText(
  scripts: ReadonlyMap<string, ScriptedPart>,
  articles: readonly RequestArticle[],
): string {
  const results = articles
    .flatMap((article) => sentArticles(article))
    .map((article) => resultText(article, scriptOf(scripts, article)));
  return `{"results":[${results.join(',')}]}`;
}
