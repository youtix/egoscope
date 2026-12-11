import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';

import ts from 'typescript';
import { describe, expect, it } from 'vitest';

// Detection hands the facts without a validated type to the taxonomy as proposals and
// occurrences, and never writes a type, a sheet or a version (DET-35, TAX-18, D-12): no
// lint rule limits what it imports of the taxonomy, so this check reads every one of its
// production files, whatever the form of the import.

// The two modules that the check of DET-35 watches: the taxonomy, and the database for its tables.
const TAXONOMY = '@/lib/taxonomy';
const DATABASE = '@/lib/db';
const WATCHED = [TAXONOMY, DATABASE] as const;
// What detection may call of the taxonomy: its proposal and occurrence operations, which
// write no type, sheet or version, and its reads (TAX-18, D-12).
const NOT_WRITING_A_TYPE = new Set([
  'addOccurrence',
  'receiveDetectionProposal',
  'eraseOccurrencesOf',
  'proposalArticleReferences',
  'doNotReproposeList',
  'handledByCalendarList',
  'validatedSheets',
  'resolveTypeId',
  'resolveTypeIds',
  'getType',
]);
// The taxonomy's tables, which only the taxonomy writes (D-12).
const TAXONOMY_TABLES = new Set(
  ['taxonomy.ts', 'taxonomy-sheets.ts'].flatMap((file) => {
    const schema = readFileSync(path.join(import.meta.dirname, '..', 'db', 'schema', file), 'utf8');
    return [...schema.matchAll(/^export const (\w+) = pgTable\(/gmu)].map((match) => match[1]);
  }),
);

/**
 * A module that a source reaches: its path, null when the source computes it, and the names
 * it takes by value, or null when it takes the module whole or hides the names it uses.
 */
type Reach = Readonly<{ specifier: string | null; names: readonly string[] | null }>;

/** The paths of the sources below `folder`, every sub-folder included, tests left out. */
function sourcesBelow(folder: string): readonly string[] {
  return readdirSync(folder, { recursive: true, encoding: 'utf8' }).filter(
    (file) => /\.tsx?$/u.test(file) && !/\.test\.tsx?$/u.test(file),
  );
}

/** The names that a list of import or export specifiers takes by value, each under its own name. */
function namesOf(
  elements: readonly (ts.ImportSpecifier | ts.ExportSpecifier)[],
): readonly string[] {
  return elements
    .filter((element) => !element.isTypeOnly)
    .map((element) => (element.propertyName ?? element.name).text);
}

/** The names that an import takes by value: none for a type or bare import, null for a namespace or default import. */
function importedNames(clause: ts.ImportClause | undefined): readonly string[] | null {
  if (clause === undefined || clause.phaseModifier === ts.SyntaxKind.TypeKeyword) {
    return [];
  }
  const bindings = clause.namedBindings;
  return bindings !== undefined && clause.name === undefined && ts.isNamedImports(bindings)
    ? namesOf(bindings.elements)
    : null;
}

/** The names that a re-export passes on by value: none for a type re-export, null for a re-export of everything. */
function exportedNames(node: ts.ExportDeclaration): readonly string[] | null {
  if (node.isTypeOnly) {
    return [];
  }
  const clause = node.exportClause;
  return clause !== undefined && ts.isNamedExports(clause) ? namesOf(clause.elements) : null;
}

/** The path that `node` writes as a string, or null when it is computed. */
function literalOf(node: ts.Node | undefined): string | null {
  return node !== undefined && ts.isStringLiteralLike(node) ? node.text : null;
}

/** Whether `node` loads a module at run time: a dynamic import or a `require`. */
function isModuleLoad(node: ts.Node): node is ts.CallExpression {
  return (
    ts.isCallExpression(node) &&
    (node.expression.kind === ts.SyntaxKind.ImportKeyword ||
      (ts.isIdentifier(node.expression) && node.expression.text === 'require'))
  );
}

/** The module that `node` itself reaches, if any: an import, a re-export, an `import … = require`, a dynamic import or a `require`. */
function reachOf(node: ts.Node): Reach | undefined {
  if (ts.isImportDeclaration(node)) {
    return { specifier: literalOf(node.moduleSpecifier), names: importedNames(node.importClause) };
  }
  if (ts.isExportDeclaration(node) && node.moduleSpecifier !== undefined) {
    return { specifier: literalOf(node.moduleSpecifier), names: exportedNames(node) };
  }
  if (ts.isExternalModuleReference(node)) {
    return { specifier: literalOf(node.expression), names: null };
  }
  return isModuleLoad(node) ? { specifier: literalOf(node.arguments[0]), names: null } : undefined;
}

/** Every module that `source` reaches, in any form. */
function reachesOf(source: string): readonly Reach[] {
  const reaches: Reach[] = [];
  const visit = (node: ts.Node): void => {
    const reach = reachOf(node);
    if (reach !== undefined) {
      reaches.push(reach);
    }
    ts.forEachChild(node, visit);
  };
  visit(ts.createSourceFile('source.ts', source, ts.ScriptTarget.Latest));
  return reaches;
}

/** Whether the name `name`, taken by value from the watched module `module`, writes no type, sheet or version (D-12). */
function isAllowed(module: (typeof WATCHED)[number], name: string): boolean {
  return module === TAXONOMY ? NOT_WRITING_A_TYPE.has(name) : !TAXONOMY_TABLES.has(name);
}

/**
 * What one reach takes that DET-35 forbids (D-12): a name taken by value from the taxonomy
 * that is none of its proposal, occurrence or read operations, a table of the taxonomy
 * taken from the database, either module taken whole (a namespace or default import, a
 * re-export of everything, a dynamic import, a `require`) or below its entry point, and a
 * module whose path is computed.
 */
function forbiddenIn({ specifier, names }: Reach): readonly string[] {
  if (specifier === null) {
    return ['a computed module'];
  }
  const watched = WATCHED.find((module) => specifier.split('/').slice(0, 3).join('/') === module);
  if (watched === undefined) {
    return [];
  }
  if (specifier !== watched) {
    return [`${specifier}, below its entry point`];
  }
  if (names === null) {
    return [`${specifier}, taken whole`];
  }
  return names.filter((name) => !isAllowed(watched, name)).map((name) => `${name} of ${specifier}`);
}

/** What `source` reaches that DET-35 forbids, in any of its imports, re-exports or loads. */
function forbiddenReaches(source: string): readonly string[] {
  return reachesOf(source).flatMap((reach) => forbiddenIn(reach));
}

describe('the imports of detection', () => {
  it('[DET-35] [D-12] calls only the proposal and occurrence operations of the taxonomy and its reads, and reaches none of its tables', () => {
    const sources = sourcesBelow(import.meta.dirname).map((file) =>
      readFileSync(path.join(import.meta.dirname, file), 'utf8'),
    );
    const fromTaxonomy = sources
      .flatMap((source) => reachesOf(source))
      .filter((reach) => reach.specifier === TAXONOMY)
      .flatMap((reach) => reach.names ?? []);

    expect(fromTaxonomy).toContain('receiveDetectionProposal');
    expect(TAXONOMY_TABLES).toContain('eventTypes');
    expect(sources.flatMap((source) => forbiddenReaches(source))).toStrictEqual([]);
  });

  it('[DET-35] reads the sources of every folder below the module, and no test', () => {
    const database = sourcesBelow(path.join(import.meta.dirname, '..', 'db'));

    expect(database).toContain(path.join('schema', 'taxonomy.ts'));
    expect(database.filter((file) => file.includes('.test.'))).toStrictEqual([]);
  });

  it('[DET-35] [D-12] refuses every form that reaches a writer or a table of the taxonomy, and lets its operations and types through', () => {
    const forms = {
      named: "import { createProposal, getType } from '@/lib/taxonomy';",
      multiLine: "import {\n  addOccurrence,\n  attachAsOccurrence,\n} from '@/lib/taxonomy';",
      renamed: "import { editProposal as edit } from '@/lib/taxonomy';",
      namespace: "import * as taxonomy from '@/lib/taxonomy';\nvoid taxonomy.createProposal;",
      defaultImport: "import taxonomy from '@/lib/taxonomy';",
      reExport: "export { createProposal } from '@/lib/taxonomy';",
      reExportAll: "export * from '@/lib/taxonomy';",
      dynamic: "async function load() {\n  return import('@/lib/taxonomy');\n}",
      required: "const taxonomy = require('@/lib/taxonomy');",
      importRequire: "import taxonomy = require('@/lib/taxonomy');",
      computed: 'async function load(name: string) {\n  return import(name);\n}',
      deep: "import { getType } from '@/lib/taxonomy/queries';",
      table: "import { articles, eventTypes } from '@/lib/db';",
      databaseWhole: "import * as db from '@/lib/db';",
      allowed: [
        "import { addOccurrence, type EntryRefusal } from '@/lib/taxonomy';",
        "import type { TypeDetail } from '@/lib/taxonomy';",
        "export type { ReceivedFact } from '@/lib/taxonomy';",
        "import { articles } from '@/lib/db';",
        "import * as fs from 'node:fs';",
      ].join('\n'),
    };

    expect(
      Object.fromEntries(
        Object.entries(forms).map(([form, source]) => [form, forbiddenReaches(source)]),
      ),
    ).toStrictEqual({
      named: ['createProposal of @/lib/taxonomy'],
      multiLine: ['attachAsOccurrence of @/lib/taxonomy'],
      renamed: ['editProposal of @/lib/taxonomy'],
      namespace: ['@/lib/taxonomy, taken whole'],
      defaultImport: ['@/lib/taxonomy, taken whole'],
      reExport: ['createProposal of @/lib/taxonomy'],
      reExportAll: ['@/lib/taxonomy, taken whole'],
      dynamic: ['@/lib/taxonomy, taken whole'],
      required: ['@/lib/taxonomy, taken whole'],
      importRequire: ['@/lib/taxonomy, taken whole'],
      computed: ['a computed module'],
      deep: ['@/lib/taxonomy/queries, below its entry point'],
      table: ['eventTypes of @/lib/db'],
      databaseWhole: ['@/lib/db, taken whole'],
      allowed: [],
    });
  });
});
