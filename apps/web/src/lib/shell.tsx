import { Link } from '@tanstack/react-router'
import * as React from 'react'
import { cn } from './utils'

export interface CaptureRequest {
  text?: string
  context?: { id: string; label: string }
  /** The thread of an earlier note this one adds to. */
  threadId?: string
}

/** Something to talk about, brought to the conversation from elsewhere in the app. */
export interface TalkRequest {
  /** Said at once, as if typed there. */
  say?: string
  /** What the next thing said is about. */
  about?: { id: string; label: string }
  /** A finding waiting for a decision, to be settled by talking. */
  finding?: { id: string; label: string }
}

export interface ShellActions {
  openCapture: (request?: CaptureRequest) => void
  openFinder: (text?: string) => void
  /**
   * Goes to the conversation with something to talk about. It never travels in the address: what
   * is said is kept as the owner's own words, and a link must not be able to speak for them.
   */
  talk: (request: TalkRequest) => void
  /** What was handed to the conversation and not taken up yet. */
  talkRequest: TalkRequest | null
  clearTalk: () => void
}

const ShellContext = React.createContext<ShellActions | null>(null)

export const ShellProvider = ShellContext.Provider

export function useShell(): ShellActions {
  const value = React.useContext(ShellContext)
  if (!value) throw new Error('useShell must be used inside the application shell')
  return value
}

/**
 * Opens an object in the side sheet on top of the current page. The sheet is
 * driven by the `o` search parameter so it survives reloads, can be shared and
 * closes with the back button.
 */
export function ObjectLink({
  id,
  className,
  children,
  title,
  block,
  row,
}: {
  id: string
  className?: string
  children: React.ReactNode
  title?: string
  /** Lay the link out as a block; leave unset when the className sets display itself. */
  block?: boolean
  /** Mark as a list row so arrow keys can move between rows. */
  row?: boolean
}): React.ReactElement {
  return (
    <Link
      to="."
      resetScroll={false}
      search={(previous: Record<string, unknown>) => ({ ...previous, o: id })}
      {...(title ? { title } : {})}
      {...(row ? { 'data-row': '' } : {})}
      className={cn('min-w-0', block && 'block', className)}
    >
      {children}
    </Link>
  )
}
