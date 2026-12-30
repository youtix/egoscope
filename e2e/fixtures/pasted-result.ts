import { readFileSync } from 'node:fs';
import path from 'node:path';

import type { InstanceAnswer } from './instances';

// The answer of a research AI: a result in the format 1.0, fenced over several lines between
// two sentences. Of its four events, the second one has a public date that does not exist.
const TEMPLATE = readFileSync(
  path.join(
    import.meta.dirname,
    '../../data/fixtures/ai-exchange/research-result/journey/fenced-in-prose.txt',
  ),
  'utf8',
);

/** The answer of a research AI to the request of an instance of `own-request-to-do`, as the owner pastes it. */
export function pastedResult({ request, player }: InstanceAnswer<'own-request-to-do'>): string {
  return TEMPLATE.replaceAll('{{reference}}', () => request.reference)
    .replaceAll('{{playerId}}', () => player.id)
    .replaceAll('{{playerName}}', () => player.name);
}
