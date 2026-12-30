# Test support fixtures

Written by hand for `src/lib/testing`: valid research results in the format 1.0, with English
keys, which a test or an end-to-end journey pastes into the import of a scenario's request. Every
player, outlet and link is invented; the links use the reserved `.example` domain.

- `research-results/request-to-do.json`: two media storms of Soren Vail (`p09` of the invented
  league of `data/fixtures/stats-source/world/`), one dated to the day and one to the minute.
- `research-results/request-to-do-empty.json`: the same request answered with no event, which
  still makes the player profiled.

Both answer the request of the `request-to-do` scenario: the followed player's identifier is the
fixed one that the players factory gives `p09`, and the reference `REQ-2026-0001` is the one the
request draws when no other request of 2026 was written before it. The tests of
`src/lib/testing/scenarios.test.ts` read both with the import's own checks.

Beside them, `quota-limits.json` holds the limit that each service sheet gives for every quota
parameter of the registry, Lot 2 included (CL-TRV-12, module map section 6), which the
`sensitive-crosscutting-every-quota-limit-entered` scenario enters.

`measured-birthday.json` holds what a recalculation measures at the birthday game of Ansel Varga
(`p01`), on 26 October 2026, which the `birthday-on-next-game-day` scenario writes. The guard of
the seeds, `src/lib/testing/fixed-point.test.ts`, fails when a recalculation gives other values.

`classification-contract-request.json` is a classification request (`detection.md`, section 5.1;
the keys as the module holds them, the publication precision left to the test) through which
`src/lib/testing/fake-controls-lot2.test.ts` checks each kind of script of the fake language model.
