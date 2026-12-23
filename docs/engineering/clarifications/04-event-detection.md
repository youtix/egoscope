# Clarifications — 04 Event detection

Rulings on the unclear points of the French spec `docs/04-detection-des-evenements.md`, numbered `CL-DET-nn`.
The decision records (`docs/adr/`, listed in `docs/engineering/spec-deviations.md`) and these rulings override the spec text where they say so; the French spec is authoritative everywhere else, and `docs/engineering/glossary.md` fixes every English term used here.

## CL-DET-01 — One processing state for results given per player and per fact

- **Affects:** COL-35, DET-06, DET-16, DET-20, DET-24, DET-34, DET-36, DET-49, DET-54, DET-58
- **Problem:** an article has one processing state (COL-35), while classification answers per recognized player and per fact; nothing says which state wins when the outcomes differ, nor what becomes of a below-threshold part of an article attached for another player, which DET-49 cannot rescue because the article is not « non pertinent ».
- **Ruling:**
  - Results are kept per article and per recognized player (a "part"). A part holds zero or more facts, each with one outcome: attached to an event (detected or dismissed), linked to a pending proposal, or a not-relevant reason (« sous le seuil », « fait ancien », « déjà rapporté par un backtest », « type rejeté ou retiré », « proposition rejetée », and those of CL-DET-12 and CL-DET-27). A classified part with no fact has the reason « aucun fait »; a part not yet classified, or unusable, is pending.
  - The article's state is derived in this order: « rattaché » if any fact is attached; else « lié à une proposition » if any fact is linked to a pending proposal; else « en attente de classification » if any part is pending; else « non pertinent ». An article in which the prefilter recognizes nobody is « non pertinent » with the reason « aucun joueur suivi ».
  - The queue item holds the pending parts only; an article can be « rattaché » and still queued for another player.
  - A « non pertinent » article shows every distinct reason of its parts and facts, and a filter by reason matches any of them. The state is recomputed after every change of a part: classification, rescue, detachment, proposal decision, re-prefiltering (DET-07).
  - Rescue (DET-49) is offered on every kept article holding at least one not-relevant outcome, whatever its state; it creates or completes an event for the player and validated type the owner picks, with origin « utilisateur ».
  - A part's below-threshold answer stays visible as long as the article is kept (DET-24).
  - As built, the list of kept articles with a not-relevant outcome: `notRelevant` (`src/lib/detection/article-fate.ts`) holds every article whose `not_relevant_reasons` is not empty (`cardinality(not_relevant_reasons) > 0`), whatever its `processing_status`, and its answers are only its `not_relevant` facts (`classification_facts.outcome = 'not_relevant'`).
- **Why:** retention must follow the strongest reason to keep an article (COL-37, COL-38), and per-part rescue keeps the exhaustive counting (H-01) that a single state would lose.
- **Owner review:** yes

## CL-DET-02 — Contents and limits of the classification response

- **Affects:** DET-12, DET-14, DET-16, DET-21, DET-22, DET-34; register row DET-16
- **Problem:** DET-16 describes in plain words what the model returns; the response checks need the exact contents and allowed values, and the line between an unusable answer, which is resubmitted, and a non-compliant text, which is replaced.
- **Ruling:** the domain model names the fields; their contents are:
  - per submitted article, one result naming the article it answers (DET-12 batching); per result, one part per submitted player, naming that player by the identifier sent;
  - per part, a list of facts, possibly empty, each of exactly one kind:
    - validated-type fact: a type identifier among the validated types sent; a detection confidence, a number from 0 to 100 rounded half up to an integer; a description; either "new fact" or the identifier of one event sent for that player (DET-14); a precedence date or none (CL-DET-06); the two context indications with the closed values of the research format, in their English form (register row DET-16; the glossary renders « oui, non, inconnu » for the injury return and « fort, normal, inconnu » for the game stakes); a justification;
    - known-entry fact: the identifier of a do-not-repropose entry sent, and a justification;
    - new-type fact: a suggested type name, a suggested one-sentence definition and a justification, which is also the proposal's "reason why no validated type fits" (CL-DET-19);
    - calendar-handled fact: the identifier of an entry of the calendar list of CL-DET-22; such a fact is dropped.
  - Unusable for the part concerned (DET-22): a player, type, event or entry identifier that was not sent; a proposed, rejected, withdrawn or calendar-derived type used as a validated type (CA-DET-09); a missing element; a confidence that is missing, not a number or outside 0–100; a context value outside the closed lists; a fact mixing kinds. A submitted article with no result has all its parts unusable.
  - A text that is present but fails the checks of DSN-24 (length, quotation marks) never makes a part unusable: DET-21's replacements apply (CL-DET-18).
  - A precedence date later than the publication date sent to the model counts as none.
- **Why:** every check becomes mechanical and testable, and quota is spent again only on what DET-22 calls unusable.
- **Owner review:** no

## CL-DET-03 — Attempts, resubmissions and new classifications

- **Affects:** DET-12, DET-13, DET-22, DET-26, DET-50, CA-DET-09, CA-DET-32
- **Problem:** DET-12 lists the only exceptions to single submission and omits DET-22's resubmission; "up to a number of attempts (default 2)" can mean attempts or retries; what a new classification does to earlier outcomes is not said.
- **Ruling:**
  - DET-22's resubmission is a fourth exception to DET-12, beside DET-50, DET-07 and DET-36.
  - « Nombre de tentatives » counts every submission of one classification cycle, the first included: by default one submission and at most one resubmission.
  - A resubmission sends the same input as the first submission (all recognized players, events and lists, refreshed to their current state); only the parts that were unusable take the new answer, and usable parts keep their result.
  - When the cycle ends with a part still unusable, the queue item is marked « classification en échec » for that part; usable parts are applied.
  - A call refused for quota or not answered is no attempt (DET-08): it consumes none and the item keeps waiting.
  - The owner's "new attempt" (DET-22) and "new classification" (DET-50) are one action: a new cycle with the full number of attempts, at the head of the queue (CL-DET-13). Its result replaces the outcome of the parts that were pending or had a not-relevant outcome, and may add attachments; existing attachments and proposal links stay until the owner detaches the article (DET-47) or decides the proposal (DET-36). Earlier results stay in the article's history (DET-54).
  - The requeue of DET-36 is a new cycle: when a proposal's type is validated, the parts that hold one of its facts and are `classified` go back to `pending` as `automatic_reclassification`, with `queued_at` the instant of the validation and `cycle_attempts = 0`, so they sit after the automatic items that entered before them (CL-DET-13); a part already pending keeps its kind, its place and its attempts, and its fact is still superseded. As built: the requeue of DET-36 puts back only the parts that are `classified`, as `pending` with `queue_entry_kind` `automatic_reclassification`, `queued_at` the instant of the validation and `cycle_attempts = 0`, a new cycle (`requeueProposalArticles` of `src/lib/detection/proposals.ts`); a part already pending keeps its kind, its place and its attempts. Its update keeps only `eq(articleParts.status, 'classified')`, sets `status: 'pending'`, `queueEntryKind: 'automatic_reclassification'`, `queuedAt: new Date(now())` and `cycleAttempts: 0`, and clears `notRelevantReason`; every fact linked to the type becomes `superseded` first (`setLinkedFacts`), whatever the status of its part.
- **Why:** CA-DET-09 (« soumis de nouveau, puis marqué … après la dernière tentative ») fits two submissions; resending the full context keeps the player designation of DET-17 stable, and no automatic path may undo an event (DET-26).
- **Owner review:** no

## CL-DET-04 — When the queue counts as empty

- **Affects:** DET-08, DET-10, DET-11, DET-22, DET-50, variant A, edge case « Modèle indisponible pendant plusieurs jours », TRV-25, TRV-33, TRV-45
- **Problem:** failed items stay waiting with a mark (DET-22), while the resume task runs "while the queue is not empty" (DET-10) and the « quota atteint » incident closes only "when the queue is empty" (DET-11); if failed items count, neither ever stops, and DET-10's six hours have no starting point. Variant A also opens an incident when the model is unavailable, which DET-11 does not name.
- **Ruling:**
  - An item is eligible when at least one of its parts is pending and not marked « classification en échec »; "the queue is empty" means that no item is eligible.
  - A failed item is never resubmitted automatically; it stays in the queue view with its mark (IHM-71) and among the waiting items of the status screen (TRV-46) until the owner retries or classifies it (DET-13, DET-22).
  - A pass or a resume run stops submitting at the first call refused for quota, including a refusal before the declared limit (TRV-06), or not answered; the other eligible items wait.
  - When a run stops that way with eligible items left, one classification incident is opened or kept open; its message names the cause: quota reached; refused before the declared limit, inviting the owner to check the free-tier conditions; or service not answering. A change of cause updates the open incident without a new message. It closes at the end of the first run after which no item is eligible.
  - The incident's current cause is the row of `classification_incident_details`, and `incidents.quota_causes` keeps every cause it had, the current one first.
  - The resume task is due, while an item is eligible, 6 hours (parameter, H-DET-05) after the end of the last run that processed the queue, pass or resume, or at the provider's quota reset when that comes first — when that run stopped for a provider's quota and the reset instant is known, from the provider's declared boundary (CL-TRV-12) or the rate-limit headers of its refusal. Every scheduled collection pass also processes the queue. With no run of `detection` or `classification-resume` ended yet, the resume task is due at once.
  - An owner's new attempt (DET-22) or new classification (DET-50) that makes an item eligible makes the resume task due at once, as an on-demand run (TRV-33), subject to the quota: while the provider's limit for the period is reached (TRV-04, TRV-06), the item waits for the run that the previous rule makes due. The incident's planned resumption follows from these two rules (CL-DET-05).
- **Why:** items that need the owner cannot keep an automatic incident open for ever, and variant A and the edge case require an incident when the model is down. With one provider, the overflow of the 23:00 run would otherwise be classified around 05:00 Paris time, after most tip-offs, although the allocation renews hours earlier. An owner who asks for a new attempt expects it now, within the quota.
- **Owner review:** yes

## CL-DET-05 — Content of the classification incident

- **Affects:** DET-11, TEL-15, CA-DET-06
- **Problem:** DET-11 requires the number of waiting articles, the concerned player whose game is nearest and the planned resume time, without defining the last two; the TEL-15 example shows "140 of 210 articles" and "at the next pass" instead.
- **Ruling:** the incident, on screen and in its Telegram message, states:
  - the number of eligible waiting articles when it opens (the screen shows the current number);
  - the nearest player: among the active players recognized in eligible items, the one whose next game (STA-26) starts first, with that game's date, time and opponent, a tie going to the first in name order; a paused player and an unknown next game give none, and if no player is left, the incident says "No player of the waiting articles has a known next game." (glossary §7.6);
  - the planned resume, as a date and time in the owner's zone: the quota's reset when it is known, since the resume task is due then at the latest (CL-DET-04); otherwise the earlier of the instant the resume task is due and the next `collection.times` pass at or after now in `display.timeZone`, found on the calendar so that a day of 23 or 25 hours skips nothing (TRV-70); while the cause is `not_answering`, no reset is known and the resume task is due by the interval alone;
  - the cause (CL-DET-04).
  - The example's article count may stay as extra context; the items above are required.
- **Why:** DET-11 owns the content and wins over the TEL-15 example (a requirement wins over an example).
- **Owner review:** no

## CL-DET-06 — The precedence indication and « datation à vérifier »

- **Affects:** DET-14, DET-16, DET-31, DET-32, SEN-45, CA-DET-16
- **Problem:** DET-16 asks the model for a precedence indication and DET-32 compares "that moment" with game start times, but neither says what the indication is, who turns « lundi soir » or « hier » into an instant, or how the model can resolve them, since it is not told how precise the publication instant is.
- **Ruling:**
  - The model receives the retained publication instant in ISO 8601, with the offset of the outlet time zone when known and `+00:00` otherwise, together with its precision (« exacte », « approximative », « absente »).
  - The precedence indication is a calendar date, `YYYY-MM-DD`, or none: the day on which, according to the article, the fact happened or became public, read in the article's own frame, when the article places it before its own publication (an earlier day, or earlier the same day); none otherwise.
  - The app sets « datation à vérifier » when an official game of the player's team (STA-27) has a scheduled start at or after 00:00 of that date — in the outlet time zone when known, otherwise in US Eastern time (`America/New_York`) — and strictly before the event's reference date. It uses the earliest precedence date among the results attached to the event, and recomputes the mark when the reference date moves (DET-31); a mark the owner lifted is never set again for that event.
  - Grouping never lifts « datation à vérifier ».
  - As built: `refreshEvent` of `src/lib/detection/grouping-reference.ts` ends with `markDatingToVerify`, which takes the earliest of the timing hints (`classification_facts.timing_hint_on`) of the facts attached to the event, each at 00:00 of its day in the `outlet_time_zone` of the article's first press source, or at the start of the US Eastern day when that zone is null (`hintStart`), reads the first game of his teams that starts after one millisecond before that instant, whatever his participation (`gameLog(tx, playerId, start - 1)`, its first entry), and sets `dating_to_verify` through `setDetectedStatus` unless no such game exists or it starts at or after the reference date (`first.game.scheduledStartAt >= event.reference`); a mark set or lifted before stays as it is, and grouping writes no lift.
- **Why:** a date is all the article reliably gives; US Eastern is the frame most NBA press and the league's own dates use (TRV-72), and the precision tells the model how far it can trust the publication date when resolving « hier ».
- **Owner review:** yes

## CL-DET-07 — Classifications made by the owner

- **Affects:** DET-13, DET-24, DET-25, DET-28, DET-49, DET-53, ALE-08, ALE-16
- **Problem:** DET-13 and DET-49 collect only a player and a type, while an event needs a description, context indications and a detection confidence (the event's confidence is the highest of its articles, DET-25 bands it, ALE-16's vigilance margin uses it).
- **Ruling:**
  - A result of origin « utilisateur » holds player, type or "no event", instant, origin and the validated types at that instant; no detection confidence, justification, instructions version or precedence date.
  - An event created from it gets DET-21's template description (type name, outlet and date of the reference article) without the « description à revoir » mention, and the context indications « inconnu »; the owner corrects both through DET-47.
  - An event's detection confidence is the highest confidence among its model-origin results; an event whose results are all of origin « utilisateur » has none and shows that origin instead (ALE-08).
  - Such events form their own user-origin row in the breakdown of DET-25, and the vigilance caveat of ALE-16 never applies to them.
- **Why:** the owner judged the fact; inventing a confidence or a text would misstate where the decision came from.
- **Owner review:** no

## CL-DET-08 — Language of the detection texts

- **Affects:** DET-16, DET-21, DET-23, H-11; ADR 0010
- **Problem:** DET-21 requires descriptions, justifications and suggested definitions in French whatever the article's language.
- **Ruling:** As written in ADR 0010 and the register rows DET-16 and DET-21: every text the model writes, the template description and the mentions are in English whatever the article's language, and so are the instructions given to the model; English and French articles are both still classified, and titles stay as published.
- **Why:** the owner's decision overrides H-11.
- **Owner review:** no

## CL-DET-09 — Dismissed events and the validation table

- **Affects:** DET-44, DET-45, DET-46, SUI-16, SUI-17, SUI-23, SUI-25, IHM-32, CA-DET-24, CA-SUI-13; CL-SEN-05, CL-SEN-28 (file 08 rulings), CL-VUE-03, CL-SUI-19
- **Problem:** DET-44 says a dismissed event's case leaves the validation table, while SUI-17, IHM-32 and CA-SUI-13 show a case dismissed after tip-off in a separate count of that table; and a case can hold several events, so dismissing one of them can change the case without emptying it — its reference instant, or the context its events give (CL-SEN-28).
- **Ruling:** a case all of whose events are dismissed leaves every calculation: profiles, general trends and every computed figure of the validation table (testing set, assessments). When the dismissal that leaves none of its events undismissed is at or after the measured game's scheduled start, the case appears only in its rows' separate count of post-tip-off decisions, as an exit with its gap in the forecast direction (SUI-17, SUI-25, CL-SUI-10). "Only" means that it counts as a case in that one place and in no computed figure (testing set, late part, assessments); the row markers of co-occurring cases (SUI-23) and of provisional gaps (SUI-25), which describe the cases a row shows, include it. When the dismissal comes before that start, it appears nowhere in the table (SUI-16), unless a post-tip-off decision touched it (CL-SUI-19). When the owner dismisses one event of a case that keeps another event not dismissed, the case is evaluated again from its remaining events, with their reference instant and their context indications (CL-SEN-05, CL-SEN-28, CL-VUE-03). If that changes whether a tracked case counts — it becomes measured, or stops being measured — at or after the scheduled start of its measured game, the dismissal is a decision made after the result in the sense of SUI-17: dated, recorded as an entry or an exit, and counted apart (CL-SUI-10). If it changes nothing, or comes before that start, it is no such decision. Reinstating one event of a case that keeps another event not dismissed is judged the same way, SUI-17 naming « écartement ou réintégration de l'événement » alike. DET-44's « tableau de validation » means its calculations.
- **Why:** both texts then hold, and a sorting made after seeing the result stays visible (SUI-17), including one made by dismissing the event of a case whose context excluded it.
- **Owner review:** yes — dismissing one event of a case that keeps others is evaluated again from the remaining events, and counted apart, as a decision made after the result, when that brings the case into the counts or out of them at or after its game's start.

## CL-DET-10 — Handling « doublon possible d'un événement historique »

- **Affects:** DET-43, DET-52, DET-58, IHM-20, IHM-32, IHM-67, CA-DET-35
- **Problem:** DET-58 describes only the "same fact" outcome (dismissal); there is no way to clear the mark when the facts are distinct, IHM-32 does not list it among the marks shown, and nothing draws the owner's attention while the case counts.
- **Ruling:**
  - The mark follows the import's classification of two events (`classify`, CL-IMP-13): it is set when an event is created with a type different from that of a historical event of the same player whose public date is within the correspondence window of IMP-25 (file 06 parameter, default 2 days, CL-IMP-34), or that shares a cleaned link with it (CL-IMP-14), and never between a calendar-derived event and another (CL-IMP-29).
  - It is shown wherever the other two marks are: detected-events list (IHM-32), event page (IHM-67), alert sheet.
  - The event page offers "not the same fact", which lifts the mark; the lift is traced (DET-52), changes no calculation and is no post-tip-off decision (SUI-17), since the mark never changed the counts.
  - A marked event appears in the to-do section « événements et cas à examiner » (IHM-20) until the mark is lifted or the event dismissed.
  - As built, the marks of a detected event (`src/lib/detection/detected-events.ts`): a stored mark counts, in the filter and on the line, only while its status is `set` (`markedWith` for the filter and `extrasOf` for the marks of the lines, each with `event_marks.status = 'set'`); the late mark and the dismissal position are derived at each read and never stored (CL-DET-15, CL-DET-16): `marksOf` adds `detected_after_tip_off` when `isDetectedAfterTipOff` holds, and `dismissalOf` places the dismissal with `isPostTipOff`, each against the measured game's scheduled start, else the expected game's (`tipOffGames`).
- **Why:** while marked the case counts normally; without a way out and a reminder, one fact could be counted twice (SUI-07).
- **Owner review:** yes

## CL-DET-11 — Which events the model receives

- **Affects:** DET-14, DET-28, DET-29, DET-31, DET-44, CA-DET-25
- **Problem:** DET-14 can be read as limiting only the historical events to the grouping window, or both kinds, and does not say whether events dated after the article are sent; DET-44 attaches to a dismissed event any later article that reports the same fact, with no delay.
- **Ruling:** for each recognized player the model receives his detected events that are not dismissed and his historical events, both kinds limited to those whose reference date is at or after the article's retained instant minus the grouping window (default 72 hours): an older one is never proposed for grouping (DET-29). It also receives his dismissed events whatever their age: a later article that reports the same fact is attached to the dismissed event and gives no new one (DET-44, CA-DET-25), the specific rule for dismissed events prevailing over DET-29's general one (CL-JRN-01). There is no upper bound: events created from later articles are sent, so an older article can attach to them and move the reference date earlier (DET-31). Calendar-derived events are never sent (ADR 0015).
- **Why:** DET-29 bars only older events from grouping, and the nominal scenario sends "the recent events, detected or historical"; DET-44 and CA-DET-25 set no delay for a dismissed event, which would otherwise be born again from an article arriving after the window.
- **Owner review:** no

## CL-DET-12 — Reason for a detached article

- **Affects:** DET-41, DET-47, DET-52, COL-36, COL-37, TEL-18
- **Problem:** a detached article that "becomes not relevant" has no reason among those listed, and the routing of a detached article that forms its own event is not stated.
- **Ruling:** detaching an article gives the part that attached it a new reason, « détaché par l'utilisateur » ("Detached by you"), and the article state is recomputed (CL-DET-01); if it becomes « non pertinent », its retention clock starts at the detachment. When the owner makes it its own event instead, that event has origin « utilisateur », takes the article's retained instant as reference date and is routed at creation (DET-41), with no notification (TEL-18).
- **Why:** the reasons must cover every way an article becomes not relevant, and the new event is the owner's correction.
- **Owner review:** no

## CL-DET-13 — Order of the classification queue

- **Affects:** DET-07, DET-09, DET-22, DET-36, DET-50, CA-DET-07, CA-DET-32
- **Problem:** DET-09 does not say which player's game counts for an article that recognizes several players, where articles of players without a known next game go, whether DET-07 items count as reclassifications, or how ties break.
- **Ruling:** eligible items are ordered at each run:
  1. the owner's requests (DET-50, DET-22 retries), the most recent first;
  2. automatic reclassifications (DET-36, DET-07), the oldest trigger first;
  3. items with an active recognized player whose next game (STA-26) starts within the queue priority horizon (default 48 hours from the run), the earliest such game first, an article with several players taking its earliest;
  4. all others, the oldest retained publication instant first, including items whose players' next games are all unknown.
  - When several pending parts of an article entered under its strongest kind at different instants, an owner's request takes the latest of them, so that the owner's newest request comes first, and every other kind the earliest, the oldest trigger.
  - Ties: the older retained instant, then the older first collection, then the article identifier.
- **Why:** this is DET-09's order made total; DET-12 itself calls DET-07 a reclassification.
- **Owner review:** no

## CL-DET-14 — Re-prefiltering and the exposure count

- **Affects:** DET-07, DET-57, JOU-03, CA-DET-05, CA-DET-36
- **Problem:** re-prefiltering for a new variant or player (DET-07) can count an article twice in the exposure count, and nothing says what happens to an article already processed that gains a player.
- **Ruling:**
  - The exposure count adds one for a (player, article) pair the first time the prefilter recognizes that player in that article, at the first prefilter or at a DET-07 re-prefilter; the day is the article's first-collection day in the owner's time zone. A pair already counted is never counted again.
  - An article that gains a player gets a new pending part for that player only, enters the queue for it, and its state is recomputed (CL-DET-01): a « non pertinent » article becomes « en attente de classification » and its retention clock stops until it is « non pertinent » again.
- **Why:** the indicator counts articles that cited the player, not prefilter runs, and the new part must get its chance to be classified.
- **Owner review:** no

## CL-DET-15 — Position of a dismissal, and measuring a late-dismissed case

- **Affects:** DET-44, DET-46, SUI-16, SUI-17, CA-SUI-13, TEL-23, TEL-38; CL-SUI-19
- **Problem:** DET-46 records whether a dismissal came before or after the measured game's tip-off, but that game may not be established yet or may change (DET-31); and DET-44 stops tracking the game, so a case dismissed after tip-off but before its statistics arrive has no gap for SUI-17's separate count.
- **Ruling:**
  - Only the dismissal instant is stored. Its position is derived at each display, against the measured game's scheduled start once established, otherwise against the expected game's; with neither known it is "before".
  - A case whose last event not dismissed is dismissed before the expected game's scheduled start stops being tracked; if a post-tip-off decision touched it, it stays in the table as an exit, with no measured gap (CL-SUI-19).
  - A case whose last event not dismissed is dismissed at or after that start keeps being attached and measured by file 08, outside every calculation, so that SUI-17's separate count can show its gap; no tracked-game result is sent for it (TEL-23, TEL-38). If its measured game turns out to start after that dismissal, it is a dismissal before tip-off (SUI-16) and appears nowhere in the table, unless a post-tip-off decision touched it: it then stays in the table as an exit (CL-SUI-19).
  - While a case keeps an event not dismissed, dismissing another of its events does not stop its tracking: it stays tracked and measured, evaluated again from its remaining events, with their reference instant and context (CL-VUE-03, CL-SEN-28); whether that dismissal is a decision made after the result, which SUI-17 counts apart, follows CL-DET-09.
  - A decision that changes the measured game is also judged against the start of the game it replaces (CL-SUI-19).
  - The evaluation judges the last dismissal of a case all of whose events are dismissed against STA-27's expected game, not against the expected game shown (CL-DET-30). As built, `dismissedCounting` (`src/lib/stats-engine/profiles/case-counting.ts`) measures such a case apart when the latest of its events' dismissals is at or after the scheduled start of the game that `firstCandidateOf` (`src/lib/stats-engine/measured-game/attachment.ts`) gives for its earliest event (`isPostTipOff(Math.max(...dismissals), …)`, through `isDetectedAfterTipOff`: `tipOffAt <= createdAt`), and keeps it when that dismissal is earlier or when `firstCandidateOf` gives no game (`null`). That game is the first of his team games that the walk of the event looks at (`candidatesOf(walkStartOf(event, context, params), context.games)[0] ?? null`), a final game he did not play included, or the derived game of a calendar-derived event: a dismissal made during a game he then missed does not hold the case on that game. A case measured apart is evaluated and stays among his cases but enters no profile; a kept case is evaluated nowhere, and its stored case keeps the state and gap it had until a reinstatement.
  - The start is read as the games give it at each evaluation, so a game postponed after the dismissal, whose scheduled start then moves past it, turns the case from measured apart to kept at the next evaluation; accepted as a limit, since the game that the dismissal followed was not played then.
- **Why:** a dismissal made after watching the game is exactly the sorting SUI-17 must keep visible, and without measurement its gap would be lost.
- **Owner review:** yes

## CL-DET-16 — Late-detection mark when the expected game is unknown

- **Affects:** DET-33, SUI-06, CA-DET-17
- **Problem:** DET-33 sets the mark at creation from the expected game, which may then be unknown (stats source down, off-season).
- **Ruling:** the mark is computed, not set once: when the measured game is established, it is set if that game's scheduled start is at or before the event's creation instant, and then equals SUI-06's « enregistré après le coup d'envoi »; before that, if an expected game is known, it is set if that game's scheduled start is at or before the creation instant; otherwise it is not set.
- **Why:** DET-33 already confirms or lifts the mark once the measured game is known; this fills the time before.
- **Owner review:** no

## CL-DET-17 — Type-sheet version kept with an event

- **Affects:** DET-53, TAX-23
- **Problem:** DET-53 keeps the version "in force at creation or at the last type correction", TAX-23 the version "in force at its detection".
- **Ruling:** As written in DET-53: the version in force when the event was created, replaced by the version in force at each later correction of its type; TAX-23 states the creation case only, and the two agree.
- **Why:** DET-53 is the specific rule for detected events.
- **Owner review:** no

## CL-DET-18 — Text rules for justifications, suggested names and definitions

- **Affects:** DET-21, DSN-10, DSN-20, DSN-24, DSN-25, TEL-14
- **Problem:** DET-21 says the justification and the suggested definition "obey the same rules" as the description, without saying whether the length limit applies, and says nothing of the suggested name.
- **Ruling:** the same two automatic checks — at most the description maximum of DSN-20 (default 200 characters), no quotation mark among the characters of CL-DSN-03 — apply to the description, the justification, the suggested definition and the suggested type name. A failing description is replaced by the template; any other failing text by « texte non conservé ». A proposal whose name was replaced keeps that mention as name until the owner completes it (file 02).
  - A name, a definition or a justification that a fact holds as null goes to the taxonomy as one mention, the sentence `notifications.textNotKept` ("text not kept"). As built, `kept` of `src/lib/detection/proposal-facts.ts` gives a text or, when it is null, that mention (`text ?? sentence('notifications.textNotKept')`): `detectedFactOf` applies it to the justification of the fact that `handOverFact` hands over, to a new proposal and to an occurrence alike, and `receive` to the suggested name and definition that it passes to `receiveDetectionProposal`; the stored classification fact keeps its replaced texts null (`insertFact`).
  - A name or a definition equal to that mention counts as missing wherever the elements of a sheet are checked (validation, modification, merge and split), like an empty field, and the validation lists that element.
  - As built: `missingSheetElements` of `src/lib/taxonomy/validate.ts` lists an element when `sheet[element] === null || (MENTION_ELEMENTS.has(element) && sheet[element] === textNotKept)`, where `MENTION_ELEMENTS` holds the name and the definition and `textNotKept` is `sentence('notifications.textNotKept')`, an exact comparison on the stored text; `validate`, `modify`, `merge` and `split` of `src/lib/taxonomy` call it before any write.
- **Why:** DSN-10 subjects every free text attached to an event or a type sheet, a proposal included, to file 13's rules, and one limit is simpler than two; a mention that stands for a text not kept is no name and no definition.
- **Owner review:** yes — should a name or a definition equal to "text not kept" count as missing wherever a sheet's elements are checked, so that such a sheet cannot be validated until the owner writes it?

## CL-DET-19 — The "reason why no validated type fits"

- **Affects:** DET-16, DET-34, TAX-18
- **Problem:** DET-34 sends each proposal with "the reason why no validated type fits", while DET-16 only asks the model for "a justification" for such a fact.
- **Ruling:** they are the same text: the justification of a new-type fact is stored as the proposal's reason (CL-DET-02); an occurrence added to an existing entry stores its justification with the occurrence.
- **Why:** DET-16 lists what the model returns and DET-34 what the proposal carries; nothing else could supply the reason.
- **Owner review:** no

## CL-DET-20 — Two runs a day and "the next daily run"

- **Affects:** DET-10, TRV-25; ADR 0019
- **Problem:** DET-10 resumes the queue "at the latest at the next daily run", written for one run a day.
- **Ruling:** "the next daily run" is the next scheduled collection pass, at whichever configured time (16:30 or 23:00 Paris time by default); each pass prefilters its own new articles, then processes the eligible queue in the order of CL-DET-13.
- **Why:** ADR 0019 makes every configured time a pass with chained detection.
- **Owner review:** no

## CL-DET-21 — Withdrawal fingerprints at detection

- **Affects:** DET-13, DET-28, DET-49, DET-58; open point 1 of ADR 0017
- **Problem:** ADR 0017 makes detection check the withdrawal fingerprints before creating an event, but leaves open the date tolerance, the order with DET-58 and the owner's own classifications.
- **Ruling:**
  - The check runs when a model-origin fact would create a new event, not when it attaches to an existing one, and before DET-58's search for a historical event.
  - Candidate days: every calendar day from the would-be reference date's day minus the correspondence window of IMP-25 (default 2 days) to that day plus the window, each day computed as file 13 computes it when it creates a fingerprint. The fact matches when the keyed hash of (player, type, one of these days) equals a stored fingerprint.
  - A match creates no event, case, sheet or request; the part is handled by CL-COL-16, and nothing about the match is logged.
  - The calendar derivation runs the check too, on the derived game's day only (CL-DSN-06, CL-SUI-14).
  - Events created by the owner (DET-13, DET-49) are not checked: the owner acts knowingly and can withdraw again, and no screen may tell him about a withdrawn event (IHM-68, ADR 0017).
- **Why:** day precision over the IMP-25 window is ADR 0017's recommendation, and checking first keeps any readable trace of a withdrawn fact from being created.
- **Owner review:** yes

## CL-DET-22 — Articles that report a birthday or a reunion

- **Affects:** DET-14, DET-15, DET-16, DET-34, TAX-18; open point 3 of ADR 0015
- **Problem:** calendar-derived types are not sent as types to classify into (ADR 0015), so the model could report a birthday game or a reunion as a new-type proposal or as an occurrence of a do-not-repropose entry.
- **Ruling:**
  - The model also receives a list of the types handled by the calendar: name and definition of every type whose dating rule says "derived from the calendar", whatever its state; such types are never in the classification's do-not-repropose list.
  - The instructions (DET-23) say that a fact matching that list is not to be reported; a fact the model still reports against an entry of that list is dropped, neither unusable nor counted, and a part left without facts gets « aucun fait ».
  - In an article that reports another fact as well, only that other fact is processed (register, DET-15).
  - A fact the model reports as a new-type proposal without naming the list entry goes through DET-34 like any other; the owner rejects it or attaches it as an occurrence (file 02).
- **Why:** this is ADR 0015's recommended handling; dropping rather than resubmitting avoids spending quota on a fact the calendar already covers.
- **Owner review:** yes

## CL-DET-23 — Players paused or withdrawn after the prefilter

- **Affects:** DET-02, DET-07, DET-09, JOU-18, JOU-19
- **Problem:** recognized players are fixed when the article is prefiltered; nothing says what becomes of the pending part of a player paused or withdrawn before classification.
- **Ruling:** each submission includes only the parts of players active at that moment; a pending part of a paused or withdrawn player is closed without a model call, with the reason « aucun joueur suivi ». When a paused player is reactivated, DET-07 re-prefilters his recent kept articles (CL-DET-14).
- **Why:** JOU-18 and JOU-19 rule out detected events for paused and withdrawn players, and DET-07 already restores what matters at reactivation.
- **Owner review:** no

## CL-DET-24 — Confidence bands and period filters

- **Affects:** DET-25, DET-56, CA-DET-33
- **Problem:** DET-25's bands have no width, and the period filters of DET-25 and DET-56 do not say which instant puts an item in a period.
- **Ruling:** bands are 10 points wide (new parameter, confidence band width, default 10, registered under file 04 per TRV-40): 0–9, 10–19, …, 90–100; only bands holding at least one event are shown, plus the user-origin row (CL-DET-07). Each item enters a period by its own instant: events by their creation instant, dismissals by the dismissal instant, corrections and rescues by theirs, proposals by their transmission instant.
  - On the detection journal, the quality indicators and the confidence bands show only once both days of the period are chosen: until then the block says why it is empty and how to fill it, with no default period and no read of the clock. The list of runs shows every run while no day is chosen, and filters on the start of the first run of each chain when one day or both are chosen; a refused period applies nothing. The list shows its entries in slices of `display.listPageSize` with `Pagination`, newest first, as the collection journal does (CL-COL-26). As built: `readDetectionJournal` of `src/app/(app)/collection/detection-journal/queries.ts` takes the entries of `runs` of `@/lib/detection`, one per chain under the start of its first run, newest first; keeps those that `isStartedIn` the period of the owner's days in `display.timeZone` (`entry.startedAt >= period.from` and `entry.startedAt < period.to`, an open bound leaving its side open); cuts them in slices of `display.listPageSize`; and reads `qualityIndicators` and `dismissalRateByBand` only when both bounds are chosen (`indicatorsOf` gives null when `from === null || to === null`).
- **Why:** the owner tunes a threshold on a 0–100 scale, and ten-point bands match the scale of the vigilance margin.
- **Owner review:** yes — should the quality indicators of the detection journal wait until both days of a period are chosen, rather than show a default period?

## CL-DET-25 — Units of the detection-journal counters

- **Affects:** DET-55, CA-DET-33
- **Problem:** DET-55 mixes counters that can be read per article or per fact.
- **Ruling:** per article: received, not retained by the prefilter, classified, classified without fact, failed classifications, still waiting at the end of the run. Per fact: attached to an existing event, below threshold, old facts, already reported by a backtest, proposals transmitted, occurrences added, descriptions replaced, events created. Quota in calls: consumed during the run, remaining for the current period.
  - As built: the counters of a run that resumes an interrupted one add to the journal entry of the first run of its chain (`addRunCounters` of `src/lib/detection/runs.ts` writes under `rootOfChain(taskRunId)` of `run-chain.ts`, whose `CONTINUED_RUN` is the task's previous started run, by start then id, when its `result = 'interrupted'`, its `pass_id` is the run's and its `parent_run_id is not distinct from` the run's), while a run chained after another task's run keeps an entry of its own; still waiting at the end of the run is the value of the run's last chunk, never a sum (the update sets `articles_still_queued` to `excluded.articles_still_queued` when a chunk gives one).
  - A resumption is the task's next started run after an interrupted one, in the same pass and with the same parent: `resumptionOf` of `src/lib/scheduler/turn.ts` gives it the interrupted run's own `parent_run_id`, never the interrupted run itself.
- **Why:** each counter answers one question, and its label says which unit it counts.
- **Owner review:** no

## CL-DET-26 — A dated public source given without a time

- **Affects:** DET-48, CA-DET-28
- **Problem:** DET-48 lets the owner move the reference date earlier with a dated public source (link, outlet, publication instant), without saying what happens when only the date is known.
- **Ruling:** the form asks for the publication date and, optionally, the time and its zone. A source with a date only, or a time without zone, gets its instant by COL-21 as CL-COL-02 applies it (end of that day, or that wall time, at UTC−12 when no zone is given) and the precision « approximative ». The change is refused when that instant is not earlier than the current reference date (DET-48). CA-DET-28 is tested with a Wednesday source given its time and zone, the publication instant DET-48 names: given as a date alone, it would get 11:59:59.999 UTC on Thursday.
- **Why:** a source supplied by the owner must be dated as cautiously as a collected one.
- **Owner review:** no

## CL-DET-27 — Dating an event at a coverage threshold (media storm)

- **Affects:** DET-27, DET-29, DET-30, DET-31, DET-49, DET-58, annex « Tourmente médiatique » of file 02, TRV-38; CL-TAX-14 (file 02 ruling)
- **Problem:** the media-storm sheet dates its event at the publication of the article that brings the coverage to its threshold (CL-TAX-14), while DET-30 dates every event at its earliest article, and nothing says what detection does with the type's facts before the threshold is reached.
- **Ruling:**
  - This applies to a type whose sheet carries a coverage threshold of N distinct outlets within D days (CL-TAX-14); an article's outlet is the outlet name it keeps (COL-06, COL-25).
  - A model-origin fact of that type that would create a new event (CL-DET-02) creates none at once: it takes the not-relevant outcome « sous le seuil de couverture » and waits, in one group with the other waiting facts of that player and type whose articles' retained instants lie within D days of its own.
  - When the articles of a group come from at least N distinct outlets whose retained instants lie within D days, the event is created. Its reference date is the retained instant of the article that brings the N-th outlet, which is its reference article; every fact of the group is attached to it, and the article states are recomputed (CL-DET-01). The fingerprint check (CL-DET-21) and the search for a historical event (DET-58) run at that moment, as for any new event.
  - Afterwards articles attach as to any event (DET-28). An attached article with an older retained instant moves the reference date to the earliest instant at which the threshold is met, never before it (DET-31); a detachment follows DET-31 as written.
  - Facts of a group that never reaches the threshold keep « sous le seuil de couverture » once their D days have passed; rescue (DET-49) is offered on them like on any not-relevant outcome. Events the owner creates (DET-13, DET-49) are dated by DET-30.
  - A coverage group that meets a match follows the single-fact rule for each of its facts, and "within D days" includes D.
  - As built (CL-DET-35): a fact of a type that `settingsOf` of `src/lib/detection/grouping-create.ts` finds with a threshold waits (`coveragePlan` of `grouping-plan.ts` answers `{ kind: 'wait' }`, and `apply` of `grouping.ts` stores the fact `not_relevant` with `below_coverage_threshold`) until `coverageGroup` of `grouping-coverage.ts` finds, among the waiting facts within D days of it and itself, N distinct `articles.outlet_name` within D days (`thresholdArticle`, `Math.abs(article.at - at) <= days * MS_PER_DAY`); the event is then created at that article with `reference_date_rule` `coverage_threshold`, and an attachment moves it only to an earlier article at which the threshold is met (`datingArticle` of `grouping-reference.ts`).
  - "Below the coverage threshold" of the detection journal counts facts, one per fact that waits for the threshold (`facts_below_coverage_threshold` of the pass, which the screen `/collection/detection-journal` shows), not events.
- **Why:** the annex dates a storm at « la publication de l'article qui le franchit » and measures the first game after the third article; before the threshold there is no storm to measure, and the waiting facts keep their articles under the ordinary retention (CL-COL-08).
- **Owner review:** no

## CL-DET-28 — One event per record approach

- **Affects:** DET-14, DET-27, DET-29, DET-43, DET-47, annex « Approche d'un record historique positif » of file 02
- **Problem:** the record-approach sheet excludes the following games when the record is not broken at the first game presented as decisive, "since a record gives only one event", while detection groups articles only within the grouping window and the application tracks no records.
- **Ruling:** As written in the annex: « un record ne donne qu'un événement » is an exclusion criterion of the sheet, which the classifier receives in full (DET-14) with the player's recent events (CL-DET-11); the application keeps no list of records. A later article about the same record that the model still reports as a new fact creates a new event, which the owner merges into the first one (DET-47), the correction DET-43 prescribes for the duplicate of another detected event.
- **Why:** the criterion belongs to the sheet the model applies, and a register of records would be a second taxonomy that the specs do not provide.
- **Owner review:** no

## CL-DET-29 — The team clue of the prefilter

- **Affects:** DET-04; H-DET-02
- **Problem:** DET-04 counts « le nom de son équipe » as a clue without saying which name.
- **Ruling:**
  - The clue is the team's `name` (such as "Comets"), found with the matching rules of a variant; the location and the name together hold it; the location alone and the abbreviation are no clue.
  - The team is the one that the followed player's record holds when the pass runs; a player without a known team has no team clue.
  - As built: `prefilterNew(db)` of `src/lib/detection/prefilter.ts` gives `PrefilterCounters` or an `ArticleStatusRefusal`, one transaction per article; each transaction first takes the lock `detection.prefilter` (`searchUnderLock` of `prefilter-search.ts`: `pg_advisory_xact_lock(hashtext('detection.prefilter'))`) and only then reads the names searched, the team clue being the `name` of the current team of the player's record (`teamNames.get(teamOf.get(playerId)) ?? null`), which `matchNames` of `name-matcher.ts` looks for as a whole name. An article for which the day's counter of its first source is missing or full (`no_daily_count` of `countPrefilterKept`) is still kept and processed: the refusal is not read. `reprefilterForPlayer(tx, playerId)` and `reprefilterForVariant(tx, playerId, variant)` of `reprefilter.ts` take the same lock and give `Reprefiltered` (`articlesQueued`) or an `ArticleStatusRefusal`.
- **Why:** the location names a city, which many articles cite without the team, and the abbreviation is short enough to match unrelated words.
- **Owner review:** yes — the owner may want the city to count.

## CL-DET-30 — The expected game that is shown

- **Affects:** DET-33, SUI-18, ALE-23, STA-27; CL-DET-16, CL-DET-15
- **Problem:** STA-27's expected game keeps a final game that the player did not play, while SUI-18 and ALE-23 have the expected game shown give way to the next one when he does not play it.
- **Ruling:**
  - The expected game that the tracked case of a detected event shows, that an alert sheet's expected-game block shows (the superseded game struck through with its reason, ALE-23) and that the late-detection mark uses before the measured game is established (CL-DET-16) is the first official game of the player's team after the reference instant that is neither postponed or canceled nor final without him: a game he did not play gives way to the next one, as a postponed one does.
  - STA-27's expected game, from which the attachment walk starts (`firstCandidateOf`), keeps such a game: it is another notion (CL-DET-15).
  - A calendar-derived case shows its derived game, which it keeps when he does not play it (CL-SUI-14).
  - As built: the engine's `expectedGameOf` (`src/lib/stats-engine/schedule/next-game.ts`) passes over a final game he did not play; its one home in `games` is `expectedGames` and `expectedGame` (`src/lib/games/expected-games.ts`). Tracking reads `expectedGames` for the case of a detected event (`src/lib/tracking/expected-games.ts`), and the late mark reads `expectedGame` until the measured game is established (`tipOffGames`, `src/lib/detection/detected-events.ts`).
  - Not in the code on `main`: AT-alert-production (issue #154) builds the alert sheet's expected-game block.
- **Why:** the specs decide behavior, and SUI-18 and ALE-23 describe the game shown.
- **Owner review:** no, since SUI-18 and ALE-23 already say it.

## CL-DET-31 — An automatic move of the reference date

- **Affects:** DET-27, DET-31, DET-52, DET-56
- **Problem:** grouping can move a detected event's reference date by itself, and DET-52 and DET-56 trace and count the owner's corrections.
- **Ruling:**
  - A move of the reference date that the detection makes is not a correction: it writes no trace in the event's correction history and does not count among the corrections of DET-56. As built for grouping: `refreshEvent` of `src/lib/detection/grouping-reference.ts` moves the reference through `recomputeDetected` of `@/lib/events`, which writes no correction row.
  - It still changes the case: whoever in detection moves the reference date of an existing detected event — an attachment by the pass or by the owner, a detachment, a merge, an owner-supplied source — records in the same transaction one recalculation job for the event's player and type, cause `event_corrected_or_removed`, scope of a change of an event (`event_or_case_change`), when and only when the stored reference changed (CL-SEN-17).
  - As built for grouping: `refreshEvent` records the job through `requestRecalculation` of `@/lib/sensitivity` only when the dating article is earlier than the stored reference (`isEarlier`: `dating.at < event.referenceDate.at`).
  - Not in the code on `main`: CD-detection-classify (issue #244), CD-detection-owner-actions (issue #247) and CD-detection-merge (issue #246) build the job.
- **Why:** a correction is the owner's act, and counting the detection's own moves would blur the quality measure.
- **Owner review:** no

## CL-DET-32 — A merge of detected events

- **Affects:** DET-47, DET-52; CL-DET-31, CL-IHM-34 (file 12 ruling)
- **Problem:** DET-47 merges two detected events of one player into the one it keeps, without saying what becomes of the sources that the owner supplied on the absorbed event and of its links to backtest requests, nor how a merge judges two events that may have changed since the owner opened them.
- **Ruling:**
  - A merge says that both events are one fact: the kept event also receives the sources that the owner supplied on the absorbed event and its links to backtest requests, so nothing of the absorbed event is lost.
  - Both expected versions are judged, in the order of CL-IHM-34: the existence of each event, its status, then each version.
  - Not in the code on `main`: CD-detection-merge (issue #246) builds it.
- **Why:** the absorbed event is the same fact, so what the owner gave it is evidence of the kept event, and a merge changes two events, each of which may have changed elsewhere.
- **Owner review:** yes — should a merge give the kept event the sources that the owner supplied on the absorbed event and its links to backtest requests, rather than keep only the sources that detection found?

## CL-DET-33 — How the quality indicators count

- **Affects:** DET-25, DET-53, DET-56, CA-DET-33; CL-DET-07, CL-DET-24
- **Problem:** DET-56 counts events detected, dismissed, corrected and rescued over a period, by model, and DET-25 a dismissal rate by confidence band; nothing says how often an event counts that was corrected several times or dismissed more than once, which model an event belongs to, nor at which instant the rate by band reads an event's status.
- **Ruling:** as built (`qualityIndicators`, `correctedModels`, `dismissals` and `modelOfEvent` of `src/lib/detection/quality-indicators.ts`; `dismissalRateByBand` of `confidence-bands.ts`):
  1. An event corrected or rescued in the period counts once, whatever the number of fields corrected: `correctedModels` keeps each event once per kind (`new Set` of the event ids of the corrections, the rescues apart), since one correction writes a row for each field it changes.
  2. A dismissed event counts once, by its latest dismissal of the period, with that dismissal's reason and position: dismissed, reinstated and dismissed again counts once, and a dismissal that a reinstatement followed stays counted as the dismissal of the period (CL-DET-24 puts a dismissal in a period by its own instant). `dismissals` reads the status changes `to_status = 'dismissed'` whose instant is in the period, one per event (`selectDistinctOn` the event, by `changed_at` then id descending).
  3. The model of an event is the earliest model-origin answer among the facts attached to it or superseded into it (`modelOfEvent`: `origin = 'model'` and the attachment's event or the fact's `superseded_into_event_id` is the event, by `classified_at` then id); an event that no model answered is the `null` row, and a rescued event counts under the model whose below-threshold fact the rescue superseded into it.
  4. The dismissal rate by band takes the status of each event at the read, whatever the instant of its dismissal (`status === 'dismissed'` on `detected_status`, over the events created in the period); a model event with no confidence has no band and is left out; the user-origin row is the events whose `classification_origin` is `user`, whatever confidence they store (CL-DET-07).
- **Why:** an indicator judges the detection's events, not the owner's clicks, so each event counts once; the latest dismissal of the period is the owner's last word on it, and the rate by band says how the events of a band stand today.
- **Owner review:** yes — should an event dismissed, reinstated and dismissed again in one period count once, by its latest dismissal, and should the rate by band read each event's status at the read?

## CL-DET-34 — Detection reads types but never writes them

- **Affects:** DET-35; D-12
- **Problem:** DET-35 says that detection never creates, modifies or validates a type (D-12); detection still needs the types it classifies into, and nothing says which reads of the taxonomy's tables it may make.
- **Ruling:** as decided (coordinator ruling of 11 December):
  - DET-35 says that detection never creates, modifies or validates a type (D-12), not that it never reads one.
  - A file of `src/lib/detection` may take a table of the taxonomy from `@/lib/db` only when it writes nothing (no `insert`, `update`, `delete` or `execute` call), judged file by file with no list of file names; every other form stays refused by the import check of the module (`src/lib/detection/index.test.ts`), which also limits what detection calls of `@/lib/taxonomy` to its proposal, occurrence and read operations.
- **Why:** reading a type's sheet is how detection classifies into it; judging each file by what it does, not by a list, keeps a new reader free and a new writer refused.
- **Owner review:** no

## CL-DET-35 — Grouping the facts into detected events, as built

- **Affects:** DET-25 to DET-34, DET-47; CL-DET-06, CL-DET-27, CL-DET-31
- **Problem:** the specs and the rulings above give the rules by which the classified facts of an article part become dated detected events; they leave room on which tables a grouping writes, when it reads its settings, in which zone a timing hint is read, what a fingerprint or a historical event does to a group, how an event is described, and when a moved reference is recalculated.
- **Ruling:** as built by CD-detection-grouping (pull request #777): `groupFacts(tx, request)` of `src/lib/detection/grouping.ts`, in the caller's transaction, with `grouping-plan.ts`, `grouping-coverage.ts`, `grouping-checks.ts`, `grouping-create.ts` and `grouping-reference.ts` beside it, and `recomputeDetected` of `src/lib/events/detected-reference.ts`:
  1. A detected event's row of `events` is written only by `createDetected`, `setDetectedStatus` and `recomputeDetected` of `@/lib/events`. Grouping creates with `createDetected`, sets its marks with `setDetectedStatus` (`set_mark`), and moves the reference, the confidence and the origin with `recomputeDetected`, which writes no correction row and moves the event's version by one unless nothing differs. Two other writers of `@/lib/events` serve events of every origin and stand beside these three: `applyCorrection`, the owner's correction, which writes the corrected columns of a detected event, its player and its reference date included, with one correction row for each field changed (DET-52), except the detection confidence and the classification origin, which follow the articles that the traced action changed (`isTraced` of `src/lib/events/correction-fields.ts`, CL-DET-07); and `links.ts`, which writes the links of an event to its type and its case, at an operation on types or a recalculation. A correction by the owner therefore goes through `applyCorrection`, never through `recomputeDetected`.
  2. The window of a classification and of a clean link is read at each call: `settingsOf` of `grouping-create.ts` reads `imports.duplicateMaxDateGapDays` and `display.timeZone` once per grouping, and `historicalCheck` of `grouping-checks.ts` compares with `classify` and `cleanLink` of `@/lib/stats-engine`; the coverage threshold of a type comes from its validated sheets (`validatedSheets(tx, 'classification')`, its `coverageThreshold`); an article's outlet is `articles.outlet_name`.
  3. The timing hint is judged in the zone `outlet_time_zone` of the first press source of the article (`articles.first_press_source_id`), US Eastern when it is null (`hintStart` of `grouping-reference.ts`); the game is the first game of his teams that starts at or after 00:00 of that local day, whatever his participation (`gameLog(tx, playerId, start - 1)`, its first entry), and the mark is set when it starts strictly before the reference date (CL-DET-06).
  4. A fingerprint answer other than `none` is a match (`matchesFingerprint`: `match !== 'none'`), and it drops the whole result (reading (m)(2) of #777): `withdrawnMatch` of `grouping-plan.ts` checks every model's fact that would create an event, one subject for each, at the instant of its reference article (`(group?.reference ?? source).at`), before any fact is stored, and `groupFacts` then returns with nothing stored. A coverage group that a fingerprint matches is erased (reading (m)(3)): `eraseMatchedResults` of `grouping-checks.ts` deletes its earlier results but for their facts that keep a role (`attached`, `linked_to_proposal`). When a historical event of the type corresponds (`kind === 'duplicate'`), every fact of the group is taken as already reported (`already_reported_by_backtest`, `matched_historical_event_id`), and the historical event of lowest identifier is the one named (`Math.min(...same)`).
  5. The caller applies the detection threshold and the old-fact rule. The owner's facts skip the wait for the coverage threshold (`coveragePlan`: `fact.origin === 'user'` creates at once) and the fingerprints (`withdrawnMatch` keeps `fact.origin === 'model'` only); an owner's fact skips the match on the same fact (`createOrReport` of `grouping.ts`: `sameFact` is null unless `fact.origin === 'model'`) but gets the possible-duplicate mark (`possible_historical_duplicate`).
  6. The description falls back, when the model's is missing or refused, to `notifications.reportedAt`, `reportedUndated` or `reportedNoLaterThan` by the precision of the reference article, written in `display.timeZone` (`templateDescription` of `grouping-create.ts`), otherwise to the type's name; a model's event whose own text was not kept is marked `description_to_review` (`!ownKept && fact.origin === 'model'`); the description and the context come from the reference article's fact (`referenceFactOf`); the confidence is the highest of the model's facts that attach to their article (`confidenceOf`: `origin === 'model' && confidence !== null`), a fact superseded within its own article not counting.
  7. The grouping only sets `dating_to_verify` and never lifts it (reading (m)(5)); "within D days" counts both ends (`Math.abs(article.at - at) <= days * MS_PER_DAY`, reading (m)(8)); an event dated at a coverage threshold whose type has lost the threshold is dated by its earliest source and keeps `reference_date_rule` `coverage_threshold`, which records how the event was created (`datingArticle`: the threshold applies only when `threshold !== undefined && event.referenceDate.rule === 'coverage_threshold'`); at one instant the first collected article is the one of lower identifier (`byInstant`); of the facts of one article, the newcomer's attaches first, and the others are superseded into the event (`attachingOrder` of `grouping-create.ts`, CL-DET-03); the coverage is read over 2 × D days of the newcomer (`waitingFacts`: `2 * days * MS_PER_DAY`); a designated event that was deleted reads as null (`withTarget` of `grouping-plan.ts`), so the fact is treated as one that designates no event: it waits, creates an event or is taken as already reported, as any such fact.
  8. A grouping records the recalculation job of a moved reference only when the stored reference changed (C-49): `refreshEvent` calls `requestRecalculation` of `@/lib/sensitivity`, scope `event_or_case_change` and cause `event_corrected_or_removed`, only when `dating.at < event.referenceDate.at`; it returns its counts (`Grouped`: `resultStored`, `eventIds`, `eventsCreated`, `factsAttachedToExistingEvent`, `factsBelowCoverageThreshold`, `factsAlreadyReportedByBacktest`).
- **Why:** the specs give the grouping's rules, and these are the choices its code made where they leave room.
- **Owner review:** no

## Passed to the glossary

- Not-relevant reasons « aucun joueur suivi », « aucun fait », « sous le seuil », « fait ancien », « déjà rapporté par un backtest », « type rejeté ou retiré », « proposition rejetée », and the new « détaché par l'utilisateur » and « sous le seuil de couverture » (CL-DET-27).
- Marks « datation à vérifier », « détecté après le coup d'envoi », « doublon possible d'un événement historique »; mentions « description à revoir », « texte non conservé », « classification en échec »; the "not the same fact" action.
- Dismissal reasons of DET-43; the three causes of the classification incident (CL-DET-04); the name of the calendar list of CL-DET-22.
- The new parameter "confidence band width" and the user-origin row of DET-25.

## Ruled elsewhere

- File 13, DSN-21 and DSN-24: ruled by CL-DSN-03 — the quotation-mark check fails a text that holds « » “ ” „ ‟ or the straight double quote, never one that holds an apostrophe, straight or typographic (' ’), which English and French text needs.
- File 13, fingerprint creation (ADR 0017): ruled by CL-DSN-06 — the fingerprint's day is the reference date's calendar date in the owner's time zone (TRV-72), or the date as written when the reference date has no time; CL-DET-21's window absorbs any one-day shift between zones.
- File 06, IMP-25: ruled by CL-IMP-34 — its window parameter is the one used by the possible-duplicate mark (CL-DET-10) and by the fingerprint check (CL-DET-21), a single parameter.
- File 02, TAX-23: ruled by CL-TAX-22, which names the type correction of DET-53 next to the creation case (CL-DET-17).
