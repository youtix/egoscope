# Glossary additions

Each pull request that adds a fixed sentence or a label writes its glossary rows here, in a file of its own, so that two pull requests never change the same table of the [glossary](../glossary.md).

- **What goes here:** the rows that a pull request would add to a table of sections 7.1 to 7.6 of the glossary, and nothing else. A term of section 3, a set of section 4.1, a definition of section 7.7, and a task, an incident kind or a parameter of section 9 are still added in `glossary.md` itself. A pull request that changes or removes a row that exists edits it where it is.
- **The file:** one per pull request, named after its branch without the type: `feat/player-list` writes `player-list.md`.
- **Its shape:** a level-1 title, then, for each section that gets rows, a level-2 heading that repeats that section's heading without its hashes (`## 7.3 Backtest requests, the prompt and the import`) and one table with the columns of the table that the rows belong to in that section.
- **Its force:** an addition is part of the glossary and has its force. A row never repeats a text that the glossary or another addition already holds for the same thing.
- **Its end:** a documents task moves the rows into the tables of `glossary.md` and deletes the file. No other pull request adds rows to the tables of sections 7.1 to 7.6.

`src/lib/wording/sentence.test.ts` reads every file of this folder except this one as part of the glossary, and refuses a file without a title or a table row, or with a level-2 heading that is no heading of sections 7.1 to 7.6.
