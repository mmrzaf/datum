import { PenLine } from 'lucide-react'
import type * as React from 'react'
import { NoteList } from '../components/notes/NoteList'
import { Button } from '../components/ui'
import { useShell } from '../lib/shell'

export function NotesPage(): React.ReactElement {
  const shell = useShell()
  return (
    <div className="mx-auto max-w-[44rem]">
      <header className="mb-6 flex items-center justify-between gap-3">
        <h1 className="text-2xl font-semibold text-ink">Notes</h1>
        <Button variant="secondary" size="sm" onClick={() => shell.openCapture()}>
          <PenLine className="h-3.5 w-3.5" />
          Write a note
        </Button>
      </header>
      <NoteList />
    </div>
  )
}
