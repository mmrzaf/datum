import * as React from 'react'

/**
 * Overlays opened from a shortcut or a plain button have no Radix trigger, so
 * focus would be lost on close. This remembers the element that had focus when
 * the overlay opened (read while rendering the open state, before the overlay
 * moves focus) and puts it back when it closes.
 */
export function useFocusReturn(open: boolean): { onCloseAutoFocus: (event: Event) => void } {
  const [remembered, setRemembered] = React.useState<{
    open: boolean
    element: HTMLElement | null
  }>({ open: false, element: null })
  if (remembered.open !== open) {
    const active = document.activeElement
    setRemembered({
      open,
      element: open ? (active instanceof HTMLElement ? active : null) : remembered.element,
    })
  }
  const element = remembered.element
  return {
    onCloseAutoFocus: (event: Event) => {
      event.preventDefault()
      element?.focus()
    },
  }
}
