/**
 * Pairs of identities the owner has said are different, so duplicate detection never offers them
 * again. The pair is stored in a fixed order: one row per pair, whichever way round it was said.
 */
export const MIGRATION_002_STATEMENTS: readonly string[] = [
  `CREATE TABLE public.identity_distinctions (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    first_entity_id uuid NOT NULL,
    second_entity_id uuid NOT NULL,
    changeset_id uuid,
    reason text,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT identity_distinctions_pkey PRIMARY KEY (id),
    CONSTRAINT identity_distinctions_order_check CHECK ((first_entity_id < second_entity_id)),
    CONSTRAINT identity_distinctions_pair_key UNIQUE (first_entity_id, second_entity_id),
    CONSTRAINT identity_distinctions_first_fkey FOREIGN KEY (first_entity_id) REFERENCES public.entities(id) ON DELETE CASCADE,
    CONSTRAINT identity_distinctions_second_fkey FOREIGN KEY (second_entity_id) REFERENCES public.entities(id) ON DELETE CASCADE,
    CONSTRAINT identity_distinctions_changeset_fkey FOREIGN KEY (changeset_id) REFERENCES public.changesets(id) ON DELETE SET NULL
  );`,
  `CREATE INDEX identity_distinctions_second_idx ON public.identity_distinctions USING btree (second_entity_id);`,
]
