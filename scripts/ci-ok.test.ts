import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import path from 'node:path';

import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';
import { z } from 'zod';

const SCRIPT = path.join(import.meta.dirname, 'ci-ok.sh');
const WORKFLOW = path.join(import.meta.dirname, '../.github/workflows/ci.yml');
const TRACE = path.join(import.meta.dirname, '../.github/workflows/trace.yml');
// A sample of job names to hand the script, which judges whatever names it is given:
// not the list of one workflow's jobs (pr-title is a job of trace.yml, ci.yml has others).
const JOBS = ['lint', 'actionlint', 'typecheck', 'test', 'build', 'pr-title'] as const;

type Job = (typeof JOBS)[number];
type Verdict = Readonly<{ status: number | null; output: string }>;

function run(needs: string, event: string): Verdict {
  const result = spawnSync('sh', [SCRIPT], {
    encoding: 'utf8',
    env: { ...process.env, NEEDS: needs, EVENT: event },
  });
  return { status: result.status, output: `${result.stdout}${result.stderr}` };
}

/**
 * The verdict for a run of `event` in which every job succeeded, except those in
 * `results`: a job mapped to undefined has no result at all.
 */
function verdict(
  event: string,
  results: Readonly<Partial<Record<Job, string | undefined>>> = {},
): Verdict {
  const needs = Object.fromEntries(
    JOBS.map((job) => {
      const result = Object.hasOwn(results, job) ? results[job] : 'success';
      return [job, result === undefined ? { outputs: {} } : { result, outputs: {} }];
    }),
  );
  return run(JSON.stringify(needs), event);
}

// Each test starts a shell, which a busy machine can slow down past the default timeout.
// The time limit of the suite: a shell script is started.
const TIMEOUT_MS = 30_000;

describe('ci-ok', { timeout: TIMEOUT_MS }, () => {
  it('passes a pull request whose jobs all succeeded', () => {
    expect(verdict('pull_request')).toStrictEqual({
      status: 0,
      output: expect.stringContaining('Every job succeeded.') as unknown,
    });
  });

  it('passes a push to main, on which pr-title is skipped', () => {
    expect(verdict('push', { 'pr-title': 'skipped' }).status).toBe(0);
  });

  it.each(['failure', 'cancelled', 'skipped'])(
    'fails a pull request whose pr-title is %s',
    (result) => {
      const { status, output } = verdict('pull_request', { 'pr-title': result });

      expect(status).toBe(1);
      expect(output).toContain(`These did not: pr-title (${result})`);
    },
  );

  it.each([
    ['pull_request', 'skipped'],
    ['push', 'skipped'],
    ['push', 'failure'],
    ['push', 'cancelled'],
  ])('fails a %s run whose build is %s', (event, result) => {
    const { status, output } = verdict(event, { build: result });

    expect(status).toBe(1);
    expect(output).toContain(`These did not: build (${result})`);
  });

  it('fails a job without a result', () => {
    const { status, output } = verdict('push', { test: undefined, 'pr-title': 'skipped' });

    expect(status).toBe(1);
    expect(output).toContain('These did not: test (no result)');
  });

  it('fails when it sees no job at all, or input that is not JSON', () => {
    expect(run('{}', 'push')).toStrictEqual({
      status: 1,
      output: expect.stringContaining('These did not: no job at all') as unknown,
    });
    expect(run('not JSON', 'push').status).not.toBe(0);
  });

  it('is what the ci-ok job runs, with the needs and the event', () => {
    const workflow: unknown = parse(readFileSync(WORKFLOW, 'utf8'));

    expect(workflow).toMatchObject({
      jobs: {
        'ci-ok': {
          steps: expect.arrayContaining([
            {
              name: expect.any(String) as unknown,
              env: {
                NEEDS: expect.stringMatching(/^\$\{\{ toJSON\(needs\) \}\}$/u) as unknown,
                EVENT: expect.stringMatching(/^\$\{\{ github\.event_name \}\}$/u) as unknown,
              },
              run: 'sh scripts/ci-ok.sh',
            },
          ]) as unknown,
        },
      },
    });
  });

  it('is what trace needs to check the title of a pull request, in its pr-title job', () => {
    const workflow: unknown = parse(readFileSync(TRACE, 'utf8'));

    expect(workflow).toMatchObject({
      jobs: {
        'pr-title': {
          if: `\${{ github.event_name == 'pull_request' }}`,
          steps: expect.arrayContaining([
            {
              name: expect.any(String) as unknown,
              env: { PR_TITLE: `\${{ github.event.pull_request.title }}` },
              run: `printf '%s\\n' "$PR_TITLE" | bun x --no-install commitlint --verbose`,
            },
          ]) as unknown,
        },
        trace: { needs: expect.arrayContaining(['pr-title']) as unknown },
      },
    });
  });
});

// The condition of a check step that needs the setup: it runs whenever the setup
// succeeded, whatever the other checks of its job did, unless the run was cancelled.
const AFTER_SETUP = `\${{ !cancelled() && steps.setup.outcome == 'success' }}`;
const CHECKOUT = expect.stringMatching(/^actions\/checkout@[0-9a-f]{40}$/u) as unknown;
const SETUP = './.github/actions/setup-project';
const UPLOAD = expect.stringMatching(/^actions\/upload-artifact@[0-9a-f]{40}$/u) as unknown;
const DOWNLOAD = expect.stringMatching(/^actions\/download-artifact@[0-9a-f]{40}$/u) as unknown;
// What a step of ci.yml runs and when; its other keys, such as its name, are left aside.
const STEP = z.object({
  id: z.string().optional(),
  uses: z.string().optional(),
  if: z.string().optional(),
  run: z.string().optional(),
});
const JOB = z.object({ needs: z.unknown().optional(), steps: z.array(STEP) });
const CI_JOBS = z.object({ jobs: z.record(z.string(), JOB) });

/** The jobs of ci.yml, in their order, with the keys of their steps that STEP reads. */
function ciJobs(): z.infer<typeof CI_JOBS>['jobs'] {
  const workflow: unknown = parse(readFileSync(WORKFLOW, 'utf8'));
  return CI_JOBS.parse(workflow).jobs;
}

describe('the jobs of ci.yml', () => {
  it('are lint, the eslint shards, typecheck-migrations-build, the test shards and coverage, every one of which ci-ok needs', () => {
    const jobs = ciJobs();

    expect(Object.keys(jobs)).toStrictEqual([
      'lint',
      'eslint',
      'typecheck-migrations-build',
      'test',
      'coverage',
      'ci-ok',
    ]);
    expect(jobs['ci-ok']?.needs).toStrictEqual([
      'lint',
      'eslint',
      'typecheck-migrations-build',
      'test',
      'coverage',
    ]);
  });

  it('run in lint Prettier, markdownlint, the structure check, knip and actionlint, each whatever the others found, actionlint after the checkout alone', () => {
    expect(ciJobs()['lint']?.steps).toStrictEqual([
      { id: 'checkout', uses: CHECKOUT },
      { id: 'setup', uses: SETUP },
      { if: AFTER_SETUP, run: 'bun run format:check' },
      { if: AFTER_SETUP, run: 'bun run lint:md' },
      { if: AFTER_SETUP, run: 'bun run lint:structure' },
      { if: AFTER_SETUP, run: 'bun run knip' },
      {
        id: 'actionlint',
        if: `\${{ !cancelled() && steps.checkout.outcome == 'success' }}`,
        run: expect.stringContaining('sha256sum --check --strict') as unknown,
      },
      {
        if: `\${{ !cancelled() && steps.actionlint.outcome == 'success' }}`,
        run: '"$RUNNER_TEMP/actionlint" -color',
      },
    ]);
  });

  it('run in eslint one shard of the parts of the lint, with no warning allowed', () => {
    expect(ciJobs()['eslint']?.steps).toStrictEqual([
      { uses: CHECKOUT },
      { uses: SETUP },
      {
        run: 'bun x --no-install next typegen && bun scripts/lint-parts.ts --shard="$SHARD" --max-warnings 0',
      },
    ]);
  });

  it('run in typecheck-migrations-build the type check, the migrations and the build, each whatever the others found', () => {
    expect(ciJobs()['typecheck-migrations-build']?.steps).toStrictEqual([
      { uses: CHECKOUT },
      { id: 'setup', uses: SETUP },
      { if: AFTER_SETUP, run: 'bun run typecheck' },
      { if: AFTER_SETUP, run: 'bun run db:check' },
      { if: AFTER_SETUP, run: 'bun run build' },
    ]);
  });

  // The exact commands: a test name, line or tag filter in either would quiet the guard
  // against skipped tests, which the merge runs (scripts/vitest-skip-guard.ts), and a
  // `--reporter` of the merge would replace the reporters of vitest.config.ts, the
  // guard among them.
  it('run in test one shard of the whole suite, with no filter, into a blob report', () => {
    expect(ciJobs()['test']?.steps).toStrictEqual([
      { uses: CHECKOUT },
      { uses: SETUP },
      {
        run: 'bun x --no-install vitest run --shard="$SHARD" --coverage --reporter=default --reporter=blob',
      },
      { uses: UPLOAD },
    ]);
  });

  it('run in coverage the merge of the blob reports, with no filter and no reporter of its own', () => {
    expect(ciJobs()['coverage']?.steps).toStrictEqual([
      { uses: CHECKOUT },
      { uses: SETUP },
      { uses: DOWNLOAD },
      { run: 'bun x --no-install vitest run --merge-reports --coverage' },
    ]);
  });
});
