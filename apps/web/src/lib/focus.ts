import * as React from 'react'

/**
 * Overlays opened from a shortcut or a plain button have no Radix trigger, so
 * focus would be lost on close. Remember the element that had focus before the
 * overlay moved it, then put it back when the overlay closes. A ref is used
 * because the value must be captured during the opening render, before the
 * dialog's own focus effect runs; state updates during render can leave the
 * close handler with a stale null.
 */
export function useFocusReturn(open: boolean): { onCloseAutoFocus: (event: Event) => void } {
  const elementRef = React.useRef<HTMLElement | null>(null)
  const wasOpen = React.useRef(false)
  if (open && !wasOpen.current) {
    const active = document.activeElement
    elementRef.current = active instanceof HTMLElement ? active : null
  }
  wasOpen.current = open
  return {
    onCloseAutoFocus: (event: Event) => {
      event.preventDefault()
      const element = elementRef.current
      elementRef.current = null
      if (element?.isConnected) element.focus()
    },
  }
}
