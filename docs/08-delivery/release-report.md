# Release report

**Current release:** Datum 1.5.0. The sections below the 1.5.0 summary describe
1.4.0, 1.3.6, 1.3.5, 1.3.4, 1.3.3, 1.3.2, 1.3.1, 1.3.0, 1.2.5, 1.2.4, 1.2.3, 1.2.2, 1.2.1, 1.2.0, 1.1.1, 1.1.0 and 1.0.0
and are kept as the record of those releases; surface names in the 1.0.0 record (Desk,
Perspectives, Decisions) are the 1.0.0 names.

## 1.5.0

Datum was built to be talked to and had become a place to file notes and look at a graph. In 1.5.0
the first page is a conversation that goes on, with someone who remembers. Notes, connections and
the graph are what comes out of it.

**One lasting conversation (ADR-057).** There is no choice between saving and asking any more: you
say something and Datum answers. The conversation is stored, continues on every device and is part
of the export. Before each reply, code gathers what bears on it (the date, what Datum understands
about you, what is due and who pays whom, recent and related notes, the people you mention), so most
replies need no lookup. What tells something becomes a note word for word; questions and thanks
pass. Under your words a quiet line says what became of them. When you come back after a while,
Datum may bring up one thing whose moment has come. Nothing runs on a timer.

**Your word on your own record (ADR-059).** "Sent Ana the plans", "paid the rent", "the dentist is
on Thursday now" tick off, settle or move the item itself; before, a note could only end a
connection. Your own corrections apply at once, with the earlier version in the history. Someone
else's word settles nothing. Talking never creates paperwork: what is plain is recorded, a real doubt
becomes one question, and the rest stays in your words.

**You (ADR-058).** A page with what Datum understands about you, at most sixteen lines, each with
your words it rests on. "Not right" removes a line for good. It is never a fact and never part of the
graph.

**Cleaner knowledge (ADR-060).** Datum used to write down too much and too vaguely. What you say
plainly is recorded as your word, passing phrases no longer become entries, "knows" is recorded only
when you say so, events carry their day, and a team or company first mentioned as an idea becomes one
once it exists. A shared first name is no longer enough: when you write of "my neighbour Ada" and the
Ada Datum knows is nothing to you, it asks. And a plan can come true: "first week at the new job"
turns what was only intended into a fact. Correcting a date or another fact replaces it, with the
earlier one in the history, where it used to leave a conflict in the Inbox.

**A fix for something 1.4.0 got wrong.** Two different promises, debts or payments between the same
people could be stored as one, so one of them disappeared from what is due. New notes are kept apart
now. For older ones, the integrity audit lists where this may have happened; it changes nothing.

**Around it.**

- Notes has its own page, by day, with what became of each note. Home, its writing box and the
  separate Ask conversation are gone.
- Search opens the best match on Enter and puts names that begin with what you typed first; a
  sentence is said to Datum instead.
- Opening an item in the side sheet no longer scrolls the page beneath it.
- When the model is out or its allowance is used up, nothing is lost and nothing needs a click:
  Datum says so, and reads what you told it, in order, once the model is back. Before, such notes
  gave up after a few tries and stayed unread.
- The timeline shows your whole past. It used to look at this year and the next only, and said that
  nothing had a date. "Saved" lists things and notes, not the parts they are made of.
- Something due "in March" is late when March is over, not on its first day.
- Looking for a name shows who goes by it, no longer everyone vaguely similar. A promise or a job on
  someone's page says what was promised or which job.
- A person's page puts talking first and speaks like people do: "You promised", "Owes you", "since
  2009", instead of who fills which role.
- The graph fits the screen on a phone and a desktop, opens in place, and no longer writes "Knows"
  under everyone. The Inbox shows only the tabs that hold something.
- A description that puts your note in other words no longer waits for review; a name or number that
  is not in the note still does.

**Upgrading.** 1.5.0 adds one migration, `003_conversation`, which only creates tables. Existing rows
are not touched and the conversation starts empty. The first refresh of the portrait reads recent
notes with the configured model.

1. Back up the database and artifacts.
2. Rename `DATUM_ASK_MAX_STEPS` to `DATUM_CONVERSATION_MAX_STEPS` if it is set.
3. Set `DATUM_VERSION=1.5.0`, `docker compose pull`, `docker compose up -d`.
4. Run the integrity audit, `docker compose exec datum node dist/integrity.js`, and read it. It
   changes nothing. New is the list of promises, debts and payments that may hold several as one.

A database written by 1.4.0 was upgraded in testing: every fact, connection, name, note and question
read the same afterwards.

For scripts: `datum ask` is now `datum say`, `POST /api/ask` is `POST /api/conversation/messages`, and
links with `?ask=` no longer do anything.

**Talking to it.** `pnpm eval:talk` holds ten invented days of conversation and has every reply judged
by a model. In the last run 22 of 27 replies drew no complaint, against 18 in the first. The run used
a stronger model than a small self-hosted one (Sonnet 5.6) and no embedding model. How 1.5.0 talks
with a smaller model has not been measured, so try a conversation before relying on it.

On the synthetic life, with every reading reviewed, by the same model and also without embeddings, 25
of 30 connections were found, 23 of them with the right standing, 13 of 15 with the right dates, none
was a forbidden conclusion, and 10 of 12 questions were answered. A different model wrote the 1.4.0
figures below, so the two do not compare. A few fixes to reading came after that run.

| Check (1.5.0 release tree)    | Result                                                      |
| ----------------------------- | ----------------------------------------------------------- |
| `pnpm typecheck`, `pnpm lint` | Passed.                                                     |
| `pnpm test`                   | **363 passed** in 51 files.                                 |
| `pnpm build`                  | Web, server and CLI passed.                                 |
| `pnpm test:e2e`               | **34 passed**, on desktop Chrome and a touch phone profile. |
| Upgrade from 1.4.0            | Same facts, connections, names, notes and questions.        |

## 1.4.0

Datum used to read each note on its own. It now reads a note against what it already knows, works
out what no single note says, keeps what other people told you as theirs, and draws the graph
around the people in it.

**Reading in context (ADR-050).** One resolver serves ordinary capture and Foundation. Candidates
for who or what a note means come from whole-word name matches weighted by rarity and from meaning,
not substring hits ("same" no longer suggests Sam), and reach the model as short profiles of their
facts and connections with their ids. The reading can return `updates`: a note that says a job, a
home or a team has ended closes that connection, dated by the note, and a correction to a recorded
date waits for you. A connection that begins as the note is written starts at the note's date, and
a move ends the previous home. A person is never linked under a name they are not known by unless
something else in the note points to them; that becomes a question instead. Each person's word on a
connection stays theirs: when someone else gives its dates, that is recorded beside the first claim,
never as a revision of it, and a repeated connection merges only with one the same person holds.

**Identity without rewriting history (ADR-052).** A merge appends revisions and records exactly
which slots changed, so a query as of an earlier time still reads the identities as they were, and
unmerge reverses only those slots. A connection only between the two merged identities is retracted
rather than joined to itself. Identities that may be one are offered under "Who is this?" in the
Inbox with their reasons, never merged on their own; telling Datum two are different is remembered.
Duplicate cleanup keeps separate stints apart, two periods at one employer stay two connections,
and never merges one person's claim into another's.

**What Datum works out (ADR-053, ADR-054).** Exact rules (two people at one place at the same time,
a part of a part, people often seen together) and model-judged hypotheses live in their own tier,
each with the claims it rests on. A hypothesis is never a fact and never a premise; it is withdrawn,
not deleted, when a premise stops holding or a note records it. After every write a durable job
refreshes the rules and judges at most three hypotheses around what changed; Reflect in the Inbox
does the same over everything with a budget of twelve. There are no timers. Possible connections
appear in the Inbox, the object sheet and as a dashed graph layer, each with Why, Confirm, Not true
and Later.

**Your view, others attributed (ADR-055).** Queries, saved views, the timeline, the graph and Ask
show by default what you hold. Someone else's accepted claim reads "Sam says…" and is reachable with
`perspective: everyone`; I agree records your own claim of it. Ask starts from your view, looks at
what others said when yours is silent, and then names who said it; it sees each connection with its
period, so two stints stay two. A conflict is two of your own claims
that cannot both hold; you against someone else is a disagreement, shown apart.

**A people-first graph (ADR-056).** The server says what each item is at root and how many of your
notes speak of it. People are tinted discs with initials, sized by those notes and named first;
under a name, a relation stated between you says how they stand to you ("Family", "Manager"). Groups
come from the people, tied by what is stated between them and by the settings they share, and are
named after a setting all of them share or else after them. A thing with a single tie hangs beside
the item it belongs to. Selecting a connection opens its evidence over the graph. Rings name each
ring in an empty stretch and fade lines that skip rings; on a phone the graph opens on about a dozen
people and a pick slides above its card. The Kinds arrangement and the names switch were removed,
Clusters is now Groups, and tasks join "Tasks and other things" so events have their own colour.

**Smaller fixes.**

- An item's page and sheet date it by the notes about it ("In 3 notes, from March 2025 to June
  2026"), not by when the record was stored, and a page with connections no longer says "No details
  yet".
- Ask's answers read the `[[id|Name]]` and `[[Name]]` markers models write besides `[[id]]`, and
  Ask sees up to eighty of an item's connections, and is told when there are more.
- A connection's own page lists who takes part in it; since 1.0 that list was empty. It no longer
  shows its internal definition revision or an empty details section.
- Ask can look at a neighbourhood as it was, not only as it is today, so "where did I work before"
  finds jobs that have ended.
- The interface says connections, facts and kinds throughout, never relations, claims or entity
  types.
- Phone capture keeps Ask and the receipt, fields no longer zoom, and the theme no longer flashes.
- `pnpm eval:life` replaces `eval:model`: an invented 18 months of notes scored for identity,
  connections, dates, standing, pollution, hidden connections and answers
  ([evaluation](eval-life-baseline.md)).

**Upgrading.** 1.4.0 adds one migration, `002_understanding`, which only creates tables
(identity distinctions, derivations and their premises, understanding progress); existing rows are
not touched, and the seeder reports what it added or revised. Two things change what you see: claims
other people made leave the default view and show as theirs, and derived connections start to
appear in the Inbox after the next capture or a Reflect.

1. Back up the database and artifacts.
2. Set `DATUM_VERSION=1.4.0`, `docker compose pull`, `docker compose up -d`.
3. Run the integrity audit, `docker compose exec datum node dist/integrity.js`, and read it. It
   changes nothing. It lists separate periods an earlier duplicate cleanup merged, a person's claim
   it folded into someone else's, names attached by an unconfirmed link, links a note never names,
   merges whose history earlier versions rewrote, possible duplicate people, and the claims by
   others that now show as theirs. A claim of someone else's that an earlier version folded your own
   later note into is marked: agree with it to keep it in your view. Repair only the items you
   choose with `--repair <id>,<id>`.

A database written by 1.3.6 was upgraded in testing: every entity, fact and connection read the same
through the 1.4.0 API, and the audit found nothing to repair.

On the synthetic life (an invented 18 months of notes; [evaluation](eval-life-baseline.md)), with
every reading reviewed and with none:

| Measure                | Review all: 1.3.6 | Review all: 1.4.0 | Review none: 1.3.6 | Review none: 1.4.0 |
| ---------------------- | ----------------- | ----------------- | ------------------ | ------------------ |
| Identity B³ F1         | 0.932             | 0.873             | 0.555              | 0.654              |
| Duplicated people      | 2                 | 0                 | 1                  | 0                  |
| Connections found      | 28 / 30           | 27 / 30           | 13 / 30            | 19 / 30            |
| … with the right dates | 8 / 15            | 14 / 15           | 5 / 7              | 9 / 12             |
| Forbidden conclusions  | 0                 | 0                 | 0                  | 0                  |
| Questions              | 10 / 12           | 9 / 12            | 9 / 12             | not asked          |

With review, dates are the gain and identity is the cost: every 1.4.0 recording scores below every
1.3.6 run (0.897 to 0.932), because more later mentions stay unlinked (20 against 12), while no two
people are merged and none is duplicated. Connections found and questions are within the spread
between live runs. Without review, half again as many connections reach the graph, every one with
the right standing but one.

| Check (1.4.0 working tree)    | Result                                                           |
| ----------------------------- | ---------------------------------------------------------------- |
| `pnpm typecheck`, `pnpm lint` | Passed.                                                          |
| `pnpm test`                   | **291 passed** in 44 files.                                      |
| `pnpm build`                  | Web, server and CLI passed.                                      |
| `pnpm test:e2e`               | **30 passed**: 27 on desktop Chrome, 3 on a touch phone profile. |
| Upgrade from 1.3.6            | Same entities, facts and connections; audit found nothing.       |
| `pnpm eval:life`              | As in the table above, on synthetic notes only.                  |

## 1.3.6

**Education programme titles merge cleanly.** Duplicate cleanup compares education `core.role_title`
values after removing generic qualifiers such as "student", "studies" and "programme", so
"Industrial Engineering" and "Industrial Engineering student" are one programme instead of two
relations. Employment titles are left exact: "Engineer" and "Senior Engineer" remain different roles.

| Check (1.3.6 working tree)    | Result                      |
| ----------------------------- | --------------------------- |
| `pnpm typecheck`, `pnpm lint` | Passed.                     |
| `pnpm test`                   | **237 passed** in 36 files. |
| `pnpm build`                  | Web, server and CLI passed. |

## 1.3.5

**Evidence matching lives in the kernel.** Quote location now builds a Markdown-free view of the
source with emphasis markers, list bullets and collapsed whitespace, and maps each matched character
back to its original code point span. Review and integration therefore accept the same quote, and
the offsets stored in the graph still point at the real source text. Evidence recorded as
`Whole source` is recognised as the whole-source sentinel when an assertion is revised, so duplicate
relation cleanup no longer fails on older evidence and can merge the remaining copies.

| Check (1.3.5 working tree)    | Result                      |
| ----------------------------- | --------------------------- |
| `pnpm typecheck`, `pnpm lint` | Passed.                     |
| `pnpm test`                   | **236 passed** in 36 files. |
| `pnpm build`                  | Web, server and CLI passed. |

## 1.3.4

**Markdown-aware evidence checks.** A quote copied from a Markdown timeline line often drops the
`**` emphasis markers while keeping the exact words (`Around 2022: Took the konkur` versus
`- **Around 2022:** Took the konkur`). Review now compares the plain text after removing emphasis
and list markers, so those relations are accepted instead of being discarded as unsupported.

| Check (1.3.4 working tree)    | Result                      |
| ----------------------------- | --------------------------- |
| `pnpm typecheck`, `pnpm lint` | Passed.                     |
| `pnpm test`                   | **233 passed** in 36 files. |
| `pnpm build`                  | Web, server and CLI passed. |

## 1.3.3

**Temporary reference repair.** Models often write `s2_arashRef` while the entity is `s2_arash`.
That is a reference to the same thing, not a broken link. The parser now strips a trailing
`Ref`/`Reference` (case-insensitively) and repairs the reference against the entity list before
validation, and records how many references it repaired. Unmatched references still go to review
instead of being guessed.

| Check (1.3.3 working tree)    | Result                      |
| ----------------------------- | --------------------------- |
| `pnpm typecheck`, `pnpm lint` | Passed.                     |
| `pnpm test`                   | **232 passed** in 36 files. |
| `pnpm build`                  | Web, server and CLI passed. |

## 1.3.2

**Duplicate cleanup understands periods and roles.** Relations with the same type and participants
are now merged even when their validity intervals differ: the survivor keeps the earliest known
start and the latest known end, or stays open when any copy was open. Relations with conflicting
identity properties (for example two different `core.role_title` values) stay separate. This removes
the repeated education and employment edges without collapsing genuinely different roles.

| Check (1.3.2 working tree)    | Result                      |
| ----------------------------- | --------------------------- |
| `pnpm typecheck`, `pnpm lint` | Passed.                     |
| `pnpm test`                   | **231 passed** in 36 files. |
| `pnpm build`                  | Web, server and CLI passed. |

## 1.3.1

**Duplicate cleanup keeps the knowledge, not just the links.** The relation cleanup now chooses the
copy with the most property claims as the survivor, copies unique properties from the other copies
onto it, and retracts the duplicate property asserts with the duplicate relation. It no longer skips
a group just because one copy has a description or role title.

| Check (1.3.1 working tree)    | Result                      |
| ----------------------------- | --------------------------- |
| `pnpm typecheck`, `pnpm lint` | Passed.                     |
| `pnpm test`                   | **229 passed** in 36 files. |
| `pnpm build`                  | Web, server and CLI passed. |

## 1.3.0

**Relations are now a first-class extraction target.** The ontology gained classmate, colleague,
manager, founder, contribution and industry relations, with aliases so “works at”, “studied at”,
“owns”, “classmate” and “co-founded” map to the right type. The extraction catalog now shows those
aliases to the model instead of hiding them.

**A relation-only audit pass.** After the entity extraction, the same source is read again with the
entities fixed. The audit returns only missing connections, typed roles and exact quotes; it may
propose a relation definition when no existing type fits. It cannot add entities or claims, and a
failed audit keeps the original extraction with a warning. Every ordinary capture and every
Foundation section runs it.

**Connections to check.** Review proposals now show missing, vague and duplicate relations in a
visible panel. The editor can add a relation, choose its type and set each role. These notes are
advisory: a clear capture still auto-applies; a proposal that needs review shows them alongside the
blocking items.

**Merge-first integration.** A repeated relation is no longer skipped. Evidence is merged into the
existing existence assertion, and a stronger basis/status (for example reported → stated) upgrades
it. A generic `related_to` between the same participants is replaced by a specific type. The same
rule applies to repeated property claims.

**Existing duplicate cleanup.** Settings → Data → Connections → Clean duplicates retracts duplicate
relations, merges their evidence into one survivor and keeps the history. Foundation approval now
rebuilds the full search index, so every identity the run created is discoverable, not only the
final batch.

| Check (1.3.0 working tree)    | Result                                                         |
| ----------------------------- | -------------------------------------------------------------- |
| `pnpm typecheck`, `pnpm lint` | Passed.                                                        |
| `pnpm test`                   | **228 passed** in 36 files.                                    |
| `pnpm test:e2e`               | **27 passed**, including finder focus and phone review.        |
| `pnpm build`                  | Web, server and CLI passed.                                    |
| Production cleanup            | Duplicate relation pass and full reindex applied after deploy. |

## 1.2.5

**Explore no longer steals focus.** The Explore search box focused on arrival only when nothing else
held focus. A late mount could previously take focus after the finder closed, so the header trigger
did not get it back. The box now focuses only when the page itself has focus, and never over an open
dialog or a control the owner already reached.

The browser CI caught this on the 1.2.4 run. The focus test passes again, and the phone-sized review
check remains green.

| Check (1.2.5 working tree)    | Result                                                  |
| ----------------------------- | ------------------------------------------------------- |
| `pnpm typecheck`, `pnpm lint` | Passed.                                                 |
| `pnpm test:e2e`               | **27 passed**, including finder focus and phone review. |
| `pnpm verify`                 | Passed.                                                 |

## 1.2.4

**An owned organization is still an organization.** `core.ownership` now accepts `core.organization`
in the owned party role, alongside `core.asset`. A factory or company can be owned without also being
typed as an asset or a project.

The production factory entity was retyped to `core.organization` only. The `core.project` and
`core.asset` classifications were retracted, not deleted; the existing ownership relation was revised
under the new definition and remains current. The object reports one type and nine connections.

| Check (1.2.4 working tree)    | Result                                                         |
| ----------------------------- | -------------------------------------------------------------- |
| `pnpm typecheck`, `pnpm lint` | Passed.                                                        |
| `pnpm test`                   | **220 passed** in 34 files.                                    |
| `pnpm build`                  | Web, server and CLI passed.                                    |
| Production object             | `typeKeys: ["core.organization"]`; ownership relation present. |

## 1.2.3

**Typing during a save is safe.** A slow save no longer clears a new note started while the request
was still in flight. The composer clears only when the text still matches what was submitted; a new
draft, title, attachment and thread stay in place, and the receipt still reports the earlier note.

The browser CI caught this race on the new phone-sized test. The test now waits for the save receipt
and the empty composer before typing again, so a slow model cannot mask the bug.

| Check (1.2.3 working tree)    | Result                                                   |
| ----------------------------- | -------------------------------------------------------- |
| `pnpm typecheck`, `pnpm lint` | Passed.                                                  |
| `pnpm test:e2e`               | **27 passed**, including the phone-sized review check.   |
| `pnpm verify`                 | Passed on 1.2.2; the 1.2.3 change is the composer guard. |

## 1.2.2

**A receipt for every save.** The composer now keeps a receipt under the box after a note is saved:
the note is stored, the reading state, and links to the note or to whatever needs review. **Save** and
**Ask** are always separate buttons; a trailing question mark no longer changes what a send does.

**No duplicate knowledge from repeated notes.** Approving a repeated capture now skips a relation or
claim that is already current with the same participants, value, validity and epistemic qualifiers.
The skip is recorded as a non-blocking notice. The source is still stored and the existing claim
keeps its original evidence.

**Review that works on a phone.** A finding fills the screen on a phone, keeps the approve/discard
buttons in a sticky footer, shows what will be added, and collapses diagnostics by code. The blocking
list shows the first three with a show-all control instead of repeating the whole diagnostics list.

**A bounded correction.** “Fix it” shows elapsed time and a Cancel action, aborts when the connection
closes, and caps the whole correction at five minutes. A timeout reports that nothing changed.

**Assertion-only roles.** The reviewer now rejects an assertion-only role filled by an entity or the
owner, including temporary entities. “Remove invalid items” therefore catches the
`core.assessment` case that previously reached approval.

| Check (1.2.2 working tree)    | Result                                                                    |
| ----------------------------- | ------------------------------------------------------------------------- |
| `pnpm typecheck`, `pnpm lint` | Passed.                                                                   |
| `pnpm test`                   | **219 passed** in 34 files.                                               |
| `pnpm test:e2e`               | **27 passed**, including the phone-sized review check.                    |
| `pnpm build`                  | Web, server and CLI passed.                                               |
| Production cleanup            | Two stale follow-up proposals rejected; orphan assessment entity deleted. |

## 1.2.1

**Foundation import in the web UI.** Settings → Data now has a Foundation narrative form. Choose the
narrative file, optionally choose the canonical roster `.json`, set a title, and start the reading.
The form validates the roster before capturing the source, stores the narrative whole, and opens the
run page. This makes the roster-first path available without the CLI while keeping the same API and
validation.

| Check (1.2.1 working tree)    | Result                                                     |
| ----------------------------- | ---------------------------------------------------------- |
| `pnpm typecheck`, `pnpm lint` | Passed.                                                    |
| `pnpm build:web`              | Settings chunk includes the Foundation form; build passed. |
| Release path                  | Patch on top of 1.2.0; no schema or export-format change.  |

## 1.2.0

**Roster-first Foundation import.** A Foundation request can carry a canonical entity roster:
stable keys, labels, entity types, aliases and descriptions. Datum validates the roster before the
source is captured, then creates or reuses every identity in one atomic changeset before the first
section is read. The roster is authoritative for the reading: an exact name or alias is enough to use
its UUID, and the section reader cannot create a new identity for a roster name. Names outside the
roster remain in review, and the run records which identities were bootstrapped. The import is
idempotent across generations and rejects duplicate names, type conflicts, owner entries and names
that already point to more than one identity. `datum foundation <file> --roster <roster.json>` is the
CLI path; `POST /api/foundations` and the reprocess endpoint accept the same roster body.

**Deterministic review cleanup.** A pending proposal can now be cleaned with
`POST /api/proposals/:id/prune-invalid` (also exposed in the review UI). Only blocking items are
removed; each removal becomes a non-blocking diagnostic, the original extraction is retained for
recovery, and the source is never changed. The “let Datum fix it” model path remains available, but a
malformed model response is no longer the only way to reach an approvable proposal.

**Identity consolidation.** A consolidated Foundation review now merges duplicate labels and aliases
against identities established by the run, with type and identifying-association safeguards for
genuinely distinct same-name things. A new reading generation supersedes pending proposals and open
questions from earlier generations of the same source.

| Check (1.2.0 working tree) | Result                                                                 |
| -------------------------- | ---------------------------------------------------------------------- |
| `pnpm verify`              | Passed: typecheck, Biome, tests, web/server/CLI build.                 |
| `pnpm test`                | **217 passed** in 33 files (unit and PostgreSQL integration).          |
| Real Foundation roster     | 12/12 sections; 49 roster identities; clean consolidated review.       |
| Review cleanup             | 16 malformed items removed deterministically; approval succeeded.      |
| Production roster check    | 53 roster identities; no ambiguity or type conflict against live data. |

## 1.1.1

**Whole-document Foundation reading.** The planner now treats a repeated Markdown heading level as
the section boundary, so a segment no longer starts in the middle of one section and ends inside
another. Every section receives the complete document map, a compact summary of every completed
section, and identities already established anywhere in the run. After all sections, a review-only
synthesis pass reads the complete narrative (within a bounded budget), the section summaries and the
merged entity index, and proposes cross-section relations, identity links, chronology and
contradictions. The synthesis is merged into the consolidated review with the same evidence checks
and never auto-applies. Above the budget it is skipped with a visible note.

**Review robustness.** A malformed optional suggested definition no longer rejects the whole
segment; it is discarded with a warning. A value outside a property's allowed list is now a blocking
review diagnostic instead of a run-fatal integration error.

**Writing from knowledge.** Settings has a new Writing section. It builds one bounded owner dossier
from accepted entities, relations, facts, recent sources and completed Foundation narratives, then
asks the configured model for a Markdown article from a free-form prompt and optional title. The
article can be copied, downloaded as `.md`, or preserved as an uninterpreted source. The same dossier
is available to the internal conversation as `knowledge_dossier` and to the read-only MCP server as
`datum_dossier`.

**Interface.** The browser favicon now uses the same blue mark as the application header.

| Check (1.1.1 working tree) | Result                                                               |
| -------------------------- | -------------------------------------------------------------------- |
| `pnpm verify`              | Passed: typecheck, Biome, tests, web/server/CLI build.               |
| `pnpm test`                | **207 passed** in 31 files (unit and PostgreSQL integration).        |
| Foundation live run        | 12/12 sections with correct headings; synthesis completed.           |
| Writing live run           | Owner dossier and a 5,498-character Markdown article from real data. |

## 1.1.0

No schema or export-format change since 1.0.0: `packages/database` and `apps/server/src/archive.ts`
are identical to the `v1.0.0` tag, so a 1.0.0 database and archive work unchanged.

**Interface.** Home is one writing box with the conversation inline; Explore shows the same results as
list, graph or timeline; the Inbox holds only decisions; an object opens as a side sheet over any
page. On a phone a bottom bar offers Home, Write and Explore. The graph has a redesigned toolbar, a
name margin so labels are never clipped, and a side panel as tall as the canvas. The owner appears as
"You" everywhere. See [Interaction design](../06-application/ux.md).

**Graph and conversation.** `@datum/graph` (graphology) defines what a graph response means and
computes importance, groups and shortest paths for both the graph view and the assistant
(ADR-046). The conversation can save notes and settle pending findings for the owner (ADR-047).

**Fixes.** A note whose only result was a question for the owner was dropped instead of kept as an
open question; it is now stored. The code was reorganised into smaller modules with the public
package exports unchanged; one lazy route broke in the process and `lazyPage` now checks export
names at compile time.

| Check (1.1.0 working tree)    | Result                                                               |
| ----------------------------- | -------------------------------------------------------------------- |
| `pnpm typecheck`, `pnpm lint` | Passed (315 files, no fixes needed).                                 |
| `pnpm test`                   | **201 passed** in 29 files (unit and PostgreSQL integration).        |
| `pnpm test:e2e`               | **27 passed** in Chromium.                                           |
| `pnpm build`                  | Web, server and CLI built.                                           |
| `pnpm audit --prod`           | No known vulnerabilities.                                            |
| Browser sweep                 | Every page at three widths: no console errors, no sideways overflow. |

# 1.0.0 record

## What shipped

Datum is a private, single-owner personal information system. The release includes:

- Durable capture with threads, attachments, object context, evidence validation and optional
  clarifications.
- A runtime ontology of 73 core definitions, immutable definition revisions, typed values, role-based
  relations, attributed assertions, bitemporal scope and provenance.
- Foundation long-narrative ingestion with a document brief, bounded contextual sections, contextual
  identity reuse, durable checkpoints, whole-narrative reconciliation, automatic restart recovery and
  review-only re-reading. Long ordinary captures enter the same reader automatically.
- A semantic query engine with exact SQL, search, graph, timeline, aggregation, cursor snapshots,
  row-level lineage and contributing evidence.
- Safe-subset integration, proposals, conflicts, identity merge/unmerge/split and dependency-aware
  deletion.
- Finance and commitment projections that never aggregate incompatible currencies or invent a
  principal.
- A single React instrument: Desk, Explore, object lenses, Foundation, Perspectives, Decisions and
  Settings, with a contextual inspector, graph, timeline and command surface.
- HTTP API, typed SDK, CLI and a read-only MCP server.
- PostgreSQL and artifact backup/restore, portable ZIP export/import, source-only packaging, one
  application image published to GHCR from a tagged release, and Docker Compose deployment.
- One canonical migration that creates the complete schema. No incremental history or compatibility
  baseline.

## Important architectural decisions

| Decision                                                   | Rationale                                                                                                                                                     |
| ---------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| PostgreSQL is the only canonical store and job coordinator | Relational integrity, bitemporal queries, graph traversal, exact search and durable execution fit one operational component.                                  |
| Explicit work runs on leased `jobs` rows                   | Closing the browser or restarting the process must not abandon a requested capture interpretation, Foundation reading or embedding refresh.                   |
| Search candidates share the execution snapshot             | Lexical/semantic discovery and exact filters must observe one MVCC snapshot. Only the query embedding request happens before the transaction.                 |
| Query rows are distinct bindings of used variables         | An unused relation join must not duplicate an entity or inflate an aggregate.                                                                                 |
| Evidence follows row lineage                               | An excerpt that mentions an object is not evidence for every result involving that object.                                                                    |
| Identity is evidence, not similarity                       | A name and compatible type discover candidates; corroborating context establishes reuse. Ambiguity stays separate.                                            |
| Foundation and ordinary capture share the lifecycle        | Source preservation, proposals, clarifications, integration, retry and durable execution are one system.                                                      |
| AI remains optional and non-authoritative                  | Deterministic validation, exact queries and manual operation work without a model. Plain PostgreSQL cosine search avoids an ANN dependency at personal scale. |
| One canonical migration                                    | Fresh installs create the final schema directly; no migration history or baseline tool is carried.                                                            |
| MCP is a thin read-only adapter                            | External LLM clients use the same SDK, authorization, query service, lineage and warnings; no second business layer.                                          |

## Substantive defects corrected

1. **Foundation identity conflation.** The reader could reuse an entity from the same narrative on
   exact label plus compatible type, and accepted a model-supplied existing UUID without checking that
   it belonged to the run. Reuse now requires a valid reference quote and corroborating role,
   relationship, employer, place, alias or continuity; conflicting identifying facts keep identities
   separate; out-of-scope UUIDs are discarded. A conflicting same-name person remains a separate
   identity and a reconciliation question.
2. **In-process background work.** Capture interpretation, Foundation and embeddings used process-local
   queues; a restart required manual recovery. They now use transactional enqueueing, leased claims,
   heartbeats, bounded retry/backoff, cancellation, permanent-failure recording and automatic stale
   lease recovery. Settings exposes a diagnostic Processing panel.
3. **Evidence by object rather than by result.** Query evidence was every visible claim about any
   returned object. Rows now carry assertion lineage grouped by pattern/projection, and evidence is
   restricted to contributing assertions.
4. **Search outside the query snapshot.** Search candidates were prepared before the repeatable-read
   query transaction. Candidate lookup now runs inside the same snapshot.
5. **Join multiplicity and aggregate inflation.** Unused relation joins multiplied projected rows and
   `sum`/`count` aggregates. The compiler now builds a distinct binding set over the variables the
   result uses; `distinct: false` retains explicit bag semantics.
6. **Invalid aggregate SQL.** `avg`/`min`/`max` over a property emitted an invalid scalar-subquery
   shape; it now uses explicit parentheses.
7. **Migration history accumulation.** Nine incremental migrations encoded development corrections.
   They are consolidated into one `001_initial` migration whose schema was compared byte-for-byte
   (normalized) with the previous final schema. No baseline or history-rewriting tool remains.
8. **Misleading privacy claims.** The interface said “Private · local” regardless of configuration and
   implied all processing stayed on the device. It now reports the endpoint as loopback, network or
   unverified based on the configured URL, and explains that a remote endpoint receives captured text.
9. **Browser drafts.** Drafts persisted indefinitely and survived sign-out. They now expire after two
   weeks and are erased on sign-out.
10. **Accessibility.** Mobile navigation now traps Tab focus, closes on Escape and restores focus.
    Axe checks cover the main surfaces; contrast tokens and settings labels were corrected.
11. **Repository hygiene.** A real database backup was moved out of the source tree. `.env`, backups,
    data, build output and test output are excluded from Docker and source packaging. Backups now
    default outside the repository.

## Schema

The complete schema is `packages/database/src/migrations/001-initial.ts`, applied as the single
`001_initial` migration. It contains canonical tables, constraints, indexes, the `v_object_label` view,
the `datum_cosine` function and the local `sources.last_opened_at` marker. Fresh installations create
the final schema directly. There is no incremental history, baseline tool or compatibility procedure.

## Verification

| Check                            | Result                                                                                                                        |
| -------------------------------- | ----------------------------------------------------------------------------------------------------------------------------- |
| `pnpm install --frozen-lockfile` | Passed; lockfile current.                                                                                                     |
| `pnpm typecheck`                 | Passed.                                                                                                                       |
| `pnpm lint`                      | Passed with zero errors and zero warnings across 237 files.                                                                   |
| `pnpm test`                      | **156 passed** in 23 files (53 unit, 103 PostgreSQL integration).                                                             |
| `pnpm test:e2e`                  | **27 passed** in Chromium, including Brief, dossier, provenance, calendar, session recovery, axe and focus-trap workflows.    |
| `pnpm build`                     | Web, server and CLI built with route-level code splitting; CLI bundle 1.4 MB.                                                 |
| `pnpm verify`                    | Passed; typecheck, lint, 156 tests and build in one command.                                                                  |
| `pnpm audit --prod`              | No known vulnerabilities.                                                                                                     |
| Fresh database                   | `001_initial`; 73 definitions, 4 default views, 39 public tables and `datum_cosine` present.                                  |
| Existing database preservation   | Development data retained; migration check passes with only `001_initial` recorded.                                           |
| Host production server           | `/healthz` 200, index 200, first-run setup 200.                                                                               |
| Docker image                     | Built; fresh database; health 200, index 200, setup 200; 73 definitions and `jobs` present.                                   |
| Docker Compose                   | PostgreSQL + app healthy; health 200, setup 200; volumes removed after verification.                                          |
| Backup and isolated restore      | Checksums passed; restored database matched the source (1 migration, 73 definitions, 1 user, 4 sources, 9 entities).          |
| Source-only archive              | `.env`, backups and data absent; `.env.example`, canonical migration, release docs and repository standards present.          |
| CLI / MCP                        | CLI capture/search/query/status worked; MCP listed six tools and returned status and search results with a read-scoped token. |
| Real-model extraction evaluation | 5/5 valid after the production-style retry; see below.                                                                        |

## Release packaging

The image is built from a Node 24 base pinned by digest and contains only the server deploy tree and
the built SPA. `compose.yaml` runs the published image; `compose.build.yaml` is the local build
override. Locally, the image built, the compose stack became healthy, `/healthz` returned 200, the SPA
and hashed assets were served with immutable cache headers, and `index.html` remained `no-cache`. The
release archive (`docker save` → gzip) was 89 MB; its SHA-256 check and `docker load` passed, and the
stack started from the loaded tag. `actionlint` accepts both workflows; the first registry
publication happens when a matching `v*` tag is pushed.

## Real-model evaluation

`pnpm eval:model` evaluates the configured endpoint on synthetic captures only; no private records
were sent. The run used `deepseek-v4.1-flash` through the configured OpenAI-compatible endpoint.

| Case                          | Valid           | Entity recall | Relation recall | Claim recall | Evidence grounded | Distinguishing evidence | Clarifications |
| ----------------------------- | --------------- | ------------- | --------------- | ------------ | ----------------- | ----------------------- | -------------- |
| Family and work history       | Yes             | 1.00          | 1.00            | 1.00         | 1.00              | Yes                     | 0              |
| Reported claim                | Yes             | 1.00          | 1.00            | 0.00         | 1.00              | Yes                     | 1              |
| Past intention                | Yes after retry | 1.00          | 1.00            | 1.00         | 1.00              | Yes                     | 1              |
| Uncertain date and negation   | Yes             | 1.00          | 1.00            | 1.00         | 1.00              | Yes                     | 0              |
| Two people with the same name | Yes             | 0.67          | 0.00            | 1.00         | 1.00              | Yes                     | 0              |

Observations:

- Every valid output had 100% grounded quotes; no invented quote was observed.
- On the first pass the past-intention case exhausted the 8,192 completion-token budget and returned
  truncated JSON. The production retry corrected it. This is a real failure mode and the reason the
  provider path retries invalid output once before failing the attempt.
- The reported-compensation case was handled conservatively: the model kept the reported number as a
  reported note and did not invent an employer or a `core.compensation` relation. The fixture expected
  a claim, so claim recall is 0; the behaviour is epistemically safer than the expectation.
- The same-name case kept the two Daniels separate and explicitly refused to conflate them. It did not
  emit an employment relation from “Daniel from Bosch”; that misses the fixture's relation expectation
  but avoids inventing an employment claim. Entity recall was 0.67 because one affiliation name was
  not emitted as an entity.
- Latency ranged from about 14 s to 95 s per case, with roughly 4.6k prompt tokens and 1.3k–8.2k
  completion tokens. This is a local/remote endpoint characteristic, not a Datum benchmark.
- Clarification counts stayed at 0–1 per capture, so the model did not turn extraction into an
  interview.

This is one model on one synthetic corpus. It is evidence that the prompt and validation work with a
real model, not a general accuracy claim.

## Credential and repository hygiene

`.env` remains mode 600 and outside every source archive and Docker build. The prior in-repository
backup directory was moved to `~/backups/datum-repo-manual-20261205`; it was not deleted. If an older
working-tree archive was shared while `.env` contained live credentials, rotate the model API key and
any exposed database password. This release did not transmit private records to the configured model
endpoint; the evaluation used synthetic text only.

## Remaining limitations

- Single owner and single deployment; no multi-tenant access control.
- Semantic search is exact bounded cosine in PostgreSQL, not ANN. Appropriate for a personal corpus;
  benchmark before changing it.
- A narrative above the configured section cap must be split into related narratives.
- Re-reading is review-only by design; it does not silently rewrite accepted knowledge.
- There is no run-wide destructive undo. Imported objects remain inspectable and removable through
  normal dependency-previewed object actions.
- A permanent application failure requires a deliberate retry; the system does not retry invalid work
  forever.
- The interface is verified in Chromium at desktop and phone widths with automated axe checks; a full
  screen-reader certification and cross-browser matrix are not claimed.
- Artifacts rely on host disk permissions and encryption; there is no application-level encryption.
- Backups are owner-managed with no automatic retention; deleted records persist in older backups until
  those copies are retired.

## Deployment

```bash
cp .env.example .env
# set DATUM_VERSION, POSTGRES_PASSWORD, APP_ORIGIN, COOKIE_SECURE
docker compose pull
docker compose up -d
curl http://127.0.0.1:3000/healthz
```

The matching GitHub Release also carries the same image as
`datum-<version>-image.tar.gz` with a SHA-256 checksum for offline installation.

Open `APP_ORIGIN`, create the owner and begin. PostgreSQL and artifact data live in named volumes.
For remote access, put authenticated TLS in front of the loopback application port. Do not expose
PostgreSQL or the model endpoint.

## Second pass: production operation and real-model workflows

Exercised against an isolated Docker Compose stack (own volumes, port and synthetic data) with the
configured real model. Defects found and corrected:

1. **Hard-killed worker stranded its job.** Stale leases were reclaimed only at process start, so a
   `docker kill` followed by an immediate restart (lease still valid) left the interpretation
   `running` forever. Every worker lane now re-checks periodically; verified with a live kill and with
   a regression test.
2. **False "object does not exist" diagnostics.** Review looked up only entities listed in
   `entities[]`; relations and claims that pointed at an established person or organisation directly
   were reported as unknown and unclassified, which forced every update and correction to wait for
   judgment. All referenced objects are now resolved.
3. **Owner intentions waited for judgment.** A promise or deadline stated by the owner (`intended`
   modality) is now recorded automatically, with the modality preserved; possible, desired,
   hypothetical, reported, inferred and negative material still waits. Task, commitment and target
   timeline projections read both actual and intended claims, so a recorded promise remains visible
   where it is acted on.
4. **Invention check too literal.** A label made only of words from the capture ("Pay Stadtwerke
   electricity bill") is grounded; a label with a word the capture never used is still flagged.
5. **Empty decisions.** A proposal whose every item was recorded no longer waits in Decisions because
   the model attached a warning.
6. **Decisions showed `existing 6b162af7` and raw JSON values.** Established objects are named and
   values are formatted.
7. **Sign-in rate limit returned HTTP 500.** It now returns 429 with a retry hint.
8. **"Read locally" shown for a network endpoint.** The composer and Foundation state where the text
   is read, matching Settings.
9. **Compose backups were a manual snippet.** `scripts/backup.sh --compose` and
   `scripts/restore.sh <dir> --compose` give the same checksummed layout; the scripts no longer
   `source` `.env` (JSON values such as `DATUM_AI_HEADERS` were mangled).
10. Locale hint, empty-state heading level and inactive-tab contrast (axe).

Restore drill (compose): populated stack (captures, a PDF attachment, model interpretations) backed
up, destroyed with `down -v`, recreated empty, restored; every public table's row count and content
hash and the artifact's SHA-256 matched, sign-in worked with the original password, search worked.
Host mode: backup, restore into another database and artifact directory, cancellation on a wrong
confirmation. Postgres restart under a running app recovered without intervention.

## Review pass: correctness and operational hardening

A further review of the 1.0 tree found and corrected:

1. **Recorded intentions vanished from the views that act on them.** Task and commitment projections
   read only `actual` claims, while a promise or plan is stored as `intended`. Both now read actual
   and intended claims, and the target timeline does too.
2. **Recovery could duplicate or strand work.** A lane could reclaim a job whose lease belonged to
   its own still-running handler, and a job killed on its final attempt was requeued but permanently
   unclaimable. Recovery now leaves this process's lease alone and fails a final attempt explicitly,
   invoking the same domain failure handler.
3. **Restore touched data before proving it could finish.** Checksums and both archive listings are
   validated before the database is replaced; the artifact path check no longer races `grep -q` under
   `pipefail`; unsafe artifact roots and a running host process are refused.
4. **The login limit did not normalize IPv6 addresses.** The plugin's own key generator is used, so
   one subscriber cannot rotate addresses inside its /64 to bypass the limit.
5. **Grounded labels and references were too permissive.** A label can no longer be grounded by a
   substring ("Mark" by "market"), and invented `assertedBy`, `context` or reference-value IDs are
   diagnostics before integration instead of database errors after approval.
6. **Warnings contradicted the decision state.** A model warning no longer marks a proposal as
   requiring review while also allowing it to be approved; the warning remains on the proposal and
   an approved capture links to it in the trail.
7. **Preview and calendar rendering lied in edge cases.** Claims use the owner's locale and timezone
   and resolve reference labels; date-only values no longer show the previous day west of UTC, and
   month headings stay in UTC.
8. **A transient session failure looked like a sign-out and never recovered by itself.** The shell
   shows a distinct unreachable state, retries the session check, and the retry button reports
   progress.
9. **The initial bundle loaded every editor and graph before the first capture.** Heavy routes are
   split and loaded on navigation.
10. **Form semantics and copy.** Locale selects are associated with their labels; the composer and
    Foundation report a loopback, network, unverified or offline endpoint without claiming more than
    the server knows.

Verification for this pass: strict typecheck, Biome, 150 unit/integration tests in 22 files, 24
Playwright workflows including transient session recovery, the production build, and a host backup
→ isolated restore drill with matching row counts.

## Creative pass: daily attention and provenance

Five owner-facing surfaces were added without introducing a second source of truth:

1. **Brief** (the _Today_ section of Home, from `/api/brief`). A deterministic daily or weekly reading assembled from the existing task,
   commitment, finance, review, source and conflict summaries. It shows due and overdue work,
   pending interpretations, conflicts, open questions, unclassified identities, recent captures and
   a quiet "Worth revisiting" list. It never calls a model.
2. **Resurfacing.** Sources unopened for a week, promises overdue for a week, questions open for two
   weeks, and undecided proposals or unclassified identities older than a week surface in the Brief.
   Opening a source records a local `last_opened_at`; it is not canonical knowledge, not exported and
   not read by the query engine.
3. **Entity dossiers.** An identity's tab collects open promises, open obligations, tasks linked
   through `core.related_to`, recent captures that mention it, key connections and recent changes.
   It reads existing summaries and adds no new canonical fields.
4. **Provenance walk.** Every property claim offers **Why this?**: the current statement, every
   assertion revision with qualifiers and recording time, the exact evidence attached to each
   revision, and competing current claims. It is read-only and does not require a model.
5. **Read-only calendar feed.** Settings rotates a calendar-only token and returns an ICS URL once.
   The feed exposes open tasks, promises and obligations as all-day events with stable UIDs and
   object links. The token cannot authenticate any normal API route; it is hashed at rest and can be
   revoked or rotated like any other token.

The source-reading column is part of the canonical `001_initial` schema; portable archives strip it.
Verification: 156 unit/integration tests, 27 Playwright workflows, production build and a host backup
→ isolated restore drill. The calendar feed and brief were also exercised through HTTP and the
browser; provenance and dossiers have integration and browser coverage.
