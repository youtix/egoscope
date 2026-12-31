/**
 * What a guide of docs/guide/ names and the repository does not hold (TRV-77, CA-TRV-25): a
 * script of package.json, a file under scripts/, a configuration file of the root, a variable
 * of .env.example, or a program that no list here knows. A guide written by hand goes stale
 * without a word; its test passes its text to `missingFrom` with the facts of the repository
 * (check-maintenance-guide.test.ts for docs/guide/maintenance.md), and names in its failure
 * everything that the guide gives and that does not exist.
 */
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';

import { z } from 'zod';

/** What a guide may name: the scripts of package.json, the variables of .env.example, and the files. */
export type RepositoryFacts = Readonly<{
  scripts: ReadonlySet<string>;
  variables: ReadonlySet<string>;
  hasFile: (file: string) => boolean;
}>;

// The programs of a guide's commands: those that the toolchain needs, and those of the shell.
const PROGRAMS: ReadonlySet<string> = new Set([
  'bash',
  'bun',
  'exit',
  'export',
  'git',
  'node',
  'read',
]);
// The commands of bun itself that a guide gives; any other word after `bun` would be a script,
// which a guide writes with `bun run`.
const BUN_COMMANDS: ReadonlySet<string> = new Set(['install', 'run']);

const manifestSchema = z.object({ scripts: z.record(z.string(), z.string()) });

const FENCE = /^ *```(?<language>\w*)\n(?<body>.*?)^ *```$/gmsu;
const SHELL_LANGUAGES: ReadonlySet<string> = new Set(['bash', 'sh', 'shell', 'zsh']);
// A command cut over two lines.
const CONTINUATION = /\\\n\s*/gu;
const INLINE_CODE = /`(?<code>[^`\n]+)`/gu;
const HEADING = /^(?<marks>#+) (?<title>.+)$/u;
// A line of .env.example that gives a variable its value or its placeholder.
const DECLARED = /^(?:# )?(?<name>[A-Z][A-Z\d_]*)=/gmu;

const BUN_RUN = /\bbun run (?:--\S+ )*(?<name>[^\s`]+)/gu;
// A path ends with a letter or a digit, so that the full stop of a sentence is none of it.
const SCRIPT_FILE = /(?<![\w./-])scripts\/[\w./-]*\w/gu;
// The files of the root that a tool reads, given alone or as the value of an option.
const CONFIGURATION_FILES = [
  /(?<![\w./-])\.env(?:\.\w+)*/gu,
  /(?<![\w./-])[\w.-]+\.(?:config\.\w+|jsonc?|lock|toml|ya?ml)(?![\w/-])/gu,
];
const VARIABLE = /\b[A-Z][A-Z\d]*(?:_[A-Z\d]+)+\b/gu;
// What separates the commands of one line.
const SEPARATOR = /&&|\|\||[;|]/gu;
// A command's program and its first argument.
const PROGRAM = /^\s*(?<program>\S+)(?:\s+(?<argument>\S+))?/u;

/** The shell commands of `text`, one per line of its shell blocks, comments and blank lines left out. */
export function commandsOf(text: string): readonly string[] {
  return [...text.matchAll(FENCE)]
    .filter((block) => SHELL_LANGUAGES.has(block.groups?.['language'] ?? ''))
    .flatMap((block) => (block.groups?.['body'] ?? '').replaceAll(CONTINUATION, '').split('\n'))
    .map((line) => line.trim())
    .filter((line) => line !== '' && !line.startsWith('#'));
}

/** The level of the heading that `line` is, or Infinity for any other line. */
function levelOf(line: string): number {
  return HEADING.exec(line)?.groups?.['marks']?.length ?? Infinity;
}

/** The section of `guide` under the heading `title`, its subsections included, or null without it. */
export function sectionOf(guide: string, title: string): string | null {
  const lines = guide.split('\n');
  const start = lines.findIndex((line) => HEADING.exec(line)?.groups?.['title'] === title);
  const heading = lines[start];
  if (heading === undefined) {
    return null;
  }
  const level = levelOf(heading);
  const rest = lines.slice(start + 1);
  const end = rest.findIndex((line) => levelOf(line) <= level);
  return (end === -1 ? rest : rest.slice(0, end)).join('\n');
}

/** Every match of `pattern` in `text`: its named group `group`, or the whole of it without one. */
function matchesOf(text: string, pattern: RegExp, group?: string): readonly string[] {
  return Array.from(text.matchAll(pattern), (match) =>
    group === undefined ? match[0] : (match.groups?.[group] ?? ''),
  );
}

/** What `command` starts that no list here knows, a program or a command of bun, or null. */
function unknownProgram(command: string): string | null {
  const [, program = '', argument = ''] = PROGRAM.exec(command) ?? [];
  if (!PROGRAMS.has(program)) {
    return `program ${program}`;
  }
  const isKnown = program !== 'bun' || argument.startsWith('-') || BUN_COMMANDS.has(argument);
  return isKnown ? null : `command bun ${argument}`;
}

/** The configuration files that the code of `text`, inline or in a block, names. */
function configurationFiles(text: string): readonly string[] {
  const inline = matchesOf(text.replaceAll(FENCE, ''), INLINE_CODE, 'code');
  return [...inline, ...commandsOf(text)].flatMap((code) =>
    CONFIGURATION_FILES.flatMap((pattern) => matchesOf(code, pattern)),
  );
}

/**
 * What `guide` names and `facts` do not hold, each once, with its kind: the scripts, the
 * files, the variables, then the programs of its commands (TRV-77, CA-TRV-25).
 */
export function missingFrom(guide: string, facts: RepositoryFacts): readonly string[] {
  // `bun run` takes the name of a script or the path of a file.
  const isRunnable = (name: string) =>
    name.includes('/') ? facts.hasFile(name) : facts.scripts.has(name);
  const files = [...matchesOf(guide, SCRIPT_FILE), ...configurationFiles(guide)];
  const missing = [
    ...matchesOf(guide, BUN_RUN, 'name')
      .filter((name) => !isRunnable(name))
      .map((name) => `script ${name}`),
    ...files.filter((file) => !facts.hasFile(file)).map((file) => `file ${file}`),
    ...matchesOf(guide, VARIABLE)
      .filter((name) => !facts.variables.has(name))
      .map((name) => `variable ${name}`),
    ...commandsOf(guide)
      .flatMap((line) => line.replaceAll(SEPARATOR, '\n').split('\n'))
      .map((command) => unknownProgram(command))
      .filter((unknown) => unknown !== null),
  ];
  return [...new Set(missing)];
}

/** The facts of the repository whose root is `root`. */
export function repositoryFacts(root: string): RepositoryFacts {
  const read = (file: string) => readFileSync(path.join(root, file), 'utf8');
  const manifest = manifestSchema.parse(JSON.parse(read('package.json')));
  return {
    scripts: new Set(Object.keys(manifest.scripts)),
    variables: new Set(matchesOf(read('.env.example'), DECLARED, 'name')),
    hasFile: (file) => existsSync(path.join(root, file)),
  };
}
