# Worked scenarios and semantic stress tests

Use this document to turn architecture into test fixtures. Each scenario exercises capture, interpretation, integration, retrieval and correction. Symbolic IDs and example dates are illustrative. Record explicit capture context in automated tests; don't assume the current calendar date. Expected representation is semantic, not a mandatory one-row-per-item layout.

## S01 — mixed brain dump

**Input:** “Met Daniel today, he develops embedded systems. Really interesting guy. Might be useful for my hardware project. Need to pay €240 electricity bill before December 15. Learned about Rust's ownership model today. Thinking about building a small SaaS for property management. Also need to renew my passport.”

**Expected:** original source; provisional/resolved Daniel; meeting event; reported skill/expertise claim; possible relevance to a project, not confirmed collaboration; electricity obligation with amount/currency/target date if capture context resolves year; learning event and Rust concept; business idea with tentative modality; passport task without deadline. Preserve owner assessment separately from factual claim. No invented contact details, employer or payment.

**Queries:** open obligations, people with embedded-systems expertise, recent learning, ideas related to property management. Source references explain every extracted item. Follow-up “Paid the electricity bill” updates the matching obligation or remains pending if ambiguous. “Daniel told me he's leaving his company in February” is reported intention, not completed departure.

## S02 — unnamed identity and later resolution

**Input:** “Met a guy at the conference who develops industrial robots. Forgot his name.” Later: “The robotics guy from that conference was David.”

**Expected:** stable provisional person, meeting event, reported expertise, no invented name. Later resolve identity with evidence; preserve original ID or versioned mapping. If multiple conference attendees match, request clarification. Query all interactions with David and inspect original unnamed entry. Test two distinct people called David and ensure no name-only merge.

## S03 — n-ary employment and roles

**Input:** “Martin works at Siemens as a software engineer since January 2024, earning €75,000 annually.” Later: “Martin left and returned to Siemens five years later.”

**Expected:** employment relation with employee/employer roles, role/position, compensation rate and validity claim. Separate stints if meaning indicates distinct relation instances. No global unique participant tuple constraint. Salary basis and gross/net remain unknown unless stated. A graph may collapse employment to edge but must retain relation identity and evidence. Query current and historical employer, compensation history and all relations involving Siemens.

## S04 — assertions about assertions

**Input:** “David told me Martin earns €80,000 per year, but I think he might be exaggerating.” Another: “David told me Martin's business is failing, but I disagree.”

**Expected:** proposition about Martin, reported claim attributed to David, source/reporter owner, unverified status; separate owner assessment targeting claim. Do not assert salary as verified or business failure as settled fact. Query what David reported versus what owner accepts. Retain conflicting claims and evidence.

## S05 — plans, possibilities and conditions

**Inputs:** “I want to buy a car.” “I might move to Munich.” “I promised David to send research by Tuesday if he confirms the meeting.”

**Expected:** desire/intention, possible future state, conditional obligation and target if resolvable. No actual purchase, residence change or confirmed condition. Query intended/possible events separately from completed events. Show conditional commitment as conditional/activation unknown; a later confirmation or completion updates the appropriate record.

## S06 — temporal correction versus world change

**Fixture:** Jan 5 records Daniel employed at Bosch since Jan 1. Oct 3 records transition to Siemens on Sept 1. Dec 4 corrects transition to Oct 1.

**Expected:** valid Sept 15 known Oct 10 → Siemens; valid Sept 15 known Dec 5 → Bosch; valid Oct 15 known Dec 5 → Siemens. Earlier belief and original source remain inspectable. Test correction reason, previous revision, explicit time boundary and query cutoff consistency. If input only says “in September,” preserve approximate precision rather than assume first day.

## S07 — debt and progressive formalization

**Input:** “I might owe John some money.” Later: “I borrowed €500 from John.” Later: “Paid him back €200.”

**Expected:** first source saved without schema/known amount; candidate obligation/possible claim; debt concept reused or proposed; known amount and currency integrated with debtor/creditor; later repayment allocated to matching debt or reviewed if ambiguous. Exact accepted balance €300 after qualifying allocation. Another unknown debt is disclosed as incomplete; never add EUR to USD. New concept definition/mapping can be reviewed and versioned without app redeploy for ordinary ontology data.

## S08 — ambiguous follow-up and idempotency

**Fixture:** two unpaid electricity bills exist. Input “Paid that bill.”

**Expected:** no arbitrary choice; show candidates, ask or defer. Owner selects bill A; apply payment/status command once. Retrying identical request returns previous committed result, and altered payload with same idempotency key fails. Simulate failure after some inserts, verify rollback and source still exists. Do not double count payment allocation.

## S09 — knowledge conflict and decision rationale

**Inputs:** “I learned that small manufacturers struggle with inventory.” “I chose idea A because I assumed that was their biggest issue.” Later: “Research suggests inventory was not the main problem.”

**Expected:** learning event, reported general claim, owner assumption, decision and alternatives/rationale linked to the earlier assertion revision; later contrary evidence and updated understanding. Query what the owner believed at the decision time; do not rewrite history with hindsight. External knowledge stays linked to ideas/projects where relevant.

## S10 — unknown concept and ontology evolution

**Input:** a new semiconductor manufacturing concept not in catalog.

**Expected:** source preserved, extracted provisional concepts/relations, search similar definitions, no silent permanent ontology mutation. Owner approves a definition, adds constraints later and maps provisional records; historical interpretation remains traceable. Test rename without breaking ID, incompatible semantic revision without silent reinterpretation, saved query diagnostic after role split. A philosophical reflection may remain unclassified forever.

## S11 — graph role semantics and actual-world scope

**Fixture:** owner and Daniel attend a meeting; Daniel reports embedded-systems expertise; a project requires the skill; a possible future collaboration is recorded.

**Expected:** graph paths through meeting participation and skill; no automatic friendship/collaboration assertion. Query accepted actual scope excludes hypothetical collaboration; alternate scope shows it clearly. Graph hop count counts semantic relation transitions; cycles terminate, depth/node/path caps disclose truncation. Clicking path reveals source and underlying roles.

## S12 — external world affects owner

**Input:** “A new regulation might affect my property-management project.”

**Expected:** reported external development and possible impact relation, source attribution and uncertainty; no automatic legal conclusion, fabricated text or external action. Query affected projects and assumptions to investigate. The system can store external world knowledge without trying to index the entire world.

## S13 — rich retrieval and agent session

**Question:** “Who do I know with relevant skills for my current business ideas, excluding people I decided not to collaborate with?”

**Expected:** dynamic ontology discovery, query relevant ideas, semantic ranking of skill concepts, exact role/identity/time filters, explicit decision exclusion, bounded graph traversal and evidence inspection. Report why candidates match and limitations. Do not treat absence of a known exclusion as proof of approval; distinguish query policy from recorded negative decision. Stop when answered, no outreach. Verify exact query result independent of model and that only scoped tool access is possible.

## S14 — interruption, recovery and deletion

**Fixture:** save source, crash model, retry; fail index update; merge identities incorrectly; restore from backup; delete a source and dependent data.

**Expected:** source durable and manual access works; retry idempotent; exact query works despite missing embedding; merge reversible where practical; restored canonical records and file hashes match; deletion preview and removal of appropriate dependent claims/derived artifacts, historical retention policy explicit. Offline backups remain governed by their retention policy. No sensitive payloads in logs.

## S15 — values, unknowns and partial time

**Inputs:** “His salary is unknown.” “He has no salary.” “He earns somewhere between €4,000 and €6,000 per month.” “We met sometime in 2024.”

**Expected:** unknown versus explicit absence, range with currency/rate, approximate/partial date. No zero substituted for unknown, no exact day invented, no global scalar salary assignment. Exact query comparisons must define range semantics and flag uncertain matches; aggregate cannot use a midpoint silently.

## S16 — Foundation narrative bootstrap

**Input:** a multi-section personal narrative spanning decades, with recurring names and aliases, a past employer, an old intention, a reported statement, an old financial obligation, a contradiction and two same-named but different entities. The text is larger than the model context.

**Expected:** the complete source is preserved before reading. Heading-aware sections are bounded and read in order with a document brief, rolling context and a run-scoped identity directory. A recurring person is linked within that narrative; a lookalike outside it or an ambiguous same-name pair remains separate. Past employment keeps a validity interval, past intention stays `intended`, reported material stays unverified, and contradictory current claims produce a visible conflict. Safe material is integrated section by section; review material is consolidated and does not become one proposal per section. At most a few consequential questions are asked. Cancel/fail retains completed sections; resume does not duplicate identities or claims. A review-only re-read links the same source and does not overwrite accepted knowledge. The resulting entities, claims, graph, timeline, search results and later short captures use the ordinary semantic model.

## Fixture format suggestion

Store synthetic fixture source text, recording context, pre-existing definitions and object refs, expected semantic units, forbidden inventions, allowed ambiguity, expected changeset/review outcome, read queries and evidence. Use deterministic extraction stubs for integration; evaluate LLM separately. Link acceptance IDs/tests to the relevant scenario. Do not store actual private captures in repository or CI.
