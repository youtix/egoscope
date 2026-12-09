import { spawn } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { hermeticEnvironment } from './fixtures/hermetic-server';
import { expect, test } from './fixtures/test';

// How long a server of the test's own lives, within the test's timeout: a
// production server starts within a few seconds and answers a request at once.
const SERVER_LIFE_MS = 20_000;
const ROOT = path.join(import.meta.dirname, '..');
const NEXT = fileURLToPath(import.meta.resolve('next/dist/bin/next'));
const LISTENING = /- Local:\s+(?<address>http:\/\/127\.0\.0\.1:\d+)/u;

/** A server of the test's own: its address, and how to stop it. */
type OwnServer = Readonly<{ address: string; stop: () => void }>;

/**
 * Runs `next start` on the run's build with `environment` over the test's own,
 * on a port that the system picks, and resolves once it listens.
 */
async function startServer(environment: Readonly<Record<string, string>>): Promise<OwnServer> {
  const controller = new AbortController();
  const server = spawn(
    process.execPath,
    [NEXT, 'start', '--hostname', '127.0.0.1', '--port', '0'],
    {
      cwd: ROOT,
      env: { ...process.env, ...environment },
      signal: AbortSignal.any([controller.signal, AbortSignal.timeout(SERVER_LIFE_MS)]),
      stdio: ['ignore', 'pipe', 'pipe'],
    },
  );
  const stop = (): void => {
    controller.abort();
  };
  let printed = '';
  return new Promise<OwnServer>((resolve, reject) => {
    server.stdout.setEncoding('utf8').on('data', (chunk: string) => {
      printed += chunk;
      const address = LISTENING.exec(printed)?.groups?.['address'];
      if (address !== undefined) {
        resolve({ address, stop });
      }
    });
    server.stderr.resume();
    server.once('error', (error) => {
      reject(new Error('The server could not start within its life.', { cause: error }));
    });
    server.once('close', (code) => {
      reject(new Error(`The server stopped before it listened, with code ${String(code)}.`));
    });
  });
}

test.describe('the component gallery outside development and the hermetic mode', () => {
  test('answers not found on a server started without the hermetic mode, and names nothing of the gallery', async ({
    request,
  }) => {
    // The run's build, which the hermetic mode made, started as production outside Vercel.
    const server = await startServer({ ...hermeticEnvironment(1), EGOSCOPE_FAKES: '' });
    try {
      const response = await request.get(new URL('/dev/ui', server.address).href);
      const body = await response.text();

      expect(response.status()).toBe(404);
      expect(body).toContain('This address leads to no screen');
      expect(body).toContain('<meta name="robots" content="noindex"/>');
      expect(body).not.toContain('Component gallery');
    } finally {
      server.stop();
    }
  });
});
