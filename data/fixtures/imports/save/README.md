# Results saved by the import

Written by hand for `src/lib/imports/save.test.ts`: two research results in the format 1.0, with
English keys, that the save of an import takes whole. The player, the outlets and the links are
invented; the links use the reserved `.example` domain.

- `every-outcome.json`: five events of Corwin Ashgrove (`p04` of the invented league of
  `data/fixtures/stats-source/world/`), one per outcome: a new one with two sources, one that
  matches a saved media storm and brings it a new source, one close to a saved event of another
  type, one ignored since it lies outside the period, and one refused since its type is unknown.
- `empty.json`: the same type and the same period, with no event.

Both name the player by the fixed identifier that the players factory gives `p04`. Their reference
is a placeholder that the test replaces by that of its own request, and what the second and the
third event match depends on the events that the test saves first.
