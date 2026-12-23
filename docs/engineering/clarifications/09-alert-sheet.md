# Clarifications — 09 Alert sheet

Rulings on the unclear points of the French spec `docs/09-fiche-d-alerte.md`, numbered `CL-ALE-nn`.
The decision records (`docs/adr/`, listed in `docs/engineering/spec-deviations.md`) and these rulings override the spec text where they say so; the French spec is authoritative everywhere else, and `docs/engineering/glossary.md` fixes every English term used here.

## CL-ALE-01 — Identifiers of the acceptance criteria

- **Affects:** acceptance criteria 1 to 22 of file 09
- **Problem:** the criteria are numbered without IDs, unlike files 03, 04 and 14.
- **Ruling:** As written in the coordinator's planning ruling on acceptance-criterion IDs: they are `CA-ALE-01` to `CA-ALE-22`, in document order; the register's `09 AC-n` cites the same criteria.
- **Why:** one citation scheme for every file.
- **Owner review:** no

## CL-ALE-02 — Expected game of an event dated by a date-only article

- **Affects:** ALE-15, edge case « Article daté du jour, sans heure », CA-ALE-21, DET-30, COL-22
- **Problem:** the edge case and CA-ALE-21 say an article dated today without a time makes tonight's game give way to the next one, but under COL-22 the retained instant never passes the first collection, so an article read before tonight's tip-off was surely public before it.
- **Ruling:** the expected game is the first official game of the player's team whose scheduled start is strictly after the event's reference date (DET-30, as COL-21 and COL-22 set it, CL-COL-02). An article dated today without a time and first collected before tonight's tip-off therefore has tonight's game as its expected game. The sheet shows the next game, with ALE-15's explanation, only when the reference date falls after tonight's tip-off, for instance when the article was first collected after it; CA-ALE-21 is tested that way.
- **Why:** COL-22 is a requirement and the edge case an example; the first collection proves the article was public, and H-02 measures the first game after the event became public.
- **Owner review:** yes

## CL-ALE-03 — The direction-of-effect caveat

- **Affects:** ALE-10, ALE-16, ALE-18, H-04, the example sheet
- **Problem:** ALE-16 words the caveat differently by direction — a tendency for a decrease (« le joueur a tendance à jouer moins bien… »), the possible opposite effect for an increase — while ALE-10 and H-04 require equal treatment, the example uses a third wording, and a stated tendency reads close to the forecasts ALE-18 forbids.
- **Ruling:** the caveat takes one of two forms. For a profile with a direction (possible or probable, increase or decrease), it says that an opposite effect remains possible and would be measured and counted the same way, in the same sentence for both directions (the example's « un effet inverse reste possible ; il serait mesuré et compté au même titre »). Below the threshold or for an inconclusive profile, it says that the effect, if any, can go either way. The direction itself is written in the sensitivity block (ALE-10). The exact English sentences come from the glossary.
- **Why:** H-04 and ALE-10 require a decrease to be treated like an increase, and a reminder about the opposite effect carries no forecast.
- **Owner review:** yes

## CL-ALE-04 — The « tardive » mark against a game known only afterwards

- **Affects:** ALE-05, ALE-06, ALE-24, ALE-29, TEL-11, TEL-21
- **Problem:** ALE-24 decides lateness against the measured game, which is only established after the game; at production only the expected game is known.
- **Ruling:**
  - A sheet's timing instant is its production instant or, for a sheet produced while its profile was being computed (ALE-05), the instant the profile values entered it, at the game-tracking run that follows the recalculation (CL-TRV-08).
  - Until the measured game is established, the sheet is « tardive » when its timing instant is at or after the expected game's scheduled start; with no expected game known it is not.
  - Once file 08 establishes the measured game, the mark is recomputed against that game's scheduled start and keeps that value. Every change of the mark is a dated entry of the update journal, except its recomputation when an erasure initializes the sheet again (CL-ALE-16), which writes none: that entry would date the withdrawal (ALE-30).
  - As built: at closure, `recomputeLateMark` of `src/lib/alerts/late-mark.ts` judges the mark against the measured game of the first case of the initial section that has one, in `oncePerCase` order, since the mark follows the initial section alone, and against the scheduled start of the current expected-game entry while none has; a change of the mark writes its `late_mark_changed` entry, the `late_sheet` caveat written or removed and a `caveats_changed` entry.
  - At a closure where the initial section has no event that is not dismissed, the mark is not recomputed and keeps its value: falling back to the expected game there could flip it at the second closure of a reopened sheet. As built: `close` of `src/lib/alerts/close.ts` passes `recomputeLateMark` the events that are not dismissed (`!row.isDismissed`), and `recomputeLateMark` answers `{ isLate: sheet.isLate, entries: [] }` when `initial.length === 0`, where `initial` is `oncePerCase` of those whose `sectionKind === 'initial'`.
  - The Telegram alert carries the mark as computed when it is sent, and urgency (TEL-21) uses that value; a later change sends no message.
- **Why:** this mirrors the confirm-or-lift rule DET-33 gives the event's mark; a player who misses the expected game can still have a measured game after the sheet was produced.
- **Owner review:** no

## CL-ALE-05 — Small-sample caveat for a general trend

- **Affects:** ALE-12, ALE-14, ALE-16, SEN-23, SEN-25, SEN-29
- **Problem:** the caveat applies when "the applicable measure rests on fewer cases than file 08's applicable threshold", but file 08 has a case threshold and, for trends, a minimum number of players.
- **Ruling:** for the player's profile: fewer valid cases than SEN-23's case threshold (default 5) or profile confidence « faible ». For the general trend, when it is the applicable measure (player below the threshold, type not covered): fewer valid cases than that same threshold, fewer distinct players than SEN-29's minimum (default 3), or confidence « faible ».
- **Why:** SEN-29 makes a trend's verdict follow SEN-23 plus the player minimum; those are the thresholds file 08 applies to a trend.
- **Owner review:** no

## CL-ALE-06 — A closed sheet whose events are all dismissed

- **Affects:** ALE-22, ALE-26, ALE-27, ALE-28, ALE-29, SUI-17
- **Problem:** ALE-26 defines « annulée » as all events dismissed or reassigned, with no time limit; whether a closed sheet can become canceled, and what then happens to its outcome, is not said.
- **Ruling:**
  - The state always follows ALE-26: a closed sheet whose last non-dismissed event is dismissed becomes « annulée », and reinstatement brings it back to « close » (ALE-22). Its outcome block stays visible and unchanged, the update journal records the dismissal with its date, and no message is sent. How the case then counts follows SUI-17 (CL-DET-09).
  - After each `game-tracking` run, `recordOutcomeChange` compares and updates the outcomes of every sheet, a canceled one included (CL-ALE-12); "unchanged" means that the cancellation itself removes no outcome, adds none and rewrites none.
  - As built: `recordOutcomeChange` (`src/lib/alerts/outcome-changes.ts`) reads every outcome with no condition on the status of its sheet and stores the live values of each whose fields differ; `close` (`src/lib/alerts/close.ts`) answers `ok(sheet.status)` and writes nothing when `sheet.status !== 'open'`, so a canceled sheet gets no outcome and loses none.
  - Not in the code on `main`: AT-alert-updates (issue #184) builds the change of state on a dismissal and a reinstatement (`onEventDismissed`, `onEventReinstated`), and AT-game-tracking-task (issue #219) calls `recordOutcomeChange` at the end of each run.
- **Why:** ALE-26's states are definitions; ALE-28 forbids rewriting the outcome, not changing the state.
- **Owner review:** no

## CL-ALE-07 — What a sheet freezes and what it updates

- **Affects:** ALE-05, ALE-16, ALE-19, ALE-20, ALE-21, ALE-22, ALE-23, ALE-24, ALE-25, ALE-27, ALE-28, ALE-30, ALE-31, DET-47
- **Problem:** ALE-28 says no sheet is rewritten, while caveats, the expected game and sections change; the frozen parts are never listed.
- **Ruling:**
  - Frozen once entered: the profile and trend snapshots of each section, the header's summary sentence as issued, and each event block as issued, apart from the additions below.
  - Updated, each change being a dated entry of the update journal: state and « tardive » mark; new sources appended, with the reference date and the lead time recomputed (ALE-21); an event's state and dismissal data (ALE-22); the expected-game block, superseded games struck through (ALE-23); the caveats, recomputed whenever one of their inputs changes before the expected game's scheduled start (context correction, new event, expected-game change, the elimination flag of the expected game and its opponent's record) and frozen from then on, except once more after a withdrawal (ALE-30), an erasure by requalification or split (CL-TAX-09) or a merge of two detected events (DET-47), except the caveats that a correction moving an event to another player removes from the former sheet (the bullet on such a correction, below), except the caveats that a section added after the freeze brings — those that apply to it and to its event, effect direction for its type and « plusieurs événements » included, added with it under a `caveats_changed` entry and with no message of their own, the caveats frozen before staying unchanged (ALE-16, ALE-19, ALE-20, D-35) —, and except the « fiche tardive » caveat, which follows the « tardive » mark at every instant, since ALE-16 hides no caveat that applies: whenever the mark is computed or changes — at production, when awaited profile values enter (CL-TEL-13), when the measured game is established, when the expected game changes, and at a re-initialization (CL-ALE-16) — that caveat is written or removed with it, with the entries such a change writes before the freeze, after the freeze too, and none at a re-initialization, and an alert whose text is built after such a change shows it. The entering of a section's awaited profile values (ALE-05) is an input of the caveats: the caveats that depend on them, the small sample, the incomplete or earlier-version profile and the form of the effect direction, are computed once when the values enter, before or after the freeze, with the case threshold in force when the values enter, since ALE-16 never hides a caveat that applies and this completes the section rather than changing an established caveat; every other caveat of the sheet keeps its frozen state. Before the freeze the rule above is unchanged: the caveats are recomputed at each change of an input, with the case threshold in force until they freeze. The late mark is not touched by it: it follows the initial section alone (alert-sheets.md 2.2). Updated as well: the « profil modifié depuis l'émission » flag (ALE-19), set by the game-tracking run that follows a recalculation (CL-TRV-08); dated sections (ALE-20, ALE-31); the outcome (CL-ALE-12).
  - Erased: only what ALE-30 erases after a withdrawal, the caveats being recomputed then, and the expected-game block too, from the remaining events, in the withdrawal's transaction, with no update entry and no message (ALE-30, ALE-15; CL-ALE-16). Re-derived, with no entry: the production of a sheet that the erasure of the event it was produced for, or of its initial section, leaves with other events — production instant, team at production, « tardive » mark with its caveat, header's summary sentence and expected-game block — which CL-ALE-16 initializes again from its earliest remaining event.
  - A statistics update that changes the elimination flag of the expected game or its opponent's record before the expected game's scheduled start recomputes the caveats of the open sheets it concerns, with a `caveats_changed` entry when the result differs.
  - Not in the code on `main`: AT-alert-production (issue #154) reads them, and AT-alert-updates (issue #184) recomputes on their change.
  - The caveats freeze at the expected game's scheduled start, even when the task that records the freeze runs later: `refreshExpectedGames` sets the freeze at the game's start after it refreshes the game, without recomputing, and every recomputation treats a sheet as frozen from that start, so a change that comes after the start does not enter them.
  - A correction after the freeze that moves an event to another player removes from the former sheet only the caveats that named that event, every other caveat staying frozen.
  - Not in the code on `main`: AT-alert-updates (issue #184) and AT-alert-membership (issue #218) build the two points above.
- **Why:** the sheet must keep what the app showed before the game (ALE-19, D-35) while recording the dated changes file 09 lists.
- **Owner review:** yes — a section whose profile values enter after the tip-off gets its small-sample, incomplete-profile and direction caveats when they enter, with the case threshold in force then; otherwise such a section would never show them. The caveats freeze at the expected game's scheduled start even when the task that records the freeze runs later, and a correction after the freeze that moves an event to another player removes from the former sheet only the caveats that named that event.

## CL-ALE-08 — Sheet values and the frozen forecast differ on purpose

- **Affects:** ALE-09, ALE-19, ALE-27, SUI-08, SUI-09, SUI-11
- **Problem:** the sheet shows the default view (historical and tracked cases) while the outcome judges the case against a forecast built on historical cases only, so the figures differ (example: +0.83 on 7 cases, forecast +0.95 on 5).
- **Ruling:** As written: ALE-19 says the forecast « peut différer des valeurs de la fiche, qui comptent aussi les cas suivis, et l'issue le montre ». Neither value is aligned on the other; the outcome shows the frozen forecast and its source beside the sheet's values.
- **Why:** SUI-11 forbids judging a profile on the cases that built it.
- **Owner review:** no

## CL-ALE-09 — Sheets of events the owner creates

- **Affects:** ALE-02, DET-13, DET-41, DET-47, DET-49, TEL-18, CA-ALE-17
- **Problem:** a sheet is produced "at the end of the detection pass that recorded the event", but events created by the owner's classification, rescue or detachment belong to no pass.
- **Ruling:** such an event is routed at its creation, and its sheet, when ALE-01 applies, is produced at the end of the owner's action. It is not notified on Telegram, since it follows at once from the owner's action (TEL-18), unless its profile values enter later (as in ALE-05), in which case TEL-11's rule for late values applies (CL-TEL-13).
- **Why:** the owner is in the app and sees the sheet at once; ALE-05's reason for notifying exists only when the values arrive later.
- **Owner review:** no

## CL-ALE-10 — Every source shows its title

- **Affects:** ALE-08, the example sheet
- **Problem:** the example's second source (« un quotidien régional, publié le 17 novembre à 2 h 15 ») has no title, though ALE-08 requires outlet, title, date and time, and link for each source.
- **Ruling:** ALE-08 wins: every source line shows the outlet, the title as published, the publication date and time with their precision, and the link; the example drops the title for brevity only.
- **Why:** a requirement wins over an example.
- **Owner review:** no

## CL-ALE-11 — Gaps in sheet numbers

- **Affects:** ALE-06, ALE-30, DSN-29
- **Problem:** never reassigning an erased sheet's number leaves gaps in the history, a weak trace of a withdrawal.
- **Ruling:** As written: ALE-30 says « Le numéro d'une fiche effacée n'est jamais réattribué ». Numbers come from one sequence in production order; the history lists only existing sheets, with no placeholder or explanation for a missing number.
- **Why:** ALE-30, the specific rule, accepts the gap; reassigning numbers would make those cited in Telegram messages ambiguous.
- **Owner review:** no

## CL-ALE-12 — Values shown in the outcome

- **Affects:** ALE-19, ALE-27, SUI-15, SUI-21
- **Problem:** ALE-27 does not say which view "the profile values after including the case" use, nor whether the outcome follows later changes of a provisional gap or of the category.
- **Ruling:**
  - "Profile values after including the case": the default view (SEN-21) as computed right after the case's measurement entered the profile, frozen at closure; later changes show through « profil modifié depuis l'émission ».
  - Gap, baseline and category: the outcome shows the case's current values from files 08 and 10, marked « provisoire » while they are; each change after closure is a dated entry of the update journal that keeps the earlier value.
- **Why:** the outcome must agree with the validation table, which uses updated values (SUI-21), while the profile snapshot records what this case did to the profile.
- **Owner review:** no

## CL-ALE-13 — Calendar-derived events on an alert sheet

- **Affects:** ALE-01, ALE-03, ALE-08, ALE-14, ALE-15, ALE-16, ALE-21, ALE-26; open point 1 of ADR 0015
- **Problem:** ADR 0015 leaves open whether an upcoming calendar-derived event (a birthday game, a first game against a former team) gets an alert sheet, and the sheet's event block assumes press sources, a publication instant and a detection confidence.
- **Ruling:**
  - An upcoming calendar-derived event that becomes a tracked case (CL-SUI-14) gets a sheet when the player is active and the type validated, whether or not the player is profiled, since these profiles rest on statistics, not on research; a paused or withdrawn player gets none (ALE-01).
  - It joins the sheet of the same player whose expected game is the same (ALE-03); its expected game is the derived game.
  - Its event block shows the type with its link, the description written by the app (ADR 0015), and "derived from the calendar" with the derived game (date, time, opponent) in place of sources, publication instant and lead time; it has no detection confidence and no dating mark; context indications are shown with their origin.
  - Caveats: the detection-confidence and dating caveats never apply, nor « type non couvert par le backtest » (ADR 0015); every other caveat applies as for any event, the permanent confounder warning of ADR 0016 included.
  - If the event is dropped before tip-off (CL-TAX-19, CL-SUI-14), the update journal records it and the sheet becomes « annulée », with the reason "event no longer applies", when no other non-dismissed event remains, as ALE-31 does for a corrected attachment.
  - "Before tip-off", for a calendar-derived event that is dropped, is judged against the start that the sheet stored for its expected game: a game whose time is to be determined counts from 00:00 US Eastern time of its day, and a sheet without a known game counts as before the start.
  - Not in the code on `main`: AT-alert-membership (issue #218) builds the point above.
- **Why:** this is ADR 0015's recommended handling, "an alert sheet, with no backtest condition", read with the exclusions of ALE-01.
- **Owner review:** yes — should upcoming calendar-derived events get alert sheets, profiled player or not, a dropped one counting as dropped before the start against the start that the sheet stored for its expected game?

## CL-ALE-14 — A new event for the game of a canceled sheet

- **Affects:** ALE-03, ALE-20, ALE-22, ALE-26, TEL-11, TEL-12, TEL-17
- **Problem:** ALE-03 gathers the events of one player and one expected game on one sheet, but nothing says what happens when that sheet was canceled (its events dismissed) and a new event arrives for the same game.
- **Ruling:** the new event joins the canceled sheet as a dated section (ALE-20), and by ALE-26 the sheet becomes « ouverte » again. The message is an alert update (TEL-12) if the sheet was already notified, otherwise the alert itself (TEL-11).
- **Why:** one sheet per player and game (H-ALE-02), and one fact, one message (TEL-17).
- **Owner review:** no

## CL-ALE-15 — A research result imported after tip-off

- **Affects:** ALE-05, ALE-24, SUI-10, 00 « Variantes » (Joueur sans backtest)
- **Problem:** ALE-05 produces the sheet of a waiting detected event when a research result is imported before its game starts, but the measured game is known only once played, and file 00 restates the rule.
- **Ruling:** As written: ALE-05 says « Si le coup d'envoi est déjà passé au moment de l'import, aucune fiche n'est produite ; l'événement reste un cas suivi ». The tip-off compared with the import is the scheduled start of the event's expected game as known at that moment (SUI-03, SUI-18), the measured game being established only once played (CL-ALE-04): an import saved before it produces the sheet; an import saved at or after it produces none, and the tracked case keeps the forecast rules of file 10, a late forecast included (SUI-10, CL-SUI-05).
- **Why:** ALE-05 settles it; the expected game is the only game known at the import.
- **Owner review:** no

## CL-ALE-16 — A sheet after the withdrawal of one of its events

- **Affects:** ALE-05, ALE-06, ALE-07, ALE-15, ALE-19, ALE-20, ALE-22, ALE-23, ALE-24, ALE-26, ALE-27, ALE-28, ALE-30, ALE-31, DET-47, DSN-27, DSN-29; CL-ALE-02, CL-ALE-04, CL-ALE-06, CL-ALE-07, CL-SEN-18, CL-TEL-09 (file 08 and 11 rulings)
- **Problem:** ALE-30 erases a sheet whose only event is withdrawn, or else the event's section and every mention of it, but a correction (ALE-31) or a merge (DET-47) can leave a sheet, or a section, with no event at all while it exists only because of the corrected or absorbed event; and ALE-30 does not say which state a sheet takes when the withdrawal leaves it only dismissed events, or only cases already measured, while nothing may record the withdrawal.
- **Ruling:**
  - What a correction or a merge left behind belongs to the event that left: a sheet, or a section, left with no event when a player or type correction moved an event to another sheet or section, or when a merge absorbed it into another event, is erased with that event — the corrected event, or the kept event of the merge, except an initial section from which a correction or a merge had already taken the event its sheet was produced for, erased instead with that event, or with the kept event of that merge (fourth item) — at its withdrawal or its erasure by requalification or split (ALE-30, DSN-27): a sheet left with no event after that goes whole, with its alert-history entry, its number never reused, when it was produced for that event, or its initial section went with that event, or it has no section left, and otherwise stays, as the canceled sheet of the other events that left it. A later merge that absorbs the event a sheet or section goes with passes it to its kept event. Whenever an erasure deletes a section of a sheet that stays, the entries about another event that a correction or a merge took off that section stay, with no section, since ALE-31 keeps a correction in the sheet's update journal.
  - A sheet that keeps events takes, at once, the state ALE-26 gives its remaining events, as if the withdrawn event had never been on it: « annulée » with the reason "all events dismissed" when every remaining event is dismissed; « close » when every remaining non-dismissed event's case is measured, excluded or not measurable, its outcomes recorded as at any closure (ALE-27); « ouverte » otherwise. At a withdrawal, the alerts eraser also deletes the expected games that the withdrawn event's moved reference date gave, with the changes that recorded them, a message whose fact is such a change going like a message about that event (CL-TEL-09), then recomputes the sheet's expected-game block from its remaining events, in the withdrawal's transaction (ALE-30, ALE-15).
  - These changes write no update entry — no `status_changed`, no expected-game change — and send no message, since no entry and no message records a withdrawal (ALE-30); the outcomes a closure records name only remaining events.
  - The expected-game block that the withdrawal recomputes: a sheet that stays with no event gets its `unknown` entry back, with its reason, which the detail of the change keeps; an entry that a remaining event joined on stays as that event's game, and the entry it replaced keeps the supersession of the withdrawn event's change. That supersession is a residual limit of this ruling, whose rule is that nothing of a withdrawn event remains, accepted by the coordinator: it holds no text and no identity of the event. Not in the code on `main`: AT-alert-erase (issue #238) and AT-alert-updates (issue #184) build it.
  - When an erasure takes from a sheet that keeps other events the event the sheet was produced for — that event itself, or the initial section a correction or a merge of that event left behind (first item), even one that other events still hold, have left or have joined since, the sheet's production still belonging to that event —, or leaves it with no initial section, the sheet is initialized again from its earliest remaining event, wherever that event sits: in the initial section, as a later event of the same type (ALE-20), or in another section. The section that holds it becomes the initial one; a former initial section that keeps other events becomes a dated section, dated when its earliest remaining event joined the sheet, as ALE-20 dates the section of a later event, and one that holds no event is deleted.
    - The production instant is the instant that event joined the sheet; a type correction that moved it within the sheet keeps the instant it first joined it. For the section that becomes the initial one, three cases: when it was waiting for its profile values at the production instant (ALE-05) and they have entered since, they count as entered at the instant they entered; when it was waiting for them then and still is, they count as entered when they enter, and the late mark is computed again then (CL-TEL-13); otherwise they count as there at production, which includes a section that a correction added after the production instant (a type change), since its values come from the correction, not from the wait of ALE-05. The timing instant is thus never earlier than the production instant. The team at production is the player's team at the production instant (ALE-07); the late mark is computed for the timing instant of CL-ALE-04, the instant the values entered in the first case and the production instant otherwise (ALE-24, CL-ALE-04); the header's summary sentence (ALE-07) is read from that section.
    - The alert: in the second case, when that section still waits for its profile values, the sheet's `alert_sheet_produced` fact, consumed or not, is deleted with the erasure; when the values enter, it is emitted again and the alert is composed then, late if it is (CL-TEL-13). In the other two cases the fact stays and no message follows. An alert composed but not yet sent when the event is withdrawn is discarded as moot and not replaced: the withdrawal is the owner's own action (TEL-18), and the sheet as it now stands is in the application.
    - The expected-game entries and the update entries recorded up to the production instant, the entry of that event's joining included, are deleted, except the expected-game entry live at that instant, which becomes the first one, recorded at that instant, the passed game that ALE-15's explanation names being set again from that event's reference date (CL-ALE-02), and except the entries about another event that a correction or a merge took off the sheet before that instant, which stay, since ALE-31 keeps a correction in the sheet's update journal — with no section when the erasure deletes the section they name (first item) —, and the entry of a calendar-derived event dropped before that instant, which stays as a correction's entries do, its message not deleted from Telegram. A message whose fact is a deleted entry is a trace of the sheet's production for the withdrawn event, and goes like a message about that event (CL-TEL-09).
    - No update entry records the re-initialization, since it would be a trace of the withdrawn event (CL-ALE-04, CL-ALE-07). After any erasure, a sheet that keeps events has exactly one initial section.
  - Accepted residual limits, as for the verdict history (CL-SEN-18): a state that changed with no entry, or a closure on a day when no case of the sheet changed, can let a reader guess that something left the sheet that day; the sheet's number, never reused (ALE-06), keeps the production order of the withdrawn event's sheet; the profile and trend snapshots frozen in the sheet's sections, the new initial one included, whose snapshot, frozen when that section was added, may predate the new production instant and gives the header its sentence, and on the pair's or the type's other sheets, keep the values in force before the withdrawal, since no sheet is rewritten (ALE-19, ALE-28); a section the sheet keeps from before its new production instant also keeps its « profil modifié depuis l'émission » flag, whose dated entry may have gone with the others; the correction of another event that took it off the sheet before that instant keeps its entries, and the section it left unless the erasure deletes that section, dated before the sheet's new production instant, and one that took it off since keeps the section it left when that section is dated before that instant and the erasure does not delete it, but not that event's entries up to it; and the entry of a calendar-derived event dropped before that instant stays, as a correction's entries do. Beyond these, the sheet keeps from before that instant only its number.
- **Why:** ALE-30 and DSN-29 leave nothing that designates the withdrawn event, and a sheet or section that exists only for it designates it, as do a production instant, a team, a late mark and an expected-game history taken from it; ALE-26 sets a sheet's state from its events at all times.
- **Owner review:** yes — a sheet or section emptied by a correction or a merge goes with the event that left it, an initial section with the event its sheet was produced for, or the kept event of the merge that absorbed it, and a sheet only when it was produced for the event that left it, or its initial section went with that event, or it has no section left, otherwise staying as the canceled sheet of its other events; a sheet's state follows its remaining events at a withdrawal without an update entry, which can let a reader guess that something left it that day; a sheet that loses the event it was produced for, or its initial section, is initialized again from its earliest remaining event — production instant, team, late mark, header and expected-game block — with no update entry, a former initial section that keeps events becoming a dated section, and keeps from before its new production instant only its number, its sections' snapshots and flags, and the corrections of other events that ALE-31 records, a calendar-derived event's drop included; such a sheet whose new initial section still waits for its profile values gets its alert when they enter, late if it is, while otherwise no message follows, an alert not yet sent being discarded and not replaced; a sheet's expected-game block follows its remaining events at a withdrawal, an entry that a remaining event joined on keeping the supersession of the withdrawn event's change, with no text and no identity of that event; frozen snapshots keep the values in force before the withdrawal.

## CL-ALE-17 — When a sheet counts as notified

- **Affects:** ALE-20, ALE-23, TEL-02, TEL-12; CL-TEL-05
- **Problem:** a change of an open sheet sends an alert update if the sheet was already notified, otherwise the alert itself (TEL-12, CL-ALE-14), and no text says which states of its message count.
- **Ruling:**
  - A sheet is notified once its alert message is `sent`, or `grouped` into a digest or a catch-up.
  - `to_send`, `deferred` and `failed` are pending: their text is composed at send time from the message's events, which a joining feeds, so no update is emitted.
  - `discarded`, whatever its reason, and no message at all mean not notified, and a joining then emits no update either.
  - Not in the code on `main`: AT-alert-production (issue #154) builds it.
- **Why:** only a message that reached the conversation, alone or grouped, told the owner of the sheet, and a pending one still carries what changed.
- **Owner review:** no

## CL-ALE-18 — The expected game of an eliminated team

- **Affects:** ALE-15, ALE-23, STA-26; CL-STA-20
- **Problem:** when no game is scheduled the core gives the reason `team_eliminated` (CL-STA-20), which the reasons of a sheet's unknown expected game (`offseason`, `schedule_not_published`, `stats_source_unavailable`, `player_without_team`) lack.
- **Ruling:**
  - A sheet of a player whose team is eliminated records its expected game as unknown with the reason `offseason`: his season is over, and he has no game until the next one.
  - When the read of the unknown reason answers that the day's schedule is not read, the entry records `schedule_not_published`, unless the open "Stats source unavailable" incident gives `stats_source_unavailable` first; a player that does not exist is a bug.
  - Not in the code on `main`: AT-alert-production (issue #154) builds both points.
- **Why:** the sheet says why no game is expected, and for the player an eliminated team and the off-season mean the same.
- **Owner review:** no

## CL-ALE-19 — The game caveats of an expected game

- **Affects:** ALE-16, CA-ALE-08; ADR 0016; CL-SEN-10
- **Problem:** a sheet's caveats name the high stakes and the opponent's strength of its expected game, whose criteria are written for a measured game, and a type may have switched a criterion off.
- **Ruling:**
  - A type's switched-off criterion (ADR 0016) hides neither `high_stakes` nor `opponent_strength`: the caveat concerns the game and belongs to the sheet, and the type's `confounder_not_separable` caveat shows beside it.
  - A criterion that cannot be evaluated for the expected game gives no reason.
  - The results that count are those stored when the caveats are computed, the expected game left out, not the records at the game's date (CL-SEN-10), so the engine's function takes no instant.
  - When the caveats are computed again is CL-ALE-07's.
  - As built in the engine: `expectedGameContext` (`src/lib/stats-engine/alerts/expected-game-context.ts`).
  - Not in the code on `main`: AT-alert-production (issue #154) computes a sheet's caveats with it.
- **Why:** the caveat warns about the game, whatever a type's calculation leaves out.
- **Owner review:** no

## CL-ALE-20 — The start of an expected game and "time TBD"

- **Affects:** ALE-15, ALE-23, STA-31; CL-STA-14, CL-STA-17 (file 07 rulings)
- **Problem:** an expected-game entry shows its game's date, while a game whose time is to be determined has a deemed start at 00:00 US Eastern time (CL-STA-14), and the game's row can change after the entry recorded it; nothing says what an entry keeps of the start and of its mark, nor whether a start that moves within the same day is a change of expected game.
- **Ruling:**
  - An expected-game entry records, beside its game's scheduled start, whether that start was a time to be determined (`alert_sheet_expected_games.is_start_time_tbd`), written from the game's row when the entry is recorded, false on an `unknown` entry. Every display of an entry, live or struck through, writes its date with "time TBD" and never 00:00, from the entry's own start and flag, never from `games`: a struck-through entry shows its game as it stood when recorded.
  - As built (#755): the check `alert_sheet_expected_games_start_time_tbd_check` (`NOT is_start_time_tbd OR scheduled_start_at IS NOT NULL`) keeps the flag false on an entry without a start, as an `unknown` entry is; `expectedGameOf` (`src/lib/alerts/sheet-values.ts`) gives `ExpectedGameEntry.isStartTimeTbd` from the entry's own row (`row.isStartTimeTbd`), beside its `scheduledStartAt`, and reads nothing of `games` for them. Not in the code on `main`: AT-alert-production (issue #154) writes the flag at production.
  - While an entry is current, its start and flag follow its game: when the same game stays expected and its start changes inside the same US Eastern day, the entry is updated in place, with one `expected_game_changed` update entry whose detail keeps the earlier start and flag, no struck-through entry and no `alert_sheet_updated` fact; when the same game moves to another day, the entry is superseded (`postponed` or `brought_forward`) and a new current entry records the same game at its new start (CL-STA-17). Not in the code on `main`: AT-alert-updates (issue #184) builds this point.
- **Why:** the deemed start is a bound for comparisons, not information to show (CL-STA-14), and a struck-through entry records what the sheet showed; a time published within the day is the same expected game, while a game moved to another day is the postponement or the advance that ALE-23 strikes through.
- **Owner review:** yes — should a change of the start of the current expected game within its US Eastern day update the entry in place, with one update entry and no message, rather than strike it through for a new entry?

## CL-ALE-21 — The game at detection of a sheet

- **Affects:** ALE-03, ALE-14, ALE-15, ALE-23; CL-ALE-14, CL-ALE-16
- **Problem:** ALE-03 gathers on one sheet the events of one player whose expected game is the same, but a sheet's expected game changes over time (ALE-23), and a sheet can be produced while no game is known; nothing says which game of a sheet a later event is compared with.
- **Ruling:**
  - A sheet's game at detection is the game of its earliest expected-game entry, by `recorded_at` then id, when that entry was recorded no later than the sheet's production instant.
  - There is none when that entry is `unknown`, or was recorded later, as for a sheet produced with no known game whose `unknown` entry was deleted since: such a sheet is never joined, and a later event of that game gets a sheet of its own, related to it.
  - Production records the first entry at its production instant. This is consistent with the re-initialization of CL-ALE-16, which keeps as first entry the one live at the new production instant, recorded at that instant.
  - Not in the code on `main`: AT-alert-production (issue #154) builds it.
- **Why:** the game a sheet was produced for does not move with its expected-game block, and a sheet that knew no game at its production was never the sheet of a game.
- **Owner review:** no

## CL-ALE-22 — The caveats in plain sentences

- **Affects:** ALE-16, ALE-18; ADR 0016; CL-ALE-03
- **Problem:** ALE-16 lists the caveats by their French bullets, and the specs give no English sentence for them, nor for the confounder caveat of ADR 0016.
- **Ruling:**
  - Each `CaveatKind` (ten values, `confounder_not_separable` of decision record 0016 included) is written in a sentence of the alerts group of `@/lib/wording`: each kind but `effect_direction` has one sentence of its own, and `effect_direction` takes one of the direction forms of CL-ALE-03, which stay.
  - Each sentence is in the present tense, from the words of ALE-16's bullets, with no number that the stored caveat does not carry (the type's name, the event and the labels of `KnownContextReason` may appear), no advice and none of the wordings that ALE-18 forbids.
  - The caveats section shows the kind's label as the caveat's name, then its sentence.
  - As built: the sentences are in the alerts group of `src/lib/wording/sentences/alerts.ts`, the group of the sensitivity, expected-game, caveats and outcome sections of the sheet: one `…Caveat` sentence for each of nine kinds (`smallSampleCaveat` to `confounderNotSeparableCaveat`), while `effect_direction` writes one of the two direction forms of CL-ALE-03 (`oppositeEffectPossible`, `effectEitherWay`), chosen by its section's verdict; `CaveatItem` of `sheet-caveats.tsx` (route `/alerts/[sheetId]`) shows `valueLabel('CaveatKind', kind)` as the caveat's name, then its sentence.
- **Why:** a caveat must say what it warns about without forecasting (ALE-18), and one sentence per kind, and one of two direction forms for `effect_direction`, keep the sheet and its glossary rows in step.
- **Owner review:** yes — are the nine caveat sentences and the two direction forms of CL-ALE-03, which are the coordinator's words since the specs give none, the ones the owner wants?

## CL-ALE-23 — The time remaining before a game

- **Affects:** ALE-15, STA-31; CL-BKT-24 (file 05 ruling), CL-STA-14 (file 07 ruling)
- **Problem:** the sheets and Home show the time remaining before a game, and a game whose time is to be determined has a deemed start at 00:00 US Eastern time (CL-STA-14), which a count in hours would show as a time.
- **Ruling:**
  - On every screen, alert sheets and Home included, the time remaining before a game whose time is to be determined reads in whole days, counted from the owner's day to the game's US date ("today", "tomorrow", "in 4 days"), never in hours from midnight, as CL-BKT-24 rules for a deadline.
  - Such a game counts as started from 00:00 US Eastern time of its day (STA-31), and a started game shows no time remaining, so "today" shows only in zones ahead of US Eastern time.
  - A set time reads as `formatRelative` writes it.
  - As built (#772): `formatTimeRemaining(tipOff, reference, zone)` of `src/lib/time/format-duration.ts` gives null when `scheduledStartAt <= reference`, the deemed start for a time to be determined; `formatRelative(start, reference)` when `!tipOff.isStartTimeTbd`; otherwise the whole days from `userDay(reference, zone)` to `gameDay(start)`.
  - `sheet-expected-game.tsx` of the route `/alerts/[sheetId]` calls `formatTimeRemaining` for the current expected game. Not in the code on `main`: AT-home-open-alerts (issue #220) shows it on Home.
- **Why:** the deemed start is a bound for comparisons, not a time to show (CL-STA-14), and one rule for every screen keeps the sheets, Home and the requests in agreement.
- **Owner review:** yes — should the time remaining before a game whose time is to be determined read "today", "tomorrow" or "in N days", the words being the coordinator's?

## CL-ALE-24 — A type correction toward a type the sheet shows

- **Affects:** ALE-20, ALE-31; CL-ALE-16
- **Problem:** ALE-31 moves an event whose type is corrected, and ALE-20 adds a dated section for a later event of a new type; nothing says what happens when the corrected type is one that the sheet already shows.
- **Ruling:**
  - When a correction moves an event to a type that the sheet already shows, the event joins that type's existing section, which keeps its date; no second section of one type is added.
  - Not in the code on `main`: AT-alert-membership (issue #218) builds it.
- **Why:** a section is the profile of one type, and one type shown twice would show the same profile twice.
- **Owner review:** yes — should an event whose type a correction changes to a type that the sheet already shows join that type's section rather than open a section of its own?

## CL-ALE-25 — A shared case keeps its profile after

- **Affects:** ALE-27, ALE-28, ALE-30, DSN-29; CL-ALE-12, CL-ALE-16
- **Problem:** ALE-30 erases the outcome of a withdrawn event, while the case that event shows on the sheet can be shared with another event of the same sheet, whose outcome needs the profile after the game that the erased outcome held.
- **Ruling:**
  - When the event that a shared case shows on a sheet is withdrawn and erased, the case keeps the profile it had after the game: its snapshot and its `outcome_recorded` entry move to the next outcome of that case on the sheet. No update entry is written for the move: it would date the withdrawal (ALE-30, CL-ALE-16).
  - Step 2 of the withdrawal in `domain-model/alert-sheets.md` §1.9 states the same rule.
  - Not in the code on `main`: AT-alert-erase (issue #238) builds it.
- **Why:** the profile after the game belongs to the case, which stays, and ALE-28 forbids rewriting it from the current values.
- **Owner review:** yes — should a case shared with another event of the sheet keep its profile after the game when the event that showed it is withdrawn, rather than lose it with that event?

## CL-ALE-26 — Closing a sheet keeps the outcomes already recorded

- **Affects:** ALE-22, ALE-27, ALE-28; CL-ALE-06, CL-ALE-12
- **Problem:** ALE-27 records the outcomes at closure, while an outcome may already have been recorded earlier for an event of the sheet, and ALE-28 forbids rewriting a sheet.
- **Ruling:**
  - An outcome recorded earlier for an event of a sheet stays as it is, with the profile after the case frozen when it was recorded (`domain-model/alert-sheets.md` §1.8 and §3); `close` records only the outcomes that the sheet lacks.
  - As built: `close` (`src/lib/alerts/close.ts`) records, in `recordOutcomes`, the outcomes of the non-dismissed events in `live.filter((row) => row.outcomeId === null)` alone, with a snapshot of the profile, when there is one (`recordOutcomes`: `if (profile !== null)`), and an `outcome_recorded` entry for the outcome the sheet shows for each case among them; an outcome already recorded gets no second row, snapshot or entry.
  - As built: `writeClosure` writes, at one instant, the `outcome_recorded` entries, then `status_changed`, then `late_mark_changed` and `caveats_changed` when the mark changes; the outcome that a sheet shows for a case is that of the lowest event id among the events sharing it (`oncePerCase` of `sheet-values.ts`), and the other outcomes of the case get their own rows and stored values with no snapshot; an event of the sheet with no case counts as awaiting its game, so the sheet stays open (`caseStatus: row.caseStatus ?? 'awaiting_game'` in `close`).
- **Why:** the profile after the case is what the case did to the profile when it was recorded (CL-ALE-12), and recording it again at a later closure would rewrite it.
- **Owner review:** yes — should a closure keep an outcome recorded earlier with the profile frozen then, rather than record it again with the values of the closure?

## CL-ALE-27 — When a section of the sheet is pending

- **Affects:** ALE-05, ALE-09; CL-ALE-04
- **Problem:** ALE-05 shows « profil en cours de calcul » and completes the sheet once the values are there, and ALE-09 freezes the profile's last values; nothing says which of the two holds when a profile exists while a recalculation that covers it is asked or running.
- **Ruling:** as decided (coordinator decisions on the cut of AT-alert-production, 22 December):
  - A section of a sheet shows "profile being computed" exactly when no profile of its pair exists and a recalculation that covers it is requested or running; otherwise it is frozen with the profile's last values, with "recalculation in progress" while a job covers it, or "no measured case for this type yet" when the profile has none.
  - Not in the code on `main`: AT-alert-production (issue #154) and AT-alert-complete-values (issue #876) build it.
- **Why:** a section waits only when there is nothing to show; a profile that exists is shown as it stands, with the mention that it moves.
- **Owner review:** yes — should a section wait for its profile only when none exists and a calculation is asked or running?

## CL-ALE-28 — Producing a sheet

- **Affects:** ALE-01, ALE-02, ALE-05, ALE-24, TEL-11; CL-ALE-04, CL-TEL-13
- **Problem:** ALE-01 and ALE-05 open a sheet for an event and complete it later; nothing says which code closes a sheet that is born closed, how an import made on the day of a game without a set time is judged against its start, nor when the alert fact is emitted for a sheet that waits for its values.
- **Ruling:** as decided (coordinator decisions on the cut of AT-alert-production, 22 December):
  1. A sheet that is born closed is closed by `close(tx, sheetId)` of `@/lib/alerts` inside the transaction of its placement.
  2. At an import, a game whose time is to be determined counts from 00:00 US Eastern of its day, and an event with no known game counts as before the start.
  3. The alert fact is emitted once the initial section's values are in, and none follows the values of a later section (`domain-model/alert-sheets.md` section 2.2).
  - Not in the code on `main`: AT-alert-production (issue #154), AT-alert-pass-import (issue #875) and AT-alert-complete-values (issue #876) build it.
- **Why:** one function closes every sheet, so a sheet born closed records its outcomes like the others; the start is the one that every other rule of the sheets uses (CL-ALE-20); and an alert tells the owner something only once its first section holds its values.
- **Owner review:** no

## CL-ALE-29 — A sheet canceled while its values were pending

- **Affects:** ALE-05, TEL-11, TEL-18; CL-ALE-28
- **Problem:** a sheet may be canceled while its initial section waits for its profile values; nothing says whether the values are still written when they come in, nor whether the alert that waited for them goes out.
- **Ruling:** as decided (coordinator decisions on the cut of AT-alert-production, 22 December):
  - When the values of a sheet's initial section come in after the sheet was canceled, they are still written, and no alert fact is emitted; if a new event brings the sheet back, its alert follows the rule of CL-ALE-28.
  - Not in the code on `main`: AT-alert-complete-values (issue #876) builds it.
- **Why:** an alert for a sheet the owner no longer sees would announce a case that does not count.
- **Owner review:** yes — should a sheet canceled while it waited for its profile send no alert when its values come in?

## Passed to the glossary

- The fixed sentences of ALE-10, ALE-12, ALE-13, ALE-16, ALE-17 and ALE-24, and the two forms of the direction caveat (CL-ALE-03).
- Labels « profil modifié depuis l'émission », « profil en cours de calcul », « recalcul en cours », « match attendu inconnu », « aucun cas mesuré pour ce type à ce jour », « type non couvert par le backtest », « rattachement corrigé », « événement écarté », « indicatif », « tardive », « produite avant le coup d'envoi ».
- The new cancellation reason "event no longer applies" and the "derived from the calendar" line (CL-ALE-13).

## Ruled elsewhere

- File 14, TRV-71 and TRV-72 (the US date of ALE-15, games played outside the US): ruled by CL-TRV-03 — a game's US date is the calendar date of its scheduled start in US Eastern time (`America/New_York`), the date the league itself uses — and shown as CL-TRV-02 and CL-IHM-07 say.
- File 08, SEN-01: ruled by CL-SEN-02 — the measured game of a detected event uses the reference date DET-30 records (CL-COL-02, CL-SUI-12), so the expected game of ALE-15 is its measured game unless the player is absent.
