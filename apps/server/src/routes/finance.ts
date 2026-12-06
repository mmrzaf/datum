import { commitmentsSummary, financialSummary, runCommands, tasksSummary } from '@datum/application'
import { DatumError, type KnowledgeCommand } from '@datum/contracts'
import type { FastifyInstance } from 'fastify'
import { z } from 'zod'
import { idempotencyKey, parseBody, requireAuth, requireWrite } from '../http'
import type { ServerServices } from '../service-context'
import { afterWrite, loadServiceContext } from '../service-context'

const paymentSchema = z.object({
  obligationId: z.uuid(),
  amount: z.object({
    kind: z.literal('money'),
    amount: z.string(),
    currency: z.string().length(3),
  }),
  paidAt: z.iso.date(),
  note: z.string().max(2_000).optional(),
})

const completeSchema = z.object({
  completedAt: z.iso.date(),
  note: z.string().max(2_000).optional(),
})

const taskSchema = z.object({
  label: z.string().trim().min(1).max(300),
  description: z.string().max(20_000).optional(),
  due: z.iso.date().optional(),
  projectIds: z.array(z.uuid()).max(10).optional(),
})

export function registerFinanceRoutes(app: FastifyInstance, services: ServerServices): void {
  app.get('/api/finance', async (request) => {
    const auth = requireAuth(request)
    const context = await loadServiceContext(services, auth.userId)
    return financialSummary(context)
  })

  app.post('/api/finance/payments', async (request) => {
    const auth = requireWrite(request)
    const context = await loadServiceContext(services, auth.userId)
    const body = parseBody(paymentSchema, request)
    const command: KnowledgeCommand = {
      kind: 'recordPayment',
      obligationId: body.obligationId,
      amount: body.amount,
      paidAt: body.paidAt,
      ...(body.note ? { note: body.note } : {}),
    }
    const outcome = await runCommands(context, {
      commands: [command],
      idempotencyKey: idempotencyKey(request),
    })
    await afterWrite(
      services,
      outcome.affectedObjects.map((object) => object.id),
    )
    return outcome
  })

  app.get('/api/commitments', async (request) => {
    const auth = requireAuth(request)
    const context = await loadServiceContext(services, auth.userId)
    return commitmentsSummary(context)
  })

  app.post('/api/commitments/:id/complete', async (request) => {
    const auth = requireWrite(request)
    const context = await loadServiceContext(services, auth.userId)
    const params = request.params as { id: string }
    const body = parseBody(completeSchema, request)
    const command: KnowledgeCommand = {
      kind: 'completeCommitment',
      commitmentId: params.id,
      completedAt: body.completedAt,
      ...(body.note ? { note: body.note } : {}),
    }
    const outcome = await runCommands(context, {
      commands: [command],
      idempotencyKey: idempotencyKey(request),
    })
    await afterWrite(
      services,
      outcome.affectedObjects.map((object) => object.id),
    )
    return outcome
  })

  app.get('/api/tasks', async (request) => {
    const auth = requireAuth(request)
    const context = await loadServiceContext(services, auth.userId)
    return tasksSummary(context)
  })

  app.post('/api/tasks', async (request) => {
    const auth = requireWrite(request)
    const context = await loadServiceContext(services, auth.userId)
    const body = parseBody(taskSchema, request)
    const command: KnowledgeCommand = {
      kind: 'createTask',
      label: body.label,
      ...(body.description ? { description: body.description } : {}),
      ...(body.due ? { due: body.due } : {}),
      ...(body.projectIds ? { projectIds: body.projectIds } : {}),
    }
    const outcome = await runCommands(context, {
      commands: [command],
      idempotencyKey: idempotencyKey(request),
    })
    await afterWrite(
      services,
      outcome.affectedObjects.map((object) => object.id),
    )
    return outcome
  })

  app.post('/api/commitments', async (request) => {
    const auth = requireWrite(request)
    const context = await loadServiceContext(services, auth.userId)
    const body = parseBody(
      z.object({
        beneficiaryId: z.uuid(),
        action: z.string().trim().min(1).max(2_000),
        due: z.iso.date().optional(),
        condition: z.string().max(2_000).optional(),
        description: z.string().max(20_000).optional(),
      }),
      request,
    )
    if (body.beneficiaryId === context.ownerEntityId) {
      throw new DatumError('VALIDATION', 'A commitment needs a beneficiary other than the owner', {
        status: 422,
      })
    }
    const command: KnowledgeCommand = {
      kind: 'recordRelation',
      typeKey: 'core.commitment',
      roles: {
        committer: { entityId: context.ownerEntityId },
        beneficiary: { entityId: body.beneficiaryId },
      },
      properties: [
        { propertyKey: 'core.action', value: { kind: 'text', value: body.action } },
        ...(body.due
          ? [
              {
                propertyKey: 'core.due',
                value: { kind: 'date' as const, value: body.due, precision: 'day' as const },
              },
            ]
          : []),
        ...(body.condition
          ? [
              {
                propertyKey: 'core.condition',
                value: { kind: 'text' as const, value: body.condition },
              },
            ]
          : []),
        ...(body.description
          ? [
              {
                propertyKey: 'core.description',
                value: { kind: 'text' as const, value: body.description },
              },
            ]
          : []),
      ],
      basis: 'stated',
      status: 'accepted',
      modality: 'actual',
      polarity: 'positive',
    }
    const outcome = await runCommands(context, {
      commands: [command],
      idempotencyKey: idempotencyKey(request),
    })
    await afterWrite(
      services,
      outcome.affectedObjects.map((object) => object.id),
    )
    return outcome
  })
}
