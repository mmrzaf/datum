import type { Expression, Operand, Pattern, Term } from '@datum/contracts'
import { queryError } from './sql-fragments'

/**
 * Variables that only a connection's role names. Taking part in the connection is what binds them:
 * "whoever I worked for" needs no pattern of its own unless its type matters.
 */
export function participantsOnly(patterns: readonly Pattern[]): string[] {
  const bound = new Set(
    patterns.flatMap((pattern) => ('bind' in pattern && pattern.bind ? [pattern.bind] : [])),
  )
  const named = patterns.flatMap((pattern) =>
    pattern.kind === 'relation' ? Object.values(pattern.roles).flatMap(variablesOf) : [],
  )
  if (named.includes('me') && !bound.has('me')) {
    throw queryError('The owner is {"kind":"me"}, not a variable called me')
  }
  return [...new Set(named)].filter((name) => !bound.has(name))
}

/**
 * Two patterns that nothing links would pair everything one matches with everything the other
 * does, which reads as facts nobody stated. Such a query is refused, not answered.
 */
export function requireLinked(patterns: readonly Pattern[], where: Expression | undefined): void {
  const parent = new Map<string, string>()
  const root = (key: string): string => {
    const above = parent.get(key)
    if (above === undefined) parent.set(key, key)
    return above === undefined || above === key ? key : root(above)
  }
  const link = (keys: readonly string[]): void => {
    const [first, ...rest] = keys
    if (first === undefined) return
    const into = root(first)
    for (const key of rest) parent.set(root(key), into)
  }
  const variables = new Set<string>()
  for (const [index, pattern] of patterns.entries()) {
    if (pattern.kind === 'property') {
      link([pattern.subject, ...(pattern.value ? [pattern.value] : [])].flatMap(keyOf))
      continue
    }
    const own = pattern.bind ? `var:${pattern.bind}` : `pattern:${index}`
    variables.add(own)
    if (pattern.kind === 'entity') {
      link([own])
      continue
    }
    const roles = Object.values(pattern.roles).flatMap(keyOf)
    for (const key of roles) if (key.startsWith('var:')) variables.add(key)
    link([own, ...roles])
  }
  if (where) for (const keys of comparedTogether(where)) link(keys)
  const [first, ...rest] = variables
  if (first === undefined) return
  const stray = rest.find((key) => root(key) !== root(first))
  if (!stray) return
  const name = [stray, first].find((key) => key.startsWith('var:'))?.slice('var:'.length)
  throw queryError(
    `${name ? `“${name}”` : 'One pattern'} is not linked to the rest of the query, so everything would be paired with everything. Name it in a role of a relation pattern, or ask in two queries.`,
  )
}

function variablesOf(term: Term): string[] {
  return term.kind === 'var' ? [term.name] : []
}

function keyOf(term: Term): string[] {
  switch (term.kind) {
    case 'var':
      return [`var:${term.name}`]
    case 'object':
      return [`object:${term.id}`]
    case 'me':
      return ['me']
    case 'value':
      return []
  }
}

function comparedTogether(expression: Expression): string[][] {
  switch (expression.kind) {
    case 'and':
    case 'or':
      return expression.args.flatMap(comparedTogether)
    case 'not':
      return comparedTogether(expression.arg)
    case 'compare':
      return [[...operandKeys(expression.left), ...operandKeys(expression.right)]]
    case 'text':
    case 'exists':
      return []
  }
}

function operandKeys(operand: Operand): string[] {
  switch (operand.kind) {
    case 'property':
      return keyOf(operand.subject)
    case 'label':
    case 'types':
      return keyOf(operand.term)
    case 'list':
      return []
    default:
      return keyOf(operand)
  }
}
