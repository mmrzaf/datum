import type { ExtractionResult } from '@datum/contracts'

export interface ExtractionCorpusCase {
  name: string
  source: string
  extraction: ExtractionResult
  expectDiagnostics?: string[]
  expectReasons?: RegExp[]
  expectRequiresReview: boolean
}

const base = {
  updates: [],
  unresolved: [],
  suggestedDefinitions: [],
  clarifications: [],
  warnings: [],
}

export const EXTRACTION_CORPUS: ExtractionCorpusCase[] = [
  {
    name: 'ambiguous first name',
    source: 'Met Alex at the cafe. Alex mentioned a new role.',
    extraction: {
      ...base,
      summary: 'Met Alex.',
      entities: [{ tempId: 'alex', label: 'Alex', types: ['core.person'], confidence: 0.7 }],
      relations: [],
      claims: [],
      unresolved: [
        {
          mention: 'Alex',
          reason: 'Two existing people use this first name; the capture does not disambiguate.',
        },
      ],
    },
    expectReasons: [/unresolved mention/i],
    expectRequiresReview: true,
  },
  {
    name: 'reported salary claim',
    source: 'David says Daniel earns €80,000 a year. I think he may be exaggerating.',
    extraction: {
      ...base,
      summary: 'David reported Daniel’s salary.',
      entities: [
        { tempId: 'daniel', label: 'Daniel', types: ['core.person'], confidence: 0.9 },
        { tempId: 'david', label: 'David', types: ['core.person'], confidence: 0.9 },
      ],
      relations: [
        {
          type: 'core.employment',
          roles: {
            employee: { kind: 'temp', id: 'daniel' },
            employer: { kind: 'me' },
          },
          properties: [
            {
              property: 'core.compensation',
              value: {
                kind: 'rate',
                amount: '80000',
                currency: 'EUR',
                per: 'year',
                basis: 'gross',
              },
            },
          ],
          basis: 'reported',
          modality: 'actual',
          polarity: 'positive',
          assertedBy: { kind: 'temp', id: 'david' },
          confidence: 0.8,
          evidence: [{ quote: 'Daniel earns €80,000 a year', relation: 'supports' }],
        },
      ],
      claims: [],
    },
    expectReasons: [/reported, inferred, non-actual or negative/i],
    expectRequiresReview: true,
  },
  {
    name: 'hypothetical move',
    source: 'I might move to Oslo next year if the project succeeds.',
    extraction: {
      ...base,
      summary: 'A possible move to Oslo.',
      entities: [{ tempId: 'oslo', label: 'Oslo', types: ['core.place'], confidence: 0.8 }],
      relations: [],
      claims: [
        {
          subject: { kind: 'me' },
          property: 'core.note',
          value: { kind: 'text', value: 'move to Oslo' },
          basis: 'stated',
          modality: 'hypothetical',
          polarity: 'positive',
          confidence: 0.8,
          evidence: [{ quote: 'might move to Oslo', relation: 'supports' }],
        },
      ],
    },
    expectReasons: [/reported, inferred, non-actual or negative/i],
    expectRequiresReview: true,
  },
  {
    name: 'explicit negation',
    source: 'I do not work at Bosch anymore.',
    extraction: {
      ...base,
      summary: 'Denied current employment at Bosch.',
      entities: [
        { tempId: 'bosch', label: 'Bosch', types: ['core.organization'], confidence: 0.9 },
      ],
      relations: [
        {
          type: 'core.employment',
          roles: { employee: { kind: 'me' }, employer: { kind: 'temp', id: 'bosch' } },
          properties: [],
          basis: 'stated',
          modality: 'actual',
          polarity: 'negative',
          confidence: 0.9,
          evidence: [{ quote: 'do not work at Bosch', relation: 'supports' }],
        },
      ],
      claims: [],
    },
    expectReasons: [/reported, inferred, non-actual or negative/i],
    expectRequiresReview: true,
  },
  {
    name: 'label absent from capture',
    source: 'Met a person today and had coffee.',
    extraction: {
      ...base,
      summary: 'Met someone.',
      entities: [
        { tempId: 'daniel', label: 'Daniel Fischer', types: ['core.person'], confidence: 0.9 },
      ],
      relations: [],
      claims: [],
    },
    expectDiagnostics: ['ENTITY_LABEL_NOT_IN_SOURCE'],
    expectRequiresReview: true,
  },
  {
    name: 'label is only a substring of a source word',
    source: 'I paid the market stall.',
    extraction: {
      ...base,
      summary: 'Paid a market stall.',
      entities: [{ tempId: 'mark', label: 'Mark', types: ['core.person'], confidence: 0.9 }],
      relations: [],
      claims: [],
    },
    expectDiagnostics: ['ENTITY_LABEL_NOT_IN_SOURCE'],
    expectRequiresReview: true,
  },
  {
    name: 'short label word is not grounded by another word',
    source: 'I paid the tax bill.',
    extraction: {
      ...base,
      summary: 'Paid a tax bill.',
      entities: [
        { tempId: 'authority', label: 'UK tax', types: ['core.organization'], confidence: 0.9 },
      ],
      relations: [],
      claims: [],
    },
    expectDiagnostics: ['ENTITY_LABEL_NOT_IN_SOURCE'],
    expectRequiresReview: true,
  },
  {
    name: 'composed label uses separate source words',
    source: 'Pay the Stadtwerke electricity bill before Friday.',
    extraction: {
      ...base,
      summary: 'A bill to pay.',
      entities: [
        { tempId: 'bill', label: 'Pay Stadtwerke bill', types: ['core.task'], confidence: 0.9 },
      ],
      relations: [],
      claims: [],
    },
    expectRequiresReview: false,
  },
  {
    name: 'unknown operational date is not fabricated',
    source: 'Someday I want to visit Japan.',
    extraction: {
      ...base,
      summary: 'A future intention to visit Japan.',
      entities: [{ tempId: 'japan', label: 'Japan', types: ['core.place'], confidence: 0.9 }],
      relations: [],
      claims: [
        {
          subject: { kind: 'me' },
          property: 'core.note',
          value: { kind: 'text', value: 'visit Japan' },
          basis: 'stated',
          modality: 'desired',
          polarity: 'positive',
          confidence: 0.9,
          evidence: [{ quote: 'want to visit Japan', relation: 'supports' }],
        },
      ],
    },
    expectReasons: [/reported, inferred, non-actual or negative/i],
    expectRequiresReview: true,
  },
  {
    name: 'new concept suggestion',
    source: 'The electricity market moved again.',
    extraction: {
      ...base,
      summary: 'A new domain concept.',
      entities: [],
      relations: [],
      claims: [],
      suggestedDefinitions: [
        {
          key: 'personal.electricity_market',
          kind: 'entity_type',
          label: 'Electricity market',
          description: 'A proposed domain concept.',
        },
      ],
    },
    expectReasons: [/suggests new ontology definitions/i],
    expectRequiresReview: true,
  },
]
