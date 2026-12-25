import { Paperclip, X } from 'lucide-react'
import * as React from 'react'
import type { Files } from '../../lib/files'
import { cn } from '../../lib/utils'
import { Button, Spinner } from '../ui'

/** The title and files that will go with what is being written. */
export function FileChips({
  files,
  className,
}: {
  files: Files
  className?: string
}): React.ReactElement | null {
  if (!files.title && !files.attachments.length) return null
  const chip =
    'inline-flex items-center gap-1.5 rounded-md bg-panel-sunken px-2 py-1 text-xs text-ink-soft'
  return (
    <div className={cn('flex flex-wrap gap-1.5', className)}>
      {files.title ? (
        <span className={chip}>
          {files.title}
          <button
            type="button"
            onClick={files.removeTitle}
            className="text-faint hover:text-danger"
            aria-label="Remove title"
          >
            <X className="h-3 w-3" />
          </button>
        </span>
      ) : null}
      {files.attachments.map((file) => (
        <span key={file.id} className={chip}>
          <Paperclip className="h-3 w-3 text-faint" />
          <span className="max-w-44 truncate">{file.filename}</span>
          <button
            type="button"
            onClick={() => files.removeAttachment(file.id)}
            className="text-faint hover:text-danger"
            aria-label={`Remove ${file.filename}`}
          >
            <X className="h-3 w-3" />
          </button>
        </span>
      ))}
    </div>
  )
}

export function AttachButton({
  files,
  className,
}: {
  files: Files
  className?: string
}): React.ReactElement {
  const input = React.useRef<HTMLInputElement>(null)
  return (
    <>
      <input
        ref={input}
        type="file"
        multiple
        className="hidden"
        onChange={(event) => {
          const chosen = [...(event.target.files ?? [])]
          event.target.value = ''
          void files.add(chosen)
        }}
      />
      <Button
        type="button"
        size="icon"
        variant="ghost"
        onClick={() => input.current?.click()}
        disabled={files.uploading}
        aria-label="Attach a file"
        title="Attach a file"
        className={cn('text-muted', className)}
      >
        {files.uploading ? <Spinner className="h-4 w-4" /> : <Paperclip className="h-4 w-4" />}
      </Button>
    </>
  )
}
