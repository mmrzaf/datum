import { useSearch } from '@tanstack/react-router'
import { Conversation } from '../components/ask/Conversation'

export function AskPage(): React.ReactElement {
  const search = useSearch({ from: '/ask' })
  return (
    <div className="mx-auto max-w-3xl">
      <header className="mb-6">
        <div className="eyebrow">Conversation</div>
        <h1 className="display mt-1 text-[30px] leading-tight text-ink sm:text-[34px]">
          Ask the record
        </h1>
        <p className="mt-2 max-w-2xl text-[12.5px] leading-relaxed text-muted">
          Bounded and read-only. The model reads the same scoped information you do; exact totals
          and dates come from deterministic queries. This conversation is not itself knowledge.
        </p>
      </header>
      <Conversation initialQuestion={search.q} />
    </div>
  )
}
