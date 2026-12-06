import { Link } from '@tanstack/react-router'
import * as React from 'react'
import { cn } from './utils'

export interface CaptureRequest {
  text?: string
  context?: { id: string; label: string }
}

export interface ShellActions {
  openCapture: (request?: CaptureRequest) => void
  openFinder: (text?: string) => void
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
      search={(previous: Record<string, unknown>) => ({ ...previous, o: id })}
      {...(title ? { title } : {})}
      {...(row ? { 'data-row': '' } : {})}
      className={cn('min-w-0', block && 'block', className)}
    >
      {children}
    </Link>
  )
}
