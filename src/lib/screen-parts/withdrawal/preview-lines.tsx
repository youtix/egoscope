import { GlossaryTerm } from '@/lib/ui';
import { formatCount, sentence } from '@/lib/wording';

import type { DefinitionItem } from '@/lib/ui';
import type { PreviewLine } from '@/lib/withdrawal';

/** The line of the kind `kind`, which a preview holds once at most. */
function lineOf<Kind extends PreviewLine['kind']>(
  lines: readonly PreviewLine[],
  kind: Kind,
): Extract<PreviewLine, { kind: Kind }> | undefined {
  return lines.find((line): line is Extract<PreviewLine, { kind: Kind }> => line.kind === kind);
}

/** The sentence that `write` makes of `count`, or none at zero. */
function counted(count: number, write: (k: string) => string): readonly string[] {
  return count === 0 ? [] : [write(formatCount(count))];
}

/** The fact of the term `term`, whose details are its `sentences`, or none without a sentence. */
function factOf(
  term: 'alertSheet' | 'article',
  sentences: readonly string[],
): readonly DefinitionItem[] {
  return sentences.length === 0
    ? []
    : [{ term: <GlossaryTerm term={term} />, key: term, details: sentences.join(' ') }];
}

/**
 * What an erasure takes from the alert sheets, then from the articles, as facts of "What
 * disappears" (DSN-27, DSN-28, CL-DSN-23): for each, how many are erased, then how many are
 * kept, in numbers only (CL-DSN-19). A number at zero gives no sentence, and two of them, or
 * no line of that kind, no fact.
 */
export function erasedItems(lines: readonly PreviewLine[]): readonly DefinitionItem[] {
  const sheets = lineOf(lines, 'alertSheets');
  const articles = lineOf(lines, 'articles');
  return [
    ...factOf('alertSheet', [
      ...counted(sheets?.erasedCount ?? 0, (k) => sentence('sensitiveData.sheetsErased', { k })),
      ...counted(sheets?.keptCount ?? 0, (k) => sentence('sensitiveData.sheetsKept', { k })),
    ]),
    ...factOf('article', [
      ...counted(articles?.erasedCount ?? 0, (k) =>
        sentence('sensitiveData.articlesErased', { k }),
      ),
      ...counted(articles?.keptCount ?? 0, (k) => sentence('sensitiveData.articlesKept', { k })),
    ]),
  ];
}

/**
 * How many messages already sent mention what is erased, zero without a line (DSN-28,
 * CL-DSN-19, CL-TEL-09): each screen writes its own limit with it.
 */
export function sentMessageCount(lines: readonly PreviewLine[]): number {
  return lineOf(lines, 'messages')?.sentCount ?? 0;
}
