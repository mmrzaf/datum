import type { RelationAppearanceView, RelationRoleView } from '@datum/contracts'

/** Connections with a doer and someone it is done to: who does it, to whom, and the words for it. */
const DEEDS: Record<string, { by: string; to: string; you: string; they: string }> = {
  'core.commitment': { by: 'committer', to: 'beneficiary', you: 'promised', they: 'promised' },
  'core.obligation': { by: 'debtor', to: 'creditor', you: 'owe', they: 'owes' },
  'core.payment': { by: 'payer', to: 'payee', you: 'paid', they: 'paid' },
}

/**
 * A connection the way one would say it on the page of one of those in it: "You promised", "Owes
 * you", and not who fills which role. `others` are the ones the words leave out.
 */
export function connectionWords(
  relation: Pick<RelationAppearanceView, 'typeKey' | 'typeLabel' | 'roles'>,
  selfId: string | undefined,
  nameOf: (object: { id: string; label: string }) => string,
): { title: string; others: RelationRoleView[] } {
  const rest = relation.roles.filter((role) => !selfId || role.object?.id !== selfId)
  const deed = DEEDS[relation.typeKey]
  const by = deed && relation.roles.find((role) => role.roleKey === deed.by)
  const to = deed && relation.roles.find((role) => role.roleKey === deed.to)
  if (deed && by?.object && to?.object) {
    const name = nameOf(by.object)
    const target = nameOf(to.object)
    const you = name === 'You'
    const verb = you ? deed.you : deed.they
    const doer = by.object.id === selfId && !you ? '' : `${name} `
    const receiver = target === 'You' ? ' you' : to.object.id === selfId ? '' : ` ${target}`
    const said = `${doer}${verb}${receiver}`
    return {
      title: said.charAt(0).toUpperCase() + said.slice(1),
      others: rest.filter((role) => role !== by && role !== to),
    }
  }
  const [other] = rest
  if (relation.typeKey === 'core.knows' && rest.length === 1 && other?.object) {
    const name = nameOf(other.object)
    if (name === 'You') return { title: 'You know each other', others: [] }
  }
  return { title: relation.typeLabel, others: rest.length ? rest : relation.roles }
}
