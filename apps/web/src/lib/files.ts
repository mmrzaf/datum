import * as React from 'react'
import { toast } from 'sonner'
import { useUploadArtifact } from './hooks'

const TEXT_FILE = /\.(txt|md|markdown|csv|json)$/i
const MAX_ATTACHMENTS = 5
const MAX_TEXT = 1_000_000

export interface Attachment {
  id: string
  filename: string
  size: number
}

/**
 * Files added to something being written. A text file becomes part of the text, titled by its
 * name; anything else is uploaded and attached.
 */
export function useFiles(setText: React.Dispatch<React.SetStateAction<string>>) {
  const upload = useUploadArtifact()
  const [attachments, setAttachments] = React.useState<Attachment[]>([])
  const [title, setTitle] = React.useState<string | undefined>()
  const [dragging, setDragging] = React.useState(false)

  const add = async (incoming: File[]) => {
    let attached = attachments.length
    for (const file of incoming) {
      if (TEXT_FILE.test(file.name) || file.type.startsWith('text/')) {
        try {
          const content = await file.text()
          if (content.length > MAX_TEXT) {
            toast.error('That file is too long', {
              description: 'Text files up to 1,000,000 characters can be saved in one go.',
            })
            continue
          }
          setText((current) => (current.trim() ? `${current.trimEnd()}\n\n${content}` : content))
          setTitle((current) => current ?? file.name.replace(/\.[^.]+$/, ''))
        } catch (error) {
          toast.error('That file could not be read', {
            description: error instanceof Error ? error.message : String(error),
          })
        }
        continue
      }
      if (attached >= MAX_ATTACHMENTS) {
        toast.error(`You can attach up to ${MAX_ATTACHMENTS} files`)
        break
      }
      try {
        const uploaded = await upload.mutateAsync(file)
        attached += 1
        setAttachments((current) => [
          ...current,
          { id: uploaded.id, filename: uploaded.filename, size: uploaded.size },
        ])
      } catch (error) {
        toast.error('Attachment failed', {
          description: error instanceof Error ? error.message : String(error),
        })
      }
    }
  }

  const clear = React.useCallback(() => {
    setAttachments([])
    setTitle(undefined)
  }, [])

  return {
    attachments,
    title,
    dragging,
    uploading: upload.isPending,
    add,
    clear,
    removeAttachment: (id: string) =>
      setAttachments((current) => current.filter((item) => item.id !== id)),
    removeTitle: () => setTitle(undefined),
    /** Spread on the element files can be dropped on. */
    dropZone: {
      onDragOver: (event: React.DragEvent) => {
        if (!event.dataTransfer.types.includes('Files')) return
        event.preventDefault()
        setDragging(true)
      },
      onDragLeave: () => setDragging(false),
      onDrop: (event: React.DragEvent) => {
        if (!event.dataTransfer.files.length) return
        event.preventDefault()
        setDragging(false)
        void add([...event.dataTransfer.files])
      },
    },
  }
}

export type Files = ReturnType<typeof useFiles>
