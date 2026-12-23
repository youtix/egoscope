# Clarifications — 11 Telegram notifications

Rulings on the unclear points of the French spec `docs/11-notifications-telegram.md`, numbered `CL-TEL-nn`.
The decision records (`docs/adr/`, listed in `docs/engineering/spec-deviations.md`) and these rulings override the spec text where they say so; the French spec is authoritative everywhere else, and `docs/engineering/glossary.md` fixes every English term used here.

## CL-TEL-01 — Identifiers of the acceptance criteria

- **Affects:** acceptance criteria 1 to 21 of file 11
- **Problem:** the criteria are a numbered list without IDs.
- **Ruling:** As written in the coordinator's planning ruling on acceptance-criterion IDs: they are `CA-TEL-01` to `CA-TEL-21`, in document order; the register's `11 AC-n` cites the same criteria.
- **Why:** one citation scheme for every file.
- **Owner review:** no

## CL-TEL-02 — Examples without a link or without the standard first line

- **Affects:** TEL-07, TEL-08, TEL-15, TEL-16, TEL-29
- **Problem:** TEL-07 requires at least one link in every message and TEL-08 a first line « Egoscope · catégorie — sujet », but the « Incident résolu — statistiques » example has no link and the link confirmation has neither.
- **Ruling:** the requirements win. An incident's end message carries the same link as its start message: the press-sources screen for a source down, otherwise the activity journal filtered on the incident. The link confirmation starts with "Egoscope · " and the label for a linked conversation, keeps the example's two sentences and ends with a link to the notification settings. Every service message follows TEL-08 the same way.
- **Why:** a requirement wins over an example.
- **Owner review:** no

## CL-TEL-03 — Time zone and US date in messages

- **Affects:** TEL-04, the examples of TEL-09 to TEL-16; ADR 0010
- **Problem:** TEL-04 requires the zone to be named and the US date of a game when it differs, but most examples omit one or both (the TEL-10, TEL-11 and TEL-12 games after midnight Paris time, every source time).
- **Ruling:** in a message, every date with a clock time is in the owner's zone and followed by that zone's name (ADR 0010: the time zone is always named); a game shown by its date, with or without a time, is followed by its US date when that differs from its date in the owner's zone, as on screens (CL-IHM-07). A date without a clock time takes no zone name. The examples are read with these additions.
- **Why:** TEL-04 and ADR 0010 are requirements; the examples were shortened.
- **Owner review:** no

## CL-TEL-04 — Content of the quota incident message

- **Affects:** TEL-15, DET-11, CA-DET-06
- **Problem:** the « quota de classification atteint » example gives "140 of 210 articles" and "at the next pass", not the items DET-11 requires.
- **Ruling:** the message carries the items CL-DET-05 lists: waiting articles, the nearest player with his game, the planned resume as a date and time, and the cause.
- **Why:** DET-11 owns the incident's content, and a requirement wins over an example.
- **Owner review:** no

## CL-TEL-05 — The messages one fact may produce

- **Affects:** TEL-09, TEL-10, TEL-11, TEL-12, TEL-13, TEL-14, TEL-15, TEL-17
- **Problem:** TEL-17 says only the changes of TEL-09 and TEL-12 give a new message, yet TEL-10 sends reminders and TEL-15 incident reminders and end messages.
- **Ruling:** a fact produces exactly the messages its catalog entry lists: a request, one message at creation, one per deadline change (TEL-09, CL-TEL-18) and one reminder per deadline (TEL-10); an alert, one at production (TEL-11) and one per update TEL-12 lists; a tracked case, one result (CL-SUI-09); a new type proposal, one (TEL-14); an incident, its start, a reminder every 3 days by default while it lasts and its end (TEL-15, CL-TEL-08). TEL-17's "changes" are changes of a fact's content; scheduled reminders belong to their entries.
- **Why:** TEL-17 summarizes the catalog and must be read against it.
- **Owner review:** no

## CL-TEL-06 — No reply to conversations that are not linked

- **Affects:** TEL-29, TEL-31, TRV-67, CA-TEL-12, CA-TEL-13, CA-TEL-20
- **Problem:** TRV-67 allows "at most the neutral answer of this document", which file 11 never defines, while TEL-31 allows no answer at all.
- **Ruling:** As written in TEL-31: « tout message d'une conversation non reliée est ignoré, sans réponse ni information ». The bot sends nothing to any conversation other than the linked one, refused codes and groups included; a refusal shows only on the settings screen (the code's expiry, a "new code" action) and in the activity journal. TRV-67's "at most" covers sending nothing.
- **Why:** file 11 owns the bot's behavior, and no reply discloses nothing.
- **Owner review:** no

## CL-TEL-07 — The daily cap

- **Affects:** TEL-16, TEL-22, TEL-33, TEL-34, CA-TEL-17
- **Problem:** TEL-22 does not say what counts toward the cap, what becomes of the messages suppressed after it, which status they take, or what the « plafond atteint » message says.
- **Ruling:**
  - Every Telegram message actually sent counts once — a digest counts once — service messages included, except the link confirmation, which is always sent and never counted, and the cap message itself. The day runs from 00:00 to 24:00 in the owner's zone.
  - When a message would be sent after the cap is reached, the app sends the cap message instead, once that day. That message and every later one that day, urgent ones included, take the status « abandonné », with "daily cap" as the reason in the activity journal, and are never sent later; their facts stay in the app (TEL-02).
  - The cap message: first line "Egoscope · " and the cap label; then the number of messages sent that day, that nothing more will be sent before 00:00 of the next day in the owner's zone, and that everything stays in the app; a link to the home screen. It leaves when the message it replaces would have left.
  - A notice to a chat that is no longer linked (TEL-30), held back by the daily cap, is abandoned with the reason "daily cap" and brings no cap message; the cap message goes to the linked chat, in place of the first message that this chat would have received after the cap. As built: `sendCountedNotice` (`src/lib/notifications/link-messages.ts`) writes the notice `discarded` with the reason `daily_cap` when `decision !== 'send'`, and `capOfDay` passes `capMessageExists: true` to `capDecision`, so that a notice is never the message that the cap message replaces.
- **Why:** the cap guards against a runaway, and carrying the backlog to the next day would restart it.
- **Owner review:** yes

## CL-TEL-08 — An incident's end message waits for the recurrence window

- **Affects:** TEL-15, TEL-24, CA-TEL-16
- **Problem:** an incident that restarts within 6 hours is not notified again, but its end message may already be out, leaving the owner to believe it is resolved.
- **Ruling:** the end message of a notified incident is sent only once the incident has stayed closed for the incident recurrence window (default 6 hours). If an incident of the same kind and the same object opens again within that delay, neither an end message nor a new start message is sent, and the reminder cycle goes on from the first start. The end message gives the whole interruption, from the first start to the final end. Quiet hours and the « fin d'incident » sub-option apply as usual.
- **Why:** a "resolved" message followed by silence during a new outage would mislead; a late end message misleads no one.
- **Owner review:** yes

## CL-TEL-09 — Deleting messages after a withdrawal without keeping a trace

- **Affects:** TEL-17, TEL-38, H-TEL-04, DSN-27, DSN-28, DSN-29, IHM-68, TRV-41; CL-ALE-16, CL-TRV-06 (file 09 and 14 rulings)
- **Problem:** TEL-38 deletes the messages that mention a withdrawn event and points out those Telegram no longer lets the app delete, while the message text is erased with the event (DSN-27) and nothing may designate the event afterwards (DSN-29); the message data lacks Telegram's message identifier, and digests that also mention other facts are not addressed, nor is the order that lets a stopped withdrawal resume.
- **Ruling:**
  - Each sent message keeps its chat identifier and Telegram's message identifier; both are erased with its text.
  - Before confirmation, the withdrawal screen states how many messages already sent mention the event, as a number only, and that Telegram may refuse to delete older ones.
  - On confirmation, in this order, which lets a stopped withdrawal resume:
    1. a first committed step abandons the messages about the event not yet sent, so that none of them can be sent, and reads the identifiers of the sent messages whose facts include the event — single message, digest or catch-up;
    2. outside any database transaction, since no outside call runs inside one but a message's own send, the app asks Telegram once to delete each of them in the chat it was sent to, whatever its age and even in a chat no longer linked;
    3. the erasure's transaction then erases the event's data, the abandoned messages and the text and identifiers of every sent one, whatever Telegram answered, and their activity-journal entries lose their mention of the event (TRV-41);
    4. the result screen is built from memory.
  - The messages about the event also include those whose fact is an update entry that the erasure deletes from a sheet it initializes again, which trace the sheet's production for the event, or with the expected games that the event's moved reference date gave (CL-ALE-16).
  - A fact about the event still pending at step 1 can give a message that is sent before step 3. Step 1 passes the identifiers of the sent messages it read to the erasure, which compares the sent messages about the event with them: if the erasure's transaction finds one that is not among them, it commits nothing, and the withdrawal starts again at step 1, which reads it: the app never forgets a sent message before Telegram has been asked to delete it. Each fact gives at most one message (TEL-17), so the restarts end. A player-data deletion and an erasure by requalification or split, which take the same steps, start again at their own step 1 the same way.
  - A restore's re-application of the withdrawal ledger (CL-TRV-06) has no step 1 and asks Telegram nothing: the sent messages about an event it withdraws again or a player it deletes again, which the backup brought back, are erased with them, without that check.
  - If the process stops after step 1 or 2, the event still exists and the owner withdraws it again; on that second attempt, a message Telegram no longer finds counts as deleted.
  - A digest is deleted whole; its other facts stay in the app (TEL-02) and are not sent again.
  - The screen shown right after the withdrawal gives the number of messages deleted and, for each message Telegram refused or that could not be reached, its send date and time with the zone and whether it was a digest. That list is computed during the withdrawal, shown on that screen only, never stored, and gone when the owner leaves the screen.
- **Why:** the owner learns where to delete by hand at the only moment it is allowed, and nothing outlives the withdrawal but the counter and the keyed fingerprint (ADR 0017), besides the accepted residual limits of CL-SEN-18, CL-SUI-17 and CL-ALE-16.
- **Owner review:** yes

## CL-TEL-10 — Detection-born proposals and intimate subjects

- **Affects:** TEL-06, TEL-14, DSN-35, TAX-01, TAX-18
- **Problem:** TEL-14 sends a proposed type's name and definition in clear, while TEL-06 and DSN-35 protect types marked « sujet intime »; nothing says whether a detection-born proposal can carry that mark before it is notified.
- **Ruling:** As written: DSN-35 protects « un type dont la fiche porte la mention « sujet intime » »; a detection-born proposal is created without that mark, which only the owner sets on a sheet (TAX-01), so TEL-14 sends its suggested name and one-sentence definition, both already held to file 13's wording rules (DET-21, CL-DET-18). The first line stays "Egoscope · " and the new-type label, with no subject. Facts of the intimate candidate types (bereavement, racism suffered) match their existing entries and create no new proposal (TAX-18).
- **Why:** the protection follows the sheet's mark, and the texts sent are already checked.
- **Owner review:** no

## CL-TEL-11 — Alerts beyond the grouping threshold, digest titles and order

- **Affects:** TEL-13, TEL-19, TEL-20, TEL-21
- **Problem:** beyond the threshold, alerts "are grouped too" — with the pass's other facts or on their own? — and no title is given for an ordinary pass digest.
- **Ruling:**
  - A pass sends its alerts one by one when it produces no more than the threshold (default 3); beyond it, every alert of the pass joins the pass's single digest. Urgent messages still leave alone (TEL-21).
  - A pass digest's first line is "Egoscope · " followed by the digest label, the pass's task name and its start date and time; a digest holding only tracked-game results is titled as the TEL-13 example ("Results of n tracked games"); the end-of-quiet-hours digest keeps its own title (TEL-20).
  - Lines come in this order: alerts and alert updates, backtest requests and reminders, tracked-game results, type proposals, incidents; within each kind, the nearest game first, then creation order. The first 10 lines are detailed (TEL-19).
  - As built: the grouping threshold counts the pass's alerts, urgent ones included; alert updates group like the other messages, neither counting toward the threshold nor leaving alone as the alerts within it do; beyond the threshold the urgent alerts still leave alone; a pass that leaves a single message to group sends it alone, even beyond the threshold, so that a pass of 4 alerts and nothing else, 3 of them urgent, sends 4 messages and no digest of one. "The nearest game first" sorts by the earliest tip-off, a fact with no game after those with one, equal facts in the order they came in. Alerts with alert updates, backtest requests with deadline changes and reminders, and incidents each form one rank, and the export reminder ranks with the incidents. Urgency (TEL-21) holds only during quiet hours. The code is `groupPass`, `digestLines` and `isUrgent` (`src/lib/notifications/restraint.ts`).
- **Why:** one digest per pass is TEL-19's rule, and the order puts first what may matter before a game.
- **Owner review:** no

## CL-TEL-12 — Catch-up after failed messages

- **Affects:** TEL-16, TEL-19, TEL-20, TEL-21, TEL-23, TEL-35, TEL-36, edge case « Telegram indisponible plusieurs heures », CA-TEL-14
- **Problem:** TEL-36 starts the catch-up "as soon as a send succeeds again", but once retries are exhausted nothing makes the app try again, and neither the catch-up's content nor its place against quiet hours is given.
- **Ruling:**
  - While at least one message is « en échec » and a conversation is linked, the notification task tries to send the catch-up at most once per catch-up interval (new parameter, default 60 minutes), and right after any other send succeeds.
  - The catch-up is a service message and never urgent: during quiet hours it waits for their end and leaves just before the quiet-hours digest, each fact appearing in one of the two only. During quiet hours a failed message that is still urgent (TEL-21) is retried alone, as urgent, at the same interval.
  - Content: first line "Egoscope · " and the catch-up label; the period, from the first failed attempt of the oldest message covered to the moment of sending, with the zone; one line and one link per fact still current after TEL-23's check, at most 10 detailed and the rest summarized with a link to the home screen (TEL-19), a fact whose game has started carrying « après le coup d'envoi »; a last link to the home screen.
  - The messages covered take the status « regroupé », pointing to the catch-up; those no longer current take « abandonné ».
  - The home-screen banner of TEL-36 stays until the catch-up is sent or no message is left « en échec ».
  - As built: a rate limit counts as a failure like any other, the wait after the n-th failure being the longer of the n-th interval and Telegram's `retry_after`. The catch-up is due at its creation when it has never failed, after a failure one interval later or at the last other success when that success came after the failure, never before now, and during quiet hours at their end, the instant of the quiet-hours digest. The code is `nextAttempt` and `catchUpDueAt` (`src/lib/notifications/restraint.ts`).
- **Why:** without a probe a quiet day would delay the catch-up indefinitely; quiet hours and urgency keep their meaning.
- **Owner review:** no

## CL-TEL-13 — An alert whose profile values arrive after tip-off

- **Affects:** TEL-11, TEL-21, TEL-23, ALE-05, ALE-24
- **Problem:** for a sheet produced while its profile was being computed, the message waits for the values (TEL-11); if the game starts first, whether it is still sent is not said.
- **Ruling:** the message is composed when the values enter the sheet, even after tip-off; it then carries the « tardive » mark (ALE-24, CL-ALE-04), is never urgent and leaves with the next digest or alone, per TEL-19. If the values never enter, no alert message is sent and the sheet stays visible in the app.
- **Why:** TEL-11 notifies late sheets too, and the owner still learns the profile.
- **Owner review:** no

## CL-TEL-14 — Messages too long for Telegram

- **Affects:** edge case « Message trop long pour Telegram », TEL-19
- **Problem:** the edge case gives the method but not the limit.
- **Ruling:**
  - Every message's text is at most 4,096 characters, Telegram's limit for a text message, counted on the stored text with its markup (`text.length`, never fewer than what Postgres or Telegram counts). The constant stays a constant of the transport, recorded in its service sheet, and not a setting.
  - An alert or an alert update details at most `notifications.maxDetailedFacts` events and as many sections, then one line "and {n} more on the sheet", one count for the events and sections left out; the message's link to the sheet is where the rest is read. To fit the limit, the message drops events down to one, then sections down to one.
  - An incident's affected line names the subjects that fit and counts the others: "Affected: {subjects}, and {n} more."
  - A digest keeps whole fact lines: to fit the limit, it drops them from the end and counts them in its line "and {n} more", linked to Home (TEL-19).
  - No text is cut inside a line.
  - When one event or one section is over the limit on its own, the limit wins: a line can pass 4,096 characters only through a name thousands of characters long, and the caps on the lengths of names close that case at its source; an incident's affected line keeps at least one subject whole. "No text is cut inside a line" stays.
  - Not in the code on `main`: F-followups-name-lengths, a task to come, caps the lengths of names.
  - The code is `alertMessage`, `digest` and the incident's affected line in `src/lib/notifications/templates/`.
- **Why:** the edge case gives the method and the transport the number. An alert's remainder is read through its link to the sheet rather than the edge case's « lien vers l'accueil », since the sheet holds every event and section that the alert leaves out.
- **Owner review:** no

## CL-TEL-15 — Language of the messages

- **Affects:** TEL-04, TEL-05, H-11; ADR 0010
- **Problem:** TEL-04 and TEL-05 require French messages and a fixed French closing line.
- **Ruling:** As written in ADR 0010 and the register rows TEL-04 and TEL-05: messages are in English, with the date rules of TEL-04 in the English format, and the closing line and the restricted word « pronostic » take their glossary equivalents; names and article titles stay as published.
- **Why:** the owner's decision overrides H-11.
- **Owner review:** no

## CL-TEL-16 — A tracked result for a player with no backtest shows profile values too

- **Affects:** TEL-13, CA-TEL-21
- **Problem:** the example's line for player D, who has no backtest, omits the new profile values TEL-13 requires.
- **Ruling:** TEL-13 wins: every result line gives the new profile values (mean gap, range, number of valid cases) and any change of verdict, with SEN-31's label below the threshold — for player D, in the glossary's words, "−0.35 over 1 valid case, range −2.35 to +1.65, inconclusive for this player (1 valid case of the 5 needed)". The "no backtest yet" mention applies only to researched types, never to calendar-derived ones (CL-TEL-21).
- **Why:** a requirement wins over an example.
- **Owner review:** no

## CL-TEL-17 — What is notified: incidents and warnings

- **Affects:** TEL-15, TEL-37, H-TEL-06, STA-37, STA-38, TRV-05, TRV-07, TRV-61, COL-42, COL-46, IHM-07; CL-STA-15 (file 07 ruling)
- **Problem:** TEL-15 cites TRV-05 only for a quota reached; whether the quota warning at 80 % and the other warnings are notified is not said, and the "Stats source format changed" incident of CL-STA-15 did not exist when TEL-15's list was written.
- **Ruling:** TEL-15's rules apply to these, and to nothing else:
  - the incidents TEL-15 names: "Press source down" and "Collection impossible" (COL-41, COL-44), "Quota reached" (DET-11, STA-39, TRV-05), "Stats source unavailable" (STA-37, STA-38), "Task not run" (TRV-31), "Backup failed" (TRV-50), and "Logins refused" (TRV-61), a security incident (TEL-15, H-TEL-06, IHM-07);
  - "Stats source format changed" (CL-STA-15), notified like "Stats source unavailable";
  - the "Silent press source" warning (COL-42) and the "Export reminder" (TRV-54), one message per reminder (H-TEL-07).

  The quota warning at 80 % (TRV-05), the database-volume warning (TRV-07) and the "Add a collection time" warning (COL-46) are not notified; they show on the status screen and in the activity journal. "Telegram link broken" shows only on Home and in the to-do list (TEL-37).

- **Why:** TEL-15 names the incidents and the two warnings that follow its rules. For the owner, a format change is the same situation as an unavailable source — statistics no longer arrive — and it lasts until the adapter is fixed, so it cannot wait for the next visit to the app; TEL-15's list was written before that incident existed.
- **Owner review:** yes — "Stats source format changed", which no French list names, is notified on Telegram.

## CL-TEL-18 — The « échéance modifiée » message

- **Affects:** TEL-09, TEL-17, TEL-21, BKT-07, BKT-18
- **Problem:** TEL-09 names a « échéance modifiée » message without an example or a list of contents.
- **Ruling:** it is sent when file 05 attaches a new detected event to a request and the request's deadline (BKT-18) changes. Contents:
  - first line as TEL-09's, the deadline-changed label following the player;
  - « pas encore de backtest »; the new event's type and source (outlet, date, time and zone), or « événement sensible » (TEL-06);
  - the new deadline (expected game's date, time and zone, its US date when it differs, opponent, time remaining) and, on one line, the previous deadline's date and time;
  - when the new event's type is not in the request, that updating the request would include it (BKT-07); that the prompt is ready; TEL-09's sentence if tip-off has passed when it leaves;
  - a link to the request screen.
  - Category « demandes de backtest »; it can be urgent (TEL-21).
- **Why:** these are TEL-09's contents plus what changed, which TEL-12 also states for alerts.
- **Owner review:** no

## CL-TEL-19 — The test message

- **Affects:** TEL-16, TEL-22, TEL-25, TEL-29, TEL-32, TRV-47
- **Problem:** "a test message can be requested at any time", but its contents and sending conditions are not given.
- **Ruling:** the notification settings offer it while a conversation is linked, and the installation check can send it (TRV-47). Contents: first line "Egoscope · " and the test label; one line saying it is a test and that notifications reach this conversation, with the date and time of sending and the zone; a link to the notification settings. It leaves at once, during quiet hours too, since the owner asked for it; it is not sent when the master switch is off (TEL-16) or the daily cap is reached (TEL-22), and the screen says why. It counts toward the cap and is never retried: the settings screen shows "sent" or the failure's reason.
  - A test message that fails leaves a journal entry with its reason and no message in the list: it is never retried, never joins the catch-up (CL-TEL-12) and never raises the banner of Home (TEL-36); a test message leaves a row only when it is sent.
  - Not in the code on `main`: AT-notify-delivery (issue #221) builds it.
- **Why:** a test must answer now; a retry minutes later would answer nothing, and a failed test is the owner's own question, answered on the screen that asked it, not a message the app owes him.
- **Owner review:** yes — should a test message that fails leave only a journal entry, with no row in the list of messages, no retry, no catch-up and no banner on Home? The other choice keeps it in the list as « en échec », where the catch-up and the banner of TEL-36 take it up.

## CL-TEL-20 — Master switch, unlinking and pending messages

- **Affects:** TEL-25, TEL-26, TEL-30, TEL-36, TEL-37
- **Problem:** nothing says what becomes of messages waiting, deferred or failed when the owner suspends notifications or unlinks, nor after a broken link is relinked.
- **Ruling:** turning the master switch off, or unlinking, abandons every message not yet sent — to send, deferred, being retried or failed — and nothing is sent for them later (TEL-25). Linking a new conversation in place of the old one sends the pending messages to the new one. After a definitive failure (TEL-37), unsent messages become « en échec »; once a conversation is linked again, the catch-up (CL-TEL-12) covers those still current.
  - Turning the master switch or a category off abandons the messages not yet sent at that very moment, through one operation called in the transaction of the change and first in each dispatch run: turning it back on before the next run sends none of them.
  - Two limits: the master switch turned off keeps the link confirmation, and a category or a sub-option turned off abandons only its own messages, so that the digests, the catch-up and the service messages, which have no category, stay.
  - As built (AT-notify-dispatch, #851): `discardRefused(tx)` of `src/lib/notifications/dispatch-discards.ts`, which `dispatch` calls first in each run, discards the messages to send, deferred or failed (`discardUnsent`): with `notifications.enabled` off, every one but the link confirmation (`ne(kind, 'link_confirmation')`), as `notifications_suspended`; otherwise those whose category or sub-option is off (`!isOn(params, each)`, and the alerts of an inconclusive verdict when their sub-option is off), as `category_disabled`. `unlink` of `linking.ts` discards them all, as `unlinked`.
  - Not in the code on `main`: AT-settings-notifications-screen (issue #295) calls `discardRefused` in the transaction of the change, and AT-notification-dispatch-task (issue #287) calls `dispatch`, which nothing calls yet.
- **Why:** this is the rule TEL-26 gives for a disabled category, while a broken link is a failure the owner did not choose; abandoning at the change itself keeps a switch turned off and on again between two runs from sending what the owner silenced.
- **Owner review:** yes — should turning the master switch or a category off abandon at that very moment the messages not yet sent, so that turning it back on before the next run sends none of them? The other choice abandons only what the next dispatch run finds still switched off.

## CL-TEL-21 — Calendar-derived events in messages

- **Affects:** TEL-06, TEL-11, TEL-12, TEL-13, TEL-18; open point 1 of ADR 0015
- **Problem:** the catalog designates an event by player, type and press source, and the Telegram flow of an upcoming calendar-derived event is left open by ADR 0015.
- **Ruling:**
  - The alert of a sheet holding a calendar-derived event (CL-ALE-13) follows TEL-11, designating that event by player and type name and, in place of a source, "from the calendar" with the derived game; every other content of TEL-11 applies.
  - When such an event is deleted before tip-off (CL-TAX-19, CL-SUI-14) on a sheet already notified, an alert update (TEL-12) says in one or two lines that the event no longer applies and why, with the sheet's state, if this is known before the game's scheduled start; when the deletion follows the owner's own change, such as a corrected birthday, nothing is sent (TEL-18). The deletion follows the owner's own change when every need that the derivation request of its run holds came from an owner action, the request's `follows_owner_change` flag (events-and-cases.md §1.13); a regular run that drops such an event after the owner's change, before the full run it requested, sends the update: at most one message the owner could have guessed, never a lost one.
  - Tracked-game results follow TEL-13; the mention « pas encore de backtest : ce cas compte déjà dans son profil, qui ne repose que sur ses cas suivis » never applies to a calendar-derived type.
  - Since upcoming events come only from scheduled runs (CL-SUI-14), their alerts are notified like any other.
- **Why:** this completes ADR 0015's recommended flow without new message kinds.
- **Owner review:** yes

## CL-TEL-22 — The 23:00 pass inside quiet hours

- **Affects:** TEL-19, TEL-20, TEL-21; ADR 0019
- **Problem:** the default 23:00 pass starts when the default quiet hours (23:00 to 08:00) begin.
- **Ruling:** As written in ADR 0019's consequences: its messages about games that start before 08:00 leave as urgent (TEL-21), each alone; the others wait until 08:00 and leave in the quiet-hours digest. A message composed at 23:00 or later is inside the quiet period, whose start is included and end excluded.
- **Why:** the record states the consequence; the bounds make the 23:00 case testable.
- **Owner review:** no

## CL-TEL-23 — The one-time code in the "Open Telegram" link

- **Affects:** TEL-07, TEL-29, TEL-31, IHM-10
- **Problem:** TEL-07 and IHM-10 forbid secrets in links, while TEL-29 carries a one-time code in the "Open Telegram" button.
- **Ruling:** As written: TEL-29 says the code is « porté par le bouton « Ouvrir Telegram » »; TEL-07 and IHM-10 concern the return links to the app and its screens' addresses. The code is single-use, valid 15 minutes by default (the TEL-29 parameter), and its value is never written to the activity journal, refused attempts included (TEL-31).
  - Linking as built, no other ruling of this file ruling the link itself:
    - Without `TELEGRAM_WEBHOOK_SECRET`, linking writes no inbound filter: `writeFilter` (`src/lib/notifications/linking.ts`) returns when `filterDigests` of the same file answers null, which it does when `secret === undefined`, so the webhook refuses every request and polling reads the database.
    - A link confirmation whose first send fails, waits for the quota or cannot be written yet, without `APP_BASE_URL`, stays `to_send`, as the delivery expects it: `sendConfirmation` (`src/lib/notifications/link-messages.ts`) returns without a write when `!settingsUrl.ok` or `!sent.ok`, and marks it `sent` only where its status is still `to_send`.
    - The notice to a replaced chat (TEL-30) is written after its attempt, made a second time only when the quota held the first back and frees within a second, as sent or abandoned, never `to_send`: `sendUnlinkedNotice` (`link-messages.ts`) makes it again when `availableAt - now() <= NOTICE_WAIT_MAX_MS`, then writes it `discarded` with the reason `unlinked` when it is still held back or Telegram refused it; held back by the daily cap, it is abandoned as CL-TEL-07 says.
- **Why:** the code is the linking mechanism itself, short-lived and single-use; the confirmation is the one message the owner waits for, so the delivery takes it over, while the notice goes to a chat that the delivery no longer serves.
- **Owner review:** no

## CL-TEL-24 — Quiet hours on the nights the clocks change

- **Affects:** TEL-20, TEL-21; CL-TRV-18
- **Problem:** quiet hours (TEL-20) run between two wall-clock times; on the night the clocks go back a time can occur twice, and on the night they go forward a time can be skipped. CL-TRV-18 settles this for the configured times of tasks only.
- **Ruling:**
  - Each bound of quiet hours is the instant of its wall-clock time on that night in the owner's time zone. A bound that occurs twice takes its first occurrence; a bound that does not exist takes the first instant after the gap, as CL-TRV-18 rules for the configured times.
  - Example: with quiet hours from 23:00 to 02:30 in Paris on the night of 24 to 25 October 2026, they end at 00:30 UTC, the first 02:30; a message may then leave while the owner's clock reads 02:00 to 02:30 for the second time.
  - The code is `quietPeriodAt` (`src/lib/notifications/restraint.ts`), whose description states this rule.
- **Why:** one testable instant for each bound, by the rule of the configured times; the cost is less than an hour a year of messages sent while the owner's clock shows a time inside the quiet hours: half an hour in the example, 59 minutes for quiet hours that end at 02:59 in Paris, whose first occurrence is 00:59 UTC, while the clock reads 02:00 to 02:59 again from 01:00 to 01:59 UTC.
- **Owner review:** yes — on the night the clocks go back, quiet hours that end in the repeated hour end at its first occurrence, so messages may leave while the clock reads that hour for the second time.

## CL-TEL-25 — An approximately dated source

- **Affects:** COL-20, COL-21, COL-22, TEL-06, TEL-11; CL-TEL-03
- **Problem:** the retained instant of an approximately dated source is the latest instant compatible with what the feed says (COL-21), never later than its first collection (COL-22), so for an owner east of the outlet its day can be the day after the one the article prints.
- **Ruling:**
  - A message writes such a source as a bound, "no later than" its full date in the owner's zone, with no clock time, in a sentence of its own with its glossary row.
  - An exactly dated source and an undated one are written as before.
  - The data model does not change and stores no date as the feed printed it.
  - The code is `designation` (`src/lib/notifications/templates/text.ts`), with the sentence `notifications.reportedNoLaterThan`.
- **Why:** the stored instant is an upper bound, and a bound written as such is true in every zone.
- **Owner review:** no

## CL-TEL-26 — The title of the quiet-hours digest

- **Affects:** TEL-20, TEL-21; CL-TEL-03, CL-IHM-04
- **Problem:** the title "Egoscope · During quiet hours (23:00 – 08:00)" holds two clock times without a zone, while CL-IHM-04 and CL-TEL-03 name the zone after a clock time.
- **Ruling:** the title stays as the domain model's §5 writes it, without a zone: the two times are the bounds of the owner's own daily setting, which TEL-20 defines in the owner's zone, not an instant.
- **Why:** the letter of CL-TEL-03 is "every date with a clock time", and the specification's example writes the title so.
- **Owner review:** no

## CL-TEL-27 — A thing said once

- **Affects:** TEL-08, TEL-11, ALE-14, ALE-16, ALE-24
- **Problem:** a late alert says "late sheet" and "type not covered" twice, in the caveats line (ALE-16) and on lines of their own (TEL-11, ALE-14).
- **Ruling:**
  - The caveats line lists the titles of every caveat of the sheet except "late sheet" and "type not covered", which the message writes on lines of their own: the late mark of TEL-11, and the uncovered type with its supplementary request (ALE-14).
  - The code is the caveats line of `alertMessage` (`src/lib/notifications/templates/alerts.ts`).
- **Why:** TEL-08 asks for short messages, and a thing said twice is longer and no clearer.
- **Owner review:** no

## CL-TEL-28 — Incident cycles and their reminders

- **Affects:** TEL-10, TEL-15, H-TEL-03; CL-TEL-08
- **Problem:** TEL-15 reminds of an incident that lasts and TEL-10 of a request before its deadline, without saying which incidents form one cycle, from when reminders count, or what a request created late gets.
- **Ruling:**
  - The subject of an incident cycle is `(kind, cause_key)` as `incidents` stores it, as the Home screen tells incidents apart, so Telegram says the same as the screen.
  - Reminder k of a cycle is due at its first opening plus k × `notifications.incidentReminderDays` of 24 hours; reminders follow only a start that was sent, and their numbering continues after a reopening within the cycle.
  - A request created, or whose deadline moved, inside the lead window of TEL-10 is reminded at once.
  - As built, by the internal functions of `src/lib/notifications/reminders.ts`, `dueDeadlineReminders`, `dueIncidentReminders`, `incidentFactMessages` and `nextReminderAt`, which register no task and write nothing, the cycles being those of `readCycles` (`src/lib/notifications/incident-cycles.ts`):
    1. A reminder whose instant falls while every incident of the cycle is closed is never given (`cycleReminder`: `isOpenAt(cycle, dueAt)`), and after a reopening the next reminder takes the next number due (`Math.floor((at - startedAt) / periodMs)`).
    2. A cycle ends when the end message of its last closing has left, sent or grouped into a digest or a catch-up that was sent (`wasSent(facts, row, 'incident_end')`): an incident of its subject that opens afterwards starts a new cycle, whatever its `opened_at`, so a back-dated opening (CA-TRV-14) does not join the old cycle, with one exception: one back-dated before the opening of the incident whose end left joins it, an order that no writer gives today.
    3. An incident that opens before its subject's cycle has stayed closed `notifications.incidentRecurrenceGraceHours` since its latest closing continues the cycle, and one that opens exactly at the end of that window starts a new one (`doesContinue` of `incident-cycles.ts`: `row.openedAt.getTime() < chain.reach && (chain.endedAt === null || closingOf(row) <= chain.endedAt)`, where `chain.reach` is the latest closing of the cycle, plus the grace, and `chain.endedAt` the closing of the incident whose end message left, null while none has); the cycles are worked out again with the grace in force at each read (`readCycles`).
    4. The deadline game is read through `requestsToDo(db, at)` of `@/lib/backtests`, a game whose time is to be determined counting from its deemed start (CL-BKT-24); only a request born of a detection whose deadline is a game gets one (`reminderOf`: `request.origin === 'from_detection'` and `deadline.kind === 'game'`).
    5. Nothing is given while no message may be created at the read (`canNotify`: the chat unlinked, the master switch or the category off), and a reminder whose due instant fell while a switch it needs was off is never given (`keepHeard`, CL-TEL-33).
- **Why:** one subject for the screen and the message, and a reminder schedule that a reopening does not reset.
- **Owner review:** no

## CL-TEL-29 — Composing an alert whose profile is pending

- **Affects:** TEL-11, ALE-05; CL-TEL-13, CL-DET-18
- **Problem:** TEL-11 sends the message of a sheet produced before its profile was computed once the values come in (CL-TEL-13), but nothing says what the composition does when it is asked for such a sheet before then, nor how a sheet whose sections are only uncovered or incomplete is composed.
- **Ruling:**
  - The composition refuses an alert, with the expected failure `profile_pending`, only while the initial section's values are not in, and writes nothing; a later section that is still pending is written "Profile being computed". The message is composed when the initial section's values enter the sheet (CL-TEL-13).
  - A sheet whose sections are only uncovered or incomplete is composed normally.
  - The stored mention "text not kept" equals `notifications.textNotKept` (CL-DET-18).
  - As built (AT-notify-compose, #816): `composeAlert` of `src/lib/notifications/compose-alerts.ts` answers `profile_pending` while any section of the sheet is pending (`sheet.sections.some((section) => section.profileState === 'pending')`), a later one included, and `composeMembers` of `compose-digests.ts` then refuses the digest that groups the alert; the composition only reads.
  - Not in the code on `main`: F-followups-alert-pending-section, a task to come, narrows the refusal to the initial section.
- **Why:** an alert without its profile would announce nothing that TEL-11 asks for, while an uncovered or incomplete section is the profile as it stands and says so; the alert fact follows the initial section's values alone (CL-ALE-28), so a refusal for a later section would keep the alert from ever being composed.
- **Owner review:** yes — should the composition refuse an alert only while its initial section is pending, writing a later pending section as being computed? The other choice refuses it while any section is pending.

## CL-TEL-30 — A calendar event that is dropped

- **Affects:** TEL-38, TEL-19, TEL-36; CL-TEL-12, CL-ALE-13
- **Problem:** TEL-38 abandons the pending messages about an event that is dropped, but a pending digest or catch-up holds that event beside others, and `domain-model/notifications.md` §1.8 says only that the unsent messages naming it are discarded.
- **Ruling:**
  - When a calendar-derived event is dropped, only the pending single messages about it are discarded, and the rows that tie it to messages are deleted (CL-TEL-31).
  - A pending digest or catch-up goes out without the line about that event.
  - As built (AT-notify-event-references, #845): `onCalendarEventDropped` of `src/lib/notifications/calendar-drop.ts` locks the rows that tie the event to messages (`lockEventRows`), discards as moot through `discardAsMoot` the messages they name that are still pending and are no digest or catch-up (`PENDING.has(status) && !GROUPING_KINDS.has(kind)` in `src/lib/notifications/event-messages.ts`), then deletes every row of `notification_message_events` that names the event; a sent message keeps its text.
  - Not in the code on `main`: the reaction is not called yet, since `LOT_2_REACTIONS` of `src/lib/tasks/calendar-derivation.ts` is empty and its `notifications` slot is a comment; SS-tasks-lot2-wiring (issue #281) fills it.
- **Why:** the other facts of a digest or a catch-up are still owed to the owner, and the line about the dropped event is the only part that TEL-38 abandons.
- **Owner review:** yes — should a pending digest or catch-up still go out, without the line about a dropped event? The other choice discards the whole digest or catch-up.

## CL-TEL-31 — The messages an event is tied to

- **Affects:** TEL-38, TEL-19, TEL-36, DSN-28; CL-TEL-09, CL-TEL-12, CL-DSN-19
- **Problem:** a withdrawal counts and deletes the messages about an event (CL-TEL-09, CL-DSN-19), and a dropped event abandons them (CL-TEL-30), but `domain-model/notifications.md` §1.5 does not say which messages carry a tie to the event: an alert, its updates, the digest that grouped one of them, the catch-up.
- **Ruling:**
  - An event is tied to the alert about it, to that alert's updates, to the digest that grouped one of them and, when a first send failed, to the catch-up message.
  - A message grouped into a digest and never sent alone gets no tie of its own: the digest carries it. A message grouped into the pass digest at its creation is written without event ties; a deferred message that the release groups has its ties moved to the digest, or deleted where the digest already names the event (`notification_message_events_uq`). As built (AT-notify-dispatch, #851): `writeEvents` of `src/lib/notifications/dispatch-write.ts` writes the ties of a message that the pass digest groups on the digest alone (`grouped.has(id) ? grouping.digestId : id`), and `moveEvents` of `dispatch-release.ts` repoints to the quiet-hours digest one tie per event of the messages it groups and deletes the others.
  - A withdrawal follows these ties to delete or count the messages about an event.
  - As built (AT-notify-event-references, #845), the ties of an event that joins a sheet and of a merge, each in the caller's transaction:
    - `addEventToPendingMessages(tx, sheetId, eventId)` of `src/lib/notifications/message-references.ts` locks the sheet's alert, its updates, the digests that grouped one of them and the pending catch-up, and ties the event to those still pending, the catch-up only when one of the others failed (`kind !== CATCH_UP || hasFailed`); a row that exists is kept;
    - `moveEventReferences(tx, fromEventId, intoEventId)` of the same file repoints each row of the absorbed event to the kept one, or deletes it where its message already names the kept event, and refuses `same_event` and `event_not_found` before it writes.
  - Not in the code on `main`: no module outside `src/lib/notifications/` reads `notification_message_events`, the test factories of `@/lib/testing` apart, so a withdrawal does not follow these ties yet; AT-notify-event-messages (issue #240) builds it.
- **Why:** the ties name exactly the messages that reached the conversation with the event in them, which are the ones a withdrawal counts and deletes.
- **Owner review:** yes — should a message grouped into a digest and never sent alone get no tie of its own, the digest carrying it? The other choice ties every message, grouped ones included.

## CL-TEL-32 — The urgency of a game whose time is to be determined

- **Affects:** TEL-21, STA-31; CL-BKT-24, CL-ALE-23, CL-STA-14
- **Problem:** TEL-21 makes a message urgent when its game starts before the end of the quiet hours, but a game whose time is to be determined has no start time to compare.
- **Ruling:**
  - For urgency, as CL-BKT-24 counts a deadline, such a game counts as started from 00:00 US Eastern of its day (STA-31, CL-ALE-23).
  - As built (AT-notify-dispatch, #851): `tipOffsOf` of `src/lib/notifications/dispatch-write.ts` gives `isUrgent` that start (`row.isStartTimeTbd ? gameDayStart(gameDay(start)) : start`), and `isUrgent` of `restraint.ts` asks that it be still to come and before the end of the quiet hours (`context.at < tipOff && tipOff < period.end`): a message written once that day has begun in US Eastern time is therefore not urgent.
- **Why:** one start for every rule that needs one, the earliest instant the game can start, so that no message about it waits past its start.
- **Owner review:** no

## CL-TEL-33 — Switches turned off silence reminders and facts

- **Affects:** TEL-24, TEL-25, TEL-26, TEL-30; CL-TEL-20, CL-TEL-28
- **Problem:** TEL-24 and TEL-25 let the owner turn off all messages or a category of them. For the master switch, TEL-25 rules that nothing that happened during the suspension is sent once it is back on; but nothing says the same of a category switch or a sub-option (TEL-26 abandons only the deferred messages of a category turned off), nor at which instant a reminder or a fact is judged.
- **Ruling:**
  1. A reminder (incident, deadline, export) whose due instant fell while the master switch (TEL-25) or the switch of its category was off is never given: a reminder is given only when both were on at its due instant (`valueAt` of `@/lib/params`) and are on now; a skipped reminder is never given later, and the next one of its subject is the next of its cadence.
  2. A sub-option counts as its category.
  3. A deadline reminder is judged at the later of its `dueAt` and the request's `createdAt` (CL-TEL-28); a deadline moved inside the lead is judged at its `dueAt`, a known limit.
  4. A fact emitted while the master switch (TEL-25), its category or its sub-option was off creates no message, whenever the dispatch consumes it.
  5. An incident or deadline reminder that came due while no chat was linked, after a broken link or after the owner's own unlink, stays due and is given once a chat is linked again, if still current: with no chat linked there is nowhere to send, which is not the owner saying that the message is unwanted, as a switch turned off is; CL-TEL-20 abandons the messages that were pending at the unlink and says nothing of a reminder whose instant comes later, for which no message existed. An export reminder is born of a fact, which the dispatch consumes while no chat is linked (TEL-28), so it is not given later.
  - As built (AT-notify-dispatch, #851), in `src/lib/notifications/switches.ts`: `canNotify` asks for a linked chat, the master switch and the category on now; `keepHeard` keeps a message only when each switch it needs (`switchesOf`: the master switch, its category, its sub-option) was on at the instant it is judged at, read with `valueAt` for a switch changed since. `reminders.ts` calls both for the reminders, judging a deadline reminder at `Math.max(dueAt, createdAt)`, and `writeDrafts` of `dispatch-write.ts` calls `keepHeard` for the facts, judged at the instant they were recorded, after it has left out those whose switches are off now (`isOn`).
- **Why:** a switch turned off says that the owner wants none of these messages for that time, and giving them all at once when it is turned back on would send a burst of stale news; a chat that is not linked, whether the link broke or the owner unlinked it, only leaves nowhere to send, which says nothing of the messages the owner wants, so an incident or deadline reminder that came due meanwhile is still owed, while the messages pending at the unlink stay abandoned (CL-TEL-20).
- **Owner review:** yes — TEL-25 already settles the master switch: should a reminder or a fact whose instant fell while the switch of its category or a sub-option alone was off never be given, even once that switch is back on? And should an incident or deadline reminder that came due while the owner had unlinked the chat be given once a chat is linked again, as after a broken link? The other choice treats the unlink as the master switch and gives none.

## CL-TEL-34 — What an inbound update does

- **Affects:** TEL-03, TEL-31, TEL-37; CL-TRV-21, CL-TRV-25; record 0024
- **Problem:** TEL-31 ignores the updates of strangers, and the application receives updates by a webhook or by polling (record 0024, not TEL-37, which is the permanent failure of a delivery), but nothing says what an update from the linked chat itself does, what the removal of the bot does, which updates are claimed, nor how the webhook route answers a call it refuses.
- **Ruling:**
  1. A third kind of update, `blocked`, is the bot removed from a chat (`my_chat_member` with the status `kicked`) with a readable chat; the link break it causes is written once, in `src/lib/notifications/link-break.ts`, which the delivery also calls.
  2. The linked chat's own ordinary updates journal nothing (TEL-03); an update from another chat is the stranger's update of TEL-31 (CL-TRV-21).
  3. On the polling path every update read is claimed, inside the transaction of `confirmChatLink` when it links; an update with no readable chat is claimed and nothing else.
  4. The webhook route answers 404 while Lot 2 is inactive, then 401 to a call without Telegram's secret (`verifyWebhookSecret`), counted nowhere, then 200 to any other call, and handles the update with `handleInbound` inside `after()`: it opens no database for a refused call, writes no journal entry, requests no run and logs neither a header nor the body. A refused call leaves no attempt recorded, unlike a refused tick; a body that is no update gets its 200 and one warning log line without its content, and nothing handles it.
  5. A definitive failure of a delivery (`unauthorized`, `bot_deactivated`) journals its failed call (CL-TRV-31) before the link breaks through `breakLink`.
  - The linked chat is `telegram_links.chat_id`, which a row holds exactly while the link is `linked` or `broken` (`telegram_links_chat_check`), so the updates of a chat whose link broke are still its own.
  - As built (AT-notify-inbound, #842):
    - `src/lib/telegram/inbound.ts` reads a change of the bot's membership to `kicked` in a chat it can read as the kind `blocked`;
    - `processUpdate(db, bot, update)` of `src/lib/notifications/inbound.ts` claims the update first, in the transaction that handles it (`claimOf`: one conditional write of `last_update_id` and `last_update_at`, refused for an update at or below the last one handled while that one is less than 24 hours old); a `/start <code>` goes to `confirmChatLink`, which runs the claim inside its own transaction; `readClaimed` then gives `no_chat` for an update without a readable chat, breaks the link through `breakLink(tx, at)` of `src/lib/notifications/link-break.ts` when the linked chat sends `blocked`, journals nothing for any other update of the linked chat, and journals `telegram_update_ignored` with the kind of conversation for another chat's update;
    - `handleInbound(bot, update, at)` of the same file, for the webhook, returns at once for an update without a readable chat (`chat === null`), which opens nothing and is not counted, while the database path claims such an update and does nothing else; for any other update it opens the database only when the inbound filter says the update needs it (`requiresDatabase`: the linked chat, or a `/start` from a private chat with the pending code), and otherwise counts it without the database (`bumpCounter`, CL-TRV-25); a database that cannot be opened is logged, and the update is not counted; the bot calls of an update that opens the database end by a deadline of `WEBHOOK_CALL_BUDGET_MS` (240,000 ms) after the instant the route received it, with an abort signal (`AbortSignal.timeout`);
    - While the inbound filter or its key (`TELEGRAM_WEBHOOK_SECRET`) is missing or unreadable, `requiresDatabase` answers false for every update, so the linked chat's own update is counted as a stranger's and the next pass journals it (module map §1.9): on that path, point 2 does not hold.
  - As built for the polling path (AT-notify-polling, #889): `pollUpdates(db, bot)` of `src/lib/notifications/polling.ts` reads the updates in polling mode only (`link?.inboundMode === 'polling'`), ten calls at most (`MAX_CALLS_PER_PASS`), and hands each update read, in order, to `processUpdate`, which claims it (point 3).
  - As built for the webhook (AT-telegram-webhook, #892): `POST` of `src/app/api/telegram/webhook/route.ts` answers 404 when `!isLotActive(2)`, then 401 when the bot is not configured or `verifyWebhookSecret` refuses the header (`!access.ok || !access.bot.verifyWebhookSecret(…)`), before it reads the body; `parseUpdate` then tells an update from a body that is none.
  - Not in the code on `main`: AT-notify-delivery (issue #221) builds the delivery's call of `breakLink` and point (5), and AT-notification-dispatch-task (issue #287) the call of `pollUpdates` at the end of a pass.
- **Why:** the owner's own messages to the bot are not activity of the application, the removal of the bot breaks the link as a failed delivery does and in the same words, and a call that does not carry Telegram's secret is no update of Telegram's, so it never wakes the database nor fills the journal.
- **Owner review:** yes — should a webhook call without Telegram's secret be refused without being counted, and the linked chat's own messages journal nothing?

## CL-TEL-35 — Registering the webhook

- **Affects:** TEL-31, TEL-37; record 0024
- **Problem:** the application receives updates through a webhook (record 0024, its services table and its entry of 2026-11-13; TEL-37 is the permanent failure of a delivery and names no webhook), but nothing says what the registration reads from Telegram before it changes anything, when the stored mode changes, nor what happens when Telegram can never deliver.
- **Ruling:**
  - As built (F-telegram-webhook-registration, #840), by `registerWebhook` and `webhookStatus` of `src/lib/notifications/webhook.ts`:
    - the delivery error that Telegram reports is read before anything changes: `registerWebhook` calls `getWebhookInfo` first, and a read that gives no answer changes nothing;
    - a delivery error counts while Telegram still holds updates that it could not deliver, a last error and at least one pending update, and the webhook it holds is this installation's (`countingError`: `isThisWebhook && info.pendingUpdates > 0 ? info.lastError : null`), never by a date;
    - without the address (`APP_BASE_URL`) or the secret (`TELEGRAM_WEBHOOK_SECRET`), while a delivery error counts, or when Telegram refuses the webhook (`answer.value.kind === 'refused'`), the webhook is deleted and the mode is `polling`; otherwise `setWebhook` registers it and the mode is `webhook`;
    - the stored mode, `telegram_links.inbound_mode`, only follows what Telegram confirmed: `storeMode` runs after `deleteWebhook` or `setWebhook` answered, and a call that gives no answer leaves the mode as it was; the link row is created when missing (`onConflictDoUpdate`), and its `row_version` does not move;
    - `webhookStatus` gives the stored mode, `webhook` while no link row exists, with Telegram's last delivery error and whether it counts (`isCounted`), or why Telegram could not be asked;
    - no `service_call_failed` entry is written, every call going through `callBotForOwner` (CL-TRV-31).
  - Known limit, for the deployment guide: when Telegram can never deliver (a certificate it refuses), the owner's linking does not confirm; running the installation check then switches to polling, and "I tapped Start" confirms the link.
- **Why:** Telegram alone knows whether it delivers, so the stored mode follows its answers; an error that Telegram has since overcome, with nothing left pending, says nothing of the webhook as it stands.
- **Owner review:** yes — is it acceptable that, when Telegram can never deliver to the webhook, linking confirms only after the installation check switches to polling?

## Passed to the glossary

- Category names, the first-line labels of every catalog entry and of the service messages: link confirmation, test, catch-up, cap reached, quiet-hours digest, pass digest, "deadline changed", "urgent".
- Message statuses « à envoyer », « différé », « envoyé », « regroupé », « abandonné », « en échec »; link statuses « non reliée », « en attente de confirmation », « reliée depuis le… », « rompue ».
- The closing line « Mesure du passé, pas un pronostic. »; « après le coup d'envoi »; « événement sensible »; « pas encore de backtest : ce cas compte déjà dans son profil, qui ne repose que sur ses cas suivis »; « Cette conversation n'est plus reliée à Egoscope »; « Tout est dans l'application ».
- The new parameter "catch-up interval" (CL-TEL-12).

## Ruled elsewhere

- File 14, TRV-67: ruled by CL-TRV-21 — "at most the neutral answer" is no answer, as TEL-31 says (CL-TEL-06).
- File 13, DSN-28: ruled by CL-DSN-19 — the limits shown before a withdrawal include the number of Telegram messages concerned, counted as CL-TEL-09 says.
