import { type ExtractionResult, extractionResultSchema } from '@datum/contracts'
import { rolesForRelationType } from '@datum/kernel'
import { SEED_DEFINITIONS } from '@datum/ontology'
import { describe, expect, it } from 'vitest'
import { parseExtraction } from '../../packages/intelligence/src/extraction-prompt'
import type { EntityProfile } from '../../packages/intelligence/src/resolve/profiles'
import { plainlySaid } from '../../packages/intelligence/src/split'
import {
  apartFromPastEvents,
  inKnownWords,
  kinWithoutName,
  tidyExtraction,
  typedByUse,
} from '../../packages/intelligence/src/tidy'

const OWNER = '00000000-0000-4000-8000-000000000001'
const EVENT = '00000000-0000-4000-8000-000000000002'
const me = { kind: 'me' } as const
const temp = (id: string) => ({ kind: 'temp', id }) as const
const quote = [{ quote: 'some words' }]

function reading(parts: Record<string, unknown>): ExtractionResult {
  return extractionResultSchema.parse({ summary: 'A note.', ...parts })
}

function person(tempId: string) {
  return { tempId, label: tempId, types: ['core.person'], labelKind: 'name' }
}

describe('tidyExtraction', () => {
  it("takes what the owner is said to have reported as the owner's own word", () => {
    const residence = {
      type: 'core.residence',
      roles: { resident: temp('oda'), place: temp('ghent') },
      basis: 'reported',
      evidence: quote,
    }
    const tidy = tidyExtraction(
      reading({
        relations: [
          { ...residence, assertedBy: { kind: 'existing', id: OWNER } },
          { ...residence, assertedBy: temp('oda') },
          residence,
        ],
      }),
      OWNER,
    )
    expect(tidy.relations.map((item) => [item.basis, item.assertedBy?.kind])).toEqual([
      ['stated', 'me'],
      ['reported', 'temp'],
      ['reported', undefined],
    ])
  })

  it('reads a missing basis from whose word it is', () => {
    const relation = { type: 'core.knows', roles: { subject: me, contact: temp('oda') } }
    const read = parseExtraction(
      JSON.stringify({
        summary: 'A note.',
        relations: [relation, { ...relation, assertedBy: temp('oda') }],
      }),
    )
    expect(read.relations.map((item) => item.basis)).toEqual(['stated', 'reported'])
  })

  it('does not take seeing someone, or a guess, for knowing them', () => {
    const knows = {
      type: 'core.knows',
      roles: { subject: me, contact: temp('oda') },
      evidence: quote,
    }
    const met = { kind: 'interval', from: { kind: 'date', value: '2031-05-02', precision: 'day' } }
    const tidy = tidyExtraction(
      reading({
        entities: [person('oda'), person('pim')],
        relations: [
          { ...knows, basis: 'observed' },
          { ...knows, basis: 'inferred' },
          { ...knows, basis: 'stated' },
          { ...knows, basis: 'observed', validity: met },
          {
            type: 'core.family',
            roles: { person: temp('oda'), relative: temp('pim') },
            basis: 'stated',
          },
          { ...knows, roles: { subject: temp('pim'), contact: temp('oda') }, basis: 'stated' },
        ],
      }),
      OWNER,
    )
    expect(tidy.relations.map((item) => [item.type, item.basis])).toEqual([
      ['core.knows', 'stated'],
      ['core.knows', 'observed'],
      ['core.family', 'stated'],
    ])
    expect(tidy.entities).toHaveLength(2)
  })

  it('leaves a passing phrase in the note, and keeps what something is said of', () => {
    const phrase = (tempId: string) => ({
      tempId,
      label: tempId,
      types: ['core.concept'],
      labelKind: 'description',
    })
    const about = (topic: string) => ({
      type: 'core.about',
      roles: { subject: temp('book'), topic: temp(topic) },
      basis: 'stated',
      evidence: quote,
    })
    const tidy = tidyExtraction(
      reading({
        entities: [
          { tempId: 'book', label: 'A book', types: ['core.work'], labelKind: 'description' },
          phrase('passing'),
          phrase('skilled'),
          { ...phrase('beekeeping'), labelKind: 'name' },
        ],
        relations: [
          about('passing'),
          about('beekeeping'),
          {
            type: 'core.expertise',
            roles: { person: me, topic: temp('skilled') },
            basis: 'stated',
            evidence: quote,
          },
        ],
      }),
      OWNER,
    )
    expect(tidy.entities.map((item) => item.tempId)).toEqual(['book', 'skilled', 'beekeeping'])
    expect(tidy.relations.map((item) => item.type)).toEqual(['core.about', 'core.expertise'])
  })
})

describe('apartFromPastEvents', () => {
  const again = (day: string, subject: object = temp('swim')) =>
    reading({
      entities: [
        { tempId: 'swim', label: 'Swim at the lake', types: ['core.event'], existingId: EVENT },
      ],
      relations: [
        {
          type: 'core.participation',
          roles: { participant: me, event: { kind: 'existing', id: EVENT } },
          basis: 'observed',
        },
      ],
      claims: [
        {
          subject,
          property: 'core.occurred_at',
          value: { kind: 'date', value: day, precision: 'day' },
          basis: 'observed',
        },
      ],
    })
  const held = (happened: string | null) => new Map([[EVENT, { happened }]])

  it('makes a later one like it an event of its own', () => {
    const read = apartFromPastEvents(
      again('2031-09-14', { kind: 'existing', id: EVENT }),
      held('2031-05-02'),
      '2031-09-14',
    )
    expect(read.entities[0]?.existingId).toBeUndefined()
    expect(read.relations[0]?.roles.event).toEqual(temp('swim'))
    expect(read.claims[0]?.subject).toEqual(temp('swim'))
  })

  it('keeps speaking of the same one when the date fits, was still ahead, or is not known', () => {
    for (const [day, before, written] of [
      ['2031-05-02', '2031-05', '2031-06-01'],
      ['2031-05-09', '2031-05-07', '2031-05-01'],
      ['2031-05-09', null, '2031-05-09'],
    ] as const) {
      const read = apartFromPastEvents(again(day), held(before), written)
      expect(read.entities[0]?.existingId).toBe(EVENT)
    }
  })
})

describe('typedByUse', () => {
  const kernel = new Map(
    SEED_DEFINITIONS.map((seed) => [
      seed.key,
      {
        key: seed.key,
        kind: seed.kind,
        status: seed.status ?? 'active',
        body: seed.body,
        label: seed.label,
      },
    ]),
  )
  const catalog = { kernel, rolesFor: (key: string) => rolesForRelationType(key, kernel) }
  const works = (employer: object) => ({
    type: 'core.employment',
    roles: { employee: me, employer },
    basis: 'stated',
    evidence: quote,
  })

  it('makes an idea an organization once someone works there', () => {
    const known = new Map([[EVENT, { label: 'Fernhollow', typeKeys: ['core.idea'] }]])
    const read = typedByUse(
      reading({ relations: [works({ kind: 'existing', id: EVENT })] }),
      known,
      catalog,
    )
    expect(read.entities).toMatchObject([
      { existingId: EVENT, label: 'Fernhollow', types: ['core.organization'] },
    ])
    const fresh = typedByUse(
      reading({
        entities: [{ tempId: 'fern', label: 'Fernhollow', types: ['core.idea'] }],
        relations: [works(temp('fern'))],
      }),
      new Map(),
      catalog,
    )
    expect(fresh.entities[0]?.types).toEqual(['core.organization'])
  })

  it('leaves alone what is something definite, or could be one of several things', () => {
    const read = typedByUse(
      reading({
        entities: [
          { tempId: 'oda', label: 'Oda', types: ['core.person'] },
          { tempId: 'choir', label: 'the new choir', types: ['core.idea'] },
        ],
        relations: [
          works(temp('oda')),
          {
            type: 'core.manager_of',
            roles: { manager: me, report: temp('oda'), organization: temp('choir') },
            basis: 'stated',
            evidence: quote,
          },
        ],
      }),
      new Map(),
      catalog,
    )
    expect(read.entities.map((item) => item.types)).toEqual([['core.person'], ['core.idea']])
  })
})

describe('kinWithoutName', () => {
  const HILDA = '00000000-0000-4000-8000-000000000003'
  const kin = reading({
    relations: [
      {
        type: 'core.family',
        roles: { person: temp('joss'), relative: { kind: 'existing', id: HILDA } },
        basis: 'stated',
        evidence: quote,
      },
    ],
    entities: [{ tempId: 'joss', label: 'Joss', types: ['core.person'], existingId: EVENT }],
  })
  const known = (id: string, label: string, relative?: string): [string, EntityProfile] => [
    id,
    {
      id,
      label,
      described: false,
      names: [label],
      typeKeys: ['core.person'],
      description: null,
      happened: null,
      connections: relative
        ? [
            {
              relationId: 'r',
              type: 'core.family',
              participants: [
                { role: 'person', id, label },
                { role: 'relative', id: relative, label: 'someone' },
              ],
              title: null,
              from: null,
              to: null,
              basis: 'stated',
              modality: 'actual',
              polarity: 'positive',
            },
          ]
        : [],
    },
  ]
  const basis = (text: string, relative?: string) =>
    kinWithoutName(
      kin,
      new Map([known(EVENT, 'Joss'), known(HILDA, 'Hilda Brandt', relative)]),
      text,
      OWNER,
    ).relations[0]?.basis

  it('takes kinship with someone the note does not name as worked out, not as said', () => {
    expect(basis('Joss says his sister runs the bindery.')).toBe('inferred')
    expect(basis('Hilda is the sister of Joss.')).toBe('stated')
    expect(basis('His sister visited Joss.', EVENT)).toBe('stated')
  })
})

describe('plainlySaid', () => {
  it('leaves out something without a name of which only a maybe was said, but not a person', () => {
    const maybe = {
      type: 'core.participation',
      roles: { participant: temp('ivo'), event: temp('visit') },
      basis: 'reported',
      modality: 'possible',
      evidence: quote,
    }
    const said = plainlySaid(
      reading({
        entities: [
          person('ivo'),
          {
            tempId: 'visit',
            label: "Ivo's visit",
            types: ['core.event'],
            labelKind: 'description',
          },
        ],
        relations: [maybe],
      }),
      [],
      0.5,
    )
    expect(said.entities.map((entity) => entity.tempId)).toEqual(['ivo'])
    expect(said.relations).toEqual([])
  })
})

describe('inKnownWords', () => {
  const byKey = new Map(SEED_DEFINITIONS.map((seed) => [seed.key, seed])) as never
  const invested = {
    type: 'core.invested_in',
    roles: { investor: temp('oda'), investee: temp('mill') },
    basis: 'stated',
    evidence: quote,
  }

  it('keeps a connection of a kind nobody knows, with the words that say how', () => {
    const [kept] = inKnownWords(reading({ relations: [invested] }), { byKey }).relations
    expect(kept).toMatchObject({
      type: 'core.related_to',
      roles: { subject: temp('oda'), object: temp('mill') },
      properties: [{ property: 'core.description', value: { value: 'invested in' } }],
    })
  })

  it('leaves a kind the reader proposes for the owner to decide', () => {
    const read = reading({
      relations: [invested],
      suggestedDefinitions: [
        { key: 'core.invested_in', kind: 'relation_type', label: 'Invested in', description: '' },
      ],
    })
    expect(inKnownWords(read, { byKey }).relations[0]?.type).toBe('core.invested_in')
  })
})
