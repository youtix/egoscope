/**
 * The heap of the whole-project lint. ESLint's type-aware rules hold the types of every file
 * that one Node process lints and of what they import, which outgrew the heap that Node gives
 * a process by itself on a machine of 16 GB in December 2026. So one script of package.json,
 * HEAP_SCRIPT, starts ESLint with a heap of LINT_HEAP_MIB, a ceiling written once, and with
 * lint-peak.ts preloaded, which prints the process's peak. The whole-project lints run it
 * through the runner of the lint's parts alone (lint-parts.ts), one process per part. The flag
 * sits on Node's own command line, where it wins over a `--max-old-space-size` of
 * `NODE_OPTIONS` while the caller's other options still reach ESLint. lint-heap.test.ts holds
 * package.json to it.
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';

import { z } from 'zod';

// Twice the need measured in December 2026; a GitHub runner and the development machine
// have 16 GB, and a whole-project script runs alone on its slot of the lock.
export const LINT_HEAP_MIB = 8192;
// The one script of package.json that holds the heap and runs ESLint.
export const HEAP_SCRIPT = 'lint:eslint';

const KIB_PER_MIB = 1024;
const KIB_PER_GIB = KIB_PER_MIB * KIB_PER_MIB;
const PERCENT = 100;
// The share of the heap past which a lint's peak warns that the next cliff is near.
const WARNING_SHARE = 0.75;
// The peak resident memory of one ESLint process past which CI warns: three quarters of the heap.
export const PEAK_WARNING_KIB = LINT_HEAP_MIB * KIB_PER_MIB * WARNING_SHARE;
// The words that begin the line of the peak, which `grep` finds in a log.
const PEAK_LINE = 'Lint peak memory:';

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
// A call of the runner of the lint's parts (lint-parts.ts), which runs the heap script once
// per part: the way a script lints the whole project.
const PARTS_CALL = /\bbun scripts\/lint-parts\.ts(?=$|[\s"';&|)])/gu;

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

/**
 * The lines that report the peak resident memory of one ESLint process, `peakKib` as the
 * operating system measured it, run with the arguments `eslintArguments`: one line that
 * starts with PEAK_LINE, then, past PEAK_WARNING_KIB, a GitHub warning annotation.
 */
export function peakReport(peakKib: number, eslintArguments: readonly string[]): string {
  const gib = (peakKib / KIB_PER_GIB).toFixed(2);
  const share = Math.round((peakKib / (LINT_HEAP_MIB * KIB_PER_MIB)) * PERCENT);
  const run = `eslint ${eslintArguments.join(' ')}`;
  const line = `${PEAK_LINE} ${String(peakKib)} KiB (${gib} GiB), ${String(share)}% of the heap of ${String(LINT_HEAP_MIB)} MiB, in ${run}\n`;
  const warning = `::warning title=Lint memory::${run} peaked at ${gib} GiB, past three quarters of its heap of ${String(LINT_HEAP_MIB)} MiB (scripts/lint-heap.ts): bound it before it runs out.\n`;
  return peakKib > PEAK_WARNING_KIB ? `${line}${warning}` : line;
}

/** How many times `command` calls the heap script. */
export function heapScriptCalls(command: string): number {
  return [...command.matchAll(HEAP_CALL)].length;
}

/** How many times `command` calls the runner of the lint's parts. */
export function partsRunnerCalls(command: string): number {
  return [...command.matchAll(PARTS_CALL)].length;
}
