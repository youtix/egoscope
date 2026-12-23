import { render, screen, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import axe from 'axe-core';
import { describe, expect, it } from 'vitest';

import { assertNoBettingWords } from '@/lib/wording';

import { MethodAndLimits } from './method-and-limits';

import type { ProfileListing } from '@/lib/sensitivity';

// The WCAG 2.2 A and AA rules, as the end-to-end watch runs them (CL-IHM-08).
const WCAG_22_AA = { runOnly: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'] };
// Fifty evaluated pairs, the worked example of 08: 4.55 % at least possible, 0.27 % probable.
const FIFTY_PAIRS: ProfileListing['expectedFalseSignals'] = {
  evaluatedPairCount: 50,
  atLeastPossibleShare: 0.0455,
  probableShare: 0.0027,
  atLeastPossibleCount: 2.275,
  probableCount: 0.135,
};
const LIMITS = [
  'The hypothesis is not demonstrated. It rests today on memorable examples, and memorable examples are a biased sample.',
  'Samples are small. A player lives through few events of each type in a career, so chance weighs heavily on any average.',
  'No stopping criterion is set. Nothing in the app ends the project: you draw your own conclusions.',
  "A player's first alert often comes too late to be used, because the game may be played before the research is done.",
  'A high-stakes game, such as a playoff game, pushes every player to raise his game, which can imitate an ego effect.',
];
const PITFALL_TITLES = [
  'Small samples',
  'Regression to the mean',
  'Many comparisons',
  'High-stakes game',
  'Bias of press stories',
  'Decisions made after seeing the result',
];

const MANY_COMPARISONS_LIMITS =
  'A probable verdict needs a stronger signal than a possible one. The number of false signals that chance alone would produce is shown beside the profile list. The date of the last parameter change and the history of verdicts are kept, and profiles are judged on tracked cases.';
const MANY_COMPARISONS_REMAINS =
  'The app does not correct verdicts for the number of pairs examined, it shows that number. The attention you give to striking profiles stays a bias.';

/** The page with a withdrawn-events counter of 3 and the chance figures of fifty pairs. */
function renderPage(): ReturnType<typeof render> {
  return render(<MethodAndLimits withdrawnCount={3} chance={FIFTY_PAIRS} />);
}

describe('MethodAndLimits', () => {
  it('[VUE-09] [CA-VUE-09] shows the conditional hypothesis in plain words', () => {
    renderPage();

    const hypothesis = screen.getByRole('region', { name: 'Conditional hypothesis' });
    expect(
      within(hypothesis)
        .getAllByText(/./u)
        .map((paragraph) => paragraph.textContent),
    ).toStrictEqual([
      'Conditional hypothesis',
      'Egoscope tests one idea: some NBA players play better than usual in the first game after a public event that touches their ego.',
      'The idea is conditional. An effect is expected only in players who have two traits: talent, and an ego that criticism reaches. So the app does not look for a rule that holds for everyone. It looks for which players, and for which types of events, show an effect.',
      'Until a player has enough cases for a verdict of his own, the general trend of a type, computed over all players together, serves as the reference.',
      'Nothing is taken for granted. The measure works both ways: a player who plays worse after a type of event shows a negative sensitivity, displayed like a positive one.',
    ]);
  });

  it('[VUE-09] [CA-VUE-09] lists the five known limits', () => {
    renderPage();

    const limits = screen.getByRole('region', { name: 'Known limits' });
    expect(
      within(limits)
        .getAllByRole('listitem')
        .map((item) => item.textContent),
    ).toStrictEqual(LIMITS);
  });

  it('[CA-VUE-09] [CL-VUE-11] shows the two caution notes with the evaluated pairs and the verdicts chance alone would produce', () => {
    renderPage();

    const caution = screen.getByRole('region', { name: 'Caution notes' });
    expect(
      within(caution)
        .getAllByText(/Chosen population|Many profiles/u)
        .map((note) => note.textContent),
    ).toStrictEqual([
      'Chosen population. Followed players are picked for their talent and their media exposure. The general trend describes this population, not all NBA players.',
      'Many profiles. With many players and several types, some profiles look sensitive by chance alone. Only tracked cases, observed after a profile was established, can tell an effect from a coincidence.',
    ]);
    expect(within(caution).getByRole('term')).toHaveTextContent('Evaluated pairs');
    expect(within(caution).getByRole('definition')).toHaveTextContent(/^50$/u);
    expect(
      within(caution).getByText(
        'Verdicts chance alone would produce: about 2.3 at least possible, about 0.1 probable.',
      ),
    ).toBeVisible();
  });

  it('[CL-STA-06] [CL-SEN-11] states the source notes that the rulings send here', () => {
    renderPage();

    const notes = screen.getByRole('region', { name: 'Notes on the data' });
    expect(
      within(notes)
        .getAllByRole('listitem')
        .map((item) => item.textContent),
    ).toStrictEqual([
      'The source rounds minutes to the nearest minute.',
      'The stats source does not report ejections, so an ejection is flagged only if you notice it.',
    ]);
  });

  it('[VUE-09] [CL-DSN-04] writes the counter of withdrawn events with its sentence, and with no date, player or type', () => {
    render(
      <MethodAndLimits
        withdrawnCount={1204}
        chance={{ ...FIFTY_PAIRS, evaluatedPairCount: 1204 }}
      />,
    );

    const withdrawn = screen.getByRole('region', { name: 'Withdrawn events' });
    expect(
      within(withdrawn)
        .getAllByText(/./u)
        .map((text) => text.textContent),
    ).toStrictEqual([
      'Withdrawn events',
      '1,204',
      "Events withdrawn or declined for sensitivity, deleted players' events included; one fact can count more than once.",
    ]);
  });

  it('[IHM-69] gives access to the six interpretation pitfalls, each closed until it is opened', () => {
    renderPage();

    const pitfalls = screen.getByRole('region', { name: 'Interpretation pitfalls' });
    expect(within(pitfalls).getAllByRole('listitem')).toHaveLength(PITFALL_TITLES.length);
    expect(
      PITFALL_TITLES.map((title) => within(pitfalls).queryByText(title)?.tagName),
    ).toStrictEqual(PITFALL_TITLES.map(() => 'SUMMARY'));
    expect(within(pitfalls).getByText(MANY_COMPARISONS_LIMITS)).not.toBeVisible();
    expect(within(pitfalls).getByText(MANY_COMPARISONS_REMAINS)).not.toBeVisible();
  });

  it('[IHM-69] opens a pitfall on demand to why it misleads, what the app does about it and what remains', async () => {
    const user = userEvent.setup();
    renderPage();
    const pitfalls = screen.getByRole('region', { name: 'Interpretation pitfalls' });

    await user.click(within(pitfalls).getByText('Many comparisons'));

    expect(
      within(pitfalls).getByText(/^The more player and type pairs are examined/u),
    ).toBeVisible();
    expect(within(pitfalls).getByText(MANY_COMPARISONS_LIMITS)).toBeVisible();
    expect(within(pitfalls).getByText(MANY_COMPARISONS_REMAINS)).toBeVisible();
    expect(within(pitfalls).getAllByText('What the app does about it')).toHaveLength(
      PITFALL_TITLES.length,
    );
    expect(within(pitfalls).getAllByText('What remains')).toHaveLength(PITFALL_TITLES.length);
  });

  it('[VUE-02] [IHM-50] words the whole page without a betting term', () => {
    renderPage();
    // Each text apart, as a reader sees them, since textContent glues a title to its text.
    const text = screen
      .getAllByText(/./u)
      .map((element) => element.textContent)
      .join(' ');

    expect(() => {
      assertNoBettingWords(text);
    }).not.toThrow();
  });

  it('[IHM-61] has no accessibility violation, with every pitfall open', async () => {
    const user = userEvent.setup();
    const { container } = renderPage();
    for (const title of PITFALL_TITLES) {
      await user.click(screen.getByText(title));
    }

    await expect(axe.run(container, WCAG_22_AA)).resolves.toHaveProperty('violations', []);
  });
});
