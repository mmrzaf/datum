import { describe, expect, it } from 'vitest'
import { connectionWords } from '../../apps/web/src/lib/connection-words'

const nameOf = (object: { id: string; label: string }) =>
  object.id === 'me' ? 'You' : object.label
const party = (roleKey: string, id: string, label: string) => ({
  roleKey,
  roleLabel: roleKey,
  display: label,
  object: { id, label, kind: 'entity' as const, typeKeys: [], typeLabels: [], createdAt: '' },
})
const relation = (typeKey: string, ...roles: ReturnType<typeof party>[]) => ({
  typeKey,
  typeLabel: typeKey,
  roles,
})
const me = (role: string) => party(role, 'me', 'Owner')
const oda = (role: string) => party(role, 'oda', 'Oda')
const title = (item: ReturnType<typeof relation>, self?: string) =>
  connectionWords(item, self, nameOf).title

describe('connectionWords', () => {
  it('says who promised, owes or paid, from the page it is on', () => {
    const mine = relation('core.commitment', me('committer'), oda('beneficiary'))
    expect(title(mine, 'oda')).toBe('You promised')
    expect(title(mine, 'me')).toBe('You promised Oda')
    expect(title(mine)).toBe('You promised Oda')
    const debt = relation('core.obligation', oda('debtor'), me('creditor'))
    expect(title(debt, 'oda')).toBe('Owes you')
    expect(title(debt, 'me')).toBe('Oda owes you')
    expect(connectionWords(debt, 'oda', nameOf).others).toEqual([])
    const lent = relation('core.obligation', oda('debtor'), party('creditor', 'per', 'Per'))
    expect(title(lent, 'per')).toBe('Oda owes')
    expect(title(lent, 'oda')).toBe('Owes Per')
  })

  it('leaves other connections their kind and says who else is in them', () => {
    const job = relation(
      'core.employment',
      oda('employee'),
      party('employer', 'mill', 'Harrow Mill'),
    )
    const words = connectionWords(job, 'oda', nameOf)
    expect(words.title).toBe('core.employment')
    expect(words.others.map((role) => role.object?.label)).toEqual(['Harrow Mill'])
    expect(title(relation('core.knows', me('subject'), oda('contact')), 'oda')).toBe(
      'You know each other',
    )
  })
})
