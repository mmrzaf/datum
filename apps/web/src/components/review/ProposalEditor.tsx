import type {
  ExtractedClaim,
  ExtractedEntity,
  ExtractedRelation,
  ExtractionRef,
  ExtractionResult,
} from '@datum/contracts'
import { Trash2 } from 'lucide-react'
import type * as React from 'react'
import type { useDefinitions } from '../../lib/hooks'
import {
  Badge,
  Button,
  FieldHint,
  Input,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  Textarea,
} from '../ui'
import {
  EvidenceEditor,
  isTempRef,
  isTempValue,
  RefSelect,
  TypePicker,
  useRowIds,
  valueLabel,
  withoutTempRefs,
} from './extraction-edit'
import { SuggestionSection, UnresolvedSection } from './Leftovers'

type Definition = NonNullable<ReturnType<typeof useDefinitions>['data']>[number]

/** The form for correcting what the model found before it is added. */
export function ProposalEditor({
  draft,
  onChange,
  entityTypes,
  relationTypes,
  propertyTypes,
}: {
  draft: ExtractionResult
  onChange: (next: ExtractionResult) => void
  entityTypes: Array<{ key: string; label: string }>
  relationTypes: Definition[]
  propertyTypes: Definition[]
}): React.ReactElement {
  const setDraft = onChange
  const labels = new Map(draft.entities.map((entity) => [entity.tempId, entity.label]))
  const tempIds = draft.entities.map((entity) => entity.tempId)
  const entityKeys = useRowIds(draft.entities.length)
  const relationKeys = useRowIds(draft.relations.length)
  const claimKeys = useRowIds(draft.claims.length)
  const unresolvedKeys = useRowIds(draft.unresolved.length)
  const suggestionKeys = useRowIds(draft.suggestedDefinitions.length)

  const removeEntity = (index: number) => {
    const entity = draft.entities[index]
    if (!entity) return
    const tempId = entity.tempId
    const entities = draft.entities.filter((_, item) => item !== index)
    const relations = draft.relations
      .filter(
        (relation) =>
          !Object.values(relation.roles).some((target) =>
            'value' in target ? isTempValue(target.value, tempId) : isTempRef(target, tempId),
          ),
      )
      .map((relation) => ({
        ...withoutTempRefs(relation, tempId),
        properties: relation.properties.filter((property) => !isTempValue(property.value, tempId)),
      }))
    const claims = draft.claims
      .filter((claim) => !isTempRef(claim.subject, tempId) && !isTempValue(claim.value, tempId))
      .map((claim) => withoutTempRefs(claim, tempId))
    setDraft({ ...draft, entities, relations, claims })
  }

  const makeEntityNew = (index: number) => {
    setDraft({
      ...draft,
      entities: draft.entities.map((entity, item) => {
        if (item !== index) return entity
        const next = { ...entity }
        delete next.existingId
        return next
      }),
    })
  }

  const updateEntity = (index: number, patch: Partial<ExtractedEntity>) => {
    setDraft({
      ...draft,
      entities: draft.entities.map((entity, item) =>
        item === index ? { ...entity, ...patch } : entity,
      ),
    })
  }

  const updateRelation = (index: number, patch: Partial<ExtractedRelation>) => {
    setDraft({
      ...draft,
      relations: draft.relations.map((relation, item) =>
        item === index ? { ...relation, ...patch } : relation,
      ),
    })
  }

  const roleDefaults = (type: string): ExtractedRelation['roles'] => {
    const definition = relationTypes.find((item) => item.key === type)
    return Object.fromEntries(
      (definition?.roles ?? []).map((role) => [role.key, { kind: 'me' as const }]),
    )
  }

  const updateRelationType = (index: number, type: string) => {
    updateRelation(index, { type, roles: roleDefaults(type) })
  }

  const addRelation = () => {
    const definition = relationTypes[0]
    if (!definition) return
    setDraft({
      ...draft,
      relations: [
        ...draft.relations,
        {
          type: definition.key,
          roles: roleDefaults(definition.key),
          properties: [],
          basis: 'stated',
          modality: 'actual',
          polarity: 'positive',
          evidence: [],
        },
      ],
    })
  }

  const updateRelationRole = (index: number, role: string, ref: ExtractionRef) => {
    setDraft({
      ...draft,
      relations: draft.relations.map((relation, item) =>
        item === index ? { ...relation, roles: { ...relation.roles, [role]: ref } } : relation,
      ),
    })
  }

  const updateClaim = (index: number, patch: Partial<ExtractedClaim>) => {
    setDraft({
      ...draft,
      claims: draft.claims.map((claim, item) => (item === index ? { ...claim, ...patch } : claim)),
    })
  }

  return (
    <div className="space-y-5">
      <section>
        <div className="section-title mb-2">Summary</div>
        <Textarea
          rows={2}
          value={draft.summary}
          onChange={(event) => setDraft({ ...draft, summary: event.target.value })}
        />
      </section>

      <section>
        <div className="section-title mb-2">Entities</div>
        <div className="space-y-2">
          {draft.entities.map((entity, index) => (
            <div key={entityKeys[index]} className="space-y-2 rounded border border-line p-2.5">
              <div className="flex flex-wrap items-center gap-2">
                <Input
                  className="min-w-40 flex-1"
                  value={entity.label}
                  aria-label={`Entity ${index + 1} label`}
                  onChange={(event) => updateEntity(index, { label: event.target.value })}
                />
                {entity.existingId ? (
                  <Badge tone="outline">existing</Badge>
                ) : (
                  <Badge tone="success">new</Badge>
                )}
                {entity.existingId ? (
                  <Button variant="ghost" size="sm" onClick={() => makeEntityNew(index)}>
                    Create as new
                  </Button>
                ) : null}
                <Button
                  variant="ghost"
                  size="sm"
                  className="text-danger"
                  aria-label={`Remove entity ${entity.label}`}
                  onClick={() => removeEntity(index)}
                >
                  <Trash2 className="h-3.5 w-3.5" />
                </Button>
              </div>
              <div>
                <div className="mb-1 text-xs text-faint">Types</div>
                <TypePicker
                  options={entityTypes}
                  value={entity.types}
                  onChange={(types) => updateEntity(index, { types })}
                />
              </div>
              {entity.existingId ? (
                <div className="font-mono text-xs text-faint">{entity.existingId}</div>
              ) : null}
            </div>
          ))}
        </div>
      </section>

      <section>
        <div className="flex items-center justify-between gap-2">
          <div className="section-title mb-2">Connections</div>
          <Button
            variant="secondary"
            size="sm"
            onClick={addRelation}
            disabled={!relationTypes.length}
          >
            Add connection
          </Button>
        </div>
        {!draft.relations.length ? (
          <FieldHint>
            No connections yet. Add one if the source states how these things are related.
          </FieldHint>
        ) : null}
        <div className="space-y-2">
          {draft.relations.map((relation, index) => (
            <div key={relationKeys[index]} className="space-y-2 rounded border border-line p-2.5">
              <div className="flex items-center gap-2">
                <div className="min-w-0 flex-1">
                  <Select
                    value={relation.type}
                    onValueChange={(type) => updateRelationType(index, type)}
                  >
                    <SelectTrigger ariaLabel={`Relation ${index + 1} type`}>
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {!relationTypes.some((definition) => definition.key === relation.type) ? (
                        <SelectItem value={relation.type}>{relation.type} (unknown)</SelectItem>
                      ) : null}
                      {relationTypes.map((definition) => (
                        <SelectItem key={definition.key} value={definition.key}>
                          {definition.label}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
                <Button
                  variant="ghost"
                  size="sm"
                  className="text-danger"
                  aria-label={`Remove connection ${relation.type}`}
                  onClick={() =>
                    setDraft({
                      ...draft,
                      relations: draft.relations.filter((_, item) => item !== index),
                    })
                  }
                >
                  <Trash2 className="h-3.5 w-3.5" />
                </Button>
              </div>
              <div className="space-y-1.5">
                {Object.entries(relation.roles).map(([role, target]) => (
                  <div key={role} className="flex items-center gap-2">
                    <span className="w-24 shrink-0 font-mono text-xs text-faint">{role}</span>
                    {'value' in target ? (
                      <span className="text-sm text-ink-soft">
                        {valueLabel(target.value, labels)}
                      </span>
                    ) : (
                      <RefSelect
                        value={target}
                        labels={labels}
                        entityIds={tempIds}
                        ariaLabel={`${relation.type} ${role}`}
                        onChange={(ref) => updateRelationRole(index, role, ref)}
                      />
                    )}
                  </div>
                ))}
              </div>
              {relation.evidence.length ? (
                <EvidenceEditor
                  evidence={relation.evidence}
                  onRemove={(evidenceIndex) =>
                    updateRelation(index, {
                      evidence: relation.evidence.filter((_, item) => item !== evidenceIndex),
                    })
                  }
                />
              ) : (
                <FieldHint>
                  No evidence quote. The relation can still be approved, but it will be marked as
                  unsupported.
                </FieldHint>
              )}
            </div>
          ))}
        </div>
        <FieldHint>
          Add a relation only when the source states the connection. Choose the type, then set each
          role to the right person or thing.
        </FieldHint>
      </section>

      {draft.claims.length ? (
        <section>
          <div className="section-title mb-2">Facts</div>
          <div className="space-y-2">
            {draft.claims.map((claim, index) => (
              <div key={claimKeys[index]} className="space-y-2 rounded border border-line p-2.5">
                <div className="grid gap-2 sm:grid-cols-[1fr_1fr_auto]">
                  <RefSelect
                    value={claim.subject}
                    labels={labels}
                    entityIds={tempIds}
                    ariaLabel={`Claim ${index + 1} subject`}
                    onChange={(subject) => updateClaim(index, { subject })}
                  />
                  <Select
                    value={claim.property}
                    onValueChange={(property) => updateClaim(index, { property })}
                  >
                    <SelectTrigger ariaLabel={`Claim ${index + 1} property`}>
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {!propertyTypes.some((definition) => definition.key === claim.property) ? (
                        <SelectItem value={claim.property}>{claim.property} (unknown)</SelectItem>
                      ) : null}
                      {propertyTypes.map((definition) => (
                        <SelectItem key={definition.key} value={definition.key}>
                          {definition.label}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                  <Button
                    variant="ghost"
                    size="sm"
                    className="text-danger"
                    aria-label="Remove fact"
                    onClick={() =>
                      setDraft({
                        ...draft,
                        claims: draft.claims.filter((_, item) => item !== index),
                      })
                    }
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </Button>
                </div>
                <div className="font-mono text-xs text-muted">
                  {valueLabel(claim.value, labels)}
                </div>
                {claim.evidence.length ? (
                  <EvidenceEditor
                    evidence={claim.evidence}
                    onRemove={(evidenceIndex) =>
                      updateClaim(index, {
                        evidence: claim.evidence.filter((_, item) => item !== evidenceIndex),
                      })
                    }
                  />
                ) : null}
              </div>
            ))}
          </div>
        </section>
      ) : null}

      <UnresolvedSection
        items={draft.unresolved}
        keys={unresolvedKeys}
        onDismiss={(index) =>
          setDraft({
            ...draft,
            unresolved: draft.unresolved.filter((_, entry) => entry !== index),
          })
        }
      />
      <SuggestionSection
        items={draft.suggestedDefinitions}
        keys={suggestionKeys}
        onDismiss={(index) =>
          setDraft({
            ...draft,
            suggestedDefinitions: draft.suggestedDefinitions.filter((_, entry) => entry !== index),
          })
        }
      />
    </div>
  )
}
