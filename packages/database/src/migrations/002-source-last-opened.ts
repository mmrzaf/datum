/**
 * Sources remember when the owner last opened them. Resurfacing uses this as a
 * quiet, local signal; it is not canonical knowledge and is never exported.
 */
export const MIGRATION_002_STATEMENTS = [
  `ALTER TABLE public.sources ADD COLUMN IF NOT EXISTS last_opened_at timestamp with time zone`,
]
