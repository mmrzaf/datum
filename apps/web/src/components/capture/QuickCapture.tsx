import * as DialogPrimitive from '@radix-ui/react-dialog'
import { useNavigate } from '@tanstack/react-router'
import { X } from 'lucide-react'
import type * as React from 'react'
import { toast } from 'sonner'
import { useFocusReturn } from '../../lib/focus'
import type { CaptureRequest } from '../../lib/shell'
import { Composer } from './Composer'

export function QuickCapture({
  open,
  onOpenChange,
  request,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  request: CaptureRequest
}): React.ReactElement {
  const focusReturn = useFocusReturn(open)
  const navigate = useNavigate()
  return (
    <DialogPrimitive.Root open={open} onOpenChange={onOpenChange}>
      <DialogPrimitive.Portal>
        <DialogPrimitive.Overlay className="fixed inset-0 z-[60] bg-black/30 backdrop-blur-[2px] data-[state=open]:animate-[fade-in_120ms_ease-out]" />
        <DialogPrimitive.Content
          aria-describedby={undefined}
          onCloseAutoFocus={focusReturn.onCloseAutoFocus}
          className="fixed left-1/2 top-[8vh] z-[70] w-[calc(100vw-1.5rem)] max-w-2xl -translate-x-1/2 data-[state=open]:animate-[rise-in_160ms_cubic-bezier(0.2,0.7,0.2,1)]"
        >
          <DialogPrimitive.Title className="sr-only">New note</DialogPrimitive.Title>
          <div className="relative">
            <DialogPrimitive.Close
              className="absolute right-3 top-3 z-10 rounded-md p-1.5 text-faint transition-colors hover:bg-panel-sunken hover:text-ink"
              aria-label="Close"
            >
              <X className="h-4 w-4" />
            </DialogPrimitive.Close>
            <Composer
              key={`${request.context?.id ?? 'none'}:${request.text ?? ''}`}
              {...(request.text ? { initialText: request.text } : {})}
              {...(request.context ? { contextObject: request.context } : {})}
              autoFocus
              compact
              className="shadow-lg"
              onSaved={(response) => {
                onOpenChange(false)
                toast.success('Saved', {
                  description:
                    response.interpretation === 'queued' || response.interpretation === 'foundation'
                      ? 'Reading it in the background.'
                      : undefined,
                  duration: 5_000,
                  action: {
                    label: 'Open',
                    onClick: () =>
                      void navigate({
                        to: '.',
                        search: (previous: Record<string, unknown>) => ({
                          ...previous,
                          o: response.sourceId,
                        }),
                      }),
                  },
                })
              }}
              onAsk={(question) => {
                onOpenChange(false)
                void navigate({ to: '/', search: { ask: question } })
              }}
            />
          </div>
        </DialogPrimitive.Content>
      </DialogPrimitive.Portal>
    </DialogPrimitive.Root>
  )
}
