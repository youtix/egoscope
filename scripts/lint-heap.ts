/**
 * The heap of the whole-project lint. ESLint's type-aware rules hold the TypeScript program
 * of the whole project in one Node process, which needed a little over 4 GiB in December
 * 2026, past the heap that Node gives a process by itself on a machine of 16 GB. So one
 * script of package.json, HEAP_SCRIPT, starts ESLint with a heap of LINT_HEAP_MIB, and every
 * script that lints the whole project calls it: the number is written once. The flag sits on
 * Node's own command line, where it wins over a `--max-old-space-size` of `NODE_OPTIONS`
 * while the caller's other options still reach ESLint. lint-heap.test.ts holds package.json
 * to it.
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';

import { z } from 'zod';

// Twice the need measured in December 2026; a GitHub runner and the development machine
// have 16 GB, and a whole-project script runs alone on its slot of the lock.
export const LINT_HEAP_MIB = 8192;
// The one script of package.json that holds the heap and runs ESLint.
export const HEAP_SCRIPT = 'lint:eslint';

// Node's flag for the heap, with the value it is given.
const HEAP_FLAG = /--max-old-space-size=(\d+)/gu;
// ESLint run directly: `eslint`, `node_modules/.bin/eslint` or `eslint/bin/eslint.js`, as a
// whole word of the command, so neither `eslint.config.ts` nor a script name such as
// `lint:eslint` counts.
const ESLINT = /(?:^|[\s"'/;&|(])eslint(?:\.js)?(?=$|[\s"';&|)])/u;
// The part of package.json that the guard reads.
const PACKAGE = z.object({ scripts: z.record(z.string(), z.string()) });
// A call of the heap script, by which a script runs ESLint with its heap.
const HEAP_CALL = new RegExp(String.raw`\bbun run ${HEAP_SCRIPT}(?=$|[\s"';&|)])`, 'gu');

/** The scripts of the package.json at the root of the project. */
export function packageScripts(): Readonly<Record<string, string>> {
  const file = path.join(import.meta.dirname, '..', 'package.json');
  return PACKAGE.parse(JSON.parse(readFileSync(file, 'utf8'))).scripts;
}

/** The values that `command` gives Node's heap flag, in order. */
export function heapValues(command: string): readonly number[] {
  return [...command.matchAll(HEAP_FLAG)].map(([, value]) => Number(value));
}

/** Says whether `command` runs ESLint itself, without the heap script. */
export function doesRunEslint(command: string): boolean {
  return ESLINT.test(command);
}

/** How many times `command` calls the heap script. */
export function heapScriptCalls(command: string): number {
  return [...command.matchAll(HEAP_CALL)].length;
}
