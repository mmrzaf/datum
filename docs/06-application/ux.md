# Interaction design

**Status: implemented.** This describes the shipped experience. It is not a dashboard, a chat
product or a set of domain modules. Datum is one instrument for putting information down, finding it
again and understanding how it connects.

## Design stance

- **Capture is the first act.** The composer is the primary surface. Nothing must be classified,
  tagged, scheduled or approved before the words are stored.
- **Structure is a later layer.** Interpretation adds claims, identities, relations, evidence and
  questions. It never replaces the original and never blocks leaving.
- **Calm by default, exact when opened.** Ordinary captures are accepted without a queue. The trail
  shows only the state that matters; claims, revisions, evidence, conflicts and vocabulary are
  available one layer down.
- **One record, many perspectives.** Search, the inspector, object pages, graph, timeline and saved
  perspectives are views over the same information, not separate applications.
- **The model is an instrument, not an author.** It reads where you point it (Settings says whether that is this machine), proposes, asks a rare question and
  answers bounded questions. It cannot write, delete, merge, approve or act outside Datum.

## Surfaces

| Surface                            | What it is                                                                                                                                      |
| ---------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------- |
| **Desk** (`/`)                     | Universal composer, the trail of durable captures, inline clarifications, open loops and the current decisions.                                 |
| **Brief** (`/brief`)               | A deterministic daily or weekly reading of due work, open decisions, recent captures and quiet items worth reopening.                           |
| **Explore** (`/explore`)           | One search over identities, captures, claims and vocabulary. A selected result opens in a contextual inspector without losing the search.       |
| **Foundation** (`/foundation`)     | The optional personal bootstrap: one large narrative, its durable reading progress, whole-document brief, section ledger, questions and review. |
| **Object lens** (`/objects/:id`)   | Deep inspection of an entity, relation, assertion, source or definition: claims, dossier, connections, evidence, history and actions.           |
| **Perspectives** (`/views`)        | Saved semantic queries with table, graph or timeline presentations.                                                                             |
| **Decisions** (`/review`)          | Only consequential ambiguity: interpretations, conflicts, unresolved identities, new vocabulary and open questions.                             |
| **Vocabulary** (`/ontology`)       | Runtime definitions and revisions. Reached from Decisions, the command surface or a direct URL.                                                 |
| **Connections** (`/graph?focus=…`) | A focused, role-aware neighborhood of the same record.                                                                                          |
| **Time** (`/timeline`)             | Occurrence, validity, recording and target perspectives.                                                                                        |
| **Settings** (`/settings`)         | Owner defaults, model configuration, password, tokens, calendar feed, export/import and maintenance.                                            |

The primary rail has seven destinations: Desk, Brief, Explore, Foundation, Perspectives, Decisions
and Settings. On narrow screens Foundation is labelled **History** and Perspectives **Views** so the
bottom rail stays readable. Domain types are not navigation. A person, project, obligation, idea and
conversation are reached through the same search, trail, connections and object lens.

## Brief and resurfacing

The Brief is assembled deterministically from the same summaries as Desk and the object lens: open
tasks, commitments and obligations due in the chosen window; pending interpretations, conflicts,
unanswered questions and unclassified identities; captures from the last day or week; and a
**Worth revisiting** list. It never calls a model.

Resurfacing is deliberately quiet. A source appears when it has not been opened for a week; a promise
appears after a week overdue; a question after two weeks; an undecided proposal or unclassified
identity after a week. Opening a source records local reading state only; it does not change the
source, its assertions or its export. The list is a prompt to look, not a workflow or a score.

The calendar feed is a read-only subscription to the same due items. Settings creates a short,
calendar-only credential and shows its URL once; the token appears under API tokens and can be
revoked. It grants calendar access only, not general API read access. There is no write-back.

## Provenance and dossiers

Every property claim carries **Why this?**. It opens the assertion's current statement, each
revision with its status, basis, modality, validity and recording time, the exact evidence attached
to each revision, and any competing current claims. This is a reading surface: it never accepts,
rejects or edits anything.

An entity's **Dossier** tab collects the operational context without a model: open promises where the
identity is a party, open obligations where it is debtor or creditor, tasks linked through
`core.related_to`, recent captures that mention it, key connections and recent changes. The object's
canonical claims, evidence and history remain in the other tabs.

## Capture lifecycle

1. **Store.** The composer sends the text, attachments and optional context (a thread or one or more
   objects being viewed). The server commits the source, its content hash, a capture thread and the
   changeset before any model is called. The composer clears only after this commit.
2. **Read.** When a model is configured, interpretation is queued on the durable job queue. The
   original remains visible in the trail with a live state: saved, reading, understood, needs
   judgment, question or failed. Closing the browser does not stop the request.
3. **Validate.** The model returns a structured candidate. Deterministic code checks definitions,
   roles, values, dates, evidence quotes, identities and the source boundary. Unknown or fabricated
   material is rejected or preserved as unresolved.
4. **Accept the safe part.** Owner-stated or observed, positive claims (actual, or intended, such as a promise or a plan) with located evidence
   and no blocking diagnostic may be committed automatically. A mixed capture integrates that safe
   portion and leaves only the remaining material for judgment. The trail says what was recorded.
5. **Ask only when it matters.** Interpretation may return at most three concise questions. A
   question is stored with the source, never blocks the capture and is deduplicated within a thread.
   The owner can choose a candidate, write any answer, dismiss it, or leave it for later in Decisions.
6. **Continue naturally.** An answer is stored as a new observation in the same thread, linked to the
   original source, and interpreted with that context. A later capture can resolve earlier uncertainty
   without a special workflow.
7. **Review the remainder.** Reported, inferred, assumed, possible, desired, hypothetical, negative,
   low-confidence, conflicting or structurally incomplete material stays in Decisions. Accepting
   reported material records it as unverified rather than as fact.

Failure never loses the source. A failed attempt shows the original with a retry action when the model
is available. A capture of roughly 30,000 characters or more is preserved first and routed into the
Foundation reader automatically; the composer says **Reading as one connected narrative** and links to
the run. A source above the reader's section cap is preserved and explains that it must be split into
related narratives.

## Foundation

Foundation is the same capture philosophy applied to existing context. It is optional, resumable and
available at any time from the rail, Desk, command surface and an object's **Long history** action
(which links the new narrative to that object); it is not an onboarding form.

1. **Put down the whole thing.** A title and a large text area accept a biography, journals, letters,
   notes, research or a pasted file. There are no sections, categories or mandatory questions. The
   complete text is committed as one source before any model call, even if the browser is closed
   immediately.
2. **Orient.** A bounded document brief records the shape, eras, recurring names and cautions. It is a
   reading aid, not canonical knowledge.
3. **Read in bounded sections.** Headings and paragraphs determine section boundaries, with
   sentence-safe splitting only for an unusually long paragraph. Every section sees the brief, a
   rolling summary of earlier sections, unresolved references and the identities already established
   by this narrative. One section is one bounded model call; the complete source is never repeatedly
   sent.
4. **Reuse identities inside the narrative.** A recurring person or thing can keep the same entity
   only with corroborating context: a shared role, relationship, employer, place, alias, explicit
   reference or narrative continuity. A name and compatible type discover candidates; they do not
   establish identity. A conflicting identifying fact keeps the identities separate. A model-supplied
   UUID outside the run is ignored.
5. **Record the safe part.** The same deterministic evidence and role validation and the same
   safe-subset policy apply. Repeated claims or relations from a later read are not added twice.
6. **Reconcile the whole.** After all sections, Datum checks possible same-name identities,
   contradictions, repeated claims and the explicit chronology. It keeps separate identities
   separate. At most a few consequential questions are consolidated; segment reading never asks an
   interview-style question.
7. **Leave the rest for judgment.** Reviewable material is consolidated into readable decisions rather
   than one proposal per section. The run page shows the section ledger, what was recorded
   automatically, what awaits judgment, the whole-narrative check and linked identities.
8. **Continue naturally.** A later note can be added in the same thread. It is a new observation, not
   a rewrite of the narrative.

The run is durable and controllable: **Cancel** preserves completed sections, **Resume** continues
from the first unfinished section, and a failed model call leaves the source and earlier work intact.
The run is a leased PostgreSQL job; after a process restart it is recovered and continues without a
manual step. **Re-read for review** creates a new generation over the same source. It never overwrites
accepted knowledge and produces review-only findings using the current model and vocabulary.

Settings has a small **Processing** panel for queued, running and failed work. It can retry a failed
domain operation or cancel active work; it is a diagnostic view, not a workflow the owner must manage.

The original stays inspectable from its source page. Correcting, retracting or deleting an imported
object remains a deliberate object-level action with its dependencies shown first; there is no
destructive "replace everything from this run" button.

## The trail

The trail is a chronological record, not a feed of cards. Each entry shows:

- the original words and when they were recorded;
- whether it continues a thread or was captured while looking at another object;
- the current interpretation state;
- what was already recorded, and what still needs judgment;
- any open question inline, with candidates, free text, **Dismiss** and no modal.

A source can stay unclassified forever. The trail never demands that every uncertainty be resolved.

## Clarification rules

Ask only when a materially consequential interpretation is ambiguous and a short answer would change
what can be recorded safely. Do not ask for optional properties, exact dates, complete identities or
perfect classification. Do not use a question to avoid extracting what is already clear.

An unanswered question:

- does not block storage, navigation or later captures;
- remains available from Decisions → Questions and from the source page;
- can be dismissed without deleting the source;
- can be answered later as a contextual continuation.

## Explore and the contextual inspector

Search is discovery, not proof. Explore combines lexical and, when configured, semantic candidates,
with exact type filters. Words and meaning are shown as modes rather than separate products.

Selecting a result opens a contextual inspector beside the results on desktop: type, label, description,
claims, connections and evidence, with actions to open the full record, focus Connections or ask about
it. On a narrow screen, selection opens the object lens directly, preserving the back path.

The inspector is a reading surface, not a second editor. Corrections and deeper history live in the
object lens so that the meaning of a change is explicit.

## Object lens

Every object has one page. Entity and relation pages show current claims, role participants, evidence
and history. Relation participant changes append a relation revision. Source pages show the original,
attachments, interpretation attempts, open questions and the proposal. Assertion pages show revisions
and evidence. Definition pages show body, roles, usage and revisions.

The header offers **Add to this** (a contextual capture linked to the object) and **Ask** (a question
that seeds a conversation on the Desk). Merge, split and delete remain deliberate, dependency-previewed
actions. Merged identities point to the survivor; revision conflicts never overwrite silently.

## Ask

Ask is a mode of the same composer, not a separate application. The conversation is read-only. It
streams progress, uses the same scoped semantic query engine, cites objects that tools actually
returned and displays them as links. Exact totals and dates come from deterministic queries, not
generated arithmetic. A conversation is not stored as knowledge; only explicit captures and accepted
interpretations become canonical.

With no model configured, Ask explains the limitation and points to search, exact queries and the
graph. Capture, exploration, editing and the rest of Datum remain fully usable.

## Decisions

Decisions contains only what benefits from human judgment:

- **Interpretations** with a readable summary, evidence quote, what will be recorded and why;
- **Conflicts** between accepted claims with their evidence and corrections;
- **Identities** that remain unclassified or need disambiguation;
- **New concepts** the model suggests but cannot create;
- **Questions** that are still open.

The default decision view is concise. Detailed extraction editing, diagnostics and revision history
remain available under **Adjust details**.

## Visual language

Warm paper and ink, a restrained brass accent, Newsreader for significant headings, Inter for
working text and JetBrains Mono for identifiers and exact values. Hairlines and spacing carry
structure; surfaces are quiet. There are no decorative metric cards, gradients, badge piles or
auto-playing motion. Interaction is keyboard reachable, reduced motion is respected and state is
communicated with words as well as colour.

## Known gaps

- Automated axe checks cover the main surfaces for serious/critical WCAG A/AA violations. The mobile
  navigation traps Tab focus, closes on Escape and restores focus to its trigger. This is not a
  substitute for a full screen-reader certification.
- Conversations are intentionally not persisted as transcripts.
- Live model extraction, long-narrative quality and answer quality require evaluation against the
  owner's actual model and hardware.
- Foundation reading is bounded by a maximum section count. A narrative that exceeds it must be split
  into related narratives; the original remains stored.
- Graph and timeline layouts are bounded and table/timeline fallbacks remain the accessible views.
- Saved perspectives have no typed parameters or pagination controls in this release.
