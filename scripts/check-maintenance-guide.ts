/**
 * What a guide of docs/guide/ names and the repository does not hold (TRV-77, CA-TRV-25): a
 * script of package.json, a file under scripts/ or that a command runs, a configuration file of
 * the root, a variable of .env.example, or a program that no list here knows. What it cannot
 * read (a block of an unknown language, an unknown option of a program that runs a file, a
 * command inside another) it reports too, so that no command passes unread. In a sentence, only
 * the code that starts with `bun`, `node` or `bash` is taken for a command. A guide written by
 * hand goes stale without a word; its test passes its text to `missingFrom` with the facts of
 * the repository (check-maintenance-guide.test.ts for docs/guide/maintenance.md), and names in
 * its failure everything that the guide gives and that does not exist.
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

// The other programs of a guide's commands: git and those of the shell.
const PROGRAMS: ReadonlySet<string> = new Set(['exit', 'export', 'git', 'read']);
// The programs that run a file, each with the options that a guide gives them. An option after
// which a separate value could follow stays out: the value would be taken for the file.
const RUNNERS: ReadonlyMap<string, ReadonlySet<string>> = new Map([
  ['bash', new Set<string>()],
  ['bun', new Set(['--no-env-file', '--silent', '--tsconfig-override', '--version'])],
  ['node', new Set(['--version'])],
]);

const manifestSchema = z.object({ scripts: z.record(z.string(), z.string()) });

const FENCE_MARK = /^(?:`{3,}|~{3,})/u;
const ANY_FENCE = /`{3}|~{3}/u;
const SHELL_LANGUAGES: ReadonlySet<string> = new Set(['bash', 'sh', 'shell', 'zsh']);
// The languages of the blocks that hold no command: what a command prints, or a file.
const OTHER_LANGUAGES: ReadonlySet<string> = new Set(['json', 'text', 'yaml']);
// A command cut over two lines.
const CONTINUATION = /\\\n\s*/gu;
const PARAGRAPH_END = /\n\s*\n/u;
const INLINE_CODE = /`(?<code>[^`]+)`/gu;
const HEADING = /^(?<marks>#+) (?<title>.+)$/u;
// A line of .env.example that gives a variable its value or its placeholder.
const DECLARED = /^(?:# )?(?<name>[A-Z][A-Z\d_]*)=/gmu;

const BUN_RUN = /\bbun\s+run\s+(?:--\S+\s+)*(?<name>[^\s`]+)/gu;
// A path ends with a letter or a digit, so that the full stop of a sentence is none of it.
const SCRIPT_FILE = /(?<![\w./-])(?:\.{1,2}\/)*(?<file>scripts\/[\w./-]*\w)/gu;
// The files of the root that a tool reads, given alone or as the value of an option.
const CONFIGURATION_FILES = [
  /(?<![\w./-])\.env(?:\.\w+)*/gu,
  /(?<![\w./-])[\w.-]+\.(?:config\.\w+|jsonc?|lock|toml|ya?ml)(?![\w/-])/gu,
];
const VARIABLE = /\b[A-Z][A-Z\d]*(?:_[A-Z\d]+)+\b/gu;
// What separates the commands of one line; the `&` of `2>&1` is none.
const SEPARATOR = /&&|\|\||[;|]|(?<!>)&/gu;
// A command inside another.
const SUBSTITUTION = /\$\(|`|[<>]\(/u;

type Block = Readonly<{
  /** The sign that opened it, three times or more. */
  mark: string;
  /** The first word of its opening line, or '' without one. */
  language: string;
  lines: string[];
}> & { isOpen: boolean };
type Parts = Readonly<{
  /** The lines of the text, those of its blocks and their fences left empty. */
  prose: readonly string[];
  blocks: readonly Block[];
}>;

/** The block that `line` opens, or null. */
function openedBy(line: string): Block | null {
  const text = line.trim();
  const mark = FENCE_MARK.exec(text)?.[0];
  if (mark === undefined) {
    return null;
  }
  const info = text.slice(mark.length).trim();
  // With a back quote after it, the mark is code inside a sentence.
  return info.includes('`')
    ? null
    : { mark, language: info.split(/\s/u, 1)[0] ?? '', lines: [], isOpen: true };
}

/** Whether `line` closes the block that `mark` opened: the same sign, as many times or more. */
function isClosing(line: string, mark: string): boolean {
  const text = line.trim();
  return text.startsWith(mark) && text.replaceAll(mark.charAt(0), '') === '';
}

/** The prose of `text` and its fenced blocks. */
function partsOf(text: string): Parts {
  const blocks: Block[] = [];
  const prose = text.split('\n').map((line) => {
    const last = blocks.at(-1);
    if (last?.isOpen === true) {
      if (isClosing(line, last.mark)) {
        last.isOpen = false;
      } else {
        last.lines.push(line);
      }
      return '';
    }
    const opened = openedBy(line);
    if (opened === null) {
      return line;
    }
    blocks.push(opened);
    return '';
  });
  return { prose, blocks };
}

/** The shell commands of `text`, one per line of its shell blocks, comments and blank lines left out. */
export function commandsOf(text: string): readonly string[] {
  return partsOf(text)
    .blocks.filter((block) => SHELL_LANGUAGES.has(block.language))
    .flatMap((block) => block.lines.join('\n').replaceAll(CONTINUATION, ' ').split('\n'))
    .map((line) => line.trim())
    .filter((line) => line !== '' && !line.startsWith('#'));
}

/** The blocks of `text` whose commands, if any, nothing here reads. */
function unreadBlocks(text: string): readonly string[] {
  const { prose, blocks } = partsOf(text);
  return [
    ...blocks
      .map(({ language }) => language)
      .filter((language) => !SHELL_LANGUAGES.has(language) && !OTHER_LANGUAGES.has(language))
      .map((language) => (language === '' ? 'block without a language' : `block ${language}`)),
    ...prose.filter((line) => ANY_FENCE.test(line)).map((line) => `fence ${line.trim()}`),
    ...blocks.filter((block) => block.isOpen).map(() => 'fence that nothing closes'),
  ];
}

/** The level of the heading that `line` is, or Infinity for any other line. */
function levelOf(line: string): number {
  return HEADING.exec(line)?.groups?.['marks']?.length ?? Infinity;
}

/** The section of `guide` under the heading `title`, its subsections included, or null without it. */
export function sectionOf(guide: string, title: string): string | null {
  const lines = guide.split('\n');
  // A comment of a shell block starts as a heading does.
  const { prose } = partsOf(guide);
  const start = prose.findIndex((line) => HEADING.exec(line)?.groups?.['title'] === title);
  const heading = prose[start];
  if (heading === undefined) {
    return null;
  }
  const level = levelOf(heading);
  const rest = lines.slice(start + 1);
  const end = prose.slice(start + 1).findIndex((line) => levelOf(line) <= level);
  return (end === -1 ? rest : rest.slice(0, end)).join('\n');
}

/** Every match of `pattern` in `text`: its named group `group`, or the whole of it without one. */
function matchesOf(text: string, pattern: RegExp, group?: string): readonly string[] {
  return Array.from(text.matchAll(pattern), (match) =>
    group === undefined ? match[0] : (match.groups?.[group] ?? ''),
  );
}

/** The code that the sentences of `text` hold, a span cut by the end of a line included. */
function inlineCode(text: string): readonly string[] {
  return partsOf(text)
    .prose.join('\n')
    .split(PARAGRAPH_END)
    .flatMap((paragraph) => matchesOf(paragraph, INLINE_CODE, 'code'))
    .map((code) => code.replaceAll(/\s+/gu, ' '));
}

/** `file ...` when the repository does not hold `file`, or nothing. */
function missingFile(file: string, facts: RepositoryFacts): readonly string[] {
  const name = path.posix.normalize(file);
  return facts.hasFile(name) ? [] : [`file ${name}`];
}

/** `script ...` when `bun run` finds neither a script nor a file of that name, or nothing. */
function missingScript(name: string, facts: RepositoryFacts): readonly string[] {
  if (name.includes('/')) {
    return missingFile(name, facts);
  }
  return facts.scripts.has(name) ? [] : [`script ${name}`];
}

/** The words of a command after its first options, and those of the options that `known` lacks. */
function afterOptions(words: readonly string[], known: ReadonlySet<string>) {
  const start = words.findIndex((word) => !word.startsWith('-'));
  const end = start === -1 ? words.length : start;
  const options = words.slice(0, end).map((word) => word.split('=', 1)[0] ?? '');
  return { rest: words.slice(end), unread: options.filter((option) => !known.has(option)) };
}

/** What the runner `program`, followed by `words`, runs that does not exist or cannot be read. */
function missingFromRunner(
  program: string,
  words: readonly string[],
  facts: RepositoryFacts,
): readonly string[] {
  const known = RUNNERS.get(program) ?? new Set<string>();
  // `bun run` takes the same options before and after `run`.
  const isRun = program === 'bun' && afterOptions(words, known).rest[0] === 'run';
  const { rest, unread } = afterOptions(
    isRun ? words.filter((_word, index) => index !== words.indexOf('run')) : words,
    known,
  );
  const [target] = rest;
  if (unread.length > 0) {
    return unread.map((option) => `option ${option} of ${program}`);
  }
  if (target === undefined) {
    return [];
  }
  if (isRun) {
    return missingScript(target, facts);
  }
  if (program !== 'bun' || target.includes('/')) {
    return missingFile(target, facts);
  }
  // Any other word would be a script, which a guide writes with `bun run`.
  return target === 'install' ? [] : [`command bun ${target}`];
}

/** What `command` starts that does not exist, or that nothing here can read. */
function missingFromCommand(command: string, facts: RepositoryFacts): readonly string[] {
  const [program = '', ...words] = command.trim().split(/\s+/u);
  if (RUNNERS.has(program)) {
    return missingFromRunner(program, words, facts);
  }
  if (program.includes('/')) {
    return missingFile(program, facts);
  }
  return program === '' || PROGRAMS.has(program) ? [] : [`program ${program}`];
}

/** What the commands of `guide` start, in its shell blocks and in its sentences. */
function missingFromCommands(guide: string, facts: RepositoryFacts): readonly string[] {
  const inline = inlineCode(guide).filter((code) => RUNNERS.has(code.split(/\s/u, 1)[0] ?? ''));
  return [...inline, ...commandsOf(guide)].flatMap((line) =>
    SUBSTITUTION.test(line)
      ? `substitution in ${line}`
      : line
          .replaceAll(SEPARATOR, '\n')
          .split('\n')
          .flatMap((command) => missingFromCommand(command, facts)),
  );
}

/** The configuration files that the code of `text`, inline or in a block, names. */
function configurationFiles(text: string): readonly string[] {
  return [...inlineCode(text), ...commandsOf(text)].flatMap((code) =>
    CONFIGURATION_FILES.flatMap((pattern) => matchesOf(code, pattern)),
  );
}

/**
 * What `guide` names and `facts` do not hold, each once, with its kind: the scripts, the files,
 * the variables, what its commands start, then the blocks that cannot be read (TRV-77, CA-TRV-25).
 */
export function missingFrom(guide: string, facts: RepositoryFacts): readonly string[] {
  const files = [...matchesOf(guide, SCRIPT_FILE, 'file'), ...configurationFiles(guide)];
  const missing = [
    ...matchesOf(guide.replaceAll(CONTINUATION, ' '), BUN_RUN, 'name').flatMap((name) =>
      missingScript(name, facts),
    ),
    ...files.flatMap((file) => missingFile(file, facts)),
    ...matchesOf(guide, VARIABLE)
      .filter((name) => !facts.variables.has(name))
      .map((name) => `variable ${name}`),
    ...missingFromCommands(guide, facts),
    ...unreadBlocks(guide),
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
