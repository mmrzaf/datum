import { Link } from '@tanstack/react-router'
import { CircleAlert, Quote } from 'lucide-react'
import type * as React from 'react'
import { useProvenance } from '../lib/hooks'
import { formatDateTime } from '../lib/utils'
import { BasisBadge, EvidenceList, ModalityBadge, StatusBadge, ValidityText } from './knowledge'
import { Badge, Dialog, DialogContent, Spinner } from './ui'

export function ProvenanceDialog({
  assertionId,
  onClose,
}: {
  assertionId: string | null
  onClose: () => void
}): React.ReactElement {
  const provenance = useProvenance(assertionId)
  return (
    <Dialog open={!!assertionId} onOpenChange={(open) => (open ? undefined : onClose())}>
      <DialogContent
        title="Where this comes from"
        description="Every version of this fact, the text it came from, and anything that disagrees."
        className="max-w-2xl"
      >
        {provenance.isLoading ? (
          <div className="flex items-center justify-center py-10">
            <Spinner className="h-5 w-5" />
          </div>
        ) : provenance.isError || !provenance.data ? (
          <div className="space-y-2 py-6 text-sm text-danger">
            <p>{provenance.error?.message ?? 'This fact could not be read.'}</p>
            <button
              type="button"
              onClick={() => void provenance.refetch()}
              className="text-accent hover:underline"
            >
              Try again
            </button>
          </div>
        ) : (
          <div className="space-y-6">
            <div className="rounded-md border border-line bg-panel-sunken/60 px-4 py-3">
              <div className="text-base leading-relaxed text-ink">{provenance.data.statement}</div>
              <div className="mt-2 flex flex-wrap items-center gap-1.5 text-xs text-faint">
                <Badge tone="outline">{provenance.data.propositionKind}</Badge>
                <span>revision {provenance.data.currentRevision}</span>
                {provenance.data.subject ? (
                  <Link
                    to="/objects/$id"
                    params={{ id: provenance.data.subject.id }}
                    className="text-accent hover:underline"
                  >
                    {provenance.data.subject.label}
                  </Link>
                ) : null}
              </div>
            </div>

            {provenance.data.revisions.map((revision) => (
              <section key={revision.revision} className="space-y-2">
                <div className="flex flex-wrap items-center gap-1.5">
                  <h3 className="text-sm font-medium text-ink">Revision {revision.revision}</h3>
                  <StatusBadge status={revision.status} />
                  <ModalityBadge modality={revision.modality} />
                  <BasisBadge basis={revision.basis} />
                  <ValidityText validity={revision.validity} />
                  {revision.assertedBy ? (
                    <span className="text-xs text-faint">by {revision.assertedBy.label}</span>
                  ) : null}
                  <span className="text-xs text-faint">{formatDateTime(revision.recordedAt)}</span>
                </div>
                {revision.evidence.length ? (
                  <EvidenceList evidence={revision.evidence} compact />
                ) : (
                  <p className="flex items-center gap-1.5 text-xs text-faint">
                    <Quote className="h-3 w-3" />
                    No source text for this version.
                  </p>
                )}
              </section>
            ))}

            {provenance.data.conflicts.length ? (
              <section className="space-y-2">
                <h3 className="flex items-center gap-1.5 text-sm font-medium text-warning">
                  <CircleAlert className="h-3.5 w-3.5" />
                  Disagreeing facts
                </h3>
                <div className="divide-y divide-line rounded-md border border-line">
                  {provenance.data.conflicts.map((conflict) => (
                    <Link
                      key={conflict.assertionId}
                      to="/objects/$id"
                      params={{ id: conflict.assertionId }}
                      className="block px-3 py-2.5 transition-colors hover:bg-panel-sunken/50"
                    >
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="text-sm text-ink">{conflict.statement}</span>
                        <StatusBadge status={conflict.status} />
                        <ModalityBadge modality={conflict.modality} />
                        <Badge tone="outline">revision {conflict.revision}</Badge>
                      </div>
                    </Link>
                  ))}
                </div>
              </section>
            ) : null}
          </div>
        )}
      </DialogContent>
    </Dialog>
  )
}
