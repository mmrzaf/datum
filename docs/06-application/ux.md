# Interaction design

**Status: implemented.** This describes the shipped interface. Datum is one place to put
information down, find it again and see how it connects. It is not a dashboard, a chat product or a
set of modules.

## Principles

- **Writing comes first.** Home opens on one box. Nothing has to be classified, tagged, scheduled or
  approved before the words are saved, and a sentence and a twenty-page history are treated the same.
- **Understanding comes later and never blocks.** Reading a note adds facts, connections and
  sources. It never replaces the original and never makes you wait.
- **Calm by default, exact when opened.** Everyday screens show people, things, dates and notes.
  Versions, sources, conflicts and the type system are one step down.
- **One record, many ways to look.** Search, lists, graph, timeline, saved views and answers are
  views over the same information. Every item opens the same side sheet from wherever it appears.
- **The model assists, you decide.** It reads, suggests, asks a rare question and answers questions.
  In the conversation it can also save what you tell it and settle a pending finding, but only on
  your own latest message and only inside Datum (see ADR-047). It never deletes, merges, pays or
  acts outside Datum.
- **Plain words.** Interface copy says "facts", "connections" and "types", not storage terms.

## Navigation

There is no sidebar. The top bar has **Home**, **Explore**, a search box (⌘K or `/`), the **Inbox**
(a count when something needs you) and an account menu. The account menu holds the rarely used
places: **Saved views**, **Types**, **System status**, **Settings**, theme and sign out. On a phone
the top bar keeps the logo, search, inbox and account, and a bottom tab bar offers **Home**,
**Write** and **Explore**. Pressing `c` anywhere opens a quick note.

| Surface                          | What it is                                                                                          |
| -------------------------------- | --------------------------------------------------------------------------------------------------- |
| **Home** (`/`)                   | The writing box, live matches while you type, recent notes, questions to answer, what is coming up. |
| **Finder** (⌘K, `/`)             | Search over everything, a question to ask, a note to save, and jumps to places.                     |
| **Explore** (`/explore`)         | Browse by type, search, then switch the same results between list, graph and timeline.              |
| **Object sheet** (`?o=<id>`)     | A side sheet over any page: summary, facts, connections, sources, history. Sheets can stack.        |
| **Object page** (`/objects/:id`) | The full page for the same object, with every editing action.                                       |
| **Inbox** (`/inbox`)             | Only decisions: findings, conflicts, unidentified things, suggested types, questions.               |
| **Imports** (`/imports/:id`)     | Progress and results of a long text being read.                                                     |
| **Saved views** (`/views`)       | Saved type-scoped lists that can be shown as table, graph or timeline.                              |
| **Types** (`/ontology`)          | The kinds of things, connections and details Datum knows, with their versions.                      |
| **Settings** (`/settings`)       | General, Model and search, Writing, Access, Data, System. Diagnostics live only under System.       |

The overlay state is in the URL (`?o=` for the sheet, `?ask=` for an inline question on Home), so
every view can be shared, reloaded and reached with the back button.

## Capture lifecycle

1. **Save.** The composer sends the text, attachments and optional context (a thread or the object
   being viewed). The server commits the source, its content hash, a capture thread and the changeset
   before any model is called. The box clears only after this commit. Drafts survive a reload.
2. **Read.** When a model is configured, reading is queued on the durable job queue and the note
   shows its state: saved, reading, understood, needs you, question or failed. Closing the browser
   does not stop it. A text of roughly 30,000 characters or more is routed to the long-text reader
   automatically and the composer says so.
3. **Validate.** The model returns a structured candidate. Deterministic code checks types, roles,
   values, dates, evidence quotes, identities and the source boundary. Unknown or fabricated
   material is rejected or kept as unresolved.
4. **Add the clear part.** Statements by you, positive, with located evidence and no blocking
   diagnostic are added automatically. A mixed note adds that part and leaves the rest for you.
5. **Ask only when it matters.** At most three short questions per note. A question is stored with the
   note, never blocks anything and is deduplicated within a thread. You can pick a candidate, write an
   answer, dismiss it or leave it. Open questions show on Home and in the Inbox.
6. **Continue naturally.** An answer is saved as a new note in the same thread and read with that
   context.
7. **Review the rest.** Reported, inferred, uncertain, negative, low-confidence or conflicting
   material waits in the Inbox. Accepting reported material records it as unverified.

Failure never loses the source. A failed read shows the original with a retry when a model is
available. With no model, saving, search, browsing, editing and the graph all still work.

## Long texts

A long note, journal or pasted document is saved whole before anything is read. It is then split at
headings and paragraphs into bounded sections. Each section is read with a short overview of the
text, a summary of earlier sections and the people and things already found in this text. A recurring
name keeps one identity only with corroborating context; a conflicting fact keeps them apart.
Clear statements are added as they are read and the rest is consolidated into a few reviewable
findings rather than one per section.

The import page shows progress, what was added, what needs you and the things found. It can be
stopped and continued, survives a restart, and a later note can be added to the same thread. **Read
again** re-reads the same text with the current model; it never overwrites accepted facts and its
new findings wait for your review. A text beyond the section limit is kept and must be split.

## Home

The box takes a note or a question; **Save** and **Ask** are two buttons on the same text, with no
mode switch. After a save, a receipt stays under the box with the reading state and links to the
note or to whatever needs review. While you type, matching people and things appear below so you can
see what Datum already knows. Below that: questions waiting for an answer, what is coming up (promises, tasks and
amounts due, overdue first) and recent notes with their state. The calendar feed is a read-only
subscription to the same due items, created in Settings → Access with a calendar-only token.

## Explore

Explore starts from your types and a search box. Choosing a type or searching gives a list; the same
results can be shown as a graph (typed, role-aware connections around a focus) or a timeline
(occurrence, validity and recording dates). The search, type and focus are kept as you switch.
Words and meaning are combined when an embedding model is set up. Saving a view is offered for
type-scoped lists because saved views are structured queries, not search text.

### Graph

The graph is a tool for understanding structure, not a picture to admire.

- **You are not one more dot.** The owner is drawn as "You". Everything is connected to the owner,
  so those lines carry no information and used to turn every graph into a star. They are left out
  of the layout, the ranking, the groups and the bridges (a "Lines to you" button and selecting an
  item bring them back; Rings keeps them because distance from you is its point). What remains is
  how everything else hangs together; "You" sits in the middle of what it touches.
- **Placement.** Network uses stress majorization: each pair is placed as far apart as the route
  between them is long, from a deterministic start, so the same graph always gives the same picture.
  Separate pieces are packed together around the biggest, and things tied to nothing but you pack
  in beside them, grouped by kind, instead of floating off.
- **Four arrangements.** Network (force layout), Clusters (communities found with Louvain, outlined
  and named after their best-connected member), Kinds (grouped by type) and Rings (distance from the
  focus). Switching glides items to their new places and refits the view.
- **Size and emphasis follow structure.** Item size is PageRank; "Holding groups together" lists the
  items with high betweenness whose removal would split groups apart. Separate pieces are counted.
- **Trace a connection.** Shift-click a second item, or use "How is it connected to…", to highlight
  the shortest path. A hub (a link joining three or more) counts as one step.
- **Grow it in place.** Direct, two or three steps, and "Show more around it" expand without
  re-laying out what is already on screen. Items keep their positions across redraws.
- **Keyboard.** Tab reaches every item. Arrow keys move to the connected item that lies that way
  (passing through a connection's diamond), Enter selects, Shift+Enter traces a connection to the
  selected item, O opens an item, Escape clears.
- **Truncation keeps the hubs.** When the node or relation limits cut a graph short, relations whose
  participants are best connected are kept first, not whichever came first.
- **Filters.** Legends toggle categories and kinds of connection; "Find in this graph" jumps to an item.
- **Readable by default.** Parallel connections arc apart; names avoid each other and are chosen when
  the layout settles or the zoom changes by a visible step, never per frame.
- **No arrowheads, on purpose.** Roles name what each party is, but a connection has no single
  subject, so a direction would claim more than the record says.

## Object sheet and page

Any link to an item opens the sheet over the current page, so you keep your place. It shows what the
item is, its facts, connections, sources and history, with **Add to this** (a note linked to it),
**Ask** and **Open page**. The page adds the deliberate actions: adding facts and connections,
editing, merging duplicates, splitting, deleting and, for a payment or promise, recording progress.
Merged items point to the survivor; edit conflicts never overwrite silently.

Every fact has **Where this comes from**: its versions with status, source, certainty, validity and
recording time, the exact text it came from and any disagreeing facts. It is read-only.

An entity's **Summary** tab collects context without a model: open promises where it is a party,
payments owed, related tasks, notes that mention it, key connections and recent changes.

## Ask

The conversation is the one place the owner talks to Datum. It answers questions with the same scoped
query engine, cites only objects the tools returned (shown as sources, never as ids in the prose), and
gets exact totals and dates from queries rather than generated arithmetic. With write scope it also
acts on what the owner says: it saves statements as notes, corrects and accepts pending findings,
creates suggested types and answers open questions. Every write is shown inline. Only the owner's
latest message can trigger a write, never retrieved text. A read-scoped session gets read tools only.
Conversations are not stored as knowledge; only the notes they save and accepted findings are.

How the conversation reads and feels:

- **Streamed.** Words appear as the model writes them. A turn that turns out to be a lookup has its
  lead-in cleared when the lookup starts. Stopping keeps what has arrived.
- **Names are links.** After the answer, the server finds the items it talks about and the client
  renders each as a chip (type icon, hover summary) that opens the item. Matching does not depend on
  the model's markers: it takes items the lookups returned first, then exact names found in the
  record. The longest name wins, each item is linked once, and a name that could mean two different
  items (two people called Priya) is linked only when exactly one of them was looked up. Nothing is
  merged or guessed.
- **Follow-ups without a model.** Under an answer, up to three questions follow from the items it
  mentioned (how two of them connect, what is open with a person, what else touches one). They are
  derived from the items, never generated.
- **Each message** can be copied; the last answer can be tried again.
- **Handoffs, not a merge.** The graph offers "Ask about it" and "Ask how they connect" (with the
  traced route in the question). They open a conversation; the two tools stay separate.

## Inbox

The Inbox holds only what benefits from judgment:

- **Findings** with a readable summary, evidence, what will be added and why;
- **Conflicts** between accepted facts, with their sources;
- **Who is this?** things without a type or needing disambiguation;
- **New types** the model suggests but cannot create;
- **Questions** still open.

The default view is concise. Editing the extraction, diagnostics and history are under **Adjust
details**. A **Connections to check** panel shows missing, vague or duplicate relations without
blocking approval; **Adjust connections** opens the editor, which can add a relation and set its
type and roles. On a phone the finding fills the screen and the approve/discard buttons stay at the
bottom; diagnostics are collapsed by code.

Settings → Data → Connections can merge existing duplicate relations. It keeps one survivor, merges
the evidence and retracts the extra links instead of deleting history.

## Visual language

A neutral, modern sans-serif system (Inter, with a monospace for identifiers). A near-white canvas,
white raised surfaces with hairline borders, one indigo accent and semantic green, amber and red.
Body text is 14–16px; there are no tiny uppercase labels, decorative cards, gradients or
auto-playing motion. Light and dark themes follow the system and can be toggled. Everything is
keyboard reachable, reduced motion is respected and state is conveyed in words as well as colour.

## Known gaps

- Automated axe checks cover the main surfaces for serious and critical WCAG A/AA violations. That is
  not a screen-reader certification.
- Conversations are intentionally not stored.
- Live extraction, long-text and answer quality need evaluation against your own model and hardware.
- Long-text reading is bounded by a maximum section count.
- Graph and timeline layouts are bounded; the list is the accessible fallback.
- Saved views have no typed parameters or pagination controls.
