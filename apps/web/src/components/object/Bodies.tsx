import type { DefinitionDetailView, ObjectDetail } from '@datum/contracts'
import { Link } from '@tanstack/react-router'
import { Download, FileText } from 'lucide-react'
import * as React from 'react'
import { useClarifications } from '../../lib/hooks'
import { formatBytes, formatDate, formatDateTime } from '../../lib/utils'
import { SectionHeading, StatusBadge } from '../knowledge'
import { ClarificationPrompt } from '../notes/Clarification'
import { Badge, Button } from '../ui'

export function DefinitionBody({
  definition,
}: {
  definition: DefinitionDetailView
}): React.ReactElement {
  return (
    <div className="space-y-5">
      <div className="grid gap-3 sm:grid-cols-3">
        <div className="rounded-md border border-line bg-panel-sunken px-3 py-2">
          <div className="text-xs text-faint">Key</div>
          <div className="mt-1 font-mono text-sm text-ink">{definition.key}</div>
        </div>
        <div className="rounded-md border border-line bg-panel-sunken px-3 py-2">
          <div className="text-xs text-faint">Kind</div>
          <div className="mt-1 text-sm text-ink">{definition.kind.replace('_', ' ')}</div>
        </div>
        <div className="rounded-md border border-line bg-panel-sunken px-3 py-2">
          <div className="text-xs text-faint">Version</div>
          <div className="mt-1 font-mono text-sm text-ink">r{definition.revision}</div>
        </div>
      </div>
      {definition.parents.length ? (
        <div>
          <SectionHeading title="Kind of" />
          <div className="flex flex-wrap gap-1.5">
            {definition.parents.map((parent) => (
              <Badge key={parent} tone="outline">
                {parent}
              </Badge>
            ))}
          </div>
        </div>
      ) : null}
      {definition.roleDescriptions.length ? (
        <div>
          <SectionHeading title="Roles" />
          <div className="divide-y divide-line rounded-md border border-line">
            {definition.roleDescriptions.map((role) => (
              <div key={role.key} className="px-3 py-2.5">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-sm font-medium text-ink">{role.label}</span>
                  <Badge tone="outline">{role.cardinality}</Badge>
                </div>
                {role.description ? (
                  <p className="mt-1 text-xs text-muted">{role.description}</p>
                ) : null}
                {role.accepts.length ? (
                  <div className="mt-1.5 flex flex-wrap gap-1">
                    {role.accepts.map((accept) => (
                      <span key={accept} className="font-mono text-xs text-faint">
                        {accept}
                      </span>
                    ))}
                  </div>
                ) : null}
              </div>
            ))}
          </div>
        </div>
      ) : null}
      {definition.propertySuggestions.length ? (
        <div>
          <SectionHeading title="Details" />
          <div className="flex flex-wrap gap-1.5">
            {definition.propertySuggestions.map((property) => (
              <Badge key={property.key} tone="neutral">
                {property.label} · {property.valueKinds.join('/')}
              </Badge>
            ))}
          </div>
        </div>
      ) : null}
      <div>
        <SectionHeading title="Versions" />
        <div className="divide-y divide-line rounded-md border border-line">
          {definition.revisions.map((revision) => (
            <div key={revision.id} className="flex items-start justify-between gap-3 px-3 py-2.5">
              <div>
                <div className="text-sm text-ink">
                  r{revision.revision} · {revision.label}
                </div>
                <div className="text-xs text-muted">{revision.note ?? 'No note'}</div>
              </div>
              <div className="shrink-0 text-right">
                <StatusBadge status={revision.status} />
                <div className="mt-1 text-xs text-faint">{formatDate(revision.changedAt)}</div>
              </div>
            </div>
          ))}
        </div>
      </div>
    </div>
  )
}

export function SourceBody({ detail }: { detail: ObjectDetail }): React.ReactElement | null {
  const [expanded, setExpanded] = React.useState(false)
  const clarifications = useClarifications()
  if (!detail.source) return null
  const openQuestions = (clarifications.data ?? []).filter(
    (clarification) => clarification.sourceId === detail.object.id,
  )
  const content = detail.source.content
  const previewLimit = 4_000
  const shown =
    expanded || content.length <= previewLimit ? content : content.slice(0, previewLimit)
  return (
    <div className="space-y-5">
      <div className="rounded-lg border border-line bg-panel-sunken/60 p-4">
        <div className="mb-2 flex flex-wrap items-center gap-2">
          <Badge tone="outline">{detail.source.kind}</Badge>
          <span className="text-xs text-faint">{formatDateTime(detail.source.recordedAt)}</span>
          <span className="font-mono text-xs text-faint">
            {detail.source.contentHash.slice(0, 12)}
          </span>
        </div>
        <p className="whitespace-pre-wrap break-words text-base leading-[1.72] text-ink-soft">
          {shown}
          {!expanded && content.length > previewLimit ? '…' : ''}
        </p>
        {content.length > previewLimit ? (
          <Button
            variant="ghost"
            size="sm"
            className="mt-2 px-0"
            onClick={() => setExpanded((value) => !value)}
          >
            {expanded ? 'Show less' : `Show all ${content.length.toLocaleString()} characters`}
          </Button>
        ) : null}
      </div>
      {detail.source.attachments.length ? (
        <div>
          <SectionHeading title="Attachments" />
          <div className="divide-y divide-line rounded-lg border border-line">
            {detail.source.attachments.map((attachment) => (
              <a
                key={attachment.id}
                href={`/api/artifacts/${attachment.id}`}
                className="flex items-center gap-2.5 px-3 py-2.5 text-sm text-ink-soft hover:bg-panel-sunken/50 hover:text-ink"
              >
                <FileText className="h-3.5 w-3.5 text-faint" />
                <span className="min-w-0 flex-1 truncate">{attachment.filename}</span>
                <span className="text-xs text-faint">{formatBytes(attachment.size)}</span>
                <Download className="h-3.5 w-3.5 text-faint" />
              </a>
            ))}
          </div>
        </div>
      ) : null}
      {openQuestions.length ? (
        <div>
          <SectionHeading title="Questions" />
          <div className="border-l border-accent/50 pl-3.5">
            {openQuestions.map((question) => (
              <ClarificationPrompt key={question.id} clarification={question} />
            ))}
          </div>
        </div>
      ) : null}
      <div>
        <SectionHeading title="Interpretation" />
        {detail.source.attempts.length ? (
          <div className="space-y-2">
            {detail.source.attempts.map((attempt) => (
              <div
                key={attempt.id}
                className="flex items-center justify-between rounded-md border border-line px-3 py-2 text-sm"
              >
                <span className="text-ink-soft">
                  {attempt.provider ?? 'no model'} · {attempt.status}
                </span>
                <span className="text-xs text-faint">{formatDateTime(attempt.startedAt)}</span>
              </div>
            ))}
          </div>
        ) : (
          <p className="text-sm text-muted">This note hasn’t been read yet.</p>
        )}
        {detail.source.proposal ? (
          <Link
            to="/inbox"
            search={{ proposal: detail.source.proposal.id }}
            className="mt-2 inline-block text-sm text-accent hover:underline"
          >
            Open proposal · {detail.source.proposal.status}
          </Link>
        ) : null}
      </div>
    </div>
  )
}
