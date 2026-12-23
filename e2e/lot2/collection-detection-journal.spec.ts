import { formatCount } from '@/lib/wording';

import { serverUrl } from '../fixtures/hermetic-server';
import { expect, test } from '../fixtures/test';

import type { InstanceAnswer } from '../fixtures/instances';

// The per-caller scenario of this journey: a run of the detection whose counters all differ,
// and the events of a model of its own, written now.
const OWN_DETECTION_JOURNAL = 'own-detection-journal';
const SCREEN = '/collection/detection-journal';
const NOT_FOUND = 404;
// What the session control answers once the cookie of the session is set.
const SESSION_OPENED = 204;

type Written = InstanceAnswer<typeof OWN_DETECTION_JOURNAL>;

/** The counters of the run, in the order the entry shows them, each as the screen writes it. */
function countersShown({ counters }: Written): readonly string[] {
  return [
    counters.articlesReceived,
    counters.articlesNotPrefilteredIn,
    counters.articlesClassified,
    counters.articlesClassifiedWithoutFact,
    counters.articlesFailed,
    counters.articlesStillQueued,
    counters.factsAttachedToExistingEvent,
    counters.factsBelowThreshold,
    counters.factsBelowCoverageThreshold,
    counters.factsOld,
    counters.factsAlreadyReportedByBacktest,
    counters.proposalsSubmitted,
    counters.occurrencesAdded,
    counters.descriptionsReplaced,
    counters.eventsCreated,
    counters.quotaCallsUsed,
    counters.quotaCallsLeft,
  ].map((value) => formatCount(value));
}

test.describe('Detection journal', () => {
  test('[CA-DET-33] [DET-55] [DET-56] [DET-25] shows the counters of a run under their units, then, once a period is chosen, the quality indicators of its model and the dismissal rate by confidence band', async ({
    page,
    instance,
  }) => {
    const written = await instance.seed(OWN_DETECTION_JOURNAL);
    await page.goto(SCREEN);
    await expect(page.getByRole('heading', { level: 1, name: 'Detection journal' })).toBeVisible();
    await expect(page.getByRole('heading', { name: 'No period chosen' })).toBeVisible();

    await page.getByLabel('First day').fill(written.day);
    await page.getByLabel('Last day').fill(written.day);
    await page.getByRole('button', { name: 'Show the runs' }).click();

    await expect(page).toHaveURL(new RegExp(`[?&]from=${written.day}&to=${written.day}`, 'u'));
    const run = page
      .getByRole('list', { name: 'Detection runs' })
      .getByRole('listitem')
      .filter({
        has: page.getByText(formatCount(written.counters.articlesReceived), { exact: true }),
      });
    await expect(run).toHaveCount(1);
    await expect(run.getByText(/^Event detection, started /u)).toBeVisible();
    for (const unit of ['Per article', 'Per fact', 'Calls']) {
      await expect(run.getByText(unit, { exact: true })).toBeVisible();
    }
    await expect(run.getByRole('term')).toHaveText([
      'Articles received',
      'Not prefiltered in',
      'Classified',
      'Classified without fact',
      'Failed classifications',
      'Still queued',
      'Attached to an existing event',
      'Below threshold',
      'Below the coverage threshold',
      'Old facts',
      'Already reported by a backtest',
      'Proposals submitted',
      'Occurrences added',
      'Descriptions replaced',
      'Events created',
      'Quota used',
      'Quota left',
    ]);
    await expect(run.getByRole('definition')).toHaveText([...countersShown(written)]);

    const model = page.getByRole('region', { name: `Model ${written.modelId}` });
    await expect(model.getByRole('definition')).toHaveText(['5', /^Not an event/u, '1', '1', '0']);
    await expect(model.getByRole('listitem')).toHaveText([
      'Not an event: 1 before tip-off, 0 after tip-off',
      'Old fact: 0 before tip-off, 1 after tip-off',
    ]);

    const bands = page.getByRole('region', { name: 'Dismissal rate by confidence band' });
    await expect(bands.getByText('Model self-assessment, not a probability.')).toBeVisible();
    await bands.getByRole('button', { name: 'Detection confidence' }).click();
    await expect(
      page.getByText(
        /^A score from 0 to 100 that the classification gives a fact, the model's own rating/u,
      ),
    ).toBeVisible();
  });

  test('[IHM-16] is not found on the Lot 1 server', async ({ request }) => {
    // Every screen asks for a session first: one of the Lot 1 server, which the Lot 2
    // server's own does not open.
    const session = await request.post(`${serverUrl(1)}/api/test/session`);
    const response = await request.get(`${serverUrl(1)}${SCREEN}`, { maxRedirects: 0 });

    expect(session.status()).toBe(SESSION_OPENED);
    expect(response.status()).toBe(NOT_FOUND);
  });
});
