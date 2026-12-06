import * as DialogPrimitive from '@radix-ui/react-dialog'
import { X } from 'lucide-react'
import type * as React from 'react'
import { toast } from 'sonner'
import { Composer } from './Composer'

export function QuickCapture({
  open,
  onOpenChange,
  initialText,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  initialText?: string
}): React.ReactElement {
  return (
    <DialogPrimitive.Root open={open} onOpenChange={onOpenChange}>
      <DialogPrimitive.Portal>
        <DialogPrimitive.Overlay className="fixed inset-0 z-40 bg-black/30 backdrop-blur-[2px] data-[state=open]:animate-[fade-in_120ms_ease-out]" />
        <DialogPrimitive.Content className="fixed left-1/2 top-[10vh] z-50 w-[calc(100vw-1.5rem)] max-w-2xl -translate-x-1/2 data-[state=open]:animate-[rise-in_160ms_cubic-bezier(0.2,0.7,0.2,1)]">
          <DialogPrimitive.Title className="sr-only">Capture something</DialogPrimitive.Title>
          <DialogPrimitive.Description className="sr-only">
            Save an original before Datum interprets it. The window closes when it is stored.
          </DialogPrimitive.Description>
          <div className="overflow-hidden rounded-xl border border-line bg-panel-raised shadow-lg">
            <div className="flex items-center justify-between border-b border-line px-4 py-2.5">
              <div className="flex items-center gap-2 text-[11px] text-muted">
                <span className="h-1 w-1 rounded-full bg-brass" />
                Capture
                <span className="text-faint">· stored first</span>
              </div>
              <DialogPrimitive.Close
                className="rounded p-1 text-faint transition-colors hover:bg-panel-sunken hover:text-ink"
                aria-label="Close capture"
              >
                <X className="h-3.5 w-3.5" />
              </DialogPrimitive.Close>
            </div>
            <Composer
              {...(initialText ? { initialText } : {})}
              autoFocus
              compact
              submitLabel="Save and close"
              className="rounded-none border-0"
              onSaved={(response) => {
                onOpenChange(false)
                toast.success('Saved', {
                  description:
                    response.interpretation === 'queued'
                      ? 'Datum is reading it in the background.'
                      : 'The original is safe and searchable.',
                  duration: 3_500,
                })
              }}
              onCancel={() => onOpenChange(false)}
            />
          </div>
        </DialogPrimitive.Content>
      </DialogPrimitive.Portal>
    </DialogPrimitive.Root>
  )
}
