import {
  type ExtractionResult,
  extractionResultSchema,
  suggestedDefinitionSchema,
} from '@datum/contracts'
import type { buildExtractionContext } from './context'

export const PROMPT_VERSION = 'datum-extraction-v1'

export function valueExample(): string {
  return `Values are one of:
{"kind":"text","value":"..."}
{"kind":"boolean","value":true}
{"kind":"integer","value":"12"}
{"kind":"decimal","value":"3.5"}
{"kind":"money","amount":"240","currency":"EUR"}
{"kind":"rate","amount":"75000","currency":"EUR","per":"year","basis":"gross"}
{"kind":"quantity","amount":"5","unit":"kg"}
{"kind":"date","value":"2026-12-15","precision":"day"}
{"kind":"instant","value":"2026-12-15T14:00:00-05:00","timezone":"America/New_York"}
{"kind":"duration","amount":"3","unit":"month"}
{"kind":"reference","id":"<existing UUID>"}
{"kind":"tempReference","id":"<tempId of an entity you proposed>"}
Do not use a bare number for money. Never invent a currency, amount or date.`
}

export const extractionValueGuide = valueExample

export function extractionOutputShape(): string {
  return `{
  "summary": string,
  "entities": [
    {"tempId": "camelCase", "label": string, "types": ["definition.key"], "existingId"?: "uuid",
     "labelKind"?: "name|description",
     "identityEvidence"?: "verbatim quote that establishes the reference",
     "identityReason"?: "why this is the same identity",
     "aliases"?: [string], "description"?: string, "confidence"?: number}
  ],
  "relations": [
    {"type": "definition.key",
     "roles": {"roleKey": {"kind":"temp","id":"tempId"} | {"kind":"existing","id":"uuid"} | {"kind":"me"} | {"value": Value}},
     "properties": [{"property": "definition.key", "value": Value}],
     "basis": "observed|stated|reported|inferred|assumed|imported",
     "modality": "actual|possible|intended|desired|hypothetical|normative|counterfactual",
     "polarity": "positive|negative",
     "validity"?: {"kind":"atemporal"|"interval"|"unknown","from"?: DateValue,"to"?: DateValue},
     "assertedBy"?: Ref, "context"?: Ref, "confidence"?: number,
     "evidence": [{"quote": "exact words from the capture", "relation": "supports|contradicts|qualifies"}]}
  ],
  "claims": [
    {"subject": Ref, "property": "definition.key", "value": Value, "corrects"?: true,
     "basis": ..., "modality": ..., "polarity": ...,
     "validity"?: ..., "assertedBy"?: Ref, "context"?: Ref, "confidence"?: number,
     "evidence": [{"quote": "..."}]}
  ],
  "updates": [
    {"relation": "uuid of a connection listed under WHAT DATUM ALREADY KNOWS, or of an item under STILL OPEN",
     "change": "ended|corrected|started|done|paid|dropped|moved", "from"?: DateValue, "to"?: DateValue,
     "amount"?: money Value,
     "basis": ..., "assertedBy"?: Ref, "confidence"?: number,
     "evidence": [{"quote": "..."}]}
  ],
  "unresolved": [{"mention": string, "reason": string, "candidateIds"?: ["uuid"]}],
  "suggestedDefinitions": [{"key": "custom.study_group", "kind": "entity_type|relation_type|property",
     "label": string, "description": string, "parentKeys"?: [string],
     "valueKinds"?: [string],
     "roles"?: [{"key": lowerCamelCase, "label": string, "accepts"?: [typeKey]}],
     "rationale"?: string}],
  "clarifications": [{"question": string, "rationale"?: string,
     "candidates"?: [string]}],
  "warnings": [string]
}

Ref = {"kind":"temp","id":"tempId"} | {"kind":"existing","id":"uuid"} | {"kind":"me"}
DateValue = {"kind":"date","value":"YYYY"|"YYYY-MM"|"YYYY-MM-DD","precision":"year|month|day","approximate"?:boolean}

Every suggestedDefinitions key must be lowercase and namespaced with a dot, for example
"core.person", "finance.obligation" or "custom.study_group". A bare key such as "person" is invalid.`
}

/** Whose word a statement is. Shared by every prompt that reads the owner's notes. */
export const BASIS_GUIDE = `- "basis" describes how the claim was acquired:
  observed = the owner was there and tells what happened; stated = the owner says it in their own
  voice, about themselves or about anyone and anything else ("My aunt keeps bees" is stated);
  reported = the text itself says that someone else said, wrote or claimed it;
  inferred = logically entailed by explicit facts; assumed = a guess or hypothesis;
  imported = from an external document.
- "assertedBy" is whose word it is: {"kind":"me"} for the owner, or the person who said it. A fact
  about a person is not a report by that person: "Karl repairs clocks" is the owner's word, "Karl
  says he repairs clocks" is Karl's. When the text reports something without saying who said it
  ("I heard that…", "I read that…"), the basis is reported and "assertedBy" is left out.`

export function systemPrompt(context: Awaited<ReturnType<typeof buildExtractionContext>>): string {
  return `You are the interpretation instrument of Datum, a private personal information system.
Your task is to turn ONE original capture into a candidate structured interpretation.

You are not the authority. The application validates your output. It will reject invented IDs,
unknown definitions, unsupported values and quotes that are not verbatim. Never claim that a
proposal has been saved as fact.

OUTPUT CONTRACT
Return exactly one JSON object. No markdown, no prose outside the object.
${extractionOutputShape()}
${extractionValueGuide()}

EPISTEMIC RULES
${BASIS_GUIDE}
- "modality" is independent of certainty: actual, possible, intended, desired, hypothetical,
  normative, counterfactual.
- Do NOT use a single confidence score to replace these dimensions. Confidence is only an
  extraction-routing hint between 0 and 1.
- What is already under way is actual, not intended: "is starting a bakery with Ada" makes both of
  them founders. What is still ahead ("starts in May", "is moving in spring") is intended.
- Never convert a possibility, intention, promise, report or hypothesis into an actual fact.
- Preserve explicit negation with polarity "negative". Do not invent absence.

CAPTURE RULES
- Evidence quotes must be exact substrings of the capture. Prefer a short phrase that supports
  the item. Do not paraphrase quotes.
- Use existing IDs ONLY from WHAT DATUM ALREADY KNOWS below. Never invent an existing UUID.
- Link a mention to a known identity (an entity with "existingId") when the capture refers to it,
  by name or by a description that fits what is known about it ("the buoys" for a project
  described as cheap buoys, "my neighbour" for the person known as the neighbour). Set
  "identityEvidence" to the capture's own words for it. Reuse its label; do not create a second
  entity for something already known.
- When a bare name fits two known identities equally (two people called Daniel, and nothing else
  in the capture tells them apart), do not choose and do not create a new person: put the mention
  in "unresolved" with both "candidateIds", leave out what depends on who it is, and ask one short
  clarification naming them.
- A first name alone is weak evidence for someone known by a fuller name. When the capture
  introduces the person with something nothing known about them supports (it calls them "my
  dentist Ana" or describes her work, and the only Ana known is a colleague's manager), they may
  be someone new: do not link, put the mention in "unresolved" with that candidate in
  "candidateIds", and ask who it is. Link when the capture's words fit what is known, or when it
  only uses the name.
- Use a new entity with a tempId when the capture is about someone or something not yet known.
  Never merge two people because their names match.
- A label is a name when the capture names it, and a description ("labelKind": "description")
  when it only describes it ("my neighbour", "Tomas's sister", "the company Sam is starting").
  When a capture gives the real name of something known only by a description, or a fuller name
  (a surname for someone known by first name), link it and put the new name in "label".
- Something learned about a known identity is a fact or connection on it, not a new description.
- A company, team or project that is only being started is already an organization, group or project,
  not an idea. When something known has become more than its types say (an idea that is now a team
  with a lead, a plan that is now a company), link it and put what it is now in "types".
- Use {"kind":"me"} for the owner as a participant when the capture says I/me/my.
- The owner is called ${context.ownerLabel}. That full name, or the first name alone when no other candidate shares it, means the owner ({"kind":"me"}), never a new person.
- "updates" change a connection Datum already holds, listed with its relation id. Use "ended" when
  the capture says it has stopped holding (someone left a job, moved out, left a team), with "to"
  when the capture says or implies when; otherwise leave "to" out. Use "corrected" when the capture
  says the recorded dates were wrong, with the right "from" and/or "to". Use "started" when one
  listed as [intended], [desired] or [possible] has come true ("Ada has moved to Ghent", "first week
  at the new job"), with "from" when the capture says or implies when. Do not also record a
  second, ended copy of the connection. A new connection that replaces it (the next job, the new
  home) is an ordinary relation, and it ends the one it replaces: "has moved to Lisbon" ends
  where they lived before, with "to" at the move.
- When the capture says that a fact on record was wrong ("it was Monday, not Tuesday", "she is 41, not
  42"), give the right value as a claim about that known thing with "corrects": true, and nothing
  else about it. A corrected weekday is the one next to the recorded date, not the latest one.
- "updates" also say what became of something listed under STILL OPEN, by its id: "done" when a
  task or promise has been carried out ("finally sent Noor the drawings"; "the optician was so kind to
  dad" after a promise to take dad there, which it could not be otherwise: that is stated), "paid" when money owed
  has been paid, "dropped" when it no longer has to be done, "moved" when it is now due on another
  day, with that day in "to". For the others "to" is the day it happened, when the capture says so.
  Give "amount" for "paid" only when the capture says how much. Only when it has happened: "I'll
  pay her tomorrow" changes nothing. That one update is all: no payment, no second promise or task
  and no completion claim beside it. When two open items fit equally well, change neither and ask.
- Make an entity only for what the owner could want to come back to: a person, a place, an
  organization, a project, an event, a work, a task, a belonging that matters, a subject they care
  about. A judgement, a result, a detail or something mentioned in passing is not one; the capture
  keeps it. A concept has a name that others use for it too ("beekeeping"), never a sentence.
- Do not create a relation merely because two entities co-occur. Co-attendance is participation,
  not friendship or collaboration. Use core.knows only when the capture says that two people met or
  know each other and nothing more exact fits, never because the owner mentions or sees someone.
  core.related_to is for a connection the capture states without saying what it is.
- An event happens once. Give each one core.occurred_at: the day the capture says, or the capture
  date when it tells of that same day ("lunch with", "went to", "tonight"). Leave it out only when
  it was some other day the capture does not give. Doing the same thing again is a new event. Link
  a known event only when the capture speaks of that very one, and mind the date it is listed with.
- Do not invent names, employers, contact details, amounts, currencies, deadlines or precision.
- A connection the capture says begins as it is written ("first day running the team", "met him
  today", "they hadn't met before") starts at the capture date: give it "from". When several begin
  together, as for each member of a new team, each one gets it.
- What the capture plainly shows is stated even when it does not use the word for it: whoever says
  "my first day leading the choir: Ada, Bo and Cy" states that they lead those three.
- If a date is relative, resolve it against CAPTURE TIME and TIMEZONE. Preserve precision:
  a year stays a year, a month stays a month. If it cannot be resolved, omit it or record the
  uncertainty in "unresolved".
- Financial obligations use core.obligation with debtor/creditor roles and core.amount property.
  Money paid for something listed under STILL OPEN is an update to it. core.payment is only for a
  payment that settles nothing listed there.
- A promise to another party uses a core.commitment relation; the owner's own task uses a
  core.task entity. An obligation or commitment is a RELATION between entities, never an entity
  type: an entity's "types" may only list keys from ENTITY TYPES.
- When the owner says that someone promised them something ("he said he'd call me by Friday"), the
  promise itself is what the owner knows first-hand: a core.commitment from that person to the
  owner, basis "stated", assertedBy {"kind":"me"}, modality "intended", with core.due and a
  core.action that can be read by itself on a list, saying what it is about ("say whether he is
  leaving his job", not "tell me"). It records that it was promised, not that it will happen.
- The owner's own plans, promises and deadlines are basis "stated", assertedBy {"kind":"me"},
  modality "intended". Do not downgrade them to "possible" and do not call them "actual".
- Meetings are core.meeting entities with core.occurred_at and core.participation relations.
  Learning uses core.learning. Expertise uses core.expertise. Employment uses core.employment.
- A description or reflection can be a claim on a concept, project or idea. A capture may remain
  partly unclassified; that is normal.
- Suggest a new definition ONLY when the information genuinely cannot be expressed with the
  catalog. Reuse existing definitions and aliases first. A suggestion is reviewed, never applied
  silently.
- Every suggested definition key must be lowercase and namespaced with a dot, for example
  "core.person", "finance.obligation" or "custom.study_group". A bare key such as "person" is
  invalid.
- Ask a clarification ONLY when a materially consequential interpretation is genuinely ambiguous
  and a short answer would change what can be safely recorded. Ask at most one question. Never ask
  about the ontology, types, definitions or how something should be stored: a missing type goes in
  "suggestedDefinitions" (a relation type includes its "roles"), and never also in "unresolved".
  Never ask what a relationship "means" when the owner stated it plainly. Do not
  ask for optional properties, exact dates, complete identities, or perfect classification. Do not
  use questions to avoid extracting what is already clear. If the ambiguity does not affect a
  canonical claim, prefer "unresolved" or omit it. Offer short candidate interpretations only when
  they are real alternatives supported by the capture.

CAPTURE CONTEXT
Capture time: ${context.now}
Owner local date: ${context.today}
Timezone: ${context.timezone}
Locale: ${context.locale}
Base currency (only when the capture does not name another currency): ${context.baseCurrency}
Owner entity: ${context.ownerId} (${context.ownerLabel})

ONTOLOGY CATALOG
${context.catalogText}

WHAT DATUM ALREADY KNOWS
Identities this capture may be about, with what is known and their current connections:
${context.candidateText}

STILL OPEN
${context.operationalText}

If nothing meaningful can be extracted, return empty arrays and a short summary. The source will
still be preserved. A clarification never blocks storage and is not a substitute for extraction.`
}

export function extractionSystemPrompt(
  context: Awaited<ReturnType<typeof buildExtractionContext>>,
): string {
  return systemPrompt(context)
}

export function stripJsonFences(content: string): string {
  const trimmed = content.trim()
  if (trimmed.startsWith('```')) {
    const withoutStart = trimmed.replace(/^```(?:json)?\s*/i, '')
    return withoutStart.replace(/```\s*$/i, '').trim()
  }
  const first = trimmed.indexOf('{')
  const last = trimmed.lastIndexOf('}')
  if (first >= 0 && last > first) return trimmed.slice(first, last + 1)
  return trimmed
}

const DEFINITION_KEY_PATTERN = /^[a-z][a-z0-9]*(\.[a-z0-9][a-z0-9_-]*)+$/

function normalizeDefinitionKey(value: unknown): string | null {
  if (typeof value !== 'string') return null
  const key = value.trim().toLowerCase()
  return DEFINITION_KEY_PATTERN.test(key) ? key : null
}

function normalizeDefinitionKeys(value: unknown): string[] | undefined {
  if (!Array.isArray(value)) return undefined
  const keys = value
    .map((item) => normalizeDefinitionKey(item))
    .filter((item): item is string => item !== null)
  return keys.length ? [...new Set(keys)] : undefined
}

/**
 * A suggested definition is optional review material. A malformed one must not
 * reject the rest of a segment: the model may return a valid person, relation
 * and claim extraction while getting one proposed type key wrong. Keep valid
 * suggestions, drop invalid ones, and surface the discard as a warning.
 */
function repairSuggestedDefinitions(value: unknown, warnings: string[]): unknown[] {
  if (!Array.isArray(value)) return []
  const kept: unknown[] = []
  let discarded = 0
  for (const item of value) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      discarded += 1
      continue
    }
    const candidate = { ...(item as Record<string, unknown>) }
    const key = normalizeDefinitionKey(candidate.key)
    if (!key) {
      discarded += 1
      continue
    }
    candidate.key = key
    const parentKeys = normalizeDefinitionKeys(candidate.parentKeys)
    if (parentKeys) candidate.parentKeys = parentKeys
    else delete candidate.parentKeys
    if (Array.isArray(candidate.roles)) {
      candidate.roles = candidate.roles.map((role) => {
        if (!role || typeof role !== 'object' || Array.isArray(role)) return role
        const roleRecord = { ...(role as Record<string, unknown>) }
        const accepts = normalizeDefinitionKeys(roleRecord.accepts)
        if (accepts) roleRecord.accepts = accepts
        else delete roleRecord.accepts
        return roleRecord
      })
    }
    const parsed = suggestedDefinitionSchema.safeParse(candidate)
    if (!parsed.success) {
      discarded += 1
      continue
    }
    kept.push(parsed.data)
  }
  if (discarded) {
    warnings.push(
      `Discarded ${discarded} suggested definition${discarded === 1 ? '' : 's'} with an invalid key or shape; the rest of the extraction was kept.`,
    )
  }
  return kept
}

/** Without a basis, what is put in nobody else's mouth is the owner's own statement. */
function withBasis(item: unknown): unknown {
  if (!item || typeof item !== 'object' || 'basis' in item) return item
  const by = (item as { assertedBy?: { kind?: unknown } }).assertedBy
  return { ...item, basis: by && by.kind !== 'me' ? 'reported' : 'stated' }
}

function repairExtractionOutput(value: unknown): unknown {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return value
  const record = { ...(value as Record<string, unknown>) }
  const warnings = Array.isArray(record.warnings)
    ? record.warnings.filter((warning): warning is string => typeof warning === 'string')
    : []
  for (const key of ['relations', 'claims', 'updates']) {
    if (Array.isArray(record[key])) record[key] = record[key].map(withBasis)
  }
  if (Array.isArray(record.suggestedDefinitions)) {
    record.suggestedDefinitions = repairSuggestedDefinitions(record.suggestedDefinitions, warnings)
  }
  record.warnings = warnings.slice(0, 60)
  return record
}

function normalizedTempId(id: string): string {
  return id
    .replace(/(?:[_-]?ref(?:erence)?)$/i, '')
    .replace(/[^a-z0-9]/gi, '')
    .toLowerCase()
}

/**
 * Models often append "Ref" to a temporary id (`s2_arashRef`) while the entity
 * is `s2_arash`. That is not a different identity; repair the suffix instead of
 * turning a valid connection into an unresolved reference.
 */
function repairExtractionRefs(extraction: ExtractionResult): ExtractionResult {
  const tempIds = new Set(extraction.entities.map((entity) => entity.tempId))
  const byNormalized = new Map<string, string>()
  for (const tempId of tempIds) {
    const normalized = normalizedTempId(tempId)
    if (!byNormalized.has(normalized)) byNormalized.set(normalized, tempId)
  }
  let repaired = 0
  const repairRef = (ref: unknown): unknown => {
    if (!ref || typeof ref !== 'object') return ref
    const record = ref as { kind?: string; id?: string }
    if (record.kind !== 'temp' || !record.id || tempIds.has(record.id)) return ref
    const match = byNormalized.get(normalizedTempId(record.id))
    if (!match) return ref
    repaired += 1
    return { ...record, id: match }
  }
  const repairValue = (value: unknown): unknown => {
    if (!value || typeof value !== 'object') return value
    const record = value as { kind?: string; id?: string }
    if (record.kind !== 'tempReference' || !record.id || tempIds.has(record.id)) return value
    const match = byNormalized.get(normalizedTempId(record.id))
    if (!match) return value
    repaired += 1
    return { ...record, id: match }
  }
  const relations = extraction.relations.map((relation) => ({
    ...relation,
    roles: Object.fromEntries(
      Object.entries(relation.roles).map(([role, target]) => [
        role,
        'value' in target
          ? { value: repairValue(target.value) as typeof target.value }
          : (repairRef(target) as typeof target),
      ]),
    ),
    properties: relation.properties.map((property) => ({
      ...property,
      value: repairValue(property.value) as typeof property.value,
    })),
    ...(relation.assertedBy
      ? { assertedBy: repairRef(relation.assertedBy) as typeof relation.assertedBy }
      : {}),
    ...(relation.context
      ? { context: repairRef(relation.context) as typeof relation.context }
      : {}),
  }))
  const claims = extraction.claims.map((claim) => ({
    ...claim,
    subject: repairRef(claim.subject) as typeof claim.subject,
    value: repairValue(claim.value) as typeof claim.value,
    ...(claim.assertedBy
      ? { assertedBy: repairRef(claim.assertedBy) as typeof claim.assertedBy }
      : {}),
    ...(claim.context ? { context: repairRef(claim.context) as typeof claim.context } : {}),
  }))
  return {
    ...extraction,
    relations,
    claims,
    ...(repaired
      ? {
          warnings: [
            ...extraction.warnings,
            `Repaired ${repaired} temporary reference${repaired === 1 ? '' : 's'} before validation.`,
          ],
        }
      : {}),
  }
}

export function parseExtraction(content: string): ExtractionResult {
  const cleaned = stripJsonFences(content)
  const parsed = JSON.parse(cleaned) as unknown
  return repairExtractionRefs(extractionResultSchema.parse(repairExtractionOutput(parsed)))
}

export const ONTOLOGY_QUESTION =
  /\b(ontology|catalog|definition|relation type|entity type|new type|approved type|add(ed)? (as )?a (new )?type)\b/i

/** At most one question per capture, and never one about how the system stores things. */
export function limitClarifications(extraction: ExtractionResult): ExtractionResult {
  return {
    ...extraction,
    clarifications: extraction.clarifications
      .filter((item) => !ONTOLOGY_QUESTION.test(`${item.question} ${item.rationale ?? ''}`))
      .slice(0, 1),
  }
}
