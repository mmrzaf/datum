import { QueryClientProvider } from '@tanstack/react-query'
import { RouterProvider } from '@tanstack/react-router'
import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { Toaster } from 'sonner'
import { queryClient } from './lib/api'
import { router } from './router'

import './styles.css'

/** On a phone a toast belongs near the thumb, above the bottom bar, not over the page title. */
const PHONE = window.matchMedia('(max-width: 639px)')

const root = document.getElementById('root')
if (!root) throw new Error('Root element not found')

createRoot(root).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router} />
      <Toaster
        position={PHONE.matches ? 'bottom-center' : 'top-right'}
        // Above the 3.5rem bottom bar and the home indicator.
        mobileOffset={{ bottom: 'calc(4.25rem + env(safe-area-inset-bottom))' }}
        theme="system"
        toastOptions={{
          style: {
            background: 'var(--panel-raised)',
            border: '1px solid var(--line)',
            color: 'var(--ink)',
            borderRadius: '10px',
            boxShadow: 'var(--shadow-md)',
            fontSize: '13px',
          },
        }}
      />
    </QueryClientProvider>
  </StrictMode>,
)
