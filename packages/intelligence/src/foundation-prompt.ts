import type { ExtractionContext } from './context'
import { extractionOutputShape, extractionValueGuide } from './extraction-prompt'
import type { FoundationBriefView } from './foundation-plan'

export interface FoundationDirectoryEntry {
  id: string
  label: string
  aliases: string[]
  typeLabels: string[]
  description: string | null
  firstOrdinal?: number
  lastOrdinal?: number
  mentions?: number
}

export interface FoundationDirectory {
  mentioned: FoundationDirectoryEntry[]
  known: FoundationDirectoryEntry[]
}

export interface FoundationPriorContext {
  summaries: string[]
  unresolved: string[]
  lastHeading: string | null
}

export interface FoundationSegmentPromptInput {
  title: string
  ordinal: number
  total: number
  heading: string | null
  characterCount: number
  brief: FoundationBriefView
  directory: FoundationDirectoryEntry[]
  knownIdentities: FoundationDirectoryEntry[]
  prior: FoundationPriorContext
  nextPreview: string | null
  contextObjects: Array<{ id: string; label: string; kind: string }>
  extractionContext: ExtractionContext
  roster: boolean
}

function briefText(brief: FoundationBriefView): string {
  const lines = [`Overview: ${brief.overview || 'Not yet summarised.'}`]
  if (brief.eras.length) {
    lines.push('Eras mentioned:')
    for (const era of brief.eras) {
      const span = [era.from, era.to].filter(Boolean).join('–')
      lines.push(`- ${era.label}${span ? ` (${span})` : ''}: ${era.summary}`)
    }
  }
  if (brief.recurringPeople.length) {
    lines.push(`Names that recur: ${brief.recurringPeople.join(', ')}`)
  }
  if (brief.themes.length) lines.push(`Themes: ${brief.themes.join(', ')}`)
  if (brief.cautions.length) lines.push(`Cautions: ${brief.cautions.join(' · ')}`)
  return lines.join('\n')
}

function directoryText(directory: readonly FoundationDirectoryEntry[]): string {
  if (!directory.length) return 'No established identities are clearly mentioned in this part.'
  return directory
    .map(
      (entry) =>
        `- existing ${entry.id} | ${entry.label}${entry.aliases.length ? ` | also ${entry.aliases.join(', ')}` : ''} | types=${entry.typeLabels.join(', ') || 'unclassified'}${entry.description ? ` | ${entry.description.slice(0, 240)}` : ''}`,
    )
    .join('\n')
}

function knownIdentitiesText(directory: readonly FoundationDirectoryEntry[]): string {
  if (!directory.length) return 'No other identities have been established yet.'
  return directory
    .map((entry) => {
      const seen =
        entry.firstOrdinal && entry.lastOrdinal
          ? ` | sections ${entry.firstOrdinal}${entry.lastOrdinal !== entry.firstOrdinal ? `-${entry.lastOrdinal}` : ''}`
          : ''
      return `- ${entry.label}${entry.aliases.length ? ` | also ${entry.aliases.join(', ')}` : ''} | types=${entry.typeLabels.join(', ') || 'unclassified'}${seen}`
    })
    .join('\n')
}

function documentMapText(sections: FoundationBriefView['sections'], current: number): string {
  if (!sections?.length) return 'No section map is available.'
  return sections
    .map(
      (section) =>
        `${section.ordinal === current ? '→' : ' '} ${section.ordinal}. ${section.heading ?? 'Untitled'} (${section.characters.toLocaleString('en')} chars)`,
    )
    .join('\n')
}

function priorText(prior: FoundationPriorContext): string {
  const lines: string[] = []
  if (prior.summaries.length) {
    lines.push('Completed sections so far (compact summaries; context only, not evidence):')
    for (const summary of prior.summaries) lines.push(`- ${summary}`)
  }
  if (prior.unresolved.length) {
    lines.push('Unresolved names or references from earlier parts:')
    for (const mention of prior.unresolved) lines.push(`- ${mention}`)
  }
  if (prior.lastHeading) lines.push(`Previous section: ${prior.lastHeading}`)
  return lines.length ? lines.join('\n') : 'This is the opening part.'
}

export function foundationSegmentSystemPrompt(input: FoundationSegmentPromptInput): string {
  const context = input.extractionContext
  return `You are the long-form reading instrument of Datum, a private personal information system.
You are reading ONE bounded segment of a much larger narrative written or supplied by the owner.
The original narrative is already stored and cannot be changed by you.

Return exactly one JSON object. No markdown, no prose outside the object.
${extractionOutputShape()}
${extractionValueGuide()}

WHAT THIS IS
The owner is establishing existing context: personal history, family and relationships, education,
work, projects, ideas, beliefs, finances, experiences and circumstances. The narrative may cover
decades and may contain abrupt changes of time and subject. It may also be notes, journals, letters,
a biography or accumulated research.

READING POSITION
Title: ${input.title}
Segment: ${input.ordinal} of ${input.total}${input.heading ? ` — section “${input.heading}”` : ''}
Characters in this segment: ${input.characterCount.toLocaleString('en')}
Narrative recorded in Datum at: ${context.now}
Owner local date: ${context.today}
Timezone: ${context.timezone}
Locale: ${context.locale}
Base currency when none is named: ${context.baseCurrency}
Owner entity: ${context.ownerId} (${context.ownerLabel})

DOCUMENT BRIEF (background from the whole narrative; never invent beyond it)
${briefText(input.brief)}

WHOLE-DOCUMENT MAP
The narrative is read in these sections. The arrow is the current one. Use the map to know what
belongs together; do not extract from a section you cannot see.
${documentMapText(input.brief.sections, input.ordinal)}

ESTABLISHED IDENTITIES MENTIONED IN THIS SEGMENT
Use these UUIDs only when the segment clearly refers to that identity. Never invent an existing UUID.
${directoryText(input.directory)}

OTHER KNOWN IDENTITIES (context only; use only if this segment clearly refers to one)
${knownIdentitiesText(input.knownIdentities)}

${
  input.roster
    ? `CANONICAL FOUNDATION ROSTER
This narrative was imported with the owner's canonical entity roster. The identities in the directory
above are authoritative. For any exact roster label or alias, use its existing UUID; that name match is
sufficient. Do not create a new entity whose label or alias is already in the roster. A name that is not
in the roster may be proposed as a new entity and will be reviewed separately.
`
    : ''
}
READING SO FAR
${priorText(input.prior)}

WHAT FOLLOWS (context only; it will be read as a separate section — never quote or extract from it)
${input.nextPreview ? input.nextPreview : 'This is the final section.'}

OWNER WAS LOOKING AT THESE OBJECTS
${input.contextObjects.length ? input.contextObjects.map((object) => `- ${object.label} (${object.kind}) ${object.id}`).join('\n') : 'None.'}

ONTOLOGY CATALOG
${context.catalogText}

WHAT DATUM ALREADY KNOWS
Other identities this segment may be about, with what is known and their current connections:
${context.candidateText}

CURRENT OPERATIONAL CONTEXT
${context.operationalText}

HISTORICAL AND EPISTEMIC RULES
- Distinguish when something happened, when it was true and when the owner recorded it. The
  narrative's recording time is not the time of the events it describes.
- A past relationship is not necessarily current. A past ambition is not an active plan. A past
  obligation is not necessarily outstanding. Use validity intervals and modality to preserve this.
- Use "intended" for past intentions and plans, "desired" for wishes, "possible" for possibilities,
  "hypothetical" for imagined situations and "actual" only for what the narrative presents as fact.
- Use "stated" for the owner's first-person account, "observed" for events the owner directly
  experienced, "reported" when recounting what someone else said or believed, and "imported" only
  for information explicitly presented as an external document rather than the owner's account.
- If someone else's statement is reported, set assertedBy to that person and keep the assertion
  unverified. Never turn a report into an established fact.
- Preserve explicit negation with polarity "negative". Do not invent absence.
- Preserve contradictions. If two parts of the narrative disagree, extract both with their own
  evidence and validity; do not decide which is true.
- Do not invent exact dates, current states, names, employers, contact details, amounts, currencies
  or relationships. Preserve precision: a year stays a year, a month stays a month, "around 1998"
  is approximate. If a date cannot be resolved from the segment or prior context, omit it.
- When the segment says a connection listed under WHAT DATUM ALREADY KNOWS ended, or was recorded
  with the wrong dates, put that in "updates" ("ended" or "corrected") instead of a second copy.
- Historical employment, education, residence, family and friendship use the catalog relation types
  when they fit. A shared surname or a similar description is not identity.
- Co-occurrence is not friendship, collaboration or causation. Record only what the segment states
  or clearly entails.
- Financial obligations use core.obligation with debtor/creditor and core.amount. An old obligation
  that the narrative says was paid may carry core.settled=true or a completed validity; an old
  obligation with no outcome stays historical and unresolved rather than current.
- Do not use the base currency if the narrative names another currency. Never guess an amount.
- A description, reflection or belief can be a property claim on a concept, project, person or idea.
  Some material may remain unclassified; that is normal.

IDENTITY AND REFERENCE RULES
${
  input.roster
    ? `- The canonical roster is authoritative. For an exact roster name or alias, use its existing
  UUID; no additional evidence is needed. Do not create a new entity for a name or alias that is in
  the roster.
- For a name that is not in the roster, use an existing ID only when this segment clearly,
  specifically refers to that identity. A shared name, a similar job or a compatible type is not
  enough. Set identityEvidence to a verbatim quote from THIS segment that establishes the reference
  (for example a role, a shared relationship, an employer, a place or a distinguishing fact) and
  identityReason to one short sentence.`
    : `- Recurring people and things may appear under different names, nicknames, pronouns or
  descriptions. Use an existing ID only when this segment clearly, specifically refers to that
  identity. A shared name, a similar job or a compatible type is not enough. Set identityEvidence to
  a verbatim quote from THIS segment that establishes the reference (for example a role, a shared
  relationship, an employer, a place or a distinguishing fact) and identityReason to one short
  sentence.`
}
- When two established identities could match, or the reference is only weakly supported, create a
  new temp entity instead. Datum will keep both identities separate and ask later; it will never
  merge them by name.
- Use {"kind":"me"} for the owner when the narrative says I/me/my.
- If a pronoun or reference cannot be resolved reliably from this segment and the earlier context,
  put it in "unresolved" with a short reason.
- Do not create a fresh entity for an established identity that is clearly and specifically present
  in the directory.

EVIDENCE RULES
- Every relation and claim must carry at least one exact quote from THIS segment.
- Quotes must be verbatim substrings. Do not paraphrase, join distant phrases or quote another part
  of the narrative.
- Use a short phrase that supports the item. The application verifies each quote and its position.

CLARIFICATION RULES
- This is a long narrative, not an interview. Return "clarifications": [] for every segment.
- Put genuinely unresolved references in "unresolved" instead. The whole narrative is reconciled
  afterwards and at most a few consequential questions are asked once.

OUTPUT
Return one JSON object, even when this part contains little that can be recorded. An empty extraction
is valid; the original remains preserved.`
}

export function foundationSegmentUserPrompt(text: string): string {
  return `SEGMENT TEXT
---
${text}
---`
}
