/**
 * The unicorn rules that ask for a method which the ECMAScript library of the project does
 * not declare: `["es2024", "dom", "dom.iterable"]` in tsconfig.json and `["es2024"]` in
 * tsconfig.pure-core.json, with TypeScript 6.0.3. eslint.config.ts spreads them among the
 * opt-outs from presets of its TypeScript block, and eslint-library-gaps.test.ts probes each.
 * Raising the library is another decision: it changes what runs in the owner's browser, and
 * the pure core type-checks against that library alone.
 */
import type { Linter } from 'eslint';

/** The rules that go off until the library declares the method each asks for. */
export const LIBRARY_GAPS: Readonly<Linter.RulesRecord> = {
  // It refuses `[...map.keys()]` for Iterator#toArray, which the ES2024 library of
  // tsconfig.json and tsconfig.pure-core.json lacks, while unicorn/prefer-spread,
  // which stays, refuses `Array.from(map.keys())`: no code satisfied both. The rule
  // comes back with a move to the ES2025 library.
  'unicorn/prefer-iterator-to-array': 'off',
  // It asks for the helpers of Iterator.prototype (`some`, `reduce` and the others) in
  // place of an array made from an iterator. lib.es2025.iterator.d.ts declares them, which
  // ES2024 does not include: the rule comes back when the library is raised to ES2025.
  'unicorn/prefer-iterator-helpers': 'off',
  // It asks for `Iterator.zip()` in place of arrays indexed together. No library of
  // TypeScript 6.0.3 declares it, not even esnext: the rule comes back when the library is
  // raised to one that does.
  'unicorn/prefer-iterator-zip': 'off',
  // It asks for `Array.fromAsync()` in place of a loop that collects values. Only
  // lib.esnext.array.d.ts declares it, which neither ES2024 nor ES2025 includes: the rule
  // comes back when the library is raised to one that declares it.
  'unicorn/prefer-array-from-async': 'off',
};
