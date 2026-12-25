# Interaction design

**Status: implemented.** This describes the shipped interface. Datum is someone to talk to who
remembers. Notes, connections and the graph come out of what is said; they are never the price of
saying it.

## Principles

- **Talking comes first.** The first page is a conversation. Nothing has to be classified, tagged,
  scheduled or approved, and nothing has to be marked as a note or a question.
- **Answer the person before the information.** Datum answers like a friend with a good memory:
  briefly, in ordinary words, with at most one question. Bookkeeping never enters the conversation;
  a quiet line under the owner's words says what became of them.
- **Understanding comes later and never blocks.** Reading a note adds facts, connections and
  sources. It never replaces the original and never makes you wait.
- **Calm by default, exact when opened.** Everyday screens show people, things, dates and notes.
  Versions, sources, conflicts and the type system are one step down.
- **One record, many ways to look.** Search, lists, graph, timeline, saved views and answers are
  views over the same information. Every item opens the same side sheet from wherever it appears.
- **The model assists, you decide.** It reads, suggests, asks a rare question and answers questions.
  In the conversation it can also settle a pending finding, but only one it has just shown you, only
  on your own latest message and only inside Datum (ADR-047, ADR-057). It never deletes, merges, pays
  or acts outside Datum.
- **Plain words.** Interface copy says "facts", "connections" and "types", not storage terms.

## Navigation

There is no sidebar. The top bar has **Talk**, **Notes**, **You**, **Explore**, a search box (⌘K or `/`), the **Inbox**
(a count when something needs you) and an account menu. The account menu holds the rarely used
places: **Saved views**, **Types**, **System status**, **Settings**, theme and sign out. On a phone
the top bar keeps the logo, search, inbox and account, and a bottom tab bar offers the four places.
Pressing `c` anywhere opens a quick note.

| Surface                          | What it is                                                                                                                                              |
| -------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Talk** (`/`)                   | The conversation, with what is coming up beside it.                                                                                                     |
| **Notes** (`/notes`)             | Everything kept, by day, in your own words, with what became of each note. A plain note can be written here without talking.                            |
| **You** (`/you`)                 | What Datum understands about you, line by line, with the words each line rests on.                                                                      |
| **Finder** (⌘K, `/`)             | Search over everything, something to say, a note to save, and jumps to places. Enter opens the best match; a sentence is said instead.                  |
| **Explore** (`/explore`)         | Browse by type, search, then switch the same results between list, graph and timeline.                                                                  |
| **Object sheet** (`?o=<id>`)     | A side sheet over any page: summary, facts, connections, sources, history. An item opened from a sheet replaces it, and Back returns to the one before. |
| **Object page** (`/objects/:id`) | The full page for the same object, with every editing action.                                                                                           |
| **Inbox** (`/inbox`)             | Only decisions: findings, conflicts, unidentified things, suggested types, questions.                                                                   |
| **Imports** (`/imports/:id`)     | Progress and results of a long text being read.                                                                                                         |
| **Saved views** (`/views`)       | Saved type-scoped lists that can be shown as table, graph or timeline.                                                                                  |
| **Types** (`/ontology`)          | The kinds of things, connections and details Datum knows, with their versions.                                                                          |
| **Settings** (`/settings`)       | General, Model and search, Writing, Access, Data, System. Diagnostics live only under System.                                                           |

The sheet is in the URL (`?o=`), so every view can be reloaded and reached with the back button, and
opening one keeps the place on the page beneath it. What another page hands to the conversation is
passed in memory: no link can put words in the owner's mouth.

## Capture lifecycle

A note comes from the conversation or is written by itself. Both take the same path.

1. **Save.** The text goes to the server with its attachments and optional context (a thread or the
   object being viewed). The server commits the source, its content hash, a capture thread and the changeset
   before any model is called. The box clears only after this commit. Drafts survive a reload.
2. **Read.** When a model is configured, reading is queued on the durable job queue and the note
   shows its state: saved, reading, understood, needs you, question or failed. Closing the browser
   does not stop it. A text of roughly 30,000 characters or more is routed to the long-text reader
   automatically and the composer says so.
3. **Validate.** The model returns a structured candidate. Deterministic code checks types, roles,
   values, dates, evidence quotes, identities and the source boundary. Unknown or fabricated
   material is rejected or kept as unresolved.
4. **Add the clear part.** Statements by you, positive, with located evidence and no blocking
   diagnostic are added automatically, corrections included. A mixed note adds that part and leaves
   the rest for you. A note that says something is done, paid, dropped or due another day changes that
   item (ADR-059). A note said in conversation leaves nothing to review: what is not plain stays in
   your words.
5. **Ask only when it matters.** At most three short questions per note. A question is stored with the
   note, never blocks anything and is deduplicated within a thread. You can pick a candidate, write an
   answer, dismiss it or leave it. Open questions show under the note and in the Inbox, and Datum may
   ask one when it fits the conversation, once.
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

## Talk

One conversation that goes on. Yesterday's words are above today's, on every device.

- **The first word can be Datum's.** Opening the page after a while away, it may bring up one thing
  whose moment has come. It says nothing when nothing is worth it.
- **Streamed, and ready.** Code has gathered what Datum needs before the model is asked, so most
  replies start without a lookup. When something is looked up, a short line says so. Stopping keeps
  what has arrived. The last reply can be tried again.
- **What you said is safe first.** It is stored before the model is asked; when the model is away the
  words stay and the reply says so plainly.
- **Kept or passing.** What tells something becomes a note word for word. A question or a "thanks"
  does not. The menu on a message keeps it, lets it go or removes it with everything read from it.
- **The quiet line.** Under your words stands what changed: "Done", "Paid", "Due 30 Dec", the people
  it touched, a question if there is one.
- **Names are links.** After the reply, the server finds the people and things it talks about and the
  first mention of each opens its sheet. A first name links only to a person, and a name that could
  mean two is linked only when exactly one of them was in view. Nothing is guessed.
- **Coming up** stands beside the conversation: promises, tasks and money due, overdue first. On a
  phone it folds into one line. The calendar feed is a read-only subscription to the same items,
  created in Settings → Access with a calendar-only token.
- **Handoffs.** "Talk about it" on an item, a finding or a route in the graph opens the conversation
  with that in view. The tools stay separate.

Exact totals and dates come from queries, never from the model's arithmetic. Only the owner's latest
message can settle anything, never text found in a note.

## Notes and You

**Notes** lists everything kept, newest first and grouped by day, each with its quiet line and "Add
to this" to continue it. **You** shows the portrait (ADR-058) in four parts: going on now, on your
mind, what matters to you, how you are. "Your words" shows what a line rests on, "Not right" removes
it for good. Your facts and connections are one link away.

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
  item bring them back; in Rings the first ring already says what is tied to you). What remains is
  how everything else hangs together; "You" sits in the middle of what it touches.
- **People first** (ADR-056). People are tinted discs with their initials (none for someone known
  only by a description), sized by how many of your notes speak of them, and named before anything
  else; under a name, a stated relation to you says how they stand to you ("Family", "Manager").
  Organizations, events, projects and places are the settings that bring people together, drawn as
  smaller shapes; ideas, tasks and things are smaller still. A line between two people is drawn in
  the people colour.
- **Placement.** Network uses stress majorization: each pair is placed as far apart as the route
  between them is long, from a deterministic start, so the same graph always gives the same picture.
  A thing with a single tie hangs beside the item it belongs to, fanned out in the room its other
  lines leave, and is named when that item is in play or the view is close. Separate pieces are
  packed together around the biggest, and things tied to nothing but you pack in beside them, people
  first, instead of floating off.
- **Three arrangements.** Network, Groups (outlined, and named after a setting all their people
  share, such as a team or a club, or else after their people) and Rings (distance from the focus).
  Switching glides items to their new places and refits the view.
- **Groups come from people.** Two people are tied by what is stated between them and by every
  setting they share, a big setting loosely and a place barely; the groups are the communities of
  those ties. A group needs two members of its own; an item with what hangs from it is not one.
  Groups describe structure, not friendship.
- **Size and emphasis.** People are sized by mentions, things by PageRank; "Holding groups together"
  lists the items with high betweenness whose removal would split groups apart. Separate pieces are
  counted.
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
- **How a connection is held.** A line in the owner's own words is drawn firm; one held on
  someone's word, or a suggestion the owner confirmed, is fainter. Selecting a line says which, and
  "Where this comes from" opens it with its sources.
- **Possible connections** are a separate layer, off until asked for: dashed lines between drawn
  items that Datum worked out. They never move the layout or count in the ranking. Selecting one
  shows why, with Confirm, Not true and Later.
- **On a phone** the first view frames about a dozen people around the one written about most (or
  the focus) at a readable size; the rest is a pinch or "Fit" away. The side panel sits below the
  drawing, so what is selected opens in a panel just above the tab bar, over the drawing, with a
  close button, and the drawing slides up when the chosen item would be under it.
- **In Rings** each ring's name sits in the widest empty stretch of the ring, and lines that do not
  step from one ring to the next are faint, so the rings read as layers.
- **Around one item,** the line between it and you is drawn, because there it is the point. Around
  you, two steps is the default: one step around the owner is only a star.
- **No arrowheads, on purpose.** Roles name what each party is, but a connection has no single
  subject, so a direction would claim more than the record says.

## Object sheet and page

Any link to an item opens the sheet over the current page, so you keep your place. It shows what the
item is, its facts, connections, sources and history, with **Add a note** (linked to it),
**Talk about it** and **Open page**. The page adds the deliberate actions: adding facts and connections,
editing, merging duplicates, splitting, deleting and, for a payment or promise, recording progress.
Merged items point to the survivor; edit conflicts never overwrite silently.

Every fact has **Where this comes from**: its versions with status, source, certainty, validity and
recording time, the exact text it came from and any disagreeing facts. It is read-only.

Each fact in the sheet opens its own page. There **Revise claim** corrects the value (text, numbers
and dates), the period it held ("2021", "2021-09" or "2021-09-14", or empty when unknown), whether
it stands and how certain it is; the earlier version stays in the history. Status and source are
in plain words: Recorded, Not checked, Disputed, Withdrawn; Seen, Said, Told, Worked out. Someone
else's fact or connection is introduced by who said it ("Ines says"), and its page offers **I
agree**; once agreed it links to the owner's own copy ("You agree").

An entity's **Summary** tab collects context without a model: open promises where it is a party,
payments owed, related tasks, notes that mention it, key connections and recent changes.

## Inbox

The Inbox holds only what benefits from judgment:

- **Findings** with a readable summary, evidence, what will be added and why;
- **Conflicts** between facts the owner holds, with their sources. Where the owner and someone
  else, or two other people, see it differently, the tab shows it apart under **People disagree**;
  that is not counted as something to fix;
- **Who is this?** things without a type or needing disambiguation, and identities that could be
  one ("Possibly the same"), each with its reasons: keep one, or say they are different;
- **New types** the model suggests but cannot create;
- **Questions** still open;
- **Worth a look**: connections no single note states, worked out from what the owner holds, a
  few at a time. Each says why in words and opens the quotes it rests on; **Confirm** records it as
  the owner's own (inferred) fact, **Not true** records that it is false so it is never offered
  again, **Later** hides it for a month. **Reflect** looks across everything on request. These are
  not counted as open items, because nothing waits on them.

A fact someone else stated reads as theirs ("Ines says") and stays out of the default view. **I
agree** on that fact records it as the owner's own, keeping who said it first.

An object's sheet lists its **Possible connections** apart from its connections, with a dashed
outline and the same three answers.

The default view is concise. Editing the extraction, diagnostics and history are under **Adjust
details**. A **Connections to check** panel shows missing, vague or duplicate relations without
blocking approval; **Adjust connections** opens the editor, which can add a relation and set its
type and roles. On a phone the finding fills the screen and the approve/discard buttons stay at the
bottom; diagnostics are collapsed by code.

Settings → Data → Connections can merge existing duplicate relations. It keeps one survivor per
stint, merges the evidence and retracts the extra links instead of deleting history. Two periods
with a gap between them stay two connections.

## Visual language

A neutral, modern sans-serif system (Inter, with a monospace for identifiers). A near-white canvas,
white raised surfaces with hairline borders, one indigo accent and semantic green, amber and red.
Body text is 14–16px; there are no tiny uppercase labels, decorative cards, gradients or
auto-playing motion. Light and dark themes follow the system and can be toggled. Everything is
keyboard reachable, reduced motion is respected and state is conveyed in words as well as colour.

## Known gaps

- Automated axe checks cover the main surfaces for serious and critical WCAG A/AA violations. That is
  not a screen-reader certification.
- Live extraction, long-text and answer quality need evaluation against your own model and hardware.
- Long-text reading is bounded by a maximum section count.
- Graph and timeline layouts are bounded; the list is the accessible fallback.
- Saved views have no typed parameters or pagination controls.
