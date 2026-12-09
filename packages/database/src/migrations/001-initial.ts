/**
 * The complete database schema: canonical objects, ontology revisions, sources
 * and evidence, capture threads, Foundation checkpoints and durable jobs.
 * Derived search documents and embeddings are rebuildable and do not define
 * canonical meaning.
 *
 * The schema as first released. Later changes are incremental migrations, since
 * released installations hold knowledge that must carry forward.
 */
export const MIGRATION_001_STATEMENTS: readonly string[] = [
  `CREATE EXTENSION IF NOT EXISTS pg_trgm WITH SCHEMA public;`,
  `CREATE FUNCTION public.datum_cosine(a real[], b real[]) RETURNS double precision
    LANGUAGE sql IMMUTABLE STRICT PARALLEL SAFE
    AS $$
     SELECT COALESCE(
       sum(ax.x * bx.x) / NULLIF(
         sqrt(sum(ax.x * ax.x)) * sqrt(sum(bx.x * bx.x)),
         0
       ),
       0
     )
       FROM unnest(a) WITH ORDINALITY AS ax(x, i)
       JOIN unnest(b) WITH ORDINALITY AS bx(x, i) USING (i)
   $$;`,
  `CREATE TABLE public.api_tokens (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    user_id uuid NOT NULL,
    name text NOT NULL,
    token_hash text NOT NULL,
    scopes text[] DEFAULT '{read}'::text[] NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    last_used_at timestamp with time zone,
    expires_at timestamp with time zone,
    revoked_at timestamp with time zone
);`,
  `CREATE TABLE public.app_settings (
    key text NOT NULL,
    value jsonb NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL
);`,
  `CREATE TABLE public.artifacts (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    source_revision_id uuid,
    storage_key text NOT NULL,
    filename text NOT NULL,
    media_type text NOT NULL,
    byte_size bigint NOT NULL,
    sha256 text NOT NULL,
    status text DEFAULT 'staged'::text NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT artifacts_status_check CHECK ((status = ANY (ARRAY['staged'::text, 'ready'::text, 'deleted'::text])))
);`,
  `CREATE TABLE public.assertion_contexts (
    assertion_revision_id uuid NOT NULL,
    object_id uuid NOT NULL
);`,
  `CREATE TABLE public.assertion_revisions (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    assertion_id uuid NOT NULL,
    revision integer NOT NULL,
    proposition_id uuid NOT NULL,
    asserted_by_id uuid,
    reported_by_id uuid,
    basis text NOT NULL,
    status text NOT NULL,
    modality text NOT NULL,
    polarity text NOT NULL,
    validity_kind text DEFAULT 'unknown'::text NOT NULL,
    valid_from jsonb,
    valid_to jsonb,
    valid_from_date date,
    valid_to_date date,
    approximate boolean DEFAULT false NOT NULL,
    changeset_id uuid,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT assertion_revisions_basis_check CHECK ((basis = ANY (ARRAY['observed'::text, 'stated'::text, 'reported'::text, 'inferred'::text, 'assumed'::text, 'imported'::text, 'calculated'::text]))),
    CONSTRAINT assertion_revisions_check CHECK (((validity_kind <> 'atemporal'::text) OR ((valid_from IS NULL) AND (valid_to IS NULL)))),
    CONSTRAINT assertion_revisions_check1 CHECK (((validity_kind <> 'unknown'::text) OR ((valid_from IS NULL) AND (valid_to IS NULL)))),
    CONSTRAINT assertion_revisions_modality_check CHECK ((modality = ANY (ARRAY['actual'::text, 'possible'::text, 'intended'::text, 'desired'::text, 'hypothetical'::text, 'normative'::text, 'counterfactual'::text]))),
    CONSTRAINT assertion_revisions_polarity_check CHECK ((polarity = ANY (ARRAY['positive'::text, 'negative'::text]))),
    CONSTRAINT assertion_revisions_status_check CHECK ((status = ANY (ARRAY['unverified'::text, 'accepted'::text, 'disputed'::text, 'retracted'::text]))),
    CONSTRAINT assertion_revisions_validity_kind_check CHECK ((validity_kind = ANY (ARRAY['atemporal'::text, 'interval'::text, 'unknown'::text])))
);`,
  `CREATE TABLE public.assertions (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    object_kind text DEFAULT 'assertion'::text NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    current_revision integer DEFAULT 1 NOT NULL,
    current_proposition_id uuid,
    created_changeset_id uuid,
    CONSTRAINT assertions_object_kind_check CHECK ((object_kind = 'assertion'::text))
);`,
  `CREATE TABLE public.capture_threads (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    title text NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL
);`,
  `CREATE TABLE public.change_items (
    id bigint NOT NULL,
    changeset_id uuid NOT NULL,
    ordinal integer NOT NULL,
    kind text NOT NULL,
    object_id uuid,
    label text,
    payload jsonb DEFAULT '{}'::jsonb NOT NULL
);`,
  `CREATE SEQUENCE public.change_items_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;`,
  `ALTER SEQUENCE public.change_items_id_seq OWNED BY public.change_items.id;`,
  `CREATE TABLE public.changesets (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    actor_id uuid,
    kind text NOT NULL,
    idempotency_key text,
    request_hash text,
    committed_seq bigint NOT NULL,
    committed_at timestamp with time zone DEFAULT now() NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    note text,
    metadata jsonb DEFAULT '{}'::jsonb NOT NULL,
    result jsonb DEFAULT '{}'::jsonb NOT NULL
);`,
  `CREATE TABLE public.clarifications (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    source_id uuid NOT NULL,
    source_revision_id uuid NOT NULL,
    proposal_id uuid,
    question text NOT NULL,
    rationale text,
    candidates jsonb DEFAULT '[]'::jsonb NOT NULL,
    status text DEFAULT 'open'::text NOT NULL,
    answer text,
    answer_source_id uuid,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    answered_at timestamp with time zone,
    ingestion_run_id uuid,
    CONSTRAINT clarifications_status_check CHECK ((status = ANY (ARRAY['open'::text, 'answered'::text, 'skipped'::text, 'superseded'::text])))
);`,
  `CREATE SEQUENCE public.datum_changeset_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;`,
  `CREATE TABLE public.definition_revisions (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    definition_id uuid NOT NULL,
    revision integer NOT NULL,
    label text NOT NULL,
    description text NOT NULL,
    aliases text[] DEFAULT '{}'::text[] NOT NULL,
    status text NOT NULL,
    body jsonb NOT NULL,
    compatible boolean DEFAULT true NOT NULL,
    author_id uuid,
    note text,
    changeset_id uuid,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT definition_revisions_status_check CHECK ((status = ANY (ARRAY['provisional'::text, 'active'::text, 'deprecated'::text, 'retired'::text])))
);`,
  `CREATE TABLE public.definitions (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    object_kind text DEFAULT 'definition'::text NOT NULL,
    kind text NOT NULL,
    key text NOT NULL,
    namespace text NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    current_revision integer DEFAULT 1 NOT NULL,
    created_changeset_id uuid,
    CONSTRAINT definitions_kind_check CHECK ((kind = ANY (ARRAY['entity_type'::text, 'relation_type'::text, 'property'::text]))),
    CONSTRAINT definitions_object_kind_check CHECK ((object_kind = 'definition'::text))
);`,
  `CREATE TABLE public.deletion_events (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    object_id uuid NOT NULL,
    object_kind text NOT NULL,
    object_label text,
    mode text NOT NULL,
    changeset_id uuid,
    deleted_at timestamp with time zone DEFAULT now() NOT NULL
);`,
  `CREATE TABLE public.embeddings (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    owner_kind text NOT NULL,
    owner_id uuid NOT NULL,
    model text NOT NULL,
    dimensions integer NOT NULL,
    vector real[] NOT NULL,
    content_hash text NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT embeddings_owner_kind_check CHECK ((owner_kind = ANY (ARRAY['entity'::text, 'source_revision'::text, 'definition'::text, 'definition_revision'::text])))
);`,
  `CREATE TABLE public.entities (
    id uuid NOT NULL,
    kind text DEFAULT 'entity'::text NOT NULL,
    CONSTRAINT entities_kind_check CHECK ((kind = 'entity'::text))
);`,
  `CREATE TABLE public.evidence (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    assertion_revision_id uuid NOT NULL,
    source_revision_id uuid NOT NULL,
    start_offset integer,
    end_offset integer,
    excerpt text NOT NULL,
    relation text DEFAULT 'supports'::text NOT NULL,
    changeset_id uuid,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT evidence_check CHECK (((start_offset IS NULL) OR (end_offset IS NULL) OR (end_offset >= start_offset))),
    CONSTRAINT evidence_relation_check CHECK ((relation = ANY (ARRAY['supports'::text, 'contradicts'::text, 'qualifies'::text])))
);`,
  `CREATE TABLE public.identity_aliases (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    entity_id uuid NOT NULL,
    label text NOT NULL,
    normalized text NOT NULL,
    kind text DEFAULT 'name'::text NOT NULL,
    language text,
    source_id uuid,
    is_preferred boolean DEFAULT false NOT NULL,
    created_changeset_id uuid,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT identity_aliases_kind_check CHECK ((kind = ANY (ARRAY['name'::text, 'alias'::text, 'external'::text, 'description'::text])))
);`,
  `CREATE TABLE public.identity_mappings (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    from_entity_id uuid NOT NULL,
    to_entity_id uuid NOT NULL,
    kind text DEFAULT 'merge'::text NOT NULL,
    changeset_id uuid,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    reverted_at timestamp with time zone,
    reverted_by_changeset_id uuid,
    payload jsonb DEFAULT '{}'::jsonb NOT NULL,
    CONSTRAINT identity_mappings_check CHECK ((from_entity_id <> to_entity_id)),
    CONSTRAINT identity_mappings_kind_check CHECK ((kind = 'merge'::text))
);`,
  `CREATE TABLE public.index_state (
    id integer DEFAULT 1 NOT NULL,
    generation integer DEFAULT 1 NOT NULL,
    last_indexed_at timestamp with time zone,
    dirty boolean DEFAULT false NOT NULL,
    last_error text,
    CONSTRAINT index_state_id_check CHECK ((id = 1))
);`,
  `CREATE TABLE public.ingestion_run_entities (
    run_id uuid NOT NULL,
    entity_id uuid NOT NULL,
    label text NOT NULL,
    aliases text[] DEFAULT '{}'::text[] NOT NULL,
    type_keys text[] DEFAULT '{}'::text[] NOT NULL,
    first_segment_ordinal integer NOT NULL,
    last_segment_ordinal integer NOT NULL,
    mentions integer DEFAULT 1 NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);`,
  `CREATE TABLE public.ingestion_runs (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    source_id uuid NOT NULL,
    source_revision_id uuid NOT NULL,
    previous_run_id uuid,
    generation integer DEFAULT 1 NOT NULL,
    title text NOT NULL,
    status text DEFAULT 'queued'::text NOT NULL,
    stage text DEFAULT 'queued'::text NOT NULL,
    provider text,
    model text,
    prompt_version text NOT NULL,
    settings jsonb DEFAULT '{}'::jsonb NOT NULL,
    brief jsonb,
    reconciliation jsonb,
    stats jsonb DEFAULT '{}'::jsonb NOT NULL,
    error_code text,
    error_message text,
    created_by uuid,
    started_at timestamp with time zone,
    completed_at timestamp with time zone,
    cancelled_at timestamp with time zone,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT ingestion_runs_stage_check CHECK ((stage = ANY (ARRAY['queued'::text, 'briefing'::text, 'reading'::text, 'reconciling'::text, 'completed'::text, 'failed'::text, 'cancelled'::text]))),
    CONSTRAINT ingestion_runs_status_check CHECK ((status = ANY (ARRAY['queued'::text, 'running'::text, 'waiting_model'::text, 'completed'::text, 'failed'::text, 'cancelled'::text])))
);`,
  `CREATE TABLE public.ingestion_segments (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    run_id uuid NOT NULL,
    ordinal integer NOT NULL,
    start_offset integer NOT NULL,
    end_offset integer NOT NULL,
    heading text,
    content_hash text NOT NULL,
    status text DEFAULT 'pending'::text NOT NULL,
    attempt_id uuid,
    proposal_id uuid,
    summary text,
    error_code text,
    error_message text,
    started_at timestamp with time zone,
    completed_at timestamp with time zone,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT ingestion_segments_status_check CHECK ((status = ANY (ARRAY['pending'::text, 'extracting'::text, 'extracted'::text, 'completed'::text, 'failed'::text, 'cancelled'::text])))
);`,
  `CREATE TABLE public.interpretation_attempts (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    source_revision_id uuid NOT NULL,
    status text NOT NULL,
    provider text,
    model text,
    prompt_version text NOT NULL,
    started_at timestamp with time zone,
    completed_at timestamp with time zone,
    error_code text,
    error_message text,
    raw_output jsonb,
    token_usage jsonb,
    proposal_id uuid,
    created_by uuid,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT interpretation_attempts_status_check CHECK ((status = ANY (ARRAY['pending'::text, 'running'::text, 'completed'::text, 'failed'::text, 'cancelled'::text])))
);`,
  `CREATE TABLE public.jobs (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    kind text NOT NULL,
    dedupe_key text NOT NULL,
    payload jsonb DEFAULT '{}'::jsonb NOT NULL,
    status text DEFAULT 'queued'::text NOT NULL,
    priority integer DEFAULT 100 NOT NULL,
    attempts integer DEFAULT 0 NOT NULL,
    max_attempts integer DEFAULT 5 NOT NULL,
    run_after timestamp with time zone DEFAULT now() NOT NULL,
    lease_owner text,
    lease_expires_at timestamp with time zone,
    error_code text,
    error_message text,
    result jsonb,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    started_at timestamp with time zone,
    completed_at timestamp with time zone,
    CONSTRAINT jobs_status_check CHECK ((status = ANY (ARRAY['queued'::text, 'running'::text, 'succeeded'::text, 'failed'::text, 'cancelled'::text])))
);`,
  `CREATE TABLE public.objects (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    kind text NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT objects_kind_check CHECK ((kind = ANY (ARRAY['entity'::text, 'relation'::text, 'proposition'::text, 'assertion'::text, 'definition'::text, 'source'::text])))
);`,
  `CREATE TABLE public.proposals (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    source_revision_id uuid NOT NULL,
    attempt_id uuid,
    status text DEFAULT 'pending'::text NOT NULL,
    extraction jsonb NOT NULL,
    diagnostics jsonb DEFAULT '[]'::jsonb NOT NULL,
    review jsonb DEFAULT '{}'::jsonb NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    reviewed_at timestamp with time zone,
    reviewed_by uuid,
    changeset_id uuid,
    note text,
    original_extraction jsonb,
    auto_integrated jsonb,
    ingestion_run_id uuid,
    CONSTRAINT proposals_status_check CHECK ((status = ANY (ARRAY['pending'::text, 'approved'::text, 'rejected'::text, 'superseded'::text])))
);`,
  `CREATE TABLE public.propositions (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    object_kind text DEFAULT 'proposition'::text NOT NULL,
    kind text NOT NULL,
    subject_id uuid,
    definition_id uuid NOT NULL,
    definition_revision_id uuid NOT NULL,
    value_id uuid,
    relation_id uuid,
    relation_revision_id uuid,
    content_hash text NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT propositions_check CHECK ((((kind = 'classification'::text) AND (subject_id IS NOT NULL) AND (value_id IS NULL) AND (relation_id IS NULL) AND (relation_revision_id IS NULL)) OR ((kind = 'property'::text) AND (subject_id IS NOT NULL) AND (value_id IS NOT NULL) AND (relation_id IS NULL) AND (relation_revision_id IS NULL)) OR ((kind = 'relation'::text) AND (subject_id IS NULL) AND (value_id IS NULL) AND (relation_id IS NOT NULL) AND (relation_revision_id IS NOT NULL)))),
    CONSTRAINT propositions_kind_check CHECK ((kind = ANY (ARRAY['classification'::text, 'property'::text, 'relation'::text]))),
    CONSTRAINT propositions_object_kind_check CHECK ((object_kind = 'proposition'::text))
);`,
  `CREATE TABLE public.relation_participants (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    relation_revision_id uuid NOT NULL,
    role_key text NOT NULL,
    ordinal integer DEFAULT 0 NOT NULL,
    object_id uuid,
    value_id uuid,
    CONSTRAINT relation_participants_check CHECK (((((object_id IS NOT NULL))::integer + ((value_id IS NOT NULL))::integer) = 1))
);`,
  `CREATE TABLE public.relation_revisions (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    relation_id uuid NOT NULL,
    revision integer NOT NULL,
    definition_id uuid NOT NULL,
    definition_revision_id uuid NOT NULL,
    changeset_id uuid,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);`,
  `CREATE TABLE public.relations (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    object_kind text DEFAULT 'relation'::text NOT NULL,
    definition_id uuid NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    current_revision integer DEFAULT 1 NOT NULL,
    created_changeset_id uuid,
    CONSTRAINT relations_object_kind_check CHECK ((object_kind = 'relation'::text))
);`,
  `CREATE TABLE public.saved_queries (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    name text NOT NULL,
    description text,
    query jsonb NOT NULL,
    presentation jsonb DEFAULT '{"type": "table"}'::jsonb NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    last_run_at timestamp with time zone
);`,
  `CREATE TABLE public.search_documents (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    object_id uuid,
    source_revision_id uuid,
    kind text NOT NULL,
    title text NOT NULL,
    body text DEFAULT ''::text NOT NULL,
    search_vector tsvector GENERATED ALWAYS AS (to_tsvector('simple'::regconfig, ((COALESCE(title, ''::text) || ' '::text) || COALESCE(body, ''::text)))) STORED,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    content_hash text NOT NULL,
    CONSTRAINT search_documents_kind_check CHECK ((kind = ANY (ARRAY['entity'::text, 'source'::text, 'definition'::text])))
);`,
  `CREATE TABLE public.sessions (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    user_id uuid NOT NULL,
    token_hash text NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    last_seen_at timestamp with time zone DEFAULT now() NOT NULL,
    expires_at timestamp with time zone NOT NULL,
    ip text,
    user_agent text
);`,
  `CREATE TABLE public.source_revisions (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    source_id uuid NOT NULL,
    revision integer NOT NULL,
    content_text text,
    content_hash text NOT NULL,
    media_type text DEFAULT 'text/plain'::text NOT NULL,
    byte_size integer DEFAULT 0 NOT NULL,
    metadata jsonb DEFAULT '{}'::jsonb NOT NULL,
    changeset_id uuid,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT source_revisions_check CHECK (((content_text IS NOT NULL) OR (content_hash <> ''::text)))
);`,
  `CREATE TABLE public.sources (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    object_kind text DEFAULT 'source'::text NOT NULL,
    kind text NOT NULL,
    title text NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    current_revision integer DEFAULT 1 NOT NULL,
    created_changeset_id uuid,
    thread_id uuid,
    context_object_ids uuid[] DEFAULT '{}'::uuid[] NOT NULL,
    last_opened_at timestamp with time zone,
    CONSTRAINT sources_kind_check CHECK ((kind = ANY (ARRAY['capture'::text, 'document'::text, 'observation'::text, 'import'::text, 'derivation'::text, 'system'::text]))),
    CONSTRAINT sources_object_kind_check CHECK ((object_kind = 'source'::text))
);`,
  `CREATE TABLE public.users (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    username text NOT NULL,
    display_name text NOT NULL,
    password_hash text NOT NULL,
    timezone text DEFAULT 'UTC'::text NOT NULL,
    locale text DEFAULT 'en'::text NOT NULL,
    base_currency text DEFAULT 'EUR'::text NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    last_login_at timestamp with time zone
);`,
  `CREATE VIEW public.v_object_label AS
 SELECT id,
    kind,
        CASE kind
            WHEN 'entity'::text THEN COALESCE(( SELECT a.label
               FROM public.identity_aliases a
              WHERE (a.entity_id = o.id)
              ORDER BY a.is_preferred DESC, a.created_at
             LIMIT 1), 'Unnamed entity'::text)
            WHEN 'definition'::text THEN COALESCE(( SELECT dr.label
               FROM (public.definitions d
                 JOIN public.definition_revisions dr ON ((dr.definition_id = d.id)))
              WHERE (d.id = o.id)
              ORDER BY dr.revision DESC
             LIMIT 1), 'Definition'::text)
            WHEN 'relation'::text THEN COALESCE(( SELECT dr.label
               FROM (public.relations r
                 JOIN public.definition_revisions dr ON ((dr.definition_id = r.definition_id)))
              WHERE (r.id = o.id)
              ORDER BY dr.revision DESC
             LIMIT 1), 'Relation'::text)
            WHEN 'source'::text THEN COALESCE(( SELECT s.title
               FROM public.sources s
              WHERE (s.id = o.id)), 'Capture'::text)
            WHEN 'assertion'::text THEN 'Claim'::text
            WHEN 'proposition'::text THEN 'Proposition'::text
            ELSE NULL::text
        END AS label
   FROM public.objects o;`,
  `CREATE TABLE public."values" (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    kind text NOT NULL,
    payload jsonb NOT NULL,
    text_value text,
    boolean_value boolean,
    numeric_value numeric,
    numeric_value_2 numeric,
    currency text,
    unit text,
    date_value date,
    instant_value timestamp with time zone,
    reference_id uuid,
    language text,
    "precision" text,
    approximate boolean,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT values_check CHECK (((kind <> 'text'::text) OR (text_value IS NOT NULL))),
    CONSTRAINT values_check1 CHECK (((kind <> 'boolean'::text) OR (boolean_value IS NOT NULL))),
    CONSTRAINT values_check2 CHECK (((kind <> ALL (ARRAY['integer'::text, 'decimal'::text, 'money'::text, 'rate'::text, 'quantity'::text])) OR (numeric_value IS NOT NULL))),
    CONSTRAINT values_check3 CHECK (((kind <> ALL (ARRAY['money'::text, 'rate'::text])) OR ((currency IS NOT NULL) AND (length(currency) = 3)))),
    CONSTRAINT values_check4 CHECK (((kind <> 'quantity'::text) OR (unit IS NOT NULL))),
    CONSTRAINT values_check5 CHECK (((kind <> 'date'::text) OR ((date_value IS NOT NULL) AND ("precision" IS NOT NULL)))),
    CONSTRAINT values_check6 CHECK (((kind <> 'instant'::text) OR (instant_value IS NOT NULL))),
    CONSTRAINT values_check7 CHECK (((kind <> 'reference'::text) OR (reference_id IS NOT NULL))),
    CONSTRAINT values_kind_check CHECK ((kind = ANY (ARRAY['text'::text, 'boolean'::text, 'integer'::text, 'decimal'::text, 'money'::text, 'rate'::text, 'quantity'::text, 'date'::text, 'instant'::text, 'duration'::text, 'interval'::text, 'range'::text, 'reference'::text, 'location'::text, 'json'::text]))),
    CONSTRAINT values_payload_check CHECK ((jsonb_typeof(payload) = 'object'::text))
);`,
  `ALTER TABLE ONLY public.change_items ALTER COLUMN id SET DEFAULT nextval('public.change_items_id_seq'::regclass);`,
  `ALTER TABLE ONLY public.api_tokens
    ADD CONSTRAINT api_tokens_pkey PRIMARY KEY (id);`,
  `ALTER TABLE ONLY public.api_tokens
    ADD CONSTRAINT api_tokens_token_hash_key UNIQUE (token_hash);`,
  `ALTER TABLE ONLY public.app_settings
    ADD CONSTRAINT app_settings_pkey PRIMARY KEY (key);`,
  `ALTER TABLE ONLY public.artifacts
    ADD CONSTRAINT artifacts_pkey PRIMARY KEY (id);`,
  `ALTER TABLE ONLY public.assertion_contexts
    ADD CONSTRAINT assertion_contexts_pkey PRIMARY KEY (assertion_revision_id, object_id);`,
  `ALTER TABLE ONLY public.assertion_revisions
    ADD CONSTRAINT assertion_revisions_assertion_id_revision_key UNIQUE (assertion_id, revision);`,
  `ALTER TABLE ONLY public.assertion_revisions
    ADD CONSTRAINT assertion_revisions_pkey PRIMARY KEY (id);`,
  `ALTER TABLE ONLY public.assertions
    ADD CONSTRAINT assertions_pkey PRIMARY KEY (id);`,
  `ALTER TABLE ONLY public.capture_threads
    ADD CONSTRAINT capture_threads_pkey PRIMARY KEY (id);`,
  `ALTER TABLE ONLY public.change_items
    ADD CONSTRAINT change_items_pkey PRIMARY KEY (id);`,
  `ALTER TABLE ONLY public.changesets
    ADD CONSTRAINT changesets_committed_seq_key UNIQUE (committed_seq);`,
  `ALTER TABLE ONLY public.changesets
    ADD CONSTRAINT changesets_pkey PRIMARY KEY (id);`,
  `ALTER TABLE ONLY public.clarifications
    ADD CONSTRAINT clarifications_pkey PRIMARY KEY (id);`,
  `ALTER TABLE ONLY public.definition_revisions
    ADD CONSTRAINT definition_revisions_definition_id_id_key UNIQUE (definition_id, id);`,
  `ALTER TABLE ONLY public.definition_revisions
    ADD CONSTRAINT definition_revisions_definition_id_revision_key UNIQUE (definition_id, revision);`,
  `ALTER TABLE ONLY public.definition_revisions
    ADD CONSTRAINT definition_revisions_pkey PRIMARY KEY (id);`,
  `ALTER TABLE ONLY public.definitions
    ADD CONSTRAINT definitions_key_key UNIQUE (key);`,
  `ALTER TABLE ONLY public.definitions
    ADD CONSTRAINT definitions_pkey PRIMARY KEY (id);`,
  `ALTER TABLE ONLY public.deletion_events
    ADD CONSTRAINT deletion_events_pkey PRIMARY KEY (id);`,
  `ALTER TABLE ONLY public.embeddings
    ADD CONSTRAINT embeddings_owner_kind_owner_id_model_key UNIQUE (owner_kind, owner_id, model);`,
  `ALTER TABLE ONLY public.embeddings
    ADD CONSTRAINT embeddings_pkey PRIMARY KEY (id);`,
  `ALTER TABLE ONLY public.entities
    ADD CONSTRAINT entities_pkey PRIMARY KEY (id);`,
  `ALTER TABLE public.evidence
    ADD CONSTRAINT evidence_offsets_check CHECK ((((start_offset IS NULL) AND (end_offset IS NULL)) OR ((start_offset IS NOT NULL) AND (end_offset IS NOT NULL) AND (start_offset >= 0) AND (end_offset > start_offset)))) NOT VALID;`,
  `ALTER TABLE ONLY public.evidence
    ADD CONSTRAINT evidence_pkey PRIMARY KEY (id);`,
  `ALTER TABLE ONLY public.identity_aliases
    ADD CONSTRAINT identity_aliases_pkey PRIMARY KEY (id);`,
  `ALTER TABLE ONLY public.identity_mappings
    ADD CONSTRAINT identity_mappings_pkey PRIMARY KEY (id);`,
  `ALTER TABLE ONLY public.index_state
    ADD CONSTRAINT index_state_pkey PRIMARY KEY (id);`,
  `ALTER TABLE ONLY public.ingestion_run_entities
    ADD CONSTRAINT ingestion_run_entities_pkey PRIMARY KEY (run_id, entity_id);`,
  `ALTER TABLE ONLY public.ingestion_runs
    ADD CONSTRAINT ingestion_runs_pkey PRIMARY KEY (id);`,
  `ALTER TABLE ONLY public.ingestion_runs
    ADD CONSTRAINT ingestion_runs_source_revision_id_generation_key UNIQUE (source_revision_id, generation);`,
  `ALTER TABLE ONLY public.ingestion_segments
    ADD CONSTRAINT ingestion_segments_pkey PRIMARY KEY (id);`,
  `ALTER TABLE ONLY public.ingestion_segments
    ADD CONSTRAINT ingestion_segments_run_id_ordinal_key UNIQUE (run_id, ordinal);`,
  `ALTER TABLE ONLY public.interpretation_attempts
    ADD CONSTRAINT interpretation_attempts_pkey PRIMARY KEY (id);`,
  `ALTER TABLE ONLY public.jobs
    ADD CONSTRAINT jobs_dedupe_key_key UNIQUE (dedupe_key);`,
  `ALTER TABLE ONLY public.jobs
    ADD CONSTRAINT jobs_pkey PRIMARY KEY (id);`,
  `ALTER TABLE ONLY public.objects
    ADD CONSTRAINT objects_id_kind_key UNIQUE (id, kind);`,
  `ALTER TABLE ONLY public.objects
    ADD CONSTRAINT objects_pkey PRIMARY KEY (id);`,
  `ALTER TABLE ONLY public.proposals
    ADD CONSTRAINT proposals_pkey PRIMARY KEY (id);`,
  `ALTER TABLE ONLY public.propositions
    ADD CONSTRAINT propositions_content_hash_key UNIQUE (content_hash);`,
  `ALTER TABLE ONLY public.propositions
    ADD CONSTRAINT propositions_pkey PRIMARY KEY (id);`,
  `ALTER TABLE ONLY public.relation_participants
    ADD CONSTRAINT relation_participants_pkey PRIMARY KEY (id);`,
  `ALTER TABLE ONLY public.relation_participants
    ADD CONSTRAINT relation_participants_relation_revision_id_role_key_ordinal_key UNIQUE (relation_revision_id, role_key, ordinal);`,
  `ALTER TABLE ONLY public.relation_revisions
    ADD CONSTRAINT relation_revisions_pkey PRIMARY KEY (id);`,
  `ALTER TABLE ONLY public.relation_revisions
    ADD CONSTRAINT relation_revisions_relation_id_revision_key UNIQUE (relation_id, revision);`,
  `ALTER TABLE ONLY public.relations
    ADD CONSTRAINT relations_pkey PRIMARY KEY (id);`,
  `ALTER TABLE ONLY public.saved_queries
    ADD CONSTRAINT saved_queries_pkey PRIMARY KEY (id);`,
  `ALTER TABLE ONLY public.search_documents
    ADD CONSTRAINT search_documents_kind_object_id_key UNIQUE (kind, object_id);`,
  `ALTER TABLE ONLY public.search_documents
    ADD CONSTRAINT search_documents_kind_source_revision_id_key UNIQUE (kind, source_revision_id);`,
  `ALTER TABLE ONLY public.search_documents
    ADD CONSTRAINT search_documents_pkey PRIMARY KEY (id);`,
  `ALTER TABLE ONLY public.sessions
    ADD CONSTRAINT sessions_pkey PRIMARY KEY (id);`,
  `ALTER TABLE ONLY public.sessions
    ADD CONSTRAINT sessions_token_hash_key UNIQUE (token_hash);`,
  `ALTER TABLE ONLY public.source_revisions
    ADD CONSTRAINT source_revisions_pkey PRIMARY KEY (id);`,
  `ALTER TABLE ONLY public.source_revisions
    ADD CONSTRAINT source_revisions_source_id_revision_key UNIQUE (source_id, revision);`,
  `ALTER TABLE ONLY public.sources
    ADD CONSTRAINT sources_pkey PRIMARY KEY (id);`,
  `ALTER TABLE ONLY public.users
    ADD CONSTRAINT users_pkey PRIMARY KEY (id);`,
  `ALTER TABLE ONLY public.users
    ADD CONSTRAINT users_username_key UNIQUE (username);`,
  `ALTER TABLE public."values"
    ADD CONSTRAINT values_date_precision_check CHECK (((kind <> 'date'::text) OR ((jsonb_typeof(payload) = 'object'::text) AND (payload ? 'value'::text) AND ("precision" =
CASE char_length((payload ->> 'value'::text))
    WHEN 4 THEN 'year'::text
    WHEN 7 THEN 'month'::text
    ELSE 'day'::text
END)))) NOT VALID;`,
  `ALTER TABLE ONLY public."values"
    ADD CONSTRAINT values_pkey PRIMARY KEY (id);`,
  `CREATE INDEX artifacts_source_idx ON public.artifacts USING btree (source_revision_id);`,
  `CREATE INDEX artifacts_storage_key_idx ON public.artifacts USING btree (storage_key);`,
  `CREATE INDEX assertion_revisions_assertion_idx ON public.assertion_revisions USING btree (assertion_id, revision DESC);`,
  `CREATE INDEX assertion_revisions_changeset_idx ON public.assertion_revisions USING btree (changeset_id);`,
  `CREATE INDEX assertion_revisions_perspective_idx ON public.assertion_revisions USING btree (asserted_by_id);`,
  `CREATE INDEX assertion_revisions_status_idx ON public.assertion_revisions USING btree (status, modality);`,
  `CREATE INDEX assertion_revisions_validity_idx ON public.assertion_revisions USING btree (valid_from_date, valid_to_date);`,
  `CREATE INDEX assertions_proposition_idx ON public.assertions USING btree (current_proposition_id);`,
  `CREATE INDEX change_items_changeset_idx ON public.change_items USING btree (changeset_id, ordinal);`,
  `CREATE INDEX change_items_object_idx ON public.change_items USING btree (object_id);`,
  `CREATE INDEX changesets_committed_seq_idx ON public.changesets USING btree (committed_seq);`,
  `CREATE UNIQUE INDEX changesets_idempotency_idx ON public.changesets USING btree (actor_id, idempotency_key) WHERE (idempotency_key IS NOT NULL);`,
  `CREATE INDEX clarifications_ingestion_run_idx ON public.clarifications USING btree (ingestion_run_id, created_at DESC);`,
  `CREATE INDEX clarifications_open_idx ON public.clarifications USING btree (created_at DESC) WHERE (status = 'open'::text);`,
  `CREATE INDEX clarifications_source_idx ON public.clarifications USING btree (source_id, created_at DESC);`,
  `CREATE INDEX definition_revisions_definition_idx ON public.definition_revisions USING btree (definition_id, revision DESC);`,
  `CREATE INDEX definition_revisions_status_idx ON public.definition_revisions USING btree (status);`,
  `CREATE INDEX definitions_kind_idx ON public.definitions USING btree (kind);`,
  `CREATE INDEX embeddings_model_idx ON public.embeddings USING btree (model);`,
  `CREATE INDEX embeddings_owner_idx ON public.embeddings USING btree (owner_kind, owner_id);`,
  `CREATE INDEX evidence_assertion_idx ON public.evidence USING btree (assertion_revision_id);`,
  `CREATE INDEX evidence_source_idx ON public.evidence USING btree (source_revision_id);`,
  `CREATE INDEX identity_aliases_normalized_idx ON public.identity_aliases USING btree (normalized);`,
  `CREATE UNIQUE INDEX identity_aliases_preferred_idx ON public.identity_aliases USING btree (entity_id) WHERE is_preferred;`,
  `CREATE INDEX identity_aliases_trgm_idx ON public.identity_aliases USING gin (normalized public.gin_trgm_ops);`,
  `CREATE UNIQUE INDEX identity_mappings_active_source_idx ON public.identity_mappings USING btree (from_entity_id) WHERE (reverted_at IS NULL);`,
  `CREATE INDEX identity_mappings_from_idx ON public.identity_mappings USING btree (from_entity_id) WHERE (reverted_at IS NULL);`,
  `CREATE INDEX ingestion_run_entities_entity_idx ON public.ingestion_run_entities USING btree (entity_id);`,
  `CREATE INDEX ingestion_runs_source_idx ON public.ingestion_runs USING btree (source_id, generation DESC);`,
  `CREATE INDEX ingestion_runs_status_idx ON public.ingestion_runs USING btree (status, created_at DESC);`,
  `CREATE INDEX ingestion_segments_run_idx ON public.ingestion_segments USING btree (run_id, ordinal);`,
  `CREATE INDEX interpretation_attempts_source_idx ON public.interpretation_attempts USING btree (source_revision_id, created_at DESC);`,
  `CREATE INDEX interpretation_attempts_status_idx ON public.interpretation_attempts USING btree (status);`,
  `CREATE INDEX jobs_claim_idx ON public.jobs USING btree (kind, status, run_after, priority, created_at);`,
  `CREATE INDEX jobs_lease_idx ON public.jobs USING btree (lease_expires_at) WHERE (status = 'running'::text);`,
  `CREATE INDEX jobs_status_idx ON public.jobs USING btree (status, updated_at DESC);`,
  `CREATE INDEX proposals_ingestion_run_idx ON public.proposals USING btree (ingestion_run_id, created_at);`,
  `CREATE INDEX proposals_status_idx ON public.proposals USING btree (status, created_at DESC);`,
  `CREATE INDEX propositions_definition_idx ON public.propositions USING btree (definition_id);`,
  `CREATE INDEX propositions_relation_idx ON public.propositions USING btree (relation_id);`,
  `CREATE INDEX propositions_subject_idx ON public.propositions USING btree (subject_id);`,
  `CREATE INDEX propositions_subject_kind_idx ON public.propositions USING btree (subject_id, kind, definition_id);`,
  `CREATE INDEX propositions_value_idx ON public.propositions USING btree (value_id) WHERE (value_id IS NOT NULL);`,
  `CREATE INDEX relation_participants_object_idx ON public.relation_participants USING btree (object_id);`,
  `CREATE INDEX relation_participants_role_idx ON public.relation_participants USING btree (role_key, object_id);`,
  `CREATE INDEX relation_revisions_definition_idx ON public.relation_revisions USING btree (definition_id, definition_revision_id);`,
  `CREATE INDEX relations_definition_idx ON public.relations USING btree (definition_id);`,
  `CREATE INDEX search_documents_body_trgm_idx ON public.search_documents USING gin (body public.gin_trgm_ops);`,
  `CREATE INDEX search_documents_kind_idx ON public.search_documents USING btree (kind);`,
  `CREATE INDEX search_documents_title_trgm_idx ON public.search_documents USING gin (title public.gin_trgm_ops);`,
  `CREATE INDEX search_documents_vector_idx ON public.search_documents USING gin (search_vector);`,
  `CREATE INDEX sessions_expiry_idx ON public.sessions USING btree (expires_at);`,
  `CREATE INDEX sessions_user_idx ON public.sessions USING btree (user_id);`,
  `CREATE INDEX source_revisions_source_idx ON public.source_revisions USING btree (source_id, revision DESC);`,
  `CREATE INDEX sources_context_objects_idx ON public.sources USING gin (context_object_ids);`,
  `CREATE INDEX sources_thread_idx ON public.sources USING btree (thread_id, created_at DESC);`,
  `CREATE INDEX values_date_idx ON public."values" USING btree (date_value) WHERE (date_value IS NOT NULL);`,
  `CREATE INDEX values_kind_idx ON public."values" USING btree (kind);`,
  `CREATE INDEX values_numeric_idx ON public."values" USING btree (numeric_value) WHERE (numeric_value IS NOT NULL);`,
  `CREATE INDEX values_reference_idx ON public."values" USING btree (reference_id) WHERE (reference_id IS NOT NULL);`,
  `CREATE INDEX values_text_trgm_idx ON public."values" USING gin (text_value public.gin_trgm_ops);`,
  `ALTER TABLE ONLY public.api_tokens
    ADD CONSTRAINT api_tokens_user_id_fkey FOREIGN KEY (user_id) REFERENCES public.users(id) ON DELETE CASCADE;`,
  `ALTER TABLE ONLY public.artifacts
    ADD CONSTRAINT artifacts_source_revision_id_fkey FOREIGN KEY (source_revision_id) REFERENCES public.source_revisions(id) ON DELETE CASCADE;`,
  `ALTER TABLE ONLY public.assertion_contexts
    ADD CONSTRAINT assertion_contexts_assertion_revision_id_fkey FOREIGN KEY (assertion_revision_id) REFERENCES public.assertion_revisions(id) ON DELETE CASCADE;`,
  `ALTER TABLE ONLY public.assertion_contexts
    ADD CONSTRAINT assertion_contexts_object_id_fkey FOREIGN KEY (object_id) REFERENCES public.objects(id) ON DELETE CASCADE;`,
  `ALTER TABLE ONLY public.assertion_revisions
    ADD CONSTRAINT assertion_revisions_asserted_by_id_fkey FOREIGN KEY (asserted_by_id) REFERENCES public.objects(id) ON DELETE SET NULL;`,
  `ALTER TABLE ONLY public.assertion_revisions
    ADD CONSTRAINT assertion_revisions_assertion_id_fkey FOREIGN KEY (assertion_id) REFERENCES public.assertions(id) ON DELETE CASCADE;`,
  `ALTER TABLE ONLY public.assertion_revisions
    ADD CONSTRAINT assertion_revisions_changeset_id_fkey FOREIGN KEY (changeset_id) REFERENCES public.changesets(id) ON DELETE SET NULL;`,
  `ALTER TABLE ONLY public.assertion_revisions
    ADD CONSTRAINT assertion_revisions_proposition_id_fkey FOREIGN KEY (proposition_id) REFERENCES public.propositions(id) ON DELETE RESTRICT;`,
  `ALTER TABLE ONLY public.assertion_revisions
    ADD CONSTRAINT assertion_revisions_reported_by_id_fkey FOREIGN KEY (reported_by_id) REFERENCES public.objects(id) ON DELETE SET NULL;`,
  `ALTER TABLE ONLY public.assertions
    ADD CONSTRAINT assertions_created_changeset_id_fkey FOREIGN KEY (created_changeset_id) REFERENCES public.changesets(id) ON DELETE SET NULL;`,
  `ALTER TABLE ONLY public.assertions
    ADD CONSTRAINT assertions_current_proposition_id_fkey FOREIGN KEY (current_proposition_id) REFERENCES public.propositions(id) ON DELETE RESTRICT;`,
  `ALTER TABLE ONLY public.assertions
    ADD CONSTRAINT assertions_current_revision_fk FOREIGN KEY (id, current_revision) REFERENCES public.assertion_revisions(assertion_id, revision) DEFERRABLE INITIALLY DEFERRED;`,
  `ALTER TABLE ONLY public.assertions
    ADD CONSTRAINT assertions_id_object_kind_fkey FOREIGN KEY (id, object_kind) REFERENCES public.objects(id, kind) ON DELETE CASCADE;`,
  `ALTER TABLE ONLY public.change_items
    ADD CONSTRAINT change_items_changeset_id_fkey FOREIGN KEY (changeset_id) REFERENCES public.changesets(id) ON DELETE CASCADE;`,
  `ALTER TABLE ONLY public.clarifications
    ADD CONSTRAINT clarifications_answer_source_id_fkey FOREIGN KEY (answer_source_id) REFERENCES public.sources(id) ON DELETE SET NULL;`,
  `ALTER TABLE ONLY public.clarifications
    ADD CONSTRAINT clarifications_ingestion_run_id_fkey FOREIGN KEY (ingestion_run_id) REFERENCES public.ingestion_runs(id) ON DELETE SET NULL;`,
  `ALTER TABLE ONLY public.clarifications
    ADD CONSTRAINT clarifications_proposal_id_fkey FOREIGN KEY (proposal_id) REFERENCES public.proposals(id) ON DELETE SET NULL;`,
  `ALTER TABLE ONLY public.clarifications
    ADD CONSTRAINT clarifications_source_id_fkey FOREIGN KEY (source_id) REFERENCES public.sources(id) ON DELETE CASCADE;`,
  `ALTER TABLE ONLY public.clarifications
    ADD CONSTRAINT clarifications_source_revision_id_fkey FOREIGN KEY (source_revision_id) REFERENCES public.source_revisions(id) ON DELETE CASCADE;`,
  `ALTER TABLE ONLY public.definition_revisions
    ADD CONSTRAINT definition_revisions_changeset_id_fkey FOREIGN KEY (changeset_id) REFERENCES public.changesets(id) ON DELETE SET NULL;`,
  `ALTER TABLE ONLY public.definition_revisions
    ADD CONSTRAINT definition_revisions_definition_id_fkey FOREIGN KEY (definition_id) REFERENCES public.definitions(id) ON DELETE CASCADE;`,
  `ALTER TABLE ONLY public.definitions
    ADD CONSTRAINT definitions_created_changeset_id_fkey FOREIGN KEY (created_changeset_id) REFERENCES public.changesets(id) ON DELETE SET NULL;`,
  `ALTER TABLE ONLY public.definitions
    ADD CONSTRAINT definitions_current_revision_fk FOREIGN KEY (id, current_revision) REFERENCES public.definition_revisions(definition_id, revision) DEFERRABLE INITIALLY DEFERRED;`,
  `ALTER TABLE ONLY public.definitions
    ADD CONSTRAINT definitions_id_object_kind_fkey FOREIGN KEY (id, object_kind) REFERENCES public.objects(id, kind) ON DELETE CASCADE;`,
  `ALTER TABLE ONLY public.deletion_events
    ADD CONSTRAINT deletion_events_changeset_id_fkey FOREIGN KEY (changeset_id) REFERENCES public.changesets(id) ON DELETE SET NULL;`,
  `ALTER TABLE ONLY public.entities
    ADD CONSTRAINT entities_id_kind_fkey FOREIGN KEY (id, kind) REFERENCES public.objects(id, kind) ON DELETE CASCADE;`,
  `ALTER TABLE ONLY public.evidence
    ADD CONSTRAINT evidence_assertion_revision_id_fkey FOREIGN KEY (assertion_revision_id) REFERENCES public.assertion_revisions(id) ON DELETE CASCADE;`,
  `ALTER TABLE ONLY public.evidence
    ADD CONSTRAINT evidence_changeset_id_fkey FOREIGN KEY (changeset_id) REFERENCES public.changesets(id) ON DELETE SET NULL;`,
  `ALTER TABLE ONLY public.evidence
    ADD CONSTRAINT evidence_source_revision_id_fkey FOREIGN KEY (source_revision_id) REFERENCES public.source_revisions(id) ON DELETE CASCADE;`,
  `ALTER TABLE ONLY public.identity_aliases
    ADD CONSTRAINT identity_aliases_created_changeset_id_fkey FOREIGN KEY (created_changeset_id) REFERENCES public.changesets(id) ON DELETE SET NULL;`,
  `ALTER TABLE ONLY public.identity_aliases
    ADD CONSTRAINT identity_aliases_entity_id_fkey FOREIGN KEY (entity_id) REFERENCES public.entities(id) ON DELETE CASCADE;`,
  `ALTER TABLE ONLY public.identity_aliases
    ADD CONSTRAINT identity_aliases_source_fk FOREIGN KEY (source_id) REFERENCES public.sources(id) ON DELETE SET NULL;`,
  `ALTER TABLE ONLY public.identity_mappings
    ADD CONSTRAINT identity_mappings_changeset_id_fkey FOREIGN KEY (changeset_id) REFERENCES public.changesets(id) ON DELETE SET NULL;`,
  `ALTER TABLE ONLY public.identity_mappings
    ADD CONSTRAINT identity_mappings_from_entity_id_fkey FOREIGN KEY (from_entity_id) REFERENCES public.entities(id) ON DELETE CASCADE;`,
  `ALTER TABLE ONLY public.identity_mappings
    ADD CONSTRAINT identity_mappings_reverted_by_changeset_id_fkey FOREIGN KEY (reverted_by_changeset_id) REFERENCES public.changesets(id) ON DELETE SET NULL;`,
  `ALTER TABLE ONLY public.identity_mappings
    ADD CONSTRAINT identity_mappings_to_entity_id_fkey FOREIGN KEY (to_entity_id) REFERENCES public.entities(id) ON DELETE CASCADE;`,
  `ALTER TABLE ONLY public.ingestion_run_entities
    ADD CONSTRAINT ingestion_run_entities_entity_id_fkey FOREIGN KEY (entity_id) REFERENCES public.entities(id) ON DELETE CASCADE;`,
  `ALTER TABLE ONLY public.ingestion_run_entities
    ADD CONSTRAINT ingestion_run_entities_run_id_fkey FOREIGN KEY (run_id) REFERENCES public.ingestion_runs(id) ON DELETE CASCADE;`,
  `ALTER TABLE ONLY public.ingestion_runs
    ADD CONSTRAINT ingestion_runs_created_by_fkey FOREIGN KEY (created_by) REFERENCES public.entities(id) ON DELETE SET NULL;`,
  `ALTER TABLE ONLY public.ingestion_runs
    ADD CONSTRAINT ingestion_runs_source_id_fkey FOREIGN KEY (source_id) REFERENCES public.sources(id) ON DELETE CASCADE;`,
  `ALTER TABLE ONLY public.ingestion_runs
    ADD CONSTRAINT ingestion_runs_source_revision_id_fkey FOREIGN KEY (source_revision_id) REFERENCES public.source_revisions(id) ON DELETE CASCADE;`,
  `ALTER TABLE ONLY public.ingestion_segments
    ADD CONSTRAINT ingestion_segments_attempt_id_fkey FOREIGN KEY (attempt_id) REFERENCES public.interpretation_attempts(id) ON DELETE SET NULL;`,
  `ALTER TABLE ONLY public.ingestion_segments
    ADD CONSTRAINT ingestion_segments_proposal_id_fkey FOREIGN KEY (proposal_id) REFERENCES public.proposals(id) ON DELETE SET NULL;`,
  `ALTER TABLE ONLY public.ingestion_segments
    ADD CONSTRAINT ingestion_segments_run_id_fkey FOREIGN KEY (run_id) REFERENCES public.ingestion_runs(id) ON DELETE CASCADE;`,
  `ALTER TABLE ONLY public.interpretation_attempts
    ADD CONSTRAINT interpretation_attempts_created_by_fkey FOREIGN KEY (created_by) REFERENCES public.objects(id) ON DELETE SET NULL;`,
  `ALTER TABLE ONLY public.interpretation_attempts
    ADD CONSTRAINT interpretation_attempts_proposal_fk FOREIGN KEY (proposal_id) REFERENCES public.proposals(id) ON DELETE SET NULL;`,
  `ALTER TABLE ONLY public.interpretation_attempts
    ADD CONSTRAINT interpretation_attempts_source_revision_id_fkey FOREIGN KEY (source_revision_id) REFERENCES public.source_revisions(id) ON DELETE CASCADE;`,
  `ALTER TABLE ONLY public.proposals
    ADD CONSTRAINT proposals_attempt_id_fkey FOREIGN KEY (attempt_id) REFERENCES public.interpretation_attempts(id) ON DELETE SET NULL;`,
  `ALTER TABLE ONLY public.proposals
    ADD CONSTRAINT proposals_changeset_id_fkey FOREIGN KEY (changeset_id) REFERENCES public.changesets(id) ON DELETE SET NULL;`,
  `ALTER TABLE ONLY public.proposals
    ADD CONSTRAINT proposals_ingestion_run_id_fkey FOREIGN KEY (ingestion_run_id) REFERENCES public.ingestion_runs(id) ON DELETE SET NULL;`,
  `ALTER TABLE ONLY public.proposals
    ADD CONSTRAINT proposals_reviewed_by_fkey FOREIGN KEY (reviewed_by) REFERENCES public.objects(id) ON DELETE SET NULL;`,
  `ALTER TABLE ONLY public.proposals
    ADD CONSTRAINT proposals_source_revision_id_fkey FOREIGN KEY (source_revision_id) REFERENCES public.source_revisions(id) ON DELETE CASCADE;`,
  `ALTER TABLE ONLY public.propositions
    ADD CONSTRAINT propositions_definition_id_fkey FOREIGN KEY (definition_id) REFERENCES public.definitions(id) ON DELETE RESTRICT;`,
  `ALTER TABLE ONLY public.propositions
    ADD CONSTRAINT propositions_definition_revision_fk FOREIGN KEY (definition_id, definition_revision_id) REFERENCES public.definition_revisions(definition_id, id) NOT VALID;`,
  `ALTER TABLE ONLY public.propositions
    ADD CONSTRAINT propositions_definition_revision_id_fkey FOREIGN KEY (definition_revision_id) REFERENCES public.definition_revisions(id) ON DELETE RESTRICT;`,
  `ALTER TABLE ONLY public.propositions
    ADD CONSTRAINT propositions_id_object_kind_fkey FOREIGN KEY (id, object_kind) REFERENCES public.objects(id, kind) ON DELETE CASCADE;`,
  `ALTER TABLE ONLY public.propositions
    ADD CONSTRAINT propositions_relation_id_fkey FOREIGN KEY (relation_id) REFERENCES public.relations(id) ON DELETE CASCADE;`,
  `ALTER TABLE ONLY public.propositions
    ADD CONSTRAINT propositions_relation_revision_id_fkey FOREIGN KEY (relation_revision_id) REFERENCES public.relation_revisions(id) ON DELETE CASCADE;`,
  `ALTER TABLE ONLY public.propositions
    ADD CONSTRAINT propositions_subject_id_fkey FOREIGN KEY (subject_id) REFERENCES public.objects(id) ON DELETE CASCADE;`,
  `ALTER TABLE ONLY public.propositions
    ADD CONSTRAINT propositions_value_id_fkey FOREIGN KEY (value_id) REFERENCES public."values"(id) ON DELETE RESTRICT;`,
  `ALTER TABLE ONLY public.relation_participants
    ADD CONSTRAINT relation_participants_object_id_fkey FOREIGN KEY (object_id) REFERENCES public.objects(id) ON DELETE RESTRICT;`,
  `ALTER TABLE ONLY public.relation_participants
    ADD CONSTRAINT relation_participants_relation_revision_id_fkey FOREIGN KEY (relation_revision_id) REFERENCES public.relation_revisions(id) ON DELETE CASCADE;`,
  `ALTER TABLE ONLY public.relation_participants
    ADD CONSTRAINT relation_participants_value_id_fkey FOREIGN KEY (value_id) REFERENCES public."values"(id) ON DELETE RESTRICT;`,
  `ALTER TABLE ONLY public.relation_revisions
    ADD CONSTRAINT relation_revisions_changeset_id_fkey FOREIGN KEY (changeset_id) REFERENCES public.changesets(id) ON DELETE SET NULL;`,
  `ALTER TABLE ONLY public.relation_revisions
    ADD CONSTRAINT relation_revisions_definition_id_fkey FOREIGN KEY (definition_id) REFERENCES public.definitions(id) ON DELETE RESTRICT;`,
  `ALTER TABLE ONLY public.relation_revisions
    ADD CONSTRAINT relation_revisions_definition_revision_fk FOREIGN KEY (definition_id, definition_revision_id) REFERENCES public.definition_revisions(definition_id, id) NOT VALID;`,
  `ALTER TABLE ONLY public.relation_revisions
    ADD CONSTRAINT relation_revisions_definition_revision_id_fkey FOREIGN KEY (definition_revision_id) REFERENCES public.definition_revisions(id) ON DELETE RESTRICT;`,
  `ALTER TABLE ONLY public.relation_revisions
    ADD CONSTRAINT relation_revisions_relation_id_fkey FOREIGN KEY (relation_id) REFERENCES public.relations(id) ON DELETE CASCADE;`,
  `ALTER TABLE ONLY public.relations
    ADD CONSTRAINT relations_created_changeset_id_fkey FOREIGN KEY (created_changeset_id) REFERENCES public.changesets(id) ON DELETE SET NULL;`,
  `ALTER TABLE ONLY public.relations
    ADD CONSTRAINT relations_current_revision_fk FOREIGN KEY (id, current_revision) REFERENCES public.relation_revisions(relation_id, revision) DEFERRABLE INITIALLY DEFERRED;`,
  `ALTER TABLE ONLY public.relations
    ADD CONSTRAINT relations_definition_id_fkey FOREIGN KEY (definition_id) REFERENCES public.definitions(id) ON DELETE RESTRICT;`,
  `ALTER TABLE ONLY public.relations
    ADD CONSTRAINT relations_id_object_kind_fkey FOREIGN KEY (id, object_kind) REFERENCES public.objects(id, kind) ON DELETE CASCADE;`,
  `ALTER TABLE ONLY public.search_documents
    ADD CONSTRAINT search_documents_source_revision_id_fkey FOREIGN KEY (source_revision_id) REFERENCES public.source_revisions(id) ON DELETE CASCADE;`,
  `ALTER TABLE ONLY public.sessions
    ADD CONSTRAINT sessions_user_id_fkey FOREIGN KEY (user_id) REFERENCES public.users(id) ON DELETE CASCADE;`,
  `ALTER TABLE ONLY public.source_revisions
    ADD CONSTRAINT source_revisions_changeset_id_fkey FOREIGN KEY (changeset_id) REFERENCES public.changesets(id) ON DELETE SET NULL;`,
  `ALTER TABLE ONLY public.source_revisions
    ADD CONSTRAINT source_revisions_source_id_fkey FOREIGN KEY (source_id) REFERENCES public.sources(id) ON DELETE CASCADE;`,
  `ALTER TABLE ONLY public.sources
    ADD CONSTRAINT sources_created_changeset_id_fkey FOREIGN KEY (created_changeset_id) REFERENCES public.changesets(id) ON DELETE SET NULL;`,
  `ALTER TABLE ONLY public.sources
    ADD CONSTRAINT sources_current_revision_fk FOREIGN KEY (id, current_revision) REFERENCES public.source_revisions(source_id, revision) DEFERRABLE INITIALLY DEFERRED;`,
  `ALTER TABLE ONLY public.sources
    ADD CONSTRAINT sources_id_object_kind_fkey FOREIGN KEY (id, object_kind) REFERENCES public.objects(id, kind) ON DELETE CASCADE;`,
  `ALTER TABLE ONLY public.sources
    ADD CONSTRAINT sources_thread_id_fkey FOREIGN KEY (thread_id) REFERENCES public.capture_threads(id) ON DELETE SET NULL;`,
  `ALTER TABLE ONLY public."values"
    ADD CONSTRAINT values_reference_id_fkey FOREIGN KEY (reference_id) REFERENCES public.objects(id) ON DELETE RESTRICT;`,
]
