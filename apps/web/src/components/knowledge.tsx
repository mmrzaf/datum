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
import { formatValue } from '@datum/kernel'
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
import ReactMarkdown from 'react-markdown'
import remarkGfm from 'remark-gfm'
import { api } from '../lib/api'
import { cn, formatDate, formatMoney, modalityLabel, statusTone } from '../lib/utils'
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

export function typeTone(
  typeKey: string,
): 'accent' | 'info' | 'brass' | 'warning' | 'success' | 'neutral' {
  if (typeKey.includes('person')) return 'accent'
  if (typeKey.includes('organization') || typeKey.includes('place')) return 'info'
  if (typeKey.includes('project')) return 'brass'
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
  return (
    <Link
      to="/objects/$id"
      params={{ id: object.id }}
      className={cn(
        'group inline-flex max-w-full items-center gap-1.5 rounded-md border border-line bg-panel-raised px-2 py-1 text-[12.5px] text-ink-soft transition-colors hover:border-line-strong hover:text-ink',
        className,
      )}
    >
      <ObjectIcon
        typeKeys={object.typeKeys ?? []}
        kind={object.kind}
        className="h-3.5 w-3.5 text-faint group-hover:text-brass"
      />
      <span className="truncate">{object.label}</span>
      {showType && object.typeKeys?.[0] ? (
        <span className="shrink-0 text-[10px] uppercase tracking-wide text-faint">
          {object.typeKeys[0].split('.').pop()}
        </span>
      ) : null}
    </Link>
  )
}

export function StatusBadge({ status }: { status: string }): React.ReactElement {
  const tone = statusTone(status)
  return <Badge tone={tone}>{status.replaceAll('_', ' ')}</Badge>
}

export function ModalityBadge({ modality }: { modality: string }): React.ReactElement {
  if (modality === 'actual') return <Badge tone="outline">actual</Badge>
  return <Badge tone="info">{modalityLabel(modality)}</Badge>
}

export function BasisBadge({ basis }: { basis: string }): React.ReactElement {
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
  return <Badge tone={tone}>{basis}</Badge>
}

export function ValidityText({
  validity,
  className,
}: {
  validity: Validity
  className?: string
}): React.ReactElement {
  let text = 'time unknown'
  if (validity.kind === 'atemporal') text = 'atemporal'
  else if (validity.kind === 'interval') {
    const from = validity.from ? formatDateValue(validity.from) : '…'
    const to = validity.to ? formatDateValue(validity.to) : '…'
    text = `${from} → ${to}`
  }
  return <span className={cn('text-[11.5px] text-muted', className)}>{text}</span>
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
      return <span className="font-mono text-[13px]">{value.value}</span>
    case 'money':
      return (
        <span className="font-mono text-[13px]">{formatMoney(value.amount, value.currency)}</span>
      )
    case 'rate':
      return (
        <span className="font-mono text-[13px]">
          {formatMoney(value.amount, value.currency)} / {value.per}
          {value.basis && value.basis !== 'unknown' ? ` ${value.basis}` : ''}
        </span>
      )
    case 'quantity':
      return (
        <span className="font-mono text-[13px]">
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
        <span className="font-mono text-[13px]">
          {value.currency ?? ''} {value.lower ?? '…'} – {value.upper ?? '…'} {value.unit ?? ''}
        </span>
      )
    case 'reference':
      return <ReferenceValue id={value.id} />
    case 'location':
      return <span>{value.label ?? `${value.latitude}, ${value.longitude}`}</span>
    case 'json':
      return <code className="break-all text-[11.5px]">{JSON.stringify(value.value)}</code>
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
    return <p className="text-[12px] text-faint">No source evidence attached.</p>
  }
  return (
    <div className={cn('space-y-2.5', compact && 'space-y-2')}>
      {evidence.map((item) => (
        <figure
          key={item.id}
          className="rounded-md border border-line bg-panel-sunken/60 px-3 py-2.5"
        >
          <blockquote className="text-[12.5px] leading-relaxed text-ink-soft">
            “{item.excerpt}”
          </blockquote>
          <figcaption className="mt-1.5 flex flex-wrap items-center gap-2 text-[10.5px] text-faint">
            <Link
              to="/objects/$id"
              params={{ id: item.sourceId }}
              className="text-brass hover:underline"
            >
              {item.sourceTitle}
            </Link>
            {item.start !== null && item.end !== null ? (
              <span className="font-mono">
                chars {item.start}–{item.end}
              </span>
            ) : null}
            <span className="uppercase tracking-wide">{item.relation}</span>
            <span>{formatDate(item.createdAt)}</span>
          </figcaption>
        </figure>
      ))}
    </div>
  )
}

export function AssertionList({
  assertions,
  empty = 'No claims recorded.',
}: {
  assertions: AssertionSummaryView[]
  empty?: string
}): React.ReactElement {
  if (!assertions.length) return <p className="text-[12.5px] text-muted">{empty}</p>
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
            <span className="text-[13px] font-medium text-ink group-hover:text-brass">
              {assertion.summary}
            </span>
            <StatusBadge status={assertion.status} />
            <ModalityBadge modality={assertion.modality} />
            <BasisBadge basis={assertion.basis} />
          </div>
          <div className="flex flex-wrap items-center gap-2 text-[11px] text-faint">
            <ValidityText validity={assertion.validity} />
            {assertion.assertedBy ? <span>by {assertion.assertedBy}</span> : null}
            <span>
              {assertion.evidenceCount} evidence {assertion.evidenceCount === 1 ? 'item' : 'items'}
            </span>
            <span>{formatDate(assertion.createdAt)}</span>
          </div>
        </Link>
      ))}
    </div>
  )
}

export function PropertyList({
  claims,
  empty = 'No properties recorded.',
  onWhy,
}: {
  claims: PropertyClaimView[]
  empty?: string
  onWhy?: (assertionId: string) => void
}): React.ReactElement {
  if (!claims.length) return <p className="text-[12.5px] text-muted">{empty}</p>
  return (
    <dl className="divide-y divide-line">
      {claims.map((claim) => (
        <div
          key={claim.assertionId}
          className="grid gap-1 py-3 first:pt-0 sm:grid-cols-[180px_1fr] sm:gap-4"
        >
          <dt className="text-[12px] font-medium text-muted">{claim.propertyLabel}</dt>
          <dd className="min-w-0">
            <div className="text-[13px] leading-relaxed text-ink">
              <ValueView value={claim.value} />
            </div>
            <div className="mt-1 flex flex-wrap items-center gap-1.5">
              <StatusBadge status={claim.status} />
              <ModalityBadge modality={claim.modality} />
              <BasisBadge basis={claim.basis} />
              <ValidityText validity={claim.validity} />
              {claim.evidenceCount > 0 ? (
                <span className="text-[10.5px] text-faint">{claim.evidenceCount} evidence</span>
              ) : null}
              {onWhy ? (
                <button
                  type="button"
                  onClick={() => onWhy(claim.assertionId)}
                  className="text-[10.5px] text-brass hover:underline"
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
}: {
  relation: RelationAppearanceView
  hideSubject?: boolean
}): React.ReactElement {
  return (
    <Link
      to="/objects/$id"
      params={{ id: relation.relationId }}
      className="group block rounded-lg border border-line bg-panel-raised px-3.5 py-3 transition-colors hover:border-line-strong"
    >
      <div className="flex flex-wrap items-center gap-1.5">
        <span className="text-[13px] font-medium text-ink group-hover:text-brass">
          {relation.typeLabel}
        </span>
        <StatusBadge status={relation.status} />
        <ModalityBadge modality={relation.modality} />
        {!hideSubject && relation.isSubject ? <Badge tone="outline">subject</Badge> : null}
      </div>
      <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1">
        {relation.roles.map((role) => (
          <span
            key={`${role.roleKey}-${role.display}`}
            className="inline-flex items-center gap-1 text-[12px] text-muted"
          >
            <span className="text-[10px] uppercase tracking-wide text-faint">{role.roleLabel}</span>
            {role.object ? (
              <span className="text-ink-soft">{role.display}</span>
            ) : (
              <ValueView value={role.value ?? { kind: 'text', value: role.display }} />
            )}
          </span>
        ))}
      </div>
      <div className="mt-2 flex items-center gap-2 text-[10.5px] text-faint">
        <ValidityText validity={relation.validity} />
        {relation.evidenceCount > 0 ? <span>{relation.evidenceCount} evidence</span> : null}
      </div>
    </Link>
  )
}

export function Markdown({ children }: { children: string }): React.ReactElement {
  const transformed = children.replace(
    /\[\[([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\]\]/gi,
    (_match, id: string) => `[object ${id.slice(0, 8)}](datum-object:${id})`,
  )
  return (
    <div className="prose-datum">
      <ReactMarkdown
        remarkPlugins={[remarkGfm]}
        components={{
          a: ({ href, children: linkChildren }) => {
            if (href?.startsWith('datum-object:')) {
              const id = href.slice('datum-object:'.length)
              return (
                <Link
                  to="/objects/$id"
                  params={{ id }}
                  className="inline-flex items-center gap-1 text-brass underline"
                >
                  {linkChildren}
                </Link>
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
      <h2 className="eyebrow">{title}</h2>
      {action}
    </div>
  )
}

export function formatValueSummary(value: Value): string {
  return formatValue(value)
}
