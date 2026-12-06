import {
  type ExtractionResult,
  type SuggestedDefinition,
  suggestedDefinitionBody,
} from '@datum/contracts'
import { Plus } from 'lucide-react'
import * as React from 'react'
import { toast } from 'sonner'
import { api, invalidateKnowledge, queryClient } from '../../lib/api'
import { Button, Spinner } from '../ui'

/** Creates the suggested type right here; the findings that needed it stop being blocked. */
export function AddTypeButton({
  suggestion,
  extraction,
  size = 'sm',
  variant = 'secondary',
}: {
  suggestion: SuggestedDefinition
  extraction?: ExtractionResult
  size?: 'sm' | 'md'
  variant?: 'primary' | 'secondary'
}): React.ReactElement {
  const [busy, setBusy] = React.useState(false)
  const add = async () => {
    setBusy(true)
    try {
      await api.createDefinition({
        definitionKind: suggestion.kind,
        key: suggestion.key,
        label: suggestion.label,
        description: suggestion.description,
        aliases: [],
        body: suggestedDefinitionBody(suggestion, extraction),
        status: 'active',
      })
      toast.success(`Added “${suggestion.label}”`)
      invalidateKnowledge()
      void queryClient.invalidateQueries({ queryKey: ['definitions'] })
    } catch (error) {
      toast.error(error instanceof Error ? error.message : String(error))
    } finally {
      setBusy(false)
    }
  }
  return (
    <Button variant={variant} size={size} onClick={() => void add()} disabled={busy}>
      {busy ? <Spinner className="h-3.5 w-3.5" /> : <Plus className="h-3.5 w-3.5" />}
      Add this type
    </Button>
  )
}
