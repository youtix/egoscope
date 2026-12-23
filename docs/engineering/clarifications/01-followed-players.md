# Clarifications — 01 Joueurs suivis

Rulings on the unclear points of the French spec [`docs/01-joueurs-suivis.md`](../../01-joueurs-suivis.md), numbered `CL-JOU-nn`.
The decision records (`docs/adr/`, with the register `docs/engineering/spec-deviations.md`) and these rulings override the spec text where they say so; the French spec is authoritative everywhere else.

## CL-JOU-01 — Acceptance-criterion IDs

- **Affects:** the seventeen acceptance criteria of 01
- **Problem:** the criteria are numbered without IDs.
- **Ruling:** as ruled in planning: `CA-JOU-01` to `CA-JOU-17` in document order; each keeps the requirement IDs written in its parentheses.
- **Why:** one citation scheme for every file without IDs.
- **Owner review:** no

## CL-JOU-02 — Current team: only the most recent evidence counts

- **Affects:** JOU-13, JOU-14, CA-JOU-09, STA-25, H-JOU-03
- **Problem:** read literally, JOU-13 changes the current team whenever the statistics task sees a game played for another team, and backtests fetch whole careers, so old box scores would rewrite the current team.
- **Ruling:** the current team is set only by the player's most recent official game played, by scheduled start, or by a later team change that the source reports (STA-25), and only when that evidence is more recent than the latest change recorded in the team history; a read of the source's player file reports a change only when the team it gives differs from the team its previous read gave (CL-JOU-25). The team chosen at addition is recorded in the team history at the addition, as a membership the source's player file confirms or as an entered change (CL-STA-05, CL-JOU-03), so only later evidence moves it, and the first statistics update can still correct it. A box score of an older game never changes the current team and never adds a team-history entry, whatever order the seasons are fetched in. The team history therefore records changes from the day the player is followed; the career's former teams are read from the box scores directly (CL-JOU-18). CA-JOU-09 applies to a game more recent than the latest change.
- **Why:** STA-25 already reads "the team of the last game played"; the history must not depend on fetch order.
- **Owner review:** no

## CL-JOU-03 — A team change entered by hand, and its confirmation

- **Affects:** JOU-13, JOU-14, JOU-25, CA-JOU-09, CL-JOU-20, 01 « Données manipulées » (Historique des équipes), 07 « Cas limites » (joueur transféré); CL-STA-05, CL-TAX-18, CL-TAX-19 (file 07 and 02 rulings)
- **Problem:** an entered change is "confirmed" by the first game with the new team, but the history has no place for that, the date to store for an entered change is not given, and nothing says what the entry does to his team membership when that first game is for another team, or when the change is a release, which names no new team.
- **Ruling:** an entered change records its entry instant as its date, the previous team, the new team (none for a release, CL-JOU-20), the origin "entered" and the mark "not yet verified". At its entry it ends his membership of the team he leaves and, for a trade, starts the entered team's (CL-STA-05). The first official game the player plays after the entry judges it:
  - for the team he left, when that team is not the entered team: the entry is void, that membership never ended and the entered one never started; the change stays "not yet verified". That game is a game for another team than his current team, which the entry set, so, as JOU-13 requires (CA-JOU-09), the current team goes back to the team he left and an observed change to it is recorded, dated by that game; the void entry starting and ending nothing, that observed change starts no new membership, and the player page shows, after the entered change, the change back that the game observed;
  - for the entered team: the change gets "verified by the game of \<date>", which confirms the membership it started, and no change back is recorded, also when the entered team is the team he left (the addition, below);
  - for any other team: an observed change to that team is recorded, dated by that game, and the entered change stays "not yet verified". The end of his old membership stands. The membership an entered trade started ends unconfirmed: the entered team's games count neither as played nor as missed for him, as for a player without a team (CL-JOU-20). His membership of the team he played for starts at that game, as his box scores say. After an entered release, which starts no membership, a first game for any team other than the one he left is this case, so the games of the team he left after the entry are never absences (07 « Cas limites »).
  - A team change read from the source's current-season player file after the entry and before that game (CL-STA-27) is applied first, as every recorded change is, and the game is then compared with the team that file gives. A read that gives the team of the previous read is no news and records nothing, and a file whose team is one he already had since his last game played before the entry — the team of that game, any team recorded since, the team he had when the entry was made — records no change while that entry is his latest recorded change, so it never takes the entry back (CL-JOU-25, CL-STA-27). The file's change ends the entered membership at its read, like every recorded change: the entered team's games between the entry and that read are his team games, the first game is compared with the file's team only, and the entry stays "not yet verified".
  - A first game judges only his latest entered row: an earlier entered row stays "not yet verified", its membership ending at the next row.
  - The entry, a void entry and an unconfirmed end each start a full calendar derivation for the player (CL-TAX-19).

  The team chosen at addition is such an entered change unless the source's player file gives the same team (CL-STA-05); the team he leaves at the addition is his membership then, as his box scores give it, none before his first game, so that his first game after the addition is judged as above, a game for his former team making the choice void when that team is not the team chosen. When the team he leaves is the team chosen itself — he is added with the team his box scores already give, before the player file answers for him — nothing can be void: his first game for that team verifies the choice, and no change back is recorded; a first game for a third team ends the entered membership unconfirmed, as above. The marks avoid the word "confirmed", which IHM-50 keeps for the validation table. An observed change is dated by the first game played with the new team, as written.

  The membership walk (`teamMembership`, `teamGames`) reads them this way: the team he leaves at an entered row is his membership at that instant as the walk computes it, never the row's `previous_team_id`, a display value; of events at one instant, the games he played come before the history rows, and of two history rows the one with the higher row id stands; a line that says he did not play gives no membership; a game whose team is still unset is no team's game; and `teamGames` gives a participation of null for a game not yet final.

- **Why:** JOU-13 lets the owner enter a change « dès l'annonce d'un échange » and has the first game with the new team confirm it; 07 « Cas limites » never counts a team's games after the player's departure as absences, which an entry the owner recorded must keep, even when the player next turns up elsewhere or was released; only a game for the team he left shows that he never left it.
- **Owner review:** yes — an entered change ends his old membership at its entry unless his first game after it is for that same team and that team is not the entered team; an entered trade whose first game is for a third team leaves the entered team's games neither played nor missed for him; a change that a player file read before that first game records ends the entered membership at its read instead, and a first game judges only his latest entered row; an entered release starts no membership; and the team chosen at addition counts as an entered change unless the source's player file gives the same team.

## CL-JOU-04 — Duplicates while the mapping is pending

- **Affects:** JOU-10, JOU-12, CA-JOU-08, 01 « Cas limites » (Joueur déjà suivi)
- **Problem:** uniqueness rests on the established mapping, so two records of the same player can coexist while both are "mapping to establish"; the refusal is described only at addition.
- **Ruling:** confirming a stats-source identity already linked to another followed player is refused at any moment — at addition, from the to-do list, or after a JOU-12 change — whatever that player's state; the message names him and opens his page (CA-JOU-08). Candidate lists show such an identity as "already followed as \<name>", and it cannot be confirmed. The refused record keeps "mapping to establish"; the owner can withdraw it and delete its data (JOU-24). At addition, the usual name typed is compared with every followed player's name variants (CL-JOU-13) and a match shows the shared-variant warning of JOU-09 before saving.
  - At an addition, a confirmation refused because another followed player already has that identity (`already_followed`) rolls back the whole addition, and the form links to that player; the kept record of this ruling is one that already exists.
  - Not in the code on `main`: PT-screen-player-add (issue #201) builds it.
- **Why:** the mapping is the only reliable identity; the refusal must not depend on when the owner confirms it.
- **Owner review:** yes — should a confirmation refused at an addition roll back the whole addition, rather than keep the new record with "mapping to establish"?

## CL-JOU-05 — What still runs for paused and withdrawn players

- **Affects:** JOU-16 to JOU-20, JOU-02, JOU-21, JOU-22, STA-40; record 0015 (reading "active and paused players")
- **Problem:** JOU-16 lists statistics and profiles for active players; nothing says whether baselines, the next game and the indicators keep updating for paused or withdrawn players with open cases.
- **Ruling:** for every followed player with an established mapping, whatever his state, the statistics functions go on: schedule and box scores (career fetch included), season baselines, next game, the JOU-02 and JOU-21 indicators, and the calculation of his profiles. States gate only:
  - detection, detection-born requests and alert sheets: active players only (JOU-18, JOU-19);
  - manual backtest requests: active and paused players (JOU-17, JOU-19);
  - the prolonged-absence suggestion: active players only (JOU-22);
  - the calendar derivation: active and paused players only; a withdrawn player's calendar-derived events are kept, and none is added or dropped until he is reactivated (CL-TAX-19).
- **Why:** open cases and archived profiles need current statistics (JOU-17, JOU-19); the cost is one box-score line per game.
- **Owner review:** no

## CL-JOU-06 — Exact scope of a player's data deletion

- **Affects:** JOU-24, CA-JOU-16, DSN-27, TRV-41, TRV-50
- **Problem:** JOU-24 and its criterion list only part of what designates the player.
- **Ruling:** deleting a withdrawn player's data erases, in one operation:
  - his identity (usual name, variants, nicknames and their marks, current team, stats-source mapping or mappings, day and month of birth, date of addition), his status history and his team history;
  - his box-score lines and his exposure counts (schedules and results, shared by all players, stay);
  - every backtest request of any state with its prompt, copy dates and draft, his coverage and his import traces;
  - every one of his events, of every origin and state, with the scope of a withdrawal (DSN-27): cases, sources, descriptions, context, correction history and, in Lot 2, classification results, articles attached to no remaining event (DSN-34), alert sheets with their alert-history entries, tracked cases, and stored Telegram texts with an attempt to delete the messages;
  - his profiles with their verdict-history entries, and the type-proposal occurrences that concern him (the proposal itself stays);
  - in the journal, every reference to him or to his events, which then read "a deleted player" or "an item that no longer exists" (CL-TRV-10).

  The counter grows by the number of his events, all origins and states (CA-JOU-16). No fingerprint is created (CL-JOU-24); one deleted-player entry is kept so that a restore deletes him again (CL-TRV-06). Before the double confirmation the screen shows the counts and these limits: backups keep the data until they rotate out; a restore made within the fingerprint horizon deletes him again, except a restore into a new database without the old one (CL-TRV-06); downloaded exports keep it; Telegram messages that can no longer be deleted stay. General trends are then recalculated.

- **Why:** "toutes ses données" leaves no exception; when in doubt the app erases more.
- **Owner review:** yes — deletion also removes his statistics lines, verdict history and journal mentions, and leaves one unreadable entry for the fingerprint horizon.

## CL-JOU-07 — The withdrawn-events counter also counts deleted players

- **Affects:** JOU-24, CA-JOU-16, DSN-29, VUE-09
- **Problem:** the counter mixes sensitivity withdrawals and player deletions.
- **Ruling:** as written: JOU-24 applies the withdrawal of 13 to each event and CA-JOU-16 requires the counter to grow by their number. The page states what the counter counts (CL-DSN-04).
- **Why:** a deletion can embellish trends as much as a withdrawal; the counter exists to show it.
- **Owner review:** no

## CL-JOU-08 — Deletion versus the rationale of H-JOU-07

- **Affects:** H-JOU-07, JOU-24
- **Problem:** H-JOU-07 keeps withdrawn players' cases in trends so trends do not depend on the owner's choices, yet deletion removes them.
- **Ruling:** as written: deletion is the deliberate exception, reserved to withdrawn players, doubly confirmed and counted (JOU-24, CL-JOU-07).
- **Why:** the text states both rules and their order.
- **Owner review:** no

## CL-JOU-09 — Player identifiers are never issued twice

- **Affects:** JOU-08, CA-JOU-17
- **Problem:** an identifier is never reassigned, even after a deletion, which seems to require remembering deleted identifiers.
- **Ruling:** player identifiers are random UUIDs, generated at addition and never derived from the name; no list of deleted identifiers is kept, and a restore can never make the application issue an identifier again. A research result bearing an unknown player identifier follows IMP-07: attachment is offered by name and never made automatically (CA-JOU-17).
- **Why:** a random identifier needs no memory and survives restores of older data without collision.
- **Owner review:** no

## CL-JOU-10 — Lowering the maximum below the number of active players

- **Affects:** JOU-04, JOU-05
- **Problem:** the cap blocks additions and reactivations only; lowering it below the current count is not addressed.
- **Ruling:** the new value is accepted within its bounds (CL-TRV-16). On saving, the settings screen says "N players are active, above the new maximum M: no player is paused; additions and reactivations are refused until fewer than M are active". The application never pauses anyone by itself.
- **Why:** the application never changes a state on its own (JOU-22); the owner keeps the choice.
- **Owner review:** no

## CL-JOU-11 — Changing the stats-source mapping

- **Affects:** JOU-12, JOU-10, STA-03
- **Problem:** nothing says what happens to statistics, baselines and cases computed with the old mapping.
- **Ruling:** changing the mapping reopens the JOU-10 search and confirmation; until a new identity is confirmed the player shows "mapping to establish" and nothing is fetched for him. Once a different identity is confirmed: the box-score lines of the former identity are deleted; the new identity's lines are fetched in the STA-40 order; every case of the player is recalculated (STA-03) and waits with "statistics pending" meanwhile; the current team is observed again from the new identity's latest game played; a day and month of birth taken from the source is replaced by the new identity's, while one the owner entered or edited is kept; the calendar derivation runs again.
- **Why:** the old lines belong to another player; STA-03 already requires the full recalculation.
- **Owner review:** no

## CL-JOU-12 — Reasons offered for each transition

- **Affects:** JOU-15, H-JOU-06
- **Problem:** the optional reason list applies to every change, including reactivation, where only "other" fits.
- **Ruling:** as written: every change of status, a reactivation included, offers the same five optional reasons of JOU-15 (H-JOU-06), and none is required. A reactivation will usually carry « autre » or no reason; its history line shows the reason when one was chosen.
- **Why:** JOU-15 gives every change one optional reason from one list, and « autre » fits a reactivation; withholding the list from a reactivation would change JOU-15, which nothing asks for.
- **Owner review:** no

## CL-JOU-13 — Comparing name variants

- **Affects:** JOU-09, JOU-08, CA-JOU-06
- **Problem:** "a variant appears only once per player" and "identical to another player's" do not say how variants are compared, while JOU-08 treats accented and unaccented forms as distinct variants.
- **Ruling:** two variants are the same when they are equal after Unicode NFC normalization, trimming, collapsing inner spaces to one, and lowercasing with the language-neutral lowercase mapping of Unicode (JavaScript's `toLowerCase`), not full case folding: 'ß' and 'ss' stay apart, and so do the two lowercase forms of a Greek sigma; the owner adds a variant where such a spelling matters (JOU-08). Accents and other diacritics stay significant. The normalized forms are stored, and every comparison runs the one function `normalizeName` on both sides. A variant equal to one of the same player's is refused at entry with a message; one equal to another player's is accepted with the warning of JOU-09.
- **Why:** case never distinguishes two names in the press; accents can, and JOU-08 keeps both forms on purpose.
- **Owner review:** no

## CL-JOU-14 — Backtest state with a full redo

- **Affects:** JOU-25, BKT-09
- **Problem:** the backtest state lists none, request to do, imported, supplementary request to do, but not the full redo.
- **Ruling:** the backtest state shows the player's to-do request with its kind: "request to do" (initial), "supplementary request to do" or "full redo to do", each with the next-game deadline; after an import it shows "imported" with the date and the covered types, as written.
- **Why:** a player has at most one to-do request, and its kind matters to the owner.
- **Owner review:** no

## CL-JOU-15 — Current season and missed games

- **Affects:** JOU-02, JOU-21, JOU-22, STA-46, STA-48
- **Problem:** the indicators do not say how they behave in the off-season or when a player is traded during an absence.
- **Ruling:**
  - JOU-02 covers the season in progress (from its first regular-season game to its last playoff game, STA-48) and, between seasons, the last season played, which is the season that ended last league-wide (CL-STA-21): a player who sat it out shows 0 games for it, never the figures of an older season. The indicator names the season it covers.
  - The date of the last game played covers every official game. A suspect line, or one without a known time on court, counts as a game played (CL-STA-04) and can be his last game played; its minutes are left out of the average.
  - The consecutive team games missed are the official games of the team the player belonged to at each game's scheduled start, counted since his last game played, as CL-STA-05 and CL-STA-21 define them: after a trade the new team's games count from the start of his membership, games outside his membership never count (07 « Cas limites »), the count carries over the off-season, and nothing is added while he has no team. JOU-22's suggestion uses this count.
- **Why:** a long absence often spans a season end or a trade; the indicator must stay meaningful there.
- **Owner review:** no

## CL-JOU-16 — Day and month of birth

- **Affects:** JOU-08, JOU-11, JOU-25; record 0015
- **Problem:** JOU-11 would add "le seul jour anniversaire" if Q-TAX-01 went to the calendar, without saying whether the year is excluded or where the value comes from.
- **Ruling:** the identity gains one optional field, the day and month of birth, never the year (record 0015).
  - It is filled from the stats source when a mapping is established and the source gives a date of birth, only if the field is empty: the adapter keeps the day and month and drops the year before anything is stored, shown or logged. The application never overwrites it afterwards, except as CL-JOU-11 says.
  - The owner can enter, correct or remove it. Before saving, the screen shows how many birthday events and cases the change adds and drops; a full derivation of his birthday events then runs (CL-TAX-19). Events of games that no longer qualify are deleted with their cases, each deletion written to the journal (CL-TAX-19); this is not a withdrawal: no fingerprint, no counter, and no Telegram message (CL-TEL-21). Those whose game had already started count among the exits of his birthday profile, as a number without date or game (CL-SEN-25). Alert sheets and Telegram messages already produced for such events stay as they are, apart from the update of CL-ALE-13 for a drop before tip-off; to remove them too, the owner withdraws the events before changing the birthday (CL-DSN-09).
  - The player page shows it as day and month ("14 March"); when it is missing, the page and the birthday profile say "birthday not recorded: no birthday events".
- **Why:** the owner agreed to this one exception to JOU-11; removing the value must not leave events whose dates reveal it.
- **Owner review:** yes — removing or correcting the birthday deletes the birthday cases it no longer supports, without counting them as withdrawals; the profile counts those already played among its exits, without dates.

## CL-JOU-17 — Birthday on 29 February

- **Affects:** JOU-08, CL-TAX-18; register open point "Birthday on 29 February"
- **Problem:** a 29 February birthday has no date in three years out of four.
- **Ruling:** for a player born on 29 February, the birthday falls on 29 February in a leap year and on 28 February in any other year; a game on that date (its day, CL-TRV-03) is his birthday game. In a leap year, 28 February is not his birthday.
- **Why:** 28 February is the usual anniversary of 29 February in common years (adding one year to 29 February gives 28 February in date libraries), and it keeps the type's count yearly for such players instead of once every four years, as record 0015's recommended handling would.
- **Owner review:** yes — this departs from the recommended handling of record 0015, which counts only games played on 29 February.

## CL-JOU-18 — Former teams come from box scores of covered seasons

- **Affects:** JOU-11, JOU-13, STA-08, STA-45; record 0015; register open point "Former teams known only from seasons the source does not cover"
- **Problem:** former teams were to be added to the identity; record 0015 derives them from box scores, which exist only for covered seasons.
- **Ruling:** former teams are never entered nor stored in the identity. At each derivation they are read from the stored box scores of covered seasons: a team for which the player played (CL-STA-04) at least one official game. Each of his stints with it — a period during which he belonged to it (CL-TAX-18) — ends at his last official game played for it in that stint, and each stint gives its own first meeting (CL-TAX-18): a player who went X, Y, X, Z has two stints with X. A period in which he played no official game for that team is no stint: his reunion stays the first game against that team after his last game played for it, while he belongs to another team (record 0015's anchor). Teams are identified by the stats source's stable team identifier, so a franchise that moved or was renamed stays one team when the source keeps its identifier. A team the player left during a season the source does not cover stays unknown and its reunions are missed; a first meeting is derived only when every season from the departure to that game is covered. The former-team profile carries a permanent mention that its team history starts with the first covered season, which it names.
- **Why:** the box scores are the only automatic evidence of a player's teams; the mention keeps the limit visible.
- **Owner review:** yes — reunions with teams left before the first covered season are missed, and the profile says so.

## CL-JOU-19 — Storing the exposure indicator

- **Affects:** JOU-03, DET-57, H-JOU-08
- **Problem:** the indicator must survive the article purge, which needs counts stored apart from articles.
- **Ruling:** per player and per day of the owner's time zone, the prefilter (04) stores the number of distinct collected articles that cite him; an article counts once per player whatever the number of variants matched or prefilter passes. These daily counts hold no title, link or article reference, survive the purge, are kept 90 days (the upper bound of the period parameter, CL-TRV-16) and are erased with the player's data. The indicator adds up the days of the configured period ending today.
- **Why:** counts alone carry no press content (DSN-09) and are enough for the indicator.
- **Owner review:** no

## CL-JOU-20 — A player without a team

- **Affects:** JOU-08, STA-25, STA-26; CL-STA-31 (file 07 ruling)
- **Problem:** JOU-08 makes the current team mandatory, while 07 knows a "player without a team".
- **Ruling:** at addition the current team is required, chosen among the NBA teams. Afterwards it can become "without team", when the source reports a release (STA-25), which its player file does with a free-agent status (CL-STA-31), or when the owner sets it; the page then shows "without team", the next game is none with the reason "player without a team" (STA-26) and the missed-games count stops growing (CL-JOU-15).
- **Why:** a followed player can be released mid-season; the data must be able to say so.
- **Owner review:** no

## CL-JOU-21 — One mapping per stats source

- **Affects:** JOU-10, STA-03; record 0012 (open point "Two combined statistics sources")
- **Problem:** if two sources are combined to reach further back, one mapping per player is not enough.
- **Ruling:** when two stats sources are in use, a player has one mapping per source, each confirmed by the owner through the JOU-10 flow with that source's candidates; uniqueness holds per source; nothing is fetched from a source before that source's mapping is established; "mapping to establish" is shown per source. Which source serves which season is set in the statistics service sheet (record 0012, recommended handling).
- **Why:** each source has its own identifiers; the owner confirms identities, never the application.
- **Owner review:** no

## CL-JOU-22 — No real player in the repository

- **Affects:** JOU-06, CA-JOU-04; records 0006 and 0020
- **Problem:** the list is not designated (Q-03) and the repository is public.
- **Ruling:** as decided: the application starts with no player and offers no suggestion list; seeds, fixtures, tests, examples and screenshots use invented players ("Player A") and `.example` addresses, never a real NBA player.
- **Why:** records 0006 and 0020.
- **Owner review:** no

## CL-JOU-23 — Calendar-derived types on the player page and in the list

- **Affects:** JOU-25, JOU-28; record 0015
- **Problem:** JOU-25 shows "type not covered by the backtest" for every type outside the coverage, which calendar-derived types never enter.
- **Ruling:** the profile summary lists calendar-derived types like the others and never marks them "type not covered by the backtest"; the backtest state's covered types never include them; the total of valid cases in the list (JOU-28) includes calendar-derived cases; the identity shows the day and month of birth (CL-JOU-16).
- **Why:** their history comes from statistics alone (record 0015).
- **Owner review:** no

## CL-JOU-24 — Player key of a fingerprint, and player deletion

- **Affects:** JOU-08, JOU-24; record 0017; register open point "Player key of a fingerprint, and deletion of a player's data"
- **Problem:** the fingerprint of a withdrawn event needs a player key, and a deleted player's events would leave fingerprints nothing can match.
- **Ruling:** the player key of a fingerprint is the application's player identifier (JOU-08, CL-JOU-09), never a name or variant. Deleting a player's data creates no event fingerprint, since no future event can carry his identifier; it creates one deleted-player entry instead — a keyed hash of his identifier with its creation instant, same secret and same horizon as fingerprints (CL-DSN-06, CL-DSN-07) — used only to delete him again after a restore (CL-TRV-06). Fingerprints left by his earlier withdrawals expire normally.
- **Why:** the recommended handling of record 0017, plus the minimum a restore needs for the deletion to hold.
- **Owner review:** yes — a deletion leaves one unreadable entry for the fingerprint horizon.

## CL-JOU-25 — A stale player file never takes back an entered change

- **Affects:** JOU-13, JOU-14, STA-25, STA-26, CA-JOU-09, H-JOU-03; CL-JOU-02, CL-JOU-03, CL-JOU-11, CL-JOU-20; CL-STA-27, CL-STA-31 (file 07 rulings)
- **Problem:** the source's current-season player file keeps giving a team until the source refreshes it, and nothing says whether a read that gives the team its previous read gave is evidence. His last game is for X; the player file reports X to Y on day 1; the owner enters Z on day 2; the file still gives Y on day 3, his membership at the entry being X. Following CL-STA-27 and the data model's invariant on the current team literally, as built, the day-3 read is evidence more recent than the entry: the current team becomes Y and an observed change from Z to Y is recorded, so a stale file takes the owner's entry back, while CL-JOU-02's "a later team change that the source reports" supports the opposite.
- **Ruling:** a read of the source's player file is news only when the team it gives differs from the team its previous read gave.
  - Games ingestion calls `recordTeamChange` with player-file evidence only when the file's team changed since its previous read. That needs what the file gave at its previous read, per player: the columns `player_file_team_id` and `player_file_read_at` of `stats_source_mappings`. The first read that lists a player is news; a read that does not list him is no read at all and leaves both columns as they are (CL-STA-27); a release counts as a team like another in this comparison (CL-STA-31); a changed mapping (CL-JOU-11) empties both columns, since they described another identity.
  - The defensive guard of `players` agrees with it: while an entered change that no game has judged yet is his latest recorded change, a file whose team is one he already had since his last game played — the team of that game, any team recorded since, the team he had when the entry was made — records no change. A real return to such a team is settled by his first game, which judges the entry (CL-JOU-03).
  - Once a later change is recorded, a read is judged as any other read (STA-25), unless that later change is itself an entered change that no game has judged yet, which the guard then protects in turn. His last game is for X, the file gives Y, the owner enters Z, the file then gives W, which is news and is recorded; a file that gives Y again is news too, and records a change from W to Y, although Y was recorded since his last game.
  - A release counts among those teams only when a row of that walk gives "without team" (CL-JOU-20, CL-STA-31): a `membershipAtEntry` of null, when he has played no game yet, and the previous team of the row written at his addition, when he had none yet, are not a release.
  - In the example, the day-3 read gives Y as the day-1 read did: it is no news, and the current team stays Z, "not yet verified", until his first game judges the entry.
- **Why:** a file that gives the team it gave before reports nothing new, and the owner's entry came after the file's last news; CL-JOU-02 lets only a later change that the source reports move the current team.
- **Owner review:** yes — a player-file read that gives the team of the previous read changes nothing, and while an entered change that waits for its first game is his latest recorded change, a file that gives a team he already had since his last game played records no change, so only that game can take the entry back.

## CL-JOU-26 — What the statistics hand to the follow list: games, player-file records, birthday

- **Affects:** JOU-13, STA-03, STA-25, CA-JOU-09; CL-JOU-02, CL-JOU-03, CL-JOU-11, CL-JOU-16, CL-JOU-25, CL-STA-27, CL-STA-31
- **Problem:** JOU-13 and STA-25 have the team of his latest game played, or a change that the source reports, update his current team, and CL-JOU-02, CL-JOU-03, CL-JOU-16 and CL-JOU-25 say how the follow list judges each evidence and fills his birthday; none says which of his games the statistics hand over after a fetch, which membership comes with them, nor what a record of the player file does when its team is unknown, when its identity is no longer his, or when its day of birth is missing or impossible.
- **Ruling:** as built:
  - Only the games he played (a line that gives a team) whose scheduled start is after the instant from which the follow list takes a game as news are handed over: his latest team-history row, or the game that verified it when that game is later (CL-JOU-02). Among them, by scheduled start then game, the first game of each run with one team is handed, in order: a team he comes back to starts a run of its own, so its first game after his return is handed again, and the last game handed is the first of his latest run, whose team is that of his most recent game played. A game older than that instant, fetched later, is not handed over.
  - Each evidence, of a game or of the player file, comes with his membership at his latest entered change: the team of his last game played at or before it, or none if he had played no game by then (CL-JOU-03).
  - A fetch applies the due box scores of the current season before its player-file records, so that a change that both give is dated by his first game with the new team (JOU-13). As built: `processFetchQueue` (`src/lib/games/fetch-queue.ts`) leases its units through `leaseNext` (`fetch-lease.ts`), whose STA-40 order puts the season units of a level before the season-less player file of that level (`season DESC NULLS LAST`), and which holds the player file while a box-score unit of the current season is due, whatever its level (`ne(kind, 'player_records')` or no `season_box_scores` unit of that season with `next_attempt_at <= at`); so a run in which the current season's box scores are due stores them before the player file. A box-score unit that waits for a retry holds nothing: after an answer that `settleUnit` of `outage.ts` settles as waiting (an outage, a quota answer of the source, a deferral of the quota guard (`settleDeferral` of `outage-deferral.ts`) or a changed format), or after `postpone` of `fetch-requests.ts` (`unknown_teams`, `games_not_stored`), which puts the unit back through `putBack` with a later `next_attempt_at`, the player file read meanwhile records the change first, and his first game with the new team, fetched later, is older than that change and is not handed over (first point above).
  - A player-file record applies only while its identity is his established mapping, which it locks and checks first; a record of another identity applies nothing, birthday included (STA-03, CL-JOU-11).
  - A record whose team the team directory does not know yet applies nothing, birthday included, and is reported as an unknown team.
  - A record whose file does not list him is no read of his team (CL-JOU-25), and its birthday still applies.
  - The day and month of birth of a record fill only an empty birthday, except in the first record of an identity confirmed in place of another, which replaces one the source gave, and clears it when the record gives none; never one the owner entered (CL-JOU-16, CL-JOU-11). A record without a birthday changes nothing otherwise. A day that no calendar has is ignored, and the rest of the record applies. As built: `applyPlayerRecord` (`src/lib/games/player-records.ts`) takes `identityChanged` from `applyRecords` of `fetch-ingest.ts`, which sets it from `isFirstRecord`: the player's established mapping has `player_file_read_at IS NULL`, as a new mapping has and as `changeMapping` (`mapping.ts`) leaves it, since it empties `player_file_read_at`.
- **Why:** these readings follow the rulings they cite and change nothing in what the follow list decides with each evidence; handing the first game of each run, rather than every game, gives each observed change its date (JOU-13), and checking the identity and the team before writing anything keeps a stale or partial record from changing the player.
- **Owner review:** no

## CL-JOU-27 — Home with no followed player

- **Affects:** JOU-04, JOU-06
- **Problem:** JOU-06 has the to-do list invite the owner to add players while none is followed, and JOU-04 has it remind him that the list is shorter than the minimum; with no player at all both apply.
- **Ruling:** as built:
  - With no player at all, the to-do list shows only the invitation of JOU-06: `playerItems` (`src/lib/todo/players.ts`) answers `[{ ref: NEW_PLAYER }]` alone when `players.length === 0`, where `followedPlayersWithAbsence` reads every followed player, whatever his status.
  - The reminder of JOU-04 starts with the first player of any status, a withdrawn one included: from then on `playerItems` gives no invitation, and gives the reminder while fewer players are active than `players.indicativeMin` (`active < indicativeMin` in `reminderItems`), then the mappings to establish and the pause suggestions.
- **Why:** the invitation already says that the list is empty, and a reminder beside it would say the same thing twice.
- **Owner review:** yes — should the to-do list show only the invitation while no player is followed, the minimum's reminder starting with the first player?

## CL-JOU-28 — A declined pause suggestion

- **Affects:** JOU-22
- **Problem:** JOU-22 says that a declined suggestion comes back only after a new game played and a new prolonged absence, without saying which game counts as new.
- **Ruling:** as built:
  - After the owner declines "Suggest pausing", the suggestion stays quiet until he has played a game that started strictly after the decline and his count of consecutive team games missed reaches `players.prolongedAbsenceGames` again; a game that started before the decline or at that very instant, and a game he did not play, do not bring it back.
  - `isPauseSuggested` (`src/lib/todo/players.ts`) holds `isLongAbsence && statusGates(player.status).pauseSuggestion && hasNoStandingDecline`, where `isLongAbsence` is `gamesMissed !== null && gamesMissed >= threshold`, with `gamesMissed` the stored `consecutive_team_games_missed` and `threshold` the parameter `players.prolongedAbsenceGames`, and `hasNoStandingDecline` is `declinedAt === null || (lastGamePlayedAt !== null && lastGamePlayedAt > declinedAt)`, with `lastGamePlayedAt` the scheduled start of the game that `player_indicators.last_game_played_id` names, his last game played.
- **Why:** the owner declined knowing the games played until then, and only a game played after the decline is news; JOU-22 asks for a new game played, then a new prolonged absence.
- **Owner review:** yes — should only a game he played that starts strictly after the decline, followed by a new prolonged absence, bring a declined pause suggestion back?

## Ruled elsewhere

- **A result bearing a deleted player's identifier** — owned by 06: ruled by CL-IMP-32 (lookup by identifier, then by name, attachment offered, never automatic).
- **Missed games across trades and seasons** — owned by 07 (STA-46): ruled by CL-STA-05 and CL-STA-21 (the player's team at each game's scheduled start, counted across seasons), which CL-JOU-15 applies.
- **Distinct articles in the exposure count** — owned by 04 (DET-57): ruled by CL-DET-14 (each article counts once per player), which CL-JOU-19 stores.
- **Profile mentions for calendar-derived types** — owned by 08 (SEN-46): ruled by CL-SEN-03, which shows the former-team history mention of CL-JOU-18, the "birthday not recorded" mention of CL-JOU-16 and the covered-seasons mention of CL-STA-24 among the profile warnings.
- **Birthday events dropped after their game** — owned by 08 (SEN-33): ruled by CL-SEN-25 (they count among the profile's exits, as a number only).

## Passed to the glossary

- Player states (active, paused, withdrawn) and the five reasons of JOU-15.
- "Mapping to establish", "already followed as …", "without team".
- Team-change origins "observed" and "entered", the marks "not yet verified" and "verified by the game of …".
- "Archived" for profiles of withdrawn players; "a deleted player" in journal entries.
- "Request to do", "supplementary request to do", "full redo to do", "imported".
- "Birthday not recorded: no birthday events" and the former-team history mention.
