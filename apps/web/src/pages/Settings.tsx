import { useNavigate, useSearch } from '@tanstack/react-router'
import type * as React from 'react'
import { AccessSection } from '../components/settings/AccessSection'
import { DataSection } from '../components/settings/DataSection'
import { GeneralSection } from '../components/settings/GeneralSection'
import { ModelSection } from '../components/settings/ModelSection'
import { SystemSection } from '../components/settings/SystemSection'
import { WritingSection } from '../components/settings/WritingSection'
import { PageHeader } from '../components/ui'
import { cn } from '../lib/utils'

type Section = 'general' | 'model' | 'writing' | 'access' | 'data' | 'system'

const SECTIONS: Array<{ id: Section; label: string }> = [
  { id: 'general', label: 'General' },
  { id: 'model', label: 'Model and search' },
  { id: 'writing', label: 'Writing' },
  { id: 'access', label: 'Access' },
  { id: 'data', label: 'Data' },
  { id: 'system', label: 'System' },
]

export function SettingsPage(): React.ReactElement {
  const { section = 'general' } = useSearch({ from: '/settings' })
  const navigate = useNavigate({ from: '/settings' })
  return (
    <div className="max-w-4xl">
      <PageHeader title="Settings" />
      <div className="grid gap-6 md:grid-cols-[200px_minmax(0,1fr)] md:gap-10">
        <nav
          aria-label="Settings sections"
          className="-mx-4 flex gap-1 overflow-x-auto px-4 md:mx-0 md:flex-col md:px-0"
        >
          {SECTIONS.map((item) => (
            <button
              key={item.id}
              type="button"
              onClick={() => void navigate({ search: { section: item.id }, replace: true })}
              aria-current={section === item.id ? 'page' : undefined}
              className={cn(
                'shrink-0 rounded-md px-3 py-2 text-left text-sm font-medium transition-colors',
                section === item.id
                  ? 'bg-panel-sunken text-ink'
                  : 'text-muted hover:bg-panel-sunken/60 hover:text-ink',
              )}
            >
              {item.label}
            </button>
          ))}
        </nav>
        <div className="min-w-0">
          {section === 'general' ? (
            <GeneralSection />
          ) : section === 'model' ? (
            <ModelSection />
          ) : section === 'writing' ? (
            <WritingSection />
          ) : section === 'access' ? (
            <AccessSection />
          ) : section === 'data' ? (
            <DataSection />
          ) : (
            <SystemSection />
          )}
        </div>
      </div>
    </div>
  )
}
