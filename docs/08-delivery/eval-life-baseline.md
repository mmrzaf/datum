# Synthetic life evaluation: baseline

`pnpm eval:life` lives through eighteen months of an invented life with Datum and scores what Datum
understood. It replaced the five-note `eval:model`, which measured only what a single reading found
in isolation. This page records the baseline taken before the identity and understanding work in the
roadmap, so that work can be judged by numbers instead of impressions.

## Method

**The life.** [`tests/eval/life/corpus.ts`](../../tests/eval/life/corpus.ts) holds 52 dated notes by
one owner, Maren Solberg, who works on routing at a logistics company in Rotterdam, written between
January 2025 and June 2026. The people and companies are invented. Places and the university are
real, because a place is not private. The notes are written the way people actually write: first
names and nicknames, "my neighbour", "the robotics guy", a brain dump, a rumour, a full name learned
months after a person first appears, two people called Daniel, a job change whose date is corrected
later, a person who leaves a team, a plan and its outcome.

**The gold standard.** The same file states what a careful reader would know after each note:

| Gold               | Count | What it checks                                                                                               |
| ------------------ | ----- | ------------------------------------------------------------------------------------------------------------ |
| Entities           | 32    | Each with its aliases and kind. Some notes mark a mention as unnamed or as ambiguous between two people.     |
| Connections        | 30    | Type, participants, standing (fact, reported, possible or intended), validity, and the note that reveals it. |
| Forbidden          | 10    | Conclusions a careless reader would draw, such as a rumour recorded as fact or dinner guests as friends.     |
| Hidden connections | 5     | Links no single note states, and the notes that together reveal them.                                        |
| Questions          | 12    | Questions the owner would ask, each with a reference answer.                                                 |

**The path.** Each note is captured at its own date through the same services as the capture route,
and interpreted by the real job handlers against the configured model. Two owners are simulated:

- `--review all`: after each note, an owner who trusts Datum approves everything in the Inbox. An
  item Datum itself refuses is pruned first, as the Inbox's "remove invalid items" does.
- `--review none`: the Inbox is left alone, which measures what Datum applies by itself.

**Scoring.** System entities are aligned to gold entities by name and kind, through the notes their
evidence comes from.

| Measure            | Definition                                                                                                                |
| ------------------ | ------------------------------------------------------------------------------------------------------------------------- |
| Identity           | B-cubed precision, recall and F1 over gold mentions; duplicated and conflated identities; ambiguous references guessed.   |
| Connections        | Recall of gold connections (alternatives allowed), how many carry the right standing, and how many carry the right dates. |
| Pollution          | Forbidden conclusions present. Connections outside the gold standard are counted as unjudged, not as wrong.               |
| Hidden connections | Gold hidden connections Datum surfaced as derived or suspected knowledge.                                                 |
| Questions          | Ask's answers at the end of the life, graded against the reference answers by the model acting as a judge.                |

**Record and replay.** Model replies are recorded in `tmp/eval-life/cache`, keyed by the request
with run-specific identifiers and timestamps replaced by placeholders. A rerun after a deterministic
change costs nothing and gives the same readings; a changed prompt is sent to the model again with
`--live`. Ask always reaches the model, because its tools list records in identifier order and
identifiers are new on every run, so question scores vary by about one question between live runs.

**Isolation.** The run uses its own database, `datum_eval` on the local development server, and
refuses any database whose name does not contain `eval`. Only the invented notes reach the model.

```sh
pnpm eval:life --live --ask                 # record, then score; report in tmp/eval-life/all
pnpm eval:life --live --review none --ask   # what Datum applies without review
pnpm eval:life --until c12                  # replay the first notes only
```

## Results

Recorded on 2026-12-09 against `glm-5.3-flash` through the configured endpoint, with the 32k reply
ceiling described below. Each policy was recorded once, then scored again from the recording after
the scorer fixes listed at the end; questions come from the recorded run.

| Measure                   | Review all              | Review none           |
| ------------------------- | ----------------------- | --------------------- |
| Identity B³ F1 (P / R)    | 0.932 (1.00 / 0.87)     | 0.555 (1.00 / 0.38)   |
| Duplicated / conflated    | 2 / 0                   | 1 / 0                 |
| Missed mentions           | 12                      | 64                    |
| Connections found         | 28 / 30                 | 13 / 30               |
| … with the right standing | 20 / 28                 | 12 / 13               |
| … with the right dates    | 8 / 15                  | 5 / 7                 |
| Forbidden conclusions     | 0                       | 0                     |
| Unjudged connections      | 186                     | 60                    |
| Hidden connections        | 0 / 5                   | 0 / 5                 |
| Questions                 | 10 / 12                 | 9 / 12                |
| Graph                     | 107 entities, 214 conn. | 68 entities, 73 conn. |
| Left in the Inbox         | 2 proposals             | 51 proposals          |
| Chat calls (live)         | 164 (152)               | 171 (148)             |
| Failed readings           | 0                       | 0                     |

**How to read it.** Scored precision is perfect in both runs and recall is the gap: Datum seldom
merges two people, but often fails to notice that a later mention is someone it already knows.
Without review about a third of what the notes say reaches the graph and the rest waits in the
Inbox. Hidden connections are 0/5 by construction, because nothing in Datum yet derives or suspects
knowledge. One of the duplicates is the scorer's: "Harbour monitoring data", the topic of the EU
rule, aligns to the rule because its name is part of the rule's.

**Noise.** Two recordings of review-all at the earlier 8k ceiling differed by 0.011 in identity F1
and by one connection found, and question scores vary by about one between live runs. Differences of
that size between single runs are not evidence of a change.

**The output ceiling.** The first runs capped replies at 8,192 tokens. A reasoning model spends that
budget on hidden thinking as well as the answer, and hard notes took 10–20k tokens of thought, so
replies were cut off empty and reported as invalid JSON. Without review that failed 14 of 52
readings, and still 11 once cut-off replies were asked again, with 95 of 243 calls cut off. At 32k no
reading failed and one call was cut off across both runs. With review the 8k runs had no failed
readings, so the review-all gain over them (22 to 28 connections found) comes from a new recording,
not from the ceiling.

## Findings

Findings come from the review-all run unless stated, each with the roadmap phase that addresses it.

**Identity (phase 2, the resolver).**

- Later mentions are missed. The harbour sensor project fragments into "Harbour sensor idea",
  "Maren's buoy design", "New buoy housing" and "Rethink the buoy design"; it accounts for 10 of the
  12 missed mentions. Candidates come from substring hits on names, so a project described in
  different words is never a candidate.
- The neighbour Daniel is split in two: "Daniel (neighbour)" from the ladder note and a separate
  "Daniel" from the permit note. His surname, learned later, is stored only in the description, so it
  never becomes a name, and the qualifier "(neighbour)" sits in the name itself. The ambiguous text
  from "Daniel" was rightly kept apart rather than guessed.
- Tomas's sister stays an unnamed entity. Linking her to Ines is a hypothesis (phase 3), not a
  resolution, and Ask correctly does not assert it.

**Change over time (phase 2, updates).**

- "Tomas left the ferry yard" does not end his employment there, so the graph shows two open jobs and
  Ask names the old yard as his current one. Lotte's move out of Utrecht and Yusuf's move out of the
  squad leave the same open intervals. Of the 7 wrong dates, 3 are ends never recorded, 3 are starts
  missing or less precise than the note (2026 for April 2026) and 1 is a year off.
- A date stated once becomes validity: Lotte's January call from Utrecht is stored as her location for
  that single day.

**Reading quality (phase 2).**

- Two notes (c07a, c09) lost their whole reading: every item in them was invalid, an unresolved
  reference and two role mismatches each, so pruning left nothing to approve.
- Role mismatches and unknown relation types are the most common pruned items: 23 of the 29.
- Descriptions collect everything said about an entity, the neighbour's surname included, instead of
  the facts being recorded as facts.

**Epistemics (phase 4).** No forbidden conclusion appeared in either run, and a denial is kept as
one: "Not Daniel next door" is recorded as the neighbour not having made the buoy housing. Of the 27
gold facts found, 8 sit outside the default view: approving a proposal keeps a connection the model
labelled inferred or reported `unverified`, as with Tomas's job at Havenwerk. Approval says the
reading is accurate, not that the owner holds it true, and the two need to be separate (phase 4).

**Ask and the application (phase 5).**

- Ask sometimes writes `[[id|Name]]` or `[[Name]]` instead of the `[[id]]` marker it is told to use.
  The server and the web app only recognise the plain form, so these show as raw brackets and are
  not counted as sources.
- Screens reviewed at 1440×1000, 390×844 and 360×780 on the populated evaluation database:
  - The graph at the default layout is a scatter of 100+ unlabelled points; nothing says what is
    central to the owner.
  - An entity with connections but no facts shows "No details yet" beside its connections.
  - "Added" in the sheet shows when the record was written, which for a captured note is the run,
    not the note's date.

## After the redesign

Recorded on 2026-12-09 with the same model. Phase 2 is one identity resolver that shows the model
what is already known; Phases 3 and 4 add derived connections and the owner's perspective. The
Phases 3–4 review-all column is the final tree replayed from the Phase 3 recording: only the three
judge calls, asked with a reworded prompt, went to the model. The Phase 3 recording itself differed
from Phase 2's by a few live extraction calls, which accounts for the small identity and standing
differences between those columns. Questions were not asked in the Phases 3–4 runs.

| Measure                   | Review all: Phase 2 | Review all: Phases 3–4 | Review none: Phase 2 | Review none: Phases 3–4 |
| ------------------------- | ------------------- | ---------------------- | -------------------- | ----------------------- |
| Identity B³ F1 (P / R)    | 0.899 (1.00 / 0.82) | 0.893 (1.00 / 0.81)    | 0.607 (0.98 / 0.44)  | 0.587 (1.00 / 0.42)     |
| Duplicated / conflated    | 0 / 0               | 0 / 0                  | 0 / 1                | 0 / 0                   |
| Connections found         | 26 / 30             | 26 / 30                | 14 / 30              | 14 / 30                 |
| … with the right standing | 21 / 26             | 20 / 26                | 14 / 14              | 14 / 14                 |
| … with the right dates    | 9 / 15              | 9 / 15                 | 3 / 9                | 2 / 9                   |
| Forbidden conclusions     | 0                   | 0                      | 0                    | 0                       |
| Hidden connections        | 0 / 5               | 0 / 5 (2 offered)      | 0 / 5                | 0 / 5 (3 offered)       |
| Questions                 | 7 / 12              | not asked              | 7 / 12               | not asked               |

**How to read it.** Same-code reruns of the baseline gave review-all F1 0.908 and 0.897, so the
baseline's 0.932 was a good recording. Against that spread, the resolver holds review-all and
raises review-none from 0.555 to about 0.6, and duplicates go from 2 to 0. The Phase 2 conflation
without review ("Lunch with Daniel Kaya" linked to the neighbour known only as Daniel) is now held
for the owner: a person given a name they are not known by, with nothing else in the note pointing
to them, is a question, not a link. In the review-none run that check fired once, on exactly that
mention; the lower recall of that run is the spread between live readings, not the check. Question scores moved from 11 to 7 between two runs of the same
code, so they are noise at this size.

**Hidden connections.** What is offered is two "may know each other" suggestions among people at
one birthday dinner, in plain words ("Lotte and Sam were both at the same birthday dinner at Bar
Botanique, so they likely met there."). Neither is in the gold standard, and neither pair is
connected in the notes. A third, about Sam and Tomas, was withdrawn once the notes recorded that
they know each other. The gold items need reasoning the rules do not do yet: a likely sibling from matching
details (different surnames), a person connected to a company through the fund they run, a firm that
shares a person's surname, a shared employer years apart, and a decision whose reason later failed.
An earlier run scored 1/5 only because a suggestion about the owner matched a gold pair by accident;
suggestions about the owner are no longer made, since the owner knows the people in their own notes.

## 1.4.0

Recorded on 2026-12-09 with the same model, on the release tree. Two changes to reading went in
after the Phases 3–4 runs: a connection that begins as the note is written starts at the note's
date, and a move ends the previous home; and when someone else gives a connection's dates, that is
recorded as their own claim beside the first, never as a revision of it ("Ines says she is
staying" no longer rewrites Sam's rumour). Ask now sees each connection's period and whose word it
is, up to eighty of an item's connections rather than thirty, who takes part in a connection, and
with `past` a neighbourhood as it was. Both policies were recorded live on the final tree;
review-all with questions asked.

| Measure                   | Review all: Phases 3–4 | Review all: 1.4.0   | Review none: Phases 3–4 | Review none: 1.4.0  |
| ------------------------- | ---------------------- | ------------------- | ----------------------- | ------------------- |
| Identity B³ F1 (P / R)    | 0.893 (1.00 / 0.81)    | 0.873 (1.00 / 0.78) | 0.587 (1.00 / 0.42)     | 0.654 (1.00 / 0.49) |
| Duplicated / conflated    | 0 / 0                  | 0 / 0               | 0 / 0                   | 0 / 0               |
| Connections found         | 26 / 30                | 27 / 30             | 14 / 30                 | 19 / 30             |
| … with the right standing | 20 / 26                | 20 / 27             | 14 / 14                 | 18 / 19             |
| … with the right dates    | 9 / 15                 | 14 / 15             | 2 / 9                   | 9 / 12              |
| Forbidden conclusions     | 0                      | 0                   | 0                       | 0                   |
| Hidden connections        | 0 / 5 (2 offered)      | 0 / 5 (2 offered)   | 0 / 5 (3 offered)       | 0 / 5 (2 offered)   |
| Questions                 | not asked              | 9 / 12              | not asked               | not asked           |

**How to read it.** Dates are the real gain: the starts of the squad and of Tomas and Sam knowing
each other, and the end of Lotte's Utrecht home, are now right. The remaining review-all miss is
Lotte's start at the institute, which one live reading dated and another did not. In review-none
two of the three misses are corrections (Sam's last day, the first Havenwerk end) waiting for the
owner, as they should.

Review-all identity is lower than the 1.3.6 baseline, not level with it. Every 1.4.0 recording
(0.873, 0.881) is below every 1.3.6 run (0.897 to 0.932): recall fell from 0.87 to 0.78, with 20
missed mentions against 12. Precision stayed perfect and duplicates went from 2 to 0: the resolver
leaves more later mentions unlinked than 1.3.6 did. Which rule costs the most recall has not been
measured. Without review the change goes the other way, 0.555 to 0.654.

**Questions.** Before the Ask changes a recording of the same notes scored 5 / 12; the final tree
scores 9 / 12. Ask now answers where Lotte lives, when Sam left, that Ines is staying and where the
owner worked before Brightline, because it sees periods and whose word a connection is, and can
look at a neighbourhood as it was. It misses Tomas's sister (a hidden connection the rules do not
make) and the people around Kiln Labs, and this run left Yusuf in the squad after he moved, which
the run before answered right. Same-code runs have moved this score by four, so it is a direction,
not a measurement.

**Scoring.** An earlier 1.4.0 recording showed one duplicate and one forbidden conclusion. Both
were the scorer aligning a descriptive gold name by one shared word ("harbour monitoring data" to
the EU rule). A described gold item (a concept, a regulation) now aligns only as a whole.

**Replays.** A replay must send the model exactly what was recorded. One diverged mid-run because
two identities with the same name (two climbing sessions at one gym) tied in candidate order and
fell back to database order. Ties now break on the name, then on which was known first, in both the
name and the meaning search. Replaying the final review-all recording without the model gave the
same scores with no live call.

## Fixed during the baseline

- **Cut-off replies.** The provider reports `finish_reason`. A reply cut off at its output limit is
  asked again from the same messages, instead of being fed back as invalid output. Every structured
  call shares one ceiling, `REPLY_TOKEN_LIMIT` (32,768), and the default model timeout is 300 s.
- **Capture time.** A capture can carry the time it was recorded, so imported and replayed notes
  keep their own dates.
- **Stable candidates.** Identity candidates with equal scores are ordered by name, then by which
  was known first, never by identifier, so the same knowledge gives the same prompt.
- **Ask's clock.** Ask takes the current time from its context, so questions about "now" are
  answered at the simulated date.
- **Broken links.** A search parameter in a link that does not parse falls back to its default
  instead of crashing the page.
- **Scoring.** A qualifier in parentheses is not part of a name when aligning identities, and a
  denied connection is marked "not" in the report.
