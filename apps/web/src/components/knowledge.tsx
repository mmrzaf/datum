import type {
  AssertionSummaryView,
  EvidenceView,
  ObjectRef,
  ObjectSummary,
  PropertyClaimView,
  RelationAppearanceView,
  Validity,
} from '@datum/contracts'
import { formatDateValue, type Value } from '@datum/contracts'
import { formatMoneyExact, formatValue } from '@datum/kernel'
import { useQuery } from '@tanstack/react-query'
import { Link } from '@tanstack/react-router'
import {
  BookOpen,
  Building2,
  Calendar,
  Circle,
  FileText,
  FolderKanban,
  GitBranch,
  GraduationCap,
  Landmark,
  Lightbulb,
  ListTodo,
  MapPin,
  MessageSquare,
  Scale,
  Sparkles,
  Target,
  User,
  Wrench,
} from 'lucide-react'
import type * as React from 'react'
import ReactMarkdown, { defaultUrlTransform } from 'react-markdown'
import remarkGfm from 'remark-gfm'
import { api } from '../lib/api'
import { connectionWords } from '../lib/connection-words'
import { useOwnerLabel } from '../lib/hooks'
import { ObjectLink } from '../lib/shell'
import { basisLabel, cn, formatDate, modalityLabel, statusLabel, statusTone } from '../lib/utils'
import { Badge } from './ui'

export function ObjectIcon({
  typeKeys = [],
  kind,
  className,
}: {
  typeKeys?: string[]
  kind?: string
  className?: string
}): React.ReactElement {
  const key = typeKeys[0] ?? ''
  const Icon = key.includes('person')
    ? User
    : key.includes('organization')
      ? Building2
      : key.includes('place')
        ? MapPin
        : key.includes('event') || key.includes('meeting')
          ? Calendar
          : key.includes('conversation')
            ? MessageSquare
            : key.includes('skill') || key.includes('learning')
              ? GraduationCap
              : key.includes('project')
                ? FolderKanban
                : key.includes('idea')
                  ? Lightbulb
                  : key.includes('task') || key.includes('commitment')
                    ? ListTodo
                    : key.includes('goal')
                      ? Target
                      : key.includes('decision')
                        ? Scale
                        : key.includes('regulation')
                          ? Landmark
                          : key.includes('work')
                            ? BookOpen
                            : key.includes('asset')
                              ? Wrench
                              : kind === 'source'
                                ? FileText
                                : kind === 'relation'
                                  ? GitBranch
                                  : kind === 'definition'
                                    ? BookOpen
                                    : kind === 'assertion'
                                      ? Sparkles
                                      : Circle
  return <Icon className={cn('h-4 w-4', className)} />
}

export function typeTone(typeKey: string): 'accent' | 'info' | 'warning' | 'success' | 'neutral' {
  if (typeKey.includes('person')) return 'accent'
  if (typeKey.includes('organization') || typeKey.includes('place')) return 'info'
  if (typeKey.includes('project')) return 'accent'
  if (typeKey.includes('idea')) return 'warning'
  if (typeKey.includes('task') || typeKey.includes('goal')) return 'success'
  return 'neutral'
}

export function TypeBadge({
  typeKey,
  label,
}: {
  typeKey: string
  label?: string | undefined
}): React.ReactElement {
  return <Badge tone={typeTone(typeKey)}>{label ?? typeKey.split('.').pop()}</Badge>
}

export function ObjectChip({
  object,
  showType = false,
  className,
}: {
  object: ObjectSummary | ObjectRef
  showType?: boolean
  className?: string
}): React.ReactElement {
  const nameOf = useOwnerLabel()
  return (
    <ObjectLink
      id={object.id}
      className={cn(
        'group inline-flex max-w-full items-center gap-1.5 rounded-md border border-line bg-panel-raised px-2 py-1 text-sm text-ink-soft transition-colors hover:border-line-strong hover:text-ink',
        className,
      )}
    >
      <ObjectIcon
        typeKeys={object.typeKeys ?? []}
        kind={object.kind}
        className="h-3.5 w-3.5 text-faint group-hover:text-accent"
      />
      <span className="truncate">{nameOf(object)}</span>
      {showType && object.typeKeys?.[0] ? (
        <span className="shrink-0 text-xs text-faint">{object.typeKeys[0].split('.').pop()}</span>
      ) : null}
    </ObjectLink>
  )
}

export function StatusBadge({
  status,
  quiet,
}: {
  status: string
  quiet?: boolean
}): React.ReactElement | null {
  if (quiet && status === 'accepted') return null
  const tone = statusTone(status)
  return <Badge tone={tone}>{statusLabel(status)}</Badge>
}

export function ModalityBadge({
  modality,
  quiet,
}: {
  modality: string
  quiet?: boolean
}): React.ReactElement | null {
  if (quiet && modality === 'actual') return null
  if (modality === 'actual') return <Badge tone="outline">{modalityLabel(modality)}</Badge>
  return <Badge tone="info">{modalityLabel(modality)}</Badge>
}

export function BasisBadge({
  basis,
  quiet,
}: {
  basis: string
  quiet?: boolean
}): React.ReactElement | null {
  if (quiet && basis === 'stated') return null
  const tone =
    basis === 'observed'
      ? 'accent'
      : basis === 'stated'
        ? 'neutral'
        : basis === 'reported'
          ? 'warning'
          : basis === 'inferred'
            ? 'info'
            : basis === 'assumed'
              ? 'danger'
              : 'outline'
  return <Badge tone={tone}>{basisLabel(basis)}</Badge>
}

export function ValidityText({
  validity,
  className,
}: {
  validity: Validity
  className?: string
}): React.ReactElement | null {
  if (validity.kind !== 'interval') return null
  const from = validity.from ? formatDateValue(validity.from) : null
  const to = validity.to ? formatDateValue(validity.to) : null
  if (!from && !to) return null
  const text = from && to ? `${from} to ${to}` : from ? `since ${from}` : `until ${to}`
  return <span className={cn('text-xs text-muted', className)}>{text}</span>
}

function ReferenceValue({ id }: { id: string }): React.ReactElement {
  const detail = useQuery({
    queryKey: ['object', id],
    queryFn: () => api.object(id),
    staleTime: 60_000,
    retry: false,
  })
  return (
    <ObjectChip
      object={{
        id,
        kind: detail.data?.object.kind ?? 'entity',
        label: detail.data?.object.label ?? `object ${id.slice(0, 8)}`,
        typeKeys: detail.data?.object.typeKeys ?? [],
        typeLabels: detail.data?.object.typeLabels ?? [],
        createdAt: detail.data?.object.createdAt ?? '',
      }}
    />
  )
}

export function ValueView({ value }: { value: Value }): React.ReactElement {
  switch (value.kind) {
    case 'text':
      return <span className="whitespace-pre-wrap">{value.value}</span>
    case 'boolean':
      return <span>{value.value ? 'yes' : 'no'}</span>
    case 'integer':
    case 'decimal':
      return <span className="font-mono text-sm">{value.value}</span>
    case 'money':
      return (
        <span className="font-mono text-sm">{formatMoneyExact(value.amount, value.currency)}</span>
      )
    case 'rate':
      return (
        <span className="font-mono text-sm">
          {formatMoneyExact(value.amount, value.currency)} / {value.per}
          {value.basis && value.basis !== 'unknown' ? ` ${value.basis}` : ''}
        </span>
      )
    case 'quantity':
      return (
        <span className="font-mono text-sm">
          {value.amount} {value.unit}
        </span>
      )
    case 'date':
      return <span>{formatDateValue(value)}</span>
    case 'instant':
      return <span>{formatDate(value.value)}</span>
    case 'duration':
      return (
        <span>
          {value.amount} {value.unit}
          {value.amount === '1' ? '' : 's'}
        </span>
      )
    case 'interval':
      return (
        <span>
          {value.start ? formatDateValue(value.start) : '…'} →{' '}
          {value.end ? formatDateValue(value.end) : '…'}
        </span>
      )
    case 'range':
      return (
        <span className="font-mono text-sm">
          {value.currency ?? ''} {value.lower ?? '…'} – {value.upper ?? '…'} {value.unit ?? ''}
        </span>
      )
    case 'reference':
      return <ReferenceValue id={value.id} />
    case 'location':
      return <span>{value.label ?? `${value.latitude}, ${value.longitude}`}</span>
    case 'json':
      return <code className="break-all text-xs">{JSON.stringify(value.value)}</code>
  }
}

export function EvidenceList({
  evidence,
  compact,
}: {
  evidence: EvidenceView[]
  compact?: boolean
}): React.ReactElement {
  if (!evidence.length) {
    return <p className="text-sm text-faint">No source text attached.</p>
  }
  return (
    <div className={cn('space-y-2.5', compact && 'space-y-2')}>
      {evidence.map((item) => (
        <figure
          key={item.id}
          className="rounded-md border border-line bg-panel-sunken/60 px-3 py-2.5"
        >
          <blockquote className="text-sm leading-relaxed text-ink-soft">
            “{item.excerpt}”
          </blockquote>
          <figcaption className="mt-1.5 flex flex-wrap items-center gap-2 text-xs text-faint">
            <Link
              to="/objects/$id"
              params={{ id: item.sourceId }}
              className="text-accent hover:underline"
            >
              {item.sourceTitle}
            </Link>
            {item.start !== null && item.end !== null ? (
              <span className="font-mono">
                chars {item.start}–{item.end}
              </span>
            ) : null}
            <span className="">{item.relation}</span>
            <span>{formatDate(item.createdAt)}</span>
          </figcaption>
        </figure>
      ))}
    </div>
  )
}

export function AssertionList({
  assertions,
  empty = 'No facts recorded.',
}: {
  assertions: AssertionSummaryView[]
  empty?: string
}): React.ReactElement {
  if (!assertions.length) return <p className="text-sm text-muted">{empty}</p>
  return (
    <div className="divide-y divide-line">
      {assertions.map((assertion) => (
        <Link
          key={assertion.id}
          to="/objects/$id"
          params={{ id: assertion.id }}
          className="group flex flex-col gap-1.5 py-3 transition-colors first:pt-0 last:pb-0 hover:bg-panel-sunken/40"
        >
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="text-sm font-medium text-ink group-hover:text-accent">
              {assertion.assertedBy ? (
                <span className="font-normal text-muted">{assertion.assertedBy} says: </span>
              ) : null}
              {assertion.summary}
            </span>
            <StatusBadge status={assertion.status} quiet />
            <ModalityBadge modality={assertion.modality} quiet />
            <BasisBadge basis={assertion.basis} quiet />
          </div>
          <div className="flex flex-wrap items-center gap-2 text-xs text-faint">
            <ValidityText validity={assertion.validity} />
            {assertion.evidenceCount > 0 ? (
              <span>
                {assertion.evidenceCount} {assertion.evidenceCount === 1 ? 'source' : 'sources'}
              </span>
            ) : null}
            <span>{formatDate(assertion.createdAt)}</span>
          </div>
        </Link>
      ))}
    </div>
  )
}

export function PropertyList({
  claims,
  empty = 'No details yet.',
  onWhy,
}: {
  claims: PropertyClaimView[]
  empty?: string
  onWhy?: (assertionId: string) => void
}): React.ReactElement {
  if (!claims.length) return <p className="text-sm text-muted">{empty}</p>
  return (
    <dl className="divide-y divide-line">
      {claims.map((claim, index) => (
        <div
          key={claim.assertionId}
          className="grid gap-1 py-3 first:pt-0 sm:grid-cols-[180px_1fr] sm:gap-4"
        >
          <dt className="text-sm font-medium text-muted">
            {/* Several of one kind in a row need to be told what they are only once. */}
            <span className={cn(claims[index - 1]?.propertyKey === claim.propertyKey && 'sr-only')}>
              {claim.propertyLabel}
            </span>
          </dt>
          <dd className="min-w-0">
            <div className="text-sm leading-relaxed text-ink">
              {claim.assertedBy ? (
                <span className="text-muted">{claim.assertedBy.label} says </span>
              ) : null}
              <ValueView value={claim.value} />
            </div>
            <div className="mt-1 flex flex-wrap items-center gap-1.5">
              <StatusBadge status={claim.status} quiet />
              <ModalityBadge modality={claim.modality} quiet />
              <BasisBadge basis={claim.basis} quiet />
              <ValidityText validity={claim.validity} />
              {claim.evidenceCount > 0 ? (
                <span className="text-xs text-faint">
                  {claim.evidenceCount} {claim.evidenceCount === 1 ? 'source' : 'sources'}
                </span>
              ) : null}
              {onWhy ? (
                <button
                  type="button"
                  onClick={() => onWhy(claim.assertionId)}
                  className="text-xs text-accent hover:underline"
                >
                  Why this?
                </button>
              ) : null}
            </div>
          </dd>
        </div>
      ))}
    </dl>
  )
}

export function RelationCard({
  relation,
  hideSubject,
  selfId,
}: {
  relation: RelationAppearanceView
  hideSubject?: boolean
  /** The item whose page this is on; it is left out of the roles since it is already the context. */
  selfId?: string
}): React.ReactElement {
  const nameOf = useOwnerLabel()
  const { title, others } = connectionWords(relation, selfId, nameOf)
  return (
    <Link
      to="/objects/$id"
      params={{ id: relation.relationId }}
      className="group block rounded-lg border border-line bg-panel-raised px-3.5 py-3 transition-colors hover:border-line-strong"
    >
      <div className="flex flex-wrap items-center gap-1.5">
        <span className="text-sm font-medium text-ink group-hover:text-accent">
          {relation.assertedBy ? (
            <span className="font-normal text-muted">{relation.assertedBy} says: </span>
          ) : null}
          {title}
        </span>
        <StatusBadge status={relation.status} quiet />
        {/* A promise is a plan by nature; saying so adds nothing. */}
        {relation.typeKey === 'core.commitment' ? null : (
          <ModalityBadge modality={relation.modality} quiet />
        )}
        {!hideSubject && relation.isSubject ? <Badge tone="outline">subject</Badge> : null}
      </div>
      {relation.about ? <p className="mt-1 text-sm text-ink-soft">{relation.about}</p> : null}
      <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1">
        {others.map((role) => (
          <span
            key={`${role.roleKey}-${role.display}`}
            className="inline-flex items-center gap-1 text-sm text-muted"
          >
            {/* With only one other in it, the kind of connection already says what they are. */}
            {selfId && others.length === 1 ? null : (
              <span className="text-xs text-faint">{role.roleLabel}</span>
            )}
            {role.object ? (
              <span className="text-ink-soft">{nameOf(role.object)}</span>
            ) : (
              <ValueView value={role.value ?? { kind: 'text', value: role.display }} />
            )}
          </span>
        ))}
      </div>
      <div className="mt-2 flex items-center gap-2 text-xs text-faint">
        <ValidityText validity={relation.validity} />
        {relation.evidenceCount > 0 ? (
          <span>
            {relation.evidenceCount} {relation.evidenceCount === 1 ? 'source' : 'sources'}
          </span>
        ) : null}
      </div>
    </Link>
  )
}

/** A name in running text that opens the item it stands for. */
export function MentionLink({
  id,
  children,
}: {
  id: string
  children: React.ReactNode
}): React.ReactElement {
  const detail = useQuery({
    queryKey: ['object', id],
    queryFn: () => api.object(id),
    staleTime: 60_000,
  })
  const object = detail.data?.object
  const kind = object?.typeLabels?.[0]
  return (
    <ObjectLink
      id={id}
      {...(object
        ? { title: [object.label, kind, object.subtitle].filter(Boolean).join(' · ') }
        : {})}
      className="mention"
    >
      {children}
    </ObjectLink>
  )
}

export function Markdown({
  children,
  hideCitations = false,
}: {
  children: string
  hideCitations?: boolean
}): React.ReactElement {
  // `[[id|Name]]` can appear while an answer streams; the finished answer is tidied by the server.
  const transformed = children.replace(
    /\[\[([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})(?:\|([^\]|]+))?\]\]/gi,
    (_match, id: string, name: string | undefined) =>
      name
        ? `[${name}](datum-object:${id})`
        : hideCitations
          ? ''
          : `[object ${id.slice(0, 8)}](datum-object:${id})`,
  )
  return (
    <div className="prose-datum">
      <ReactMarkdown
        remarkPlugins={[remarkGfm]}
        urlTransform={(url) => (url.startsWith('datum-object:') ? url : defaultUrlTransform(url))}
        components={{
          a: ({ href, children: linkChildren }) => {
            if (href?.startsWith('datum-object:')) {
              return (
                <MentionLink id={href.slice('datum-object:'.length)}>{linkChildren}</MentionLink>
              )
            }
            return (
              <a href={href} target="_blank" rel="noreferrer noopener">
                {linkChildren}
              </a>
            )
          },
        }}
      >
        {transformed}
      </ReactMarkdown>
    </div>
  )
}

export function SectionHeading({
  title,
  action,
  className,
}: {
  title: string
  action?: React.ReactNode
  className?: string
}): React.ReactElement {
  return (
    <div className={cn('mb-3 flex items-center justify-between gap-3', className)}>
      <h2 className="section-title">{title}</h2>
      {action}
    </div>
  )
}

export function formatValueSummary(value: Value): string {
  return formatValue(value)
}
