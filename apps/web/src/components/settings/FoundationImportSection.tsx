import type { FoundationRequest } from '@datum/contracts'
import { useNavigate } from '@tanstack/react-router'
import { BookOpen, FileJson, FileText, Upload } from 'lucide-react'
import * as React from 'react'
import { toast } from 'sonner'
import { useStartFoundation } from '../../lib/hooks'
import { Button, Input, Label, Spinner } from '../ui'

function FileChoice({
  id,
  label,
  hint,
  accept,
  file,
  onChange,
}: {
  id: string
  label: string
  hint: string
  accept: string
  file: File | null
  onChange: (file: File | null) => void
}): React.ReactElement {
  return (
    <div>
      <Label htmlFor={id}>{label}</Label>
      <label
        htmlFor={id}
        className="mt-1 flex cursor-pointer items-center gap-2 rounded-md border border-line bg-panel-raised px-3 py-2 text-sm text-ink shadow-sm hover:bg-panel-sunken"
      >
        {file ? <FileText className="h-4 w-4 shrink-0" /> : <Upload className="h-4 w-4 shrink-0" />}
        <span className="min-w-0 truncate">{file ? file.name : hint}</span>
        <input
          id={id}
          type="file"
          accept={accept}
          className="sr-only"
          onChange={(event) => onChange(event.target.files?.[0] ?? null)}
        />
      </label>
    </div>
  )
}

export function FoundationImportSection(): React.ReactElement {
  const start = useStartFoundation()
  const navigate = useNavigate()
  const [narrative, setNarrative] = React.useState<File | null>(null)
  const [roster, setRoster] = React.useState<File | null>(null)
  const [title, setTitle] = React.useState('')

  const submit = async () => {
    if (!narrative) return
    const text = await narrative.text()
    if (!text.trim()) {
      toast.error('The Foundation narrative is empty')
      return
    }
    let rosterBody: FoundationRequest['roster']
    if (roster) {
      try {
        rosterBody = JSON.parse(await roster.text()) as FoundationRequest['roster']
      } catch {
        toast.error('The roster is not valid JSON')
        return
      }
    }
    start.mutate(
      {
        idempotencyKey: crypto.randomUUID(),
        body: {
          text,
          ...(title.trim() ? { title: title.trim() } : {}),
          ...(rosterBody ? { roster: rosterBody } : {}),
        },
      },
      {
        onSuccess: (response) => {
          toast.success('Foundation reading started')
          void navigate({ to: '/imports/$id', params: { id: response.runId } })
        },
        onError: (error) => toast.error(error.message),
      },
    )
  }

  return (
    <section className="surface p-5 sm:p-6">
      <div className="flex items-center gap-2">
        <BookOpen className="h-4 w-4 text-accent" />
        <h2 className="text-lg font-semibold text-ink">Foundation narrative</h2>
      </div>
      <p className="mt-2 max-w-2xl text-sm text-muted">
        Import one long personal narrative. The original file is stored whole, then read in
        sections. If you include the canonical roster, Datum creates or reuses its identities before
        reading; names outside the roster stay in review. Without a roster, the reader infers
        identities and may create more review work.
      </p>
      <div className="mt-4 grid gap-3 sm:grid-cols-2">
        <FileChoice
          id="foundation-narrative"
          label="Narrative"
          hint="Choose a .md or .txt file"
          accept=".md,.markdown,.txt,text/plain,text/markdown"
          file={narrative}
          onChange={setNarrative}
        />
        <FileChoice
          id="foundation-roster"
          label="Canonical roster (optional)"
          hint="Choose the roster .json file"
          accept=".json,application/json"
          file={roster}
          onChange={setRoster}
        />
      </div>
      <div className="mt-3 max-w-md">
        <Label htmlFor="foundation-title">Title (optional)</Label>
        <Input
          id="foundation-title"
          value={title}
          placeholder="e.g. Personal Foundation"
          onChange={(event) => setTitle(event.target.value)}
        />
      </div>
      {roster ? (
        <p className="mt-3 flex items-start gap-2 text-xs text-muted">
          <FileJson className="mt-0.5 h-3.5 w-3.5 shrink-0" />
          The roster is validated before the narrative is stored. If a roster name already belongs
          to more than one identity, the import stops and nothing is changed.
        </p>
      ) : null}
      <div className="mt-4 flex flex-wrap items-center gap-3">
        <Button
          variant="primary"
          disabled={!narrative || start.isPending}
          onClick={() => void submit()}
        >
          {start.isPending ? <Spinner /> : null}
          {start.isPending ? 'Starting…' : 'Start Foundation reading'}
        </Button>
        <p className="text-xs text-muted">
          Reading continues in the background. You can leave this page.
        </p>
      </div>
    </section>
  )
}
