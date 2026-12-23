# Clarifications — 10 Automatic tracking and validation

Rulings on the unclear points of the French spec `docs/10-suivi-automatique-et-validation.md`, numbered `CL-SUI-nn`.
The decision records (`docs/adr/`, listed in `docs/engineering/spec-deviations.md`) and these rulings override the spec text where they say so; the French spec is authoritative everywhere else, and `docs/engineering/glossary.md` fixes every English term used here.

## CL-SUI-01 — Identifiers of the acceptance criteria

- **Affects:** the 21 acceptance criteria of file 10
- **Problem:** the criteria are bullets with neither numbers nor IDs.
- **Ruling:** As written in the coordinator's planning ruling on acceptance-criterion IDs: they are `CA-SUI-01` to `CA-SUI-21`, in document order; the register's `10 AC-n` cites the same criteria.
- **Why:** one citation scheme for every file.
- **Owner review:** no

## CL-SUI-02 — Content of the overall row

- **Affects:** SUI-23, SUI-24, SUI-26, SUI-28
- **Problem:** SUI-23 defines the overall row as all tracked cases with a forecast, while SUI-24(c) asks every row to compare all its cases, with or without a forecast, with the valid historical cases "of the same row", which the overall row lacks.
- **Ruling:** the overall row holds every tracked case of the testing set (valid, recorded in time, no late forecast, untouched by a post-tip-off decision), with or without a forecast, like any other row:
  - (a) counts cases with and without a forecast; (b) and the assessment use the cases with a forecast, which are SUI-23's "tracked cases with forecast";
  - (c) compares the mean gap of all its testing cases with the current mean gap of all valid historical cases, every player and type;
  - its sub-rows (SUI-28) split the cases with a forecast by source and level: probable profile, possible profile, general trend.
- **Why:** the overall row stays comparable with the others, while its assessment rests on forecasts only, as SUI-23 and SUI-28 intend.
- **Owner review:** yes

## CL-SUI-03 — Forecast versions, freezing, and a later change of measured game

- **Affects:** SUI-06, SUI-08, SUI-09, SUI-17, SUI-18
- **Problem:** the frozen forecast is the last version before the measured game's scheduled start, yet that game is only known afterwards, and nothing says what happens when a post-tip-off decision changes it.
- **Ruling:**
  - While a case is « en attente du match », a forecast version is recorded at its creation and at every change of the pair's historical profile or of the type's historical trend that changes the forecast, each with its instant.
  - When file 08 first establishes the measured game, the frozen forecast is the last version strictly before that game's scheduled start, and « enregistré à temps » is decided against the same start.
  - If a post-tip-off decision later changes the measured game (SUI-17), the frozen forecast is not chosen again and never changes (SUI-09); the case, now touched by a post-tip-off decision, keeps its category against that forecast, and « enregistré à temps » is recomputed against the new game.
- **Why:** recording versions while the case waits makes the retrospective choice exact; a case touched after tip-off tests nothing, so choosing again would only add moving parts.
- **Owner review:** no

## CL-SUI-04 — Parameter changes after a game

- **Affects:** SUI-09, SUI-21, SUI-25, IHM-51, TRV-35, edge case « Paramètre modifié après le match »
- **Problem:** changing a parameter after a game re-measures cases and can move them in or out of the counts, yet such cases are not SUI-17 decisions.
- **Ruling:** As written in the edge case: « le cas est mesuré de nouveau avec les nouveaux paramètres et sa catégorie peut changer, mais son pronostic figé ne change pas ; le tableau affiche la date du changement ». A parameter change applies to every case alike and is no post-tip-off decision. The table shows the date of the last change of any parameter that influences calculations (TRV-35), linked to its journal entry with the old and new values (IHM-51, CL-IHM-12).
- **Why:** a global change cannot pick cases by their result, and the journal and the date keep it visible.
- **Owner review:** no

## CL-SUI-05 — When a late forecast is computed

- **Affects:** SUI-08, SUI-10, SUI-25, SEN-19, CA-SUI-03, CA-SUI-04, CA-SUI-07; ADR 0015
- **Problem:** SUI-10 gives a late forecast when "no historical profile existed yet for the player", while SEN-19 says a profile exists as soon as one event of the type concerns him; when the late forecast is computed is not said either.
- **Ruling:**
  - A case gets a late forecast only if, at its measured game's scheduled start, it had no forecast and the pair's historical data was not yet available: for a researched type, no imported research result covered the type for the player (BKT-10); for a calendar-derived type, the derivation over the covered seasons had not yet run for the player; for either kind, the pair had historical cases but none was measured yet.
  - It is computed by SUI-08 at the first moment after that start when the missing data has arrived and none of the pair's historical cases still awaits its statistics; it is frozen then and marked « tardif ».
  - If that computation gives a forecast (possible or probable), the case moves to the late-forecast part of its rows (SUI-25); if it gives none, the case stays « sans pronostic » in the testing set and is not marked late.
  - A pair whose data was available at the start and gave no forecast (inconclusive, or nothing found) stays « sans pronostic ».
  - Readings, from stored rows:
    - T is the start that the freeze chooses against (`forecast_frozen_at`, CL-SUI-13), and the availability is decided once, at the freeze run, never again. "At T" means recorded strictly before T, so an import, a completion or a history entry recorded at exactly T is not before T.
    - Condition 1, a researched type: no coverage period of the player and the type was recorded before T, whatever its sheet version and origin, an empty result covering like any other (BKT-10).
    - Condition 2, a calendar-derived type: the derivation over all the player's covered seasons had not completed before T.
    - Condition 3, either kind: the pair has at least one historical case created before T, and each of them has no history entry before T or `awaiting_game` in its latest one. "Measured" means "has left `awaiting_game`", so a pair whose cases were all excluded or not measurable at T had its data and gets no late forecast.
    - Readiness at a later run N: the source has arrived before N and no current historical case of the pair, whatever its creation instant, is `awaiting_game`, whatever the reason: a case that waits for the owner (`mapping_not_established`, `dating_to_verify`) holds the late forecast back like one that waits for its statistics, and no rule ends the wait.
    - The late forecast is computed at N from the values in force at N (`forecast_frozen_at` = N) and is SUI-08 whole: it may come from the type's general trend. A start corrected after the freeze changes neither the freeze nor the flag.
    - Accepted limits: a historical case rebuilt between T and the freeze run (CL-SUI-17) whose remaining history starts after T reads "not measured at T"; a merge or a split of the type in that window dates the survivor's coverage at the merge; both can only add a late flag, in a window of one pass.
  - As built (AT-tracking-forecasts, #774): `refreshForecasts(tx)` of `src/lib/tracking/forecasts.ts` freezes a case whose measured game is established against its scheduled start T; when the last version before T gives no forecast, the case awaits a late forecast (`awaiting_late_forecast`) unless `wasDataAvailableAt(tx, pair, T)` of `src/lib/tracking/late-forecast.ts` holds (`isAwaitingLateForecast` of `@/lib/stats-engine`).
    - `wasDataAvailableAt` answers false for a researched type (`calendarDerivation === null`) that `isTypeCoveredBefore` (`src/lib/backtests/coverage-before.ts`) does not find covered before T (condition 1), and for a pair whose `historicalCaseStatusesAt` (`src/lib/sensitivity/case-statuses-at.ts`: the historical cases created before T, each with its last history entry before T, or null) is not empty and holds no status other than null and `awaiting_game` (condition 3); it judges a calendar-derived type on its cases alone.
    - In the same run, `settleLateForecasts` takes each case that awaits a late forecast whose pair is ready at the run's instant N (`isDataReady`: a researched type covered before N, and no historical case of the pair in the `awaitingGame` part of `listCases`), and either freezes the forecast in force at N, marked late (`chosenColumns('late', forecast, N)`), or, when that forecast is none, clears `awaitingLateForecast` and leaves the case without forecast.
  - Not in the code on `main`: AT-game-tracking-task (issue #219) runs `refreshForecasts` in the `game-tracking` task; condition 2 waits for F-followups-late-forecast-derived, a task to come, which reads the completion of the calendar derivation (`derivationCompletedBefore`).
- **Why:** the glossary of file 00 defines the late forecast by a missing backtest or historical cases not yet measured; waiting until all of them are measured avoids freezing a forecast on a partial import.
- **Owner review:** yes — a late forecast waits until the pair's historical data is complete, "measured" read as "has left `awaiting_game`", a case that waits for the owner holding it back with no end, and it may come from the type's general trend.

## CL-SUI-06 — Co-occurring cases in several rows

- **Affects:** SUI-23, SUI-24, SEN-06
- **Problem:** a game that measures events of two types gives two cases (SEN-06); each appears once in its type's row, but the player's row and the overall row then hold the same game twice.
- **Ruling:** rows count cases, not games: a co-occurring case counts once in its type's row, its player's row, its pair's row and the overall row, so a game measured for two types counts twice in the player and overall rows. Each such case is marked « concomitant » and each row shows how many of its cases are co-occurring. When SEN-06's parameter treats co-occurring cases as doubtful, they leave the testing set like any doubtful case.
- **Why:** each case tests a different forecast, which cannot be merged; the count keeps the overlap visible.
- **Owner review:** yes

## CL-SUI-07 — The "2 times the expected noise" of the assessment

- **Affects:** SUI-27, SEN-23, « Données manipulées » of file 10; ADR 0021
- **Problem:** it is unclear whether the factor 2 is fixed or follows file 08's « possible » signal-to-noise threshold, which ADR 0021 makes editable.
- **Ruling:** the factor is the current value of file 08's « possible » signal-to-noise threshold (default 2); changing that parameter also changes the assessment and counts as a change of a calculation parameter for the table's date (CL-SUI-04). The « possible » mean-gap threshold (0.25) plays no part in the assessment.
- **Why:** file 10 says the threshold « reprend celui du verdict « possible » du document 08 »: one yardstick for profiles and for their test.
- **Owner review:** no

## CL-SUI-08 — Assessment of the late-forecast part

- **Affects:** SUI-25, SUI-26, SUI-27
- **Problem:** SUI-25 gives late-forecast cases "their own assessment" without saying whether the minimum of 10 cases applies.
- **Ruling:** the same minimum (SUI-26, same parameter) and the same rules (SUI-27) apply; below it the part shows « trop peu de cas suivis pour conclure (k sur 10) ».
- **Why:** an assessment on fewer cases would claim more than the main rows may.
- **Owner review:** no

## CL-SUI-09 — One result message per case

- **Affects:** SUI-19, SUI-20, SUI-21, TEL-13, TEL-17
- **Problem:** SUI-20 communicates an indicative result while the case still waits, and SUI-19 a result when it leaves « en attente du match »; whether the second sends a new message is not said.
- **Ruling:** file 10 transmits both, but file 11 sends one tracked-game result message per case in its life: the indicative one when SUI-20 applies first, otherwise the one sent when the case leaves « en attente du match ». A final measurement after an indicative message updates the case in the app and its sheet's outcome (CL-ALE-12), with no message (TEL-17).
- **Why:** SUI-20 says the final measurement « le met à jour dans l'application », and TEL-17 notifies a fact once.
- **Owner review:** no

## CL-SUI-10 — Showing the post-tip-off decisions

- **Affects:** SUI-17, SUI-25, CA-SUI-13, CA-SUI-14; CL-SUI-16
- **Problem:** decisions are recorded with three effects — exit, entry, change of measured game — but rows only separate exits from entries, and one case can be touched several times.
- **Ruling:** each row shows three counts of touched cases, each with its mean gap in the forecast direction over those that have both a measured gap and a forecast: cases now out of the counts (exits), the regrouping exits of CL-SUI-16 included; cases now in the counts whose latest decision was an entry (entries); cases now in the counts whose latest decision changed the measured game. A case appears once, by its present situation and latest decision; its full list of decisions stays on the case. A case's decisions are ordered by their recording, that is by their identifier; a decision moved to a surviving case by a regrouping or a merge (CL-SUI-16) keeps its identifier, so the order stays that of the recording. `decided_at` is the instant the owner reads and the one that places a decision against a game.
- **Why:** the owner sees where each touched case now stands, which is what SUI-17 must keep visible.
- **Owner review:** no

## CL-SUI-11 — Rows of withdrawn players and withdrawn types

- **Affects:** SUI-23, SEN-19, JOU-19, JOU-24, TAX-31
- **Problem:** the table has a row per validated type and per player, but says nothing of types and players withdrawn after some of their cases were tracked.
- **Ruling:** a type or player in state « retiré » keeps its rows, with its pair rows, in a separate archived part of the table labeled « archivé » (SEN-19); its tracked cases also stay in the overall row and in every other row they belong to. A player whose data is deleted (JOU-24) loses his cases as in a withdrawal (SUI-30). Rows exist for every validated or archived type and every active or paused player, with zero cases if need be, and for every pair with at least one tracked case.
- **Why:** withdrawing a type or a player after seeing results must not change the table's figures (D-35, H-01), while SEN-19 already archives their profiles.
- **Owner review:** yes

## CL-SUI-12 — Reference instant of the expected game

- **Affects:** SUI-03, SUI-06, ALE-15, DET-30, SEN-01, SEN-03
- **Problem:** SUI-03 starts from the event's reference instant, which COL-21 and DET-30 set for a detected event, while file 08 deems a date-only event public at the end of the day Pacific time (SEN-01); the expected and measured games could come from different instants.
- **Ruling:** a detected event's expected game is computed from its reference date as file 04 records it (DET-30, CL-COL-02), never re-derived with SEN-01; a calendar-derived event's expected game is its derived game (CL-SUI-14). See "Ruled elsewhere" for the same reading of SEN-01.
- **Why:** one instant per event keeps ALE-15's promise that the expected game is the measured game unless the player is absent.
- **Owner review:** no

## CL-SUI-13 — Scheduled start and tip-off are one instant

- **Affects:** SUI-06, SUI-09, SUI-16, SUI-17, STA-31
- **Problem:** SUI-06 and SUI-09 say « instant prévu de début », SUI-16 and SUI-17 « coup d'envoi ».
- **Ruling:** every comparison uses one instant, the game's last known scheduled start (STA-31); the actual start is never recorded nor used.
- **Why:** the source gives scheduled times, and one instant keeps the rules consistent.
- **Owner review:** no

## CL-SUI-14 — Upcoming calendar-derived events in Lot 2

- **Affects:** SUI-01, SUI-03, SUI-05, SUI-06, SUI-08 to SUI-10, SUI-17, SUI-18, SUI-23, VUE-10; open points 1 and 2 of ADR 0015
- **Problem:** SUI-05 knows two origins of a case, research and detection; ADR 0015 adds events derived from the calendar (a birthday game, a first game against a former team) and leaves open whether an upcoming one becomes a tracked case, when it is created, how it follows schedule changes and how it appears in the table.
- **Ruling:**
  - Creation, with the timing CL-TAX-19 owns: in every collection-and-detection pass and at the end of every statistics update, for each active or paused player with an established mapping and each validated calendar-derived type, the app derives the qualifying official games of the player's team (his team at each game's scheduled start) that started since that player's previous derivation run, and his next game (STA-26) if it qualifies, when they have no event yet. The withdrawal fingerprints are checked first, on the derived game's day (CL-DSN-06). The derivation that validating, reactivating or changing a type starts (ADR 0015) covers games already started only, so an upcoming event always comes from one of these scheduled runs.
  - Origin of the case: an event derived before its game's scheduled start gives a tracked case, created « en attente du match » and therefore always « enregistré à temps »; one derived at or after that start gives a historical case, which builds profiles and never tests (SUI-05).
  - Expected and measured game: the derived game itself. SUI-18's move to the next game does not apply; a player who does not play it makes the case « non mesurable » (ADR 0015).
  - Changes before the game: every derivation run re-checks the upcoming calendar events, as CL-TAX-19 rules. One whose game no longer qualifies — date or opponent changed, game canceled, player no longer with that team, birthday or team history corrected — is deleted with its tracked case before the scheduled start and never counts; its sheet follows CL-ALE-13 and its message CL-TEL-21. A game that still qualifies after a change of time stays the event's game. A withdrawn type deletes nothing: its upcoming events and their tracked cases stay and are measured, counting only in its archived profiles and trend (CL-TAX-20, TAX-31).
  - Forecast: SUI-08 to SUI-10 as for any tracked case, from the derived historical cases and the type's historical trend (CL-SUI-05 for a late forecast).
  - Routing: no backtest request (ADR 0015); an alert sheet as CL-ALE-13 says; a tracked-game result as CL-TEL-21 says.
  - Table: these tracked cases enter the testing set and every row like any tracked case. They cannot be dismissed, not being detected events, and their type, player and date are not editable (ADR 0015); the other post-tip-off decisions of SUI-17 can touch them.
- **Why:** this is ADR 0015's recommended handling — tracked when created before tip-off, historical otherwise, created when the game becomes the next game; a derivation that never looks at results adds no selection, so a late-derived event can safely build profiles.
- **Owner review:** yes

## CL-SUI-15 — Counts expected from chance

- **Affects:** SUI-22, SUI-24, SEN-39
- **Problem:** SUI-24 shows "what chance alone would give" next to the counts, but SUI-22 gives only "about 40 % each and 20 % neutral" for the default threshold, which the owner can change.
- **Ruling:** with no effect, a gap in the forecast direction behaves as a standard normal value. For n cases with a forecast and a category threshold t, chance gives n × (1 − Φ(t)) confirmed, as many refuted, and n × (2Φ(t) − 1) neutral, Φ being the standard normal distribution function; at t = 0.25 that is 40.1 %, 40.1 % and 19.7 %. Values are shown with one decimal, as counts below 20 cases (SEN-39).
- **Why:** this gives the spec's 40/40/20 at the default and stays right when t changes, as SEN-41 does for verdicts.
- **Owner review:** no

## CL-SUI-16 — A tracked case emptied by a regrouping or by a merge of events

- **Affects:** SUI-07, SUI-09, SUI-10, SUI-17, SUI-23, SUI-25, SUI-28, SUI-30, SEN-48, DET-47; CL-SUI-10, CL-SUI-13, CL-VUE-03, CL-TAX-19, CL-SEN-25, CL-TRV-24 (file 00, 02, 08 and 14 rulings)
- **Problem:** a correction after tip-off can move a tracked case's only event onto a game where a case of the same player and type exists. The event then joins that case (CL-VUE-03) — a regrouping — and the emptied case is deleted with its result and decisions, so a tracked case, perhaps a refutation, leaves the validation table without a trace. A merge of two detected events (DET-47) does the same: it erases the absorbed event, and when that event was the only one of its case, the case goes with it, and its tracked case with its result and decisions, while the profile's tally only counts a "Merged with another event" exit. SUI-17 exists to keep that visible: it covers « toute décision de l'utilisateur prise après le coup d'envoi du match mesuré qui fait sortir un cas suivi des comptes » and cites DET-47.
- **Ruling:** the core's rule for which case survives, the one that already has the game, and the rule that a case's origin never changes (SUI-07) both stand.
  - When a regrouping empties a tracked case after its measured game's scheduled start, the last known one (CL-SUI-13), every row it belonged to keeps counting it once among the cases now out of the counts (CL-SUI-10): the rows of its type, of its player and of the pair, the overall row and, when it had a forecast, the overall sub-row of that forecast (SUI-28).
  - The exit takes the forecast the case had at its scheduled start, by the same rule as the freeze (SUI-09): the frozen or late forecast when it is stored, otherwise the forecast version in force at the last known scheduled start, so that it never depends on when game tracking runs. Its sub-row is empty only when the case had no forecast by that rule.
  - This exit carries the case's gap in the forecast direction when it had both a measured gap and a forecast, and holds no date and no game. Stated limit: the gap is the one the case had when it was emptied, and later recalculations and statistics corrections do not change it.
  - If the surviving case is tracked, the emptied case's decisions move to it, and it shows by its latest decision. Only the decisions move: the surviving case keeps its own forecast, category and results, and the emptied case's forecast versions, category history and transmitted results are deleted.
  - The exit of a regrouping is tied to the emptied case's earliest-recorded detected or calendar-derived event, that of a merge to the kept event (below). An erasure of the event an exit is tied to — its withdrawal, its erasure by requalification or split, the deletion of the player's data, the drop of a calendar-derived event by a derivation (CL-TAX-19) — removes the exit, as if the case had never existed; for a drop after the game started, what remains is the core's journal entry and the profile's tally (CL-SEN-25). An exit recorded earlier follows the kept event when two detected events are merged.
  - A regrouping before the scheduled start leaves no exit, since no result was known; the decisions move all the same.
  - A tracked case regrouped after its game's start but before its statistics are in still counts once among the cases now out of the counts, with no gap; a case with no game leaves no exit.
  - The forecast that an exit keeps is the one the freeze chose or would have chosen (SUI-09), whenever the exit is recorded: the stored frozen or late forecast, read without the value history; when none is stored, the one recomputed from the value history while the refresh of the forecasts still follows the case, or that of its stored versions as they stand when it no longer does.
  - The measured game of an exit is `cases.measured_game_id`, whatever the case's status: the exit is recorded when that game's last known scheduled start is at or before the instant of the regrouping, and none is recorded while it is null.
  - A merge of two detected events records one regrouping exit by the same rules — the rows the absorbed case belonged to, the sub-row by the rule of the freeze, the gap it had — tied to the kept event, when the absorbed event was the only event of its case, the kept event belongs to another case, the absorbed case is tracked and its measured game's last known scheduled start has passed. When the kept event's case is tracked, the absorbed case's decisions move to it. Before the scheduled start the merge records no exit, and the decisions move all the same. When the absorbed event shares its case with another event, that case stays with its decisions, and the merge records no exit. In every situation, a decision or an earlier exit about the absorbed event then names the kept one.
  - Stated limit: an exit needs a detected or calendar-derived event to be tied to, so that a later withdrawal can remove it, and none is recorded in two situations: a tracked case none of whose remaining events is detected or calendar-derived — all imported or entered by hand — which the manual deletion (IMP-33) or the replacement at import (IMP-29) of its last event later removes, those Lot 1 paths running no Lot 2 step (CL-TRV-24); and a regrouping that empties such a case. In both, the profile's tally still counts the deletion or the grouping (SEN-32, SEN-33).
  - As built (AT-tracking-references, #904), each in the caller's transaction:
    - `moveCaseReferences(tx, regrouping)` of `src/lib/tracking/references.ts` for a regrouping and `moveEventReferences(tx, fromEventId, intoEventId)` of `merge-references.ts` for a merge both run `leaveCase`, which does nothing for a case that is not tracked. It first records the exit (`recordExit`), only when the case has a measured game whose start has come (`isPostTipOff`, the start itself included) and an event to tie it to (`tieOf`); it then moves the decisions (`moveDecisions`) whatever that start, when the surviving case is tracked.
    - `forecastAtExit` of `exit-forecast.ts` gives the forecast: the stored one when `tracked.forecastState !== null`, a stored `none` being no forecast; otherwise that of the stored versions, brought up to the value history in memory only when `isFollowed`, that is while the case awaits its game or once its measured game is established.
    - `moveEventReferences` runs `leaveCase` only when the absorbed event is the only one of its case and the kept event belongs to another case (`goingCaseOf`), then repoints to the kept event every decision and every exit that names the absorbed one (`repoint`).
  - Not in the code on `main`: nothing calls these two operations yet; SS-tasks-lot2-wiring (issue #281) adds the first to the regrouping reactions, and CD-detection-corrections (issue #260) calls the second in the merge.
- **Why:** a sort made after the result was known stays visible, as SUI-17 requires, without inventing a case, whether a correction or a merge made it. Erasing the exit with the event keeps SEN-48 and SUI-30.
- **Owner review:** yes — a case that no longer exists keeps counting in the table, with the gap it had when it was emptied; and should a case regrouped after the start but before its statistics count with no gap, keeping the forecast that the freeze would have chosen?

## CL-SUI-17 — Withdrawing an event whose case holds other events

- **Affects:** SUI-05, SUI-06, SUI-07, SUI-09, SUI-21, SUI-30, SEN-05, SEN-16, SEN-34, SEN-48, DSN-27, DSN-29, TAX-25, TAX-29; CL-VUE-03, CL-VUE-13, CL-SEN-17, CL-SEN-18, CL-SUI-03, CL-SUI-18, CL-TAX-09 (file 00, 02 and 08 rulings)
- **Problem:** SUI-30 erases a withdrawn event's tracked case with its forecast versions, category and transmitted result, and takes it out of every row, but a case can hold several events of its type attached to one game (SEN-05). When the withdrawn event shares its case, the other events still have that case, whose origin and creation instant — which decide whether it tests the hypothesis (SUI-06, SUI-07) — came from the withdrawn event when it was recorded first; kept as they are, the withdrawn event's timing would still decide the remaining case.
- **Ruling:**
  - The case is rebuilt as if the withdrawn event had never been recorded (SEN-48, DSN-29): its origin and creation instant become those that SUI-05, SUI-07 and CL-VUE-13 give the earliest-recorded of its remaining events. The rebuild applies whenever an erasure takes an event out of a case it shared, whatever the operation: a withdrawal, also when a restore's re-application of the ledger withdraws the event again (CL-TRV-06), or an erasure that has a withdrawal's scope, by requalification or split (CL-TAX-09), the counter excepted; a player-data deletion erases every case of the player, so it rebuilds none.
  - The recalculation that follows is the operation's own (SEN-34, CL-SEN-16, CL-SEN-17): after a withdrawal, the full recalculation with the cause "recalculation" (CL-SEN-18); after a requalification or a split, the job of the cases concerned, with the cause "event corrected or removed".
  - The case's history keeps nothing from before its new creation instant: its history rows, its review flags (SEN-16) and, for a tracked case, its category changes recorded or raised earlier are deleted. The rebuild writes no row of its own, not even for the category it computes; the recalculation that follows records any change of its status, measured game or gap with its own cause, as for every case, and the job raises again any review flag that still applies.
  - When the rebuilt case is tracked, its tracked case is the one tracking would have built at that instant: its forecast versions are cut at that instant — the one in force then becomes the first, effective from it, and the earlier ones are deleted (CL-SUI-03) — and the recording timing is computed again (SUI-06). The forecast frozen at tip-off therefore stays when the new instant still precedes the measured game's scheduled start, since no version at or after it changes; when the new instant is at or after that start, the case is « enregistré après le coup d'envoi », counted apart and never a test, and its forecast is the one CL-SUI-18 gives a case with no version before the start.
  - A case that the rebuild turns tracked — the erased event, recorded first, imported, and the earliest remaining one detected or calendar-derived — gets its tracked case at the rebuild, by the same rules. Its forecast versions are derived from the values the operation's recalculation leaves, the first effective from its creation instant, as for every tracked case of the pair whose measured game has not started (after a withdrawal, from the single version of CL-SEN-18), and only while its measured game has not started: when they are derived before the scheduled start of its measured game, or of its expected game while no measured game is established, or at any time while no game is known. Derived at or after that start, by a rebuild made then or by a recalculation that ends then, they would be computed once the result could be known (SUI-09), so none is derived: the case has no version before the start, whether its creation instant precedes the start or not, and CL-SUI-18 freezes « sans pronostic », unless SUI-18 moves its expected game: the case then gets versions like any waiting case (SUI-09, CL-SUI-03), before its new expected game's start. Its recording timing is the one SUI-06 gives its creation instant: a case created before the start is « enregistré à temps » and, having no forecast, counts, when valid, in the testing set among the cases without a forecast, never as a confirmation or a refutation. Its category follows (SUI-22).
  - When the rebuilt case is historical — its earliest-recorded remaining event imported, or calendar-derived and created at or after its game's scheduled start (CL-VUE-13) — its tracked case is deleted with its forecast versions, category history and results (SUI-30), and the case counts in the historical views from then on.
  - In both, the results transmitted that name the withdrawn event are deleted with their messages (TEL-38), the decisions about that event go, and the decisions about the case stay with it (CL-SEN-12); no message announces the rebuilt case. SUI-30's « il disparaît de toutes les lignes du tableau » holds for the case as it was: the table counts only the rebuilt case.
  - Accepted residual limits: a decision about the case dated before its new creation instant, kept because it applies to the remaining events too, and the history rows, review flags and category changes recorded since that instant while the withdrawn event was still in the case, still show what the case was then; and a review flag that still applies, raised again by the recalculation and dated then, is shown to the owner again even if he had acknowledged it; the journal entries that name the rebuilt case keep that reference and their date, as its decisions dated before its new creation instant stay; and, after a withdrawal, the verdict-history entries written earlier for actions on the withdrawn event keep their profile and date, naming no event (CL-SEN-18).
- **Why:** SUI-30 and SEN-48 want the table as if the event had never existed, and SUI-07's first recording is then that of the remaining events; keeping the withdrawn event's creation instant would let its timing decide whether the case tests the hypothesis.
- **Owner review:** yes — when a withdrawn event, or one erased by requalification or split, shares its case, the case is rebuilt from its other events, whose first recording sets its origin, creation instant, recording timing and forecast versions, its history, review flags and category changes from before that instant go, and no message announces it; the case's own decisions stay, even those dated before its new creation instant, and a review flag that still applies is raised again by the recalculation, even one the owner had acknowledged; the journal entries that name the rebuilt case keep that reference and their date, and the verdict-history entries written earlier for actions on a withdrawn event keep theirs.

## CL-SUI-18 — The forecast of a tracked case with no version before its game's start

- **Affects:** SUI-06, SUI-08, SUI-09, SUI-10, SUI-19, SUI-22, SUI-24, 10 « Données manipulées » (Cas suivi); CL-SUI-03, CL-SUI-05, CL-SUI-17
- **Problem:** the frozen forecast is the last version strictly before the measured game's scheduled start (SUI-09, CL-SUI-03), but some tracked cases have no version before it — a case created at or after that start, detected after tip-off (SUI-06) or rebuilt at a withdrawal with a creation instant at or after it, and a case that a rebuild turns tracked at or after that start, whose creation instant may precede it, since no version is derived for it then (CL-SUI-17) — while SUI-19 and the data list give every tracked case a frozen forecast and its source.
- **Ruling:** when file 08 first establishes the measured game, or when a rebuild creates the tracked case of a case whose measured game is established, and no version of the case is strictly before that game's scheduled start, the forecast is frozen as « sans pronostic », source « aucune », against that start, and the case never gets a late forecast: SUI-10 and CL-SUI-05 concern a case that was tracked at tip-off without one. Its recording timing is the one SUI-06 gives its creation instant: a case created at or after that start is « enregistré après le coup d'envoi », counted apart and never a test; a case that a rebuild turned tracked with a creation instant before that start is « enregistré à temps », and, when valid, counts in the testing set among the cases without a forecast (SUI-24), never as a confirmation or a refutation. Once measured, its category is "no forecast" (SUI-22), and its result says so, with « enregistré après le coup d'envoi » for a case created at or after the start (SUI-19). When a rebuild (CL-SUI-17) gives a tracked case a creation instant at or after that start, a forecast frozen earlier, late or not, came from a version the rebuild deletes: the forecast becomes this one, and the category follows, with no category-change row (CL-SUI-17); this is the one exception to SUI-09's « Il ne change plus ensuite ».
- **Why:** SUI-09 freezes only a version earlier than the start, and none exists; « aucune » is a source the data list provides; a forecast taken after tip-off could be shaped by the result, which is why SUI-06 counts a case created then apart, while a case whose event was recorded before tip-off keeps the timing SUI-06 gives it: having no forecast, it is never a confirmation or a refutation.
- **Owner review:** yes — a case recorded after tip-off, and a case that a rebuild after tip-off turns tracked, or whose recalculation ends after it, show "no forecast", rather than the forecast in force when they were created or one computed after the game; the second, when recorded before tip-off, counts among the testing cases without a forecast; while no measured game is established, that tip-off is the expected game's, unless SUI-18 moves that expected game, the case then getting versions like any waiting case.

## CL-SUI-19 — A change of measured game decided after the start of the game it replaces

- **Affects:** SUI-16, SUI-17, SUI-25, DET-44, DET-46, CA-SUI-13; CL-SUI-03, CL-SUI-10, CL-SUI-16, CL-DET-09, CL-DET-15
- **Problem:** the position of a decision is derived against the case's current game (CL-DET-15), so a change of measured game decided after the start of the game it replaces, toward a game that has not started, counts as before tip-off and the case tests again on the new game, although CL-SUI-03 says that the case is touched and SUI-17 that a sorting made after seeing the result stays visible. Nor does any ruling say where a touched case stands when its events are then all dismissed before its new game.
- **Ruling:**
  - A decision that changes the measured game records the scheduled start, as known when it is recorded, of the game it replaces: the measured game, or the expected game while none is established. The other decisions, and a change made while the case pointed to no game, record none.
  - A decision is a post-tip-off decision when its instant is at or after the start of the case's current game, as CL-DET-15 says, or, for a change of measured game, at or after the start it recorded. An exit or an entry is judged against the current game alone: a dismissal during a game that the player did not play is before tip-off once the measured game turns out later (CL-DET-15).
  - A tracked case is touched when any of its decisions is a post-tip-off decision, and it stands by the effect of its latest decision, post-tip-off or not, in the order of CL-SUI-10.
  - A touched case all of whose events are then dismissed stays in the table as an exit, even when the dismissal comes before the start of its new game. When that dismissal comes before the start of its expected game, the case stops being tracked (CL-DET-15): its exit has no measured gap and stays out of the count's mean gap (CL-SUI-10); when it comes at or after that start, the case is measured as CL-DET-15 says. A case all of whose events are dismissed leaves the table only when that dismissal came before the start of its current game and none of its decisions is a post-tip-off decision (CL-DET-09, SUI-16).
  - A decision moved to a surviving case by a regrouping or a merge (CL-SUI-16) keeps the start it recorded.
  - Example: a case's measured game starts at 19:00; at 21:30 the owner corrects the reference date, which moves the measured game to the player's next game, two days later. The decision records 19:00 and is a post-tip-off decision: the case is touched, and it is not in the testing set of the new game.
- **Why:** the decision stores an instant, not a flag, since the data model stores instants and derives positions, and the replaced game cannot be found again once the case points to another one. The expected game counts too, since a change made while it is being played is the sorting that SUI-17 keeps visible; if the player then did not play that game, the case stays touched, which costs one test in a rare case and errs on the visible side. A touched case stays visible when its events are then dismissed, since SUI-17 says « Un tri fait après avoir vu le résultat reste ainsi visible » and SUI-16 speaks of a case that no result has touched; otherwise two steps, a change of game after the game and then a dismissal before the new one, would hide what one step shows. Its exit keeps no gap when it stopped being tracked, as every case dismissed before the start of its expected game (CL-DET-15): tracking stops, so no gap is measured.
- **Owner review:** yes — a case that a decision touched after a game and whose events are then all dismissed before its new game stays in the table, as an exit, with no measured gap when the dismissal came before its expected game's start.

## CL-SUI-20 — The validation table as built

- **Affects:** SUI-06, SUI-16, SUI-17, SUI-23, SUI-24, SUI-25, SUI-28; CL-DET-09, CL-DET-15, CL-SUI-06, CL-SUI-10, CL-SUI-11, CL-SUI-16
- **Problem:** the rulings say where a tracked case counts for each of its situations, but not which situation wins when several hold, where a touched or excluded case's gap goes, how the sub-rows take their cases, nor which rows the table has and in what order.
- **Ruling:** as built:
  - A case is placed in each of its rows by the first of these that applies: all of its events dismissed, it is an exit, whatever its decisions, when a post-tip-off decision touched it or when the dismissal that left none of them came at or after tip-off, and otherwise it is removed and shows nowhere (CL-DET-09, CL-SUI-19); touched by a post-tip-off decision, it counts by its latest decision; recorded after tip-off; excluded, not measurable or awaiting its game, by its status; a late forecast, the late part; otherwise the testing set. A case with a late forecast that is touched or recorded after tip-off therefore never enters the late part's assessment.
  - Tip-off is the measured game's start once that game is established, else the expected game's start; with neither, the case counts as before tip-off.
  - An excluded case keeps its gap for the mean of its touched count. The regrouping exits' stored gaps are summed after the cases' gaps, smallest first, the cases' gaps in the fixed order of sums (CL-STA-09).
  - A case's sub-row comes from its frozen or late forecast, whatever its place: a forecast from the type's general trend gives the general-trend sub-row, one from the player's profile the probable-profile or possible-profile sub-row by its level. A case without a forecast is in no sub-row. A regrouping exit keeps the sub-row it had. A sub-row has no historical comparison.
  - The rows, in this order: the overall row, then its sub-rows (probable profile, possible profile, general trend); one row per validated type and one per followed player, a player with no member included, and one per player–type pair that has a shown case or a regrouping exit, by player then type, types and players in the order the tracking service gives; then the archived part, with the rows of the withdrawn types, of the withdrawn players and of the pairs of either, in the same order. A paused player's rows stay in the live part; a valid historical case makes no pair row; the proposed and rejected types have no row of their own.
  - The code is `casePlace` (`src/lib/stats-engine/tracking/case-place.ts`), `tableRows` (`table-rows.ts`), `separateCounts` and `caseSetValues` (`row-values.ts`) and `validationRows` (`validation-table.ts`).
- **Why:** each rule gives a case the one place that keeps visible what SUI-17 must keep visible: a decision made after the result first, then the timing of the recording, then the measurement, so that only cases measured, recorded in time and untouched test the hypothesis.
- **Owner review:** no

## CL-SUI-21 — No forecast shown before the freeze

- **Affects:** SUI-08, SUI-09, IHM-25, IHM-50; CL-SUI-03
- **Problem:** `trackedCase` gives the forecast in force while a case awaits its game, and nothing says whether a screen shows it.
- **Ruling:**
  - Until its forecast is frozen or late, a tracked case shows nothing of a forecast on the tracking block of the case sheet and in the forecast column of the player sheet's tracking block: no level, direction, announced gap, case count, confidence, source or version.
  - While no forecast is frozen or stored, the forecast part shows "Awaiting game", the label of the case status `awaiting_game`, only while the case has that status, and nothing in any other status.
  - Once frozen or late: the forecast with its source and values, the late mark, and the timestamped versions it was chosen from (SUI-09).
  - As built for the case sheet: `TrackingForecast` (`src/app/(app)/cases/[caseId]/tracking-block-forecast.tsx`).
  - As built for the player sheet (AT-player-sheet-blocks, #850): `forecastLabel` of `src/app/(app)/players/[playerId]/tracking-block.tsx` gives each tracked case one state: the label of its `ForecastState` ("Frozen forecast", "Late forecast" or "No forecast") when `forecast !== null`, otherwise "Awaiting game" when `status === 'awaiting_game'`, and nothing in any other status; the forecast's source, values and versions are on the case sheet, which each line links to.
- **Why:** IHM-50 and glossary §8.1 allow the word "forecast" only in the terms of file 10, never to announce a coming game; the owner loses nothing, since the profile's verdict is on the alert sheet and the profile screen, as a measure of the past.
- **Owner review:** yes — before the game, a tracked case shows no forecast.

## CL-SUI-22 — The order of a game-tracking run

- **Affects:** SUI-12, SUI-14, SUI-19, ALE-27, TEL-13; CL-ALE-12, CL-TRV-08
- **Problem:** after a statistics update, game tracking records each measured case's category and result and closes the alert sheets of its events, which freeze the profile, while the recalculation counts the newly measured case in that profile (SUI-14): nothing says which runs first, so a sheet could freeze, and a result message carry, a profile that does not hold the case yet.
- **Ruling:**
  - After a statistics update, the recalculation run counts the newly measured case in its profile first; game tracking runs after the recalculation run that counted the newly measured case (CL-TRV-08).
  - For each case that left "awaiting game", in one transaction, it records the category with its entry, then the result and, for a first result, its fact, read from the stored profile, then closes the alert sheets of the case's events (`alerts.close`), which freeze the profile as that recalculation stored it (ALE-27, CL-ALE-12, CL-TRV-08).
  - Game tracking requests no recalculation; a case without a frozen forecast is left to the next run.
  - As built: `runAfterStatsUpdate` of `src/lib/tracking/results.ts` handles each due case in a transaction of its own (`handleCase`): the category with its entry when `hasCategoryChange`, then the result and, when the case had none (`!due.hasResult`), its `tracked_result_ready` fact (`transmit`), then the closure of the open sheets of its events (`closeSheets`, through `closeSheetsOfCase` of `result-sheets.ts`); it requests no recalculation, and `dueCases` of `result-states.ts` leaves out a case whose measured game is known and whose forecast is not frozen yet (`isWaitingForForecast`: `row.measuredGameId !== null && tracked.forecastState === null`).
  - Not in the code on `main`: AT-game-tracking-task (issue #219) runs it after the recalculation run.
- **Why:** the outcome of a sheet and the result message show the profile that counts the case they report, and a run that requests no recalculation never feeds itself.
- **Owner review:** yes — should game tracking wait for the recalculation that counts the newly measured case, so that its results and the sheets it closes show the profile with that case? The other choice records the results and closes the sheets first, on the profile without the case.

## CL-SUI-23 — When a tracked result says that the verdict changed

- **Affects:** SUI-19, TEL-13; CL-SUI-13, CL-SUI-22
- **Problem:** SUI-19 has a tracked result say whether the player's verdict changed, without saying against which verdict the one of the result is compared, nor whether a change of confidence counts.
- **Ruling:**
  - `verdictChanged` of a tracked result compares the level and the direction of the default view's verdict, as stored when the result is built, with those that the view had at the scheduled start of the measured game (the instant the forecast froze, CL-SUI-13), read from the verdict history: the `from` of the earliest entry strictly after that start, or the stored verdict when no entry follows the start.
  - A change of confidence alone is no change of verdict; a change that a later entry undid is none; no instant is compared for equality (a later unit rewrites the profile without an entry, and `cases.computed_at` comes a few milliseconds after its unit).
  - A case without a measured game has `verdictChanged` false.
  - As built: `hasVerdictChanged` of `src/lib/tracking/verdict-changed.ts`, which `resultContent` (`result-content.ts`) calls with the default-view profile that `getProfile` gives and the measured game's `scheduledStartAt`: false when `startAt === null`; otherwise it takes the `from.verdict` of the first entry of `verdictHistory` whose `changedAt > startAt`, false when there is none, and answers `before.level !== verdict.level || before.direction !== verdict.direction`.
- **Why:** the result reports a game against the forecast that froze at its start, so its verdict is set against the verdict of that instant; reading it from the history, rather than from the profile's `computedAt`, keeps a second job of the same run or a resumed run from turning a change into a false "verdict unchanged".
- **Owner review:** yes — should "verdict changed" compare the verdict at the measured game's scheduled start, read from the verdict history, with the verdict when the result is built, ignoring a change of confidence alone?

## CL-SUI-24 — A dismissed case gets no tracked result

- **Affects:** SUI-19, TEL-13, TEL-23, TEL-38; CL-DET-15, CL-SUI-22
- **Problem:** a tracked case all of whose events are dismissed still leaves "awaiting game". CL-DET-15 sends no tracked-game result for a case dismissed at or after its start, but nothing says whether game tracking stores a result and emits a fact for such a case, nor whether the instant of the dismissal matters there.
- **Ruling:**
  - A case all of whose events are dismissed gets no tracked result and no fact, whatever the instant.
  - Game tracking judges no position of a dismissal, which is the evaluation's (against STA-27's expected game, CL-DET-15) and the validation table's.
  - As built: `dueResult` of `src/lib/tracking/result-states.ts` answers `null` when `!state.hasLiveEvent`, the case having no event that `LIVE_EVENT` of `result-content.ts` keeps (`detected_status` null or other than `dismissed`), so `transmit` of `results.ts` stores no result and emits no `tracked_result_ready` fact for it.
- **Why:** a result message about a case whose events the owner dismissed would report an event that no longer counts, and where the dismissal falls is already judged by the rules that place the case.
- **Owner review:** no

## CL-SUI-25 — What a tracked result holds, as built

- **Affects:** SUI-11 to SUI-19, TEL-13; CL-SUI-22, CL-SUI-23
- **Problem:** SUI-19 lists what a tracked result transmits and CL-SUI-22 orders the run that writes it, but leave open when a category entry is written, which reason an excluded case gives, what the baseline block holds before a baseline is ready, which events and sheets count, and what waits.
- **Ruling:** as built by AT-tracking-results (#828) in `src/lib/tracking/`, by `runAfterStatsUpdate` of `results.ts` with `result-states.ts`, `result-content.ts` and `result-sheets.ts` beside it:
  1. A category entry is written at every change of the category, the first one and a change to none included; while the case is measured, also at a change of its gap or of its gap's status (`isCategoryChange` of `result-states.ts`: `state.tracked.category !== category`, or `category !== null` and `lastGap` or `lastGapStatus` differs from the case's). Each entry is dated at the case's `computed_at` (`recordCategory`: `changedAt: due.row.computedAt`). The latest entry is the latest by instant (`caseStates`: `desc(changedAt)`, `limit(1)`).
  2. The reason of an excluded case is the list of its triggered criteria, each once, in the stored order `playing_time_too_low`, `injury_return`, `unusual_stakes`, `opponent_strength`, `co_occurring`, `manual`; that of any other case is its `status_reason` (`statusReasonOf` of `result-content.ts`: `row.status !== 'excluded'`).
  3. The baseline block is null without a baseline status (`baselineOf`: `row.baselineStatus === null`); otherwise it holds the case's mean, deviation and status as stored. While the baseline builds, the mean is null until it retains one game and the deviation until it retains two (`shortMoments` of `src/lib/stats-engine/baseline/season-baseline.ts`).
  4. `playerEventIds` lists the case's events that are not dismissed (`LIVE_EVENT`: `detected_status` null or other than `dismissed`), earliest recorded first, ties by identifier (`liveEventIds`: `created_at`, then `id`); a calendar-derived event, which has no detection status, counts.
  5. The sheets closed are the open ones of every event of the case, a dismissed one included, each once, in the order of their numbers, through `close` of `@/lib/alerts` (CL-SUI-22; `closeSheetsOfCase` of `result-sheets.ts`, called once the case's status is no longer `awaiting_game`: `hasSheetsToClose`). `close` keeps a sheet open when the case of an event that is not dismissed still awaits its game, when an event that is not dismissed has no case (`row.caseStatus ?? 'awaiting_game'`), or when all its events are dismissed; beside an event that is not dismissed, a dismissed one, its case awaiting its game or not, keeps no sheet open (`sheetState` of `src/lib/stats-engine/alerts/state.ts` judges the events that are not dismissed, and `close` writes nothing when `state.status !== 'closed'`).
  6. The indicative comparison reads every stored season's regular-season baseline at the instant of the comparison (`indicativeGapOf`: `at = now()`, `seasonSpans`, then `baselineInputs` with `regularSeasonAt: at`), and the engine keeps the most recent final one that precedes the measured game (`mostRecentFinalBaseline` of `src/lib/stats-engine/baseline/indicative-comparison.ts`).
  7. `noBacktestYet` is false for a calendar-derived type, otherwise it is the player's not being profiled (`!source.isCalendarType && !(await isProfiled(tx, row.playerId))`).
  8. A case whose measured game is known waits while `forecast_state` is null (`isWaitingForForecast`): nothing is written for it, its category included. A result and a closure wait while no default-view profile of the player and the type is stored (`resultContent` answers null and `closeSheets` closes nothing when `getProfile` gives null), while the category is recorded.
- **Why:** each point is a choice that the specs leave to the code; written here, the message (TEL-13) and the case sheet read a result the same way.
- **Owner review:** no

## Passed to the glossary

- « pronostic », « pronostic figé », « pronostic tardif », « sans pronostic »: the English word must carry no betting sense (ALE-18, TEL-05).
- Case categories « confirmé », « démenti », « neutre », « sans pronostic » and row assessments « confirmé », « confirmé, effet plus faible qu'annoncé », « démenti », « indécis »: same French words, two lists to keep apart.
- « enregistré à temps », « enregistré après le coup d'envoi », « concomitant », « archivé », « trop peu de cas suivis pour conclure (k sur 10) »; the three reading rules of SUI-28; the labels of the three post-tip-off counts (CL-SUI-10).
- "Regrouping", an event joining an existing case of its game after a correction, and the regrouping exit it leaves (CL-SUI-16).
- « coup d'envoi »: "tip-off" in these rulings, the register and ADR 0015.

## Ruled elsewhere

- File 08, SEN-01: ruled by CL-SEN-02 — the end-of-day Pacific rule applies only to events whose public date has no time (imported historical events); a detected event always carries the instant DET-30 records, which SEN-03 uses as is, so its measured game and its expected game come from the same instant.
- File 13, open point 6 of ADR 0015 (a withdrawn calendar-derived event recreated once its fingerprint expires): ruled by CL-DSN-09 — regular runs derive only the games since the previous run plus the next game, after checking the fingerprints, so only a full derivation run after the horizon can recreate it; no other memory of the withdrawal is kept, and the withdrawal screen says so (CL-DSN-19).
- File 02, the derivation's timing and the drops before tip-off: ruled by CL-TAX-19, which CL-SUI-14 applies.
