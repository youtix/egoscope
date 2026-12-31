import { readFileSync } from 'node:fs';
import path from 'node:path';

import { describe, expect, it } from 'vitest';

import { commandsOf, missingFrom, repositoryFacts, sectionOf } from './check-maintenance-guide';
import { doneLines } from './migrate-report';

import type { RepositoryFacts } from './check-maintenance-guide';

const ROOT = path.join(import.meta.dirname, '..');
const GUIDE = readFileSync(path.join(ROOT, 'docs/guide/maintenance.md'), 'utf8');
// The guide without its line breaks, which its formatting moves.
const PROSE = GUIDE.replaceAll(/\s+/gu, ' ');
const RESTORE =
  'bun --no-env-file --tsconfig-override=tsconfig.commands.json scripts/restore.ts --backup <name>';

// A small repository, made up.
const FILES: ReadonlySet<string> = new Set(['package.json', 'scripts/restore.ts', '.env.example']);
const FACTS: RepositoryFacts = {
  scripts: new Set(['db:migrate']),
  variables: new Set(['DATABASE_URL']),
  hasFile: (file) => FILES.has(file),
};

/** A shell block of `lines`, as a guide writes one. */
const shell = (...lines: readonly string[]) => ['```sh', ...lines, '```', ''].join('\n');

/** The section `title` of the committed guide, which it must have. */
function section(title: string): string {
  const found = sectionOf(GUIDE, title);
  if (found === null) {
    throw new Error(`The guide has no section "${title}".`);
  }
  return found;
}

describe('missingFrom', () => {
  it('[TRV-77] finds nothing missing in a guide whose every name exists', () => {
    const guide = [
      'Run `bun run db:migrate`, then read `scripts/restore.ts`. It needs `DATABASE_URL`.',
      'Copy `.env.example`; `package.json` pins the versions.',
      shell(
        '# The code first',
        'git fetch origin && bun install --frozen-lockfile',
        'read -rs DATABASE_URL && export DATABASE_URL',
        'bun --no-env-file scripts/restore.ts \\',
        '  --backup <name>',
        'bun --silent run db:migrate > migration.log 2>&1',
        './scripts/restore.ts <file>; node ./scripts/restore.ts; bash; exit',
      ),
      'The same in one span, cut by the end of a line: `bun run',
      'db:migrate`, or with spaces: `bun run  --silent  db:migrate`.',
      '',
      '~~~~bash title="Terminal"',
      'bun run db:migrate',
      '~~~~',
    ].join('\n');

    expect(missingFrom(guide, FACTS)).toStrictEqual([]);
  });

  it.each([
    ['a script', 'Run `bun run db:rollback`.', 'script db:rollback'],
    ['a script after an option', 'Run `bun run --silent db:undo`.', 'script db:undo'],
    ['a script of a block', shell('bun run db:rollback'), 'script db:rollback'],
    ['a file under scripts/', 'Read scripts/rollback.ts.', 'file scripts/rollback.ts'],
    ['a configuration file', 'It reads `tsconfig.restore.json`.', 'file tsconfig.restore.json'],
    [
      'the configuration file of an option',
      shell('bun --tsconfig-override=tsconfig.restore.json scripts/restore.ts'),
      'file tsconfig.restore.json',
    ],
    ['an environment file', 'Fill in `.env.production`.', 'file .env.production'],
    ['a variable', 'Set `DATABASE_ADDRESS`.', 'variable DATABASE_ADDRESS'],
    ['a variable outside code', 'Set DATABASE_ADDRESS first.', 'variable DATABASE_ADDRESS'],
    ['a program', shell('pg_restore <file>'), 'program pg_restore'],
    ['a program after another', shell('git fetch origin && psql'), 'program psql'],
    ['a command of bun', shell('bun restore <file>'), 'command bun restore'],
    ['a program started in the background', shell('git fetch origin & psql'), 'program psql'],
    ['a program of a titled block', '```sh title="Terminal"\npsql\n```', 'program psql'],
    [
      'a program of the block after a titled one',
      `\`\`\`sh title="Terminal"\ngit status\n\`\`\`\n\n${shell('pg_restore x')}`,
      'program pg_restore',
    ],
    ['a script cut by the end of a line', 'Run `bun run\ndb:rollback`.', 'script db:rollback'],
    ['a script after two spaces', 'Run `bun run  db:rollback`.', 'script db:rollback'],
    ['a script cut by a continuation', shell('bun run \\', '  db:rollback'), 'script db:rollback'],
    [
      'a script after an option of bun',
      shell('bun --silent run db:rollback'),
      'script db:rollback',
    ],
    [
      'a command after an option of bun',
      'Run `bun --silent db:rollback`.',
      'command bun db:rollback',
    ],
    ['a file that node runs', 'Run `node tools/rollback.mjs`.', 'file tools/rollback.mjs'],
    ['a file that bun runs', shell('bun tools/rollback.ts'), 'file tools/rollback.ts'],
    ['a file that bash runs', shell('bash tools/rollback.sh'), 'file tools/rollback.sh'],
    ['a file run by its path', shell('./tools/rollback.sh'), 'file tools/rollback.sh'],
    ['a file of ./scripts/', 'Run `./scripts/rollback.ts`.', 'file scripts/rollback.ts'],
    [
      'a file of scripts/ behind a link',
      'Read [it](../../scripts/rollback.ts).',
      'file scripts/rollback.ts',
    ],
  ])('[TRV-77] names %s that does not exist', (_what, guide, missing) => {
    expect(missingFrom(guide, FACTS)).toStrictEqual([missing]);
  });

  it.each([
    ['a console block', '```console\n$ psql\n```', 'block console'],
    ['a shell-session block', '```shell-session\n$ pg_restore x\n```', 'block shell-session'],
    ['a block without a language', '```\npsql\n```', 'block without a language'],
    ['a block inside a quotation', '> ```sh', 'fence > ```sh'],
    ['a block that nothing closes', '```text\nDone.', 'fence that nothing closes'],
    ['an unknown option of bun', shell('bun --eval 1'), 'option --eval of bun'],
    [
      'an unknown option of node',
      shell('node --import scripts/restore.ts tools/x.mjs'),
      'option --import of node',
    ],
    [
      'an unknown option of bun run',
      shell('bun run --preload scripts/restore.ts tools/x.ts'),
      'option --preload of bun',
    ],
    ['an unknown option of bash', shell('bash -c psql'), 'option -c of bash'],
    [
      'a command inside another',
      shell('export DATABASE_URL=$(psql)'),
      'substitution in export DATABASE_URL=$(psql)',
    ],
  ])('[TRV-77] reports %s, which it cannot read', (_what, guide, unreadable) => {
    expect(missingFrom(guide, FACTS)).toStrictEqual([unreadable]);
  });

  it('[TRV-77] names each missing thing once, and leaves the output of a command alone', () => {
    const guide = [
      'Set `OLD_KEY`, then `OLD_KEY` again.',
      '',
      '```text',
      'psql says that all is well',
      '```',
      '',
      '  ```sh',
      '  psql',
      '  ```',
    ].join('\n');

    expect(missingFrom(guide, FACTS)).toStrictEqual(['variable OLD_KEY', 'program psql']);
  });
});

describe('sectionOf', () => {
  it('ends a section at the next heading of its level, its subsections included', () => {
    const guide = '# Guide\n\n## One\n\nFirst.\n\n### Inside\n\nMore.\n\n## Two\n\nSecond.\n';

    expect(sectionOf(guide, 'One')).toBe('\nFirst.\n\n### Inside\n\nMore.\n');
    expect(sectionOf(guide, 'Two')).toBe('\nSecond.\n');
    expect(sectionOf(guide, 'Three')).toBeNull();
  });

  it('takes no comment of a shell block for a heading', () => {
    const guide = `## One\n\n${shell('# Two', 'git status')}\nAfter.\n\n## Two\n\nSecond.`;

    expect(sectionOf(guide, 'One')).toBe(`\n${shell('# Two', 'git status')}\nAfter.\n`);
    expect(sectionOf(guide, 'Two')).toBe('\nSecond.');
  });
});

describe('repositoryFacts', () => {
  it('[TRV-77] reads the scripts, the variables, set or commented out, and the files of the repository', () => {
    const facts = repositoryFacts(ROOT);

    const variables = ['LOG_LEVEL', 'PREVIOUS_DATABASE_URL_UNPOOLED', 'DATABASE_ADDRESS'];
    const files = ['scripts/restore.ts', 'scripts/rollback.ts'];

    expect({
      scripts: ['vercel-build', 'db:rollback'].filter((name) => facts.scripts.has(name)),
      variables: variables.filter((name) => facts.variables.has(name)),
      files: files.filter((file) => facts.hasFile(file)),
    }).toStrictEqual({
      scripts: ['vercel-build'],
      variables: ['LOG_LEVEL', 'PREVIOUS_DATABASE_URL_UNPOOLED'],
      files: ['scripts/restore.ts'],
    });
  });
});

describe('docs/guide/maintenance.md', () => {
  it('[TRV-77] names only scripts, files, variables and programs that exist', () => {
    expect(missingFrom(GUIDE, repositoryFacts(ROOT))).toStrictEqual([]);
  });

  it('[TRV-77] covers the update, the rollback, the restore, the password and each service', () => {
    const titles = Array.from(GUIDE.matchAll(/^## (?<title>.+)$/gmu), (match) => match[1]);
    const services = Array.from(
      section('Replace a service').matchAll(
        /\.\.\/services\/(?<sheet>[\w-]+)\.md#replaceable-by/gu,
      ),
      (match) => match[1],
    );

    expect(titles).toStrictEqual([
      'Before you need it',
      'Update to a new version',
      'Roll back to the previous version',
      'Restore a backup',
      'Reset the password',
      'Replace a service',
      'Development tools: two behaviors of Stryker',
    ]);
    expect(services).toStrictEqual([
      'database',
      'hosting',
      'backup-storage',
      'statistics-source',
      'scheduler',
      'detection-model',
      'telegram',
    ]);
    expect(section('Reset the password')).toContain('set `INITIAL_PASSWORD` to a new value');
  });

  it('[TRV-77] [CL-TRV-19] quotes the lines by which the build log says whether the structure changed', () => {
    const name = 'egoscope-backup-20261116T041500Z-before_update.bin';
    const registration = { written: true, inDoubt: false } as const;
    const [changed] = doneLines({ backup: 'stored', name, registration });
    const [unchanged] = doneLines({ backup: 'not_needed', why: 'up_to_date' });
    const update = section('Update to a new version');

    expect(update).toContain(`\n${changed?.text ?? 'no line'}\n`);
    expect(update).toContain(`\n${unchanged?.text ?? 'no line'}\n`);
  });

  it('[TRV-77] [TRV-53] [CL-TRV-05] gives the restore command, its key, and what follows a restore', () => {
    const restore = section('Restore a backup');

    expect(commandsOf(restore)).toContain(RESTORE);
    expect(commandsOf(restore)).toContain(RESTORE.replace('--backup <name>', '<file>'));
    for (const name of [
      'BACKUP_ENCRYPTION_KEY',
      'FINGERPRINT_KEY',
      'INITIAL_PASSWORD',
      'PREVIOUS_DATABASE_URL_UNPOOLED',
    ]) {
      expect(commandsOf(restore)).toContain(`read -rs ${name} && export ${name}`);
    }
    expect(restore).toContain('"Last restore"');
    expect(PROSE).toContain(
      '**Every session ended**, with the reason `restored`. At its next contact, each device is told "Data restored" and erases what it held, drafts typed offline included.',
    );
  });

  it('[TRV-77] [TRV-52] [CL-TRV-05] says that a full export is not encrypted, where it is downloaded and where it is restored', () => {
    const care =
      'keep it in a private place, outside the repository, and delete it once the installation check passes.';

    for (const title of ['Restore a backup', 'Replace a service']) {
      const text = section(title).replaceAll(/\s+/gu, ' ');
      expect(text).toContain('is **not encrypted**');
      expect(text).toContain(care);
    }
  });

  it('[TRV-77] warns, in each move to a new database, that what is entered before the new deployment is lost', () => {
    const warning =
      'the old database, and whatever is entered there is lost: do not use the app yet.';

    for (const title of ['Roll back to the previous version', 'Restore a backup']) {
      expect(section(title).replaceAll(/\s+/gu, ' ')).toContain(warning);
    }
  });

  it('[TRV-78] states the one environment, the previews without a database, and the mandatory backup and rollback', () => {
    expect(PROSE).toContain("Egoscope has **one environment, the owner's** (TRV-78).");
    expect(PROSE).toContain('a preview deployment carries no database variables');
    expect(PROSE).toContain(
      'which is why the backup before an update and the way back are mandatory, not optional.',
    );
  });

  it('[CA-TRV-25] gives the commands that go back to the previous version with the data of before, and each one exists', () => {
    const rollback = section('Roll back to the previous version');

    expect(commandsOf(rollback)).toStrictEqual([
      'git fetch origin main',
      'git diff --name-only <commit> origin/main -- drizzle',
      'git switch -c revert/previous-version origin/main',
      'git revert --no-commit <commit>..HEAD',
      'git commit -m "revert: return to the previous version"',
      'git diff --stat <commit> HEAD',
      'git switch --detach <commit>',
      'bun install --frozen-lockfile',
      RESTORE,
    ]);
    expect(missingFrom(rollback, repositoryFacts(ROOT))).toStrictEqual([]);
  });
});
