/**
 * The fixed sentences of 00 Overview in English (glossary section 7), by name, in
 * commented groups, one per screen or task, each naming the requirements it serves.
 */
export const overviewSentences = {
  // --- Method and limits (VUE-09, IHM-69; glossary sections 3, 7.2 and 7.6) ---
  // The conditional hypothesis of 00, in plain words (VUE-09).
  hypothesisHeading: 'Conditional hypothesis',
  hypothesis:
    'Egoscope tests one idea: some NBA players play better than usual in the first game after a public event that touches their ego.',
  hypothesisCondition:
    'The idea is conditional. An effect is expected only in players who have two traits: talent, and an ego that criticism reaches. So the app does not look for a rule that holds for everyone. It looks for which players, and for which types of events, show an effect.',
  // The general trend as the reference until a player has cases of his own (VUE-09, D-11, H-03).
  hypothesisGeneralTrend:
    'Until a player has enough cases for a verdict of his own, the general trend of a type, computed over all players together, serves as the reference.',
  hypothesisSymmetric:
    'Nothing is taken for granted. The measure works both ways: a player who plays worse after a type of event shows a negative sensitivity, displayed like a positive one.',
  // The label "Known limits" and the five known limits of 00 (VUE-09, CL-VUE-11).
  knownLimits: 'Known limits',
  limitUnproven:
    'The hypothesis is not demonstrated. It rests today on memorable examples, and memorable examples are a biased sample.',
  limitSmallSamples:
    'Samples are small. A player lives through few events of each type in a career, so chance weighs heavily on any average.',
  limitNoStoppingRule:
    'No stopping criterion is set. Nothing in the app ends the project: you draw your own conclusions.',
  limitLateAlert:
    "A player's first alert often comes too late to be used, because the game may be played before the research is done.",
  limitHighStakes:
    'A high-stakes game, such as a playoff game, pushes every player to raise his game, which can imitate an ego effect.',
  // The two caution notes of 00, shown next to the hypothesis and the limits (CL-VUE-11).
  cautionChosenPopulation:
    'Chosen population. Followed players are picked for their talent and their media exposure. The general trend describes this population, not all NBA players.',
  cautionManyProfiles:
    'Many profiles. With many players and several types, some profiles look sensitive by chance alone. Only tracked cases, observed after a profile was established, can tell an effect from a coincidence.',
  // The number of evaluated pairs and the verdicts chance alone would produce (SEN-41, CL-SEN-20).
  evaluatedPairs: 'Evaluated pairs',
  chanceVerdicts:
    'Verdicts chance alone would produce: about {n} at least possible, about {m} probable.',
  // The notes on the data that the rulings send to this page (CL-STA-06; CL-SEN-11 is
  // `sensitivity.noEjectionReported`).
  dataNotesHeading: 'Notes on the data',
  minutesRounded: 'The source rounds minutes to the nearest minute.',
  // The withdrawn-events counter with its sentence (DSN-29, CL-DSN-04).
  withdrawnEvents: 'Withdrawn events',
  withdrawnEventsNote:
    "Events withdrawn or declined for sensitivity, deleted players' events included; one fact can count more than once.",
  // The interpretation pitfalls of 08, each with what the app does about it and what remains
  // (IHM-69, 08).
  interpretationPitfalls: 'Interpretation pitfalls',
  pitfallLimitedBy: 'What the app does about it',
  pitfallRemains: 'What remains',
  pitfallSmallSamplesTitle: 'Small samples',
  pitfallSmallSamples:
    'A player lives through few events of each type, and over a few games chance weighs heavily. A player whose play does not depend on events at all can still show a clearly positive or negative average gap by chance alone. One exceptional game can carry a whole average.',
  pitfallSmallSamplesLimits:
    'The app asks for a minimum number of valid cases before it gives a verdict. It widens its noise estimate when cases are few, shows a plausible range with every mean, tests whether one game carries the result, and shows the profile confidence and the counts behind each verdict.',
  pitfallSmallSamplesRemains:
    'These rules make the uncertainty visible, they do not remove it. A possible verdict on 5 to 10 cases is a weak hint, to be checked against tracked cases.',
  pitfallRegressionTitle: 'Regression to the mean',
  pitfallRegression:
    'Many events, such as criticism or mockery, follow a bad game. The next game is usually better simply because the bad game owed a lot to chance: next to it, the next game looks like an answer. The same trap has another form: the most striking profiles are partly the ones chance favored, and their future cases are less extreme on average, even if the effect is real.',
  pitfallRegressionLimits:
    "The app compares each game with the player's season level, never with the previous game, so a plain return to normal gives a gap near zero, not a positive one. Profiles are also judged on cases that did not serve to build them, and the validation table tells an effect that holds but is weaker than announced.",
  pitfallRegressionRemains:
    'Periods of form. A player in a lasting slump is criticized more and stays in it the next game; a player in top form is more often near a record. The season level does not see current form.',
  pitfallComparisonsTitle: 'Many comparisons',
  pitfallComparisons:
    'The more player and type pairs are examined, the more of them look sensitive by chance. With 50 evaluated pairs and no real effect anywhere, there would be on average a little over two verdicts at least possible, and about one chance in eight of at least one false probable. The same goes when you browse the profiles and keep the most striking ones, or change a setting: every try is one more comparison.',
  pitfallComparisonsLimits:
    'A probable verdict needs a stronger signal than a possible one. The number of false signals that chance alone would produce is shown beside the profile list. The date of the last parameter change and the history of verdicts are kept, and profiles are judged on tracked cases.',
  pitfallComparisonsRemains:
    'The app does not correct verdicts for the number of pairs examined, it shows that number. The attention you give to striking profiles stays a bias.',
  pitfallHighStakesTitle: 'High-stakes game',
  pitfallHighStakes:
    'A playoff game pushes every player to raise his game. An event just before it can seem to have produced an effect that the importance of the game alone explains.',
  pitfallHighStakesLimits:
    'Play-in tournament games and playoff games are excluded. Games of the final phases are compared with a baseline of final-phase games. A high-stakes game flagged by the research, the classification or you is excluded too.',
  pitfallHighStakesRemains:
    "Games whose importance no rule computes, such as a rivalry, a heavily covered game, a reunion or a contract year, are excluded only when flagged. For a type that happens only in a high-stakes game, such as a negative record to avoid, the effect cannot be told from the game's importance: this pitfall stays whole there.",
  pitfallPressBiasTitle: 'Bias of press stories',
  pitfallPressBias:
    'The press likes to say that a player answered the critics with 40 points; it rarely tells of a criticism followed by an ordinary game. A search that relies on those stories finds mostly the good stories, which is how the first convictions formed.',
  pitfallPressBiasLimits:
    'The research prompt demands that every event be reported. Sources must be published before the game. Every event is counted whatever game followed it. Tracked cases are recorded before the result is known.',
  pitfallPressBiasRemains:
    'The app cannot check that a backtest is exhaustive. Historical profiles may stay inflated by this selection; only the validation table can reveal it.',
  pitfallHindsightTitle: 'Decisions made after seeing the result',
  pitfallHindsight:
    'Excluding a case because the context was special, after seeing that it was bad, or adjusting a threshold until a probable verdict appears, are two ways of telling yourself a story.',
  pitfallHindsightLimits:
    'Every manual decision needs a reason that never rests on performance, and leaves a trace. The control gap and the warning about manual exclusions show what they change. The history of verdicts is kept, and tracked cases are judged against what the profile said before their game.',
  pitfallHindsightRemains:
    'You keep control. The app makes these decisions visible, it does not prevent them.',
  // An area adds its groups above this line, one commented group per screen or task.
} as const;
