/**
 * The first schema change after 1.3, shipped with 1.4.0. It only adds tables, so existing data is
 * untouched and every query written for 001 reads the same.
 *
 * Identity distinctions: pairs of identities the owner has said are different, so duplicate
 * detection never offers them again. The pair is stored in a fixed order: one row per pair,
 * whichever way round it was said.
 *
 * Derivations: what Datum works out from what the owner holds, a separate tier, never assertions.
 * A rule output follows exactly from its premises; a hypothesis is plausible and judged. Each keeps
 * the assertion revisions it rests on, so it is withdrawn when one of them stops being current, and
 * a hypothesis can never be a premise because premises are assertion revisions only. A derivation
 * becomes knowledge only when the owner confirms it, which records the owner's own assertion
 * (`assertion_id`). The tier is rebuilt from canonical data, so archives leave it out;
 * `understanding_state` remembers how far change-driven understanding has read.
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
  `CREATE TABLE public.derivations (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    kind text NOT NULL,
    rule_key text NOT NULL,
    rule_version integer NOT NULL,
    conclusion_key text NOT NULL,
    conclusion jsonb NOT NULL,
    participant_ids uuid[] NOT NULL,
    explanation text NOT NULL,
    label text NOT NULL,
    score real DEFAULT 0 NOT NULL,
    premise_count integer NOT NULL,
    judged_on text,
    state text DEFAULT 'current'::text NOT NULL,
    state_reason text,
    assertion_id uuid,
    snoozed_until timestamp with time zone,
    computed_seq bigint NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT derivations_pkey PRIMARY KEY (id),
    CONSTRAINT derivations_conclusion_key UNIQUE (conclusion_key),
    CONSTRAINT derivations_kind_check CHECK ((kind = ANY (ARRAY['rule'::text, 'hypothesis'::text]))),
    CONSTRAINT derivations_label_check CHECK ((label = ANY (ARRAY['follows'::text, 'plausible'::text, 'correlation'::text]))),
    CONSTRAINT derivations_state_check CHECK ((state = ANY (ARRAY['current'::text, 'withdrawn'::text, 'unsupported'::text, 'confirmed'::text, 'rejected'::text]))),
    CONSTRAINT derivations_assertion_fkey FOREIGN KEY (assertion_id) REFERENCES public.assertions(id) ON DELETE SET NULL
  );`,
  `CREATE INDEX derivations_participants_idx ON public.derivations USING gin (participant_ids);`,
  `CREATE INDEX derivations_state_idx ON public.derivations USING btree (state);`,
  `CREATE TABLE public.derivation_premises (
    derivation_id uuid NOT NULL,
    assertion_revision_id uuid NOT NULL,
    CONSTRAINT derivation_premises_pkey PRIMARY KEY (derivation_id, assertion_revision_id),
    CONSTRAINT derivation_premises_derivation_fkey FOREIGN KEY (derivation_id) REFERENCES public.derivations(id) ON DELETE CASCADE,
    CONSTRAINT derivation_premises_revision_fkey FOREIGN KEY (assertion_revision_id) REFERENCES public.assertion_revisions(id) ON DELETE CASCADE
  );`,
  `CREATE INDEX derivation_premises_revision_idx ON public.derivation_premises USING btree (assertion_revision_id);`,
  `CREATE TABLE public.understanding_state (
    id integer DEFAULT 1 NOT NULL,
    processed_seq bigint DEFAULT 0 NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT understanding_state_pkey PRIMARY KEY (id),
    CONSTRAINT understanding_state_id_check CHECK ((id = 1))
  );`,
]
