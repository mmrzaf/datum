import { AxeBuilder } from '@axe-core/playwright'
import { expect, test } from '@playwright/test'

const OWNER_PASSWORD = 'correct-horse-battery-staple'
const CAPTURE =
  'Met Daniel today. He develops embedded systems. Need to pay €240 electricity bill before December 15.'
const ORIGIN = 'http://localhost:5173'

function foundationNarrative(): string {
  const filler = (topic: string) =>
    `${topic} The years around this time also held ordinary routines, small changes, unfinished conversations and the practical details of daily life. I did not record every week, and I do not want an ordinary sentence to become a precise date or a stronger claim than I actually made. `.repeat(
      10,
    )
  return [
    `# Family\nFAST_FOUNDATION_FAMILY My sister Nadia was born two years later.\n\n${filler('Family')}`,
    `# Work\nFAST_FOUNDATION_WORK I worked at Helio Systems from 2012 to 2016 as an embedded engineer.\n\n${filler('Work')}`,
    `# Atlas begins\nFAST_FOUNDATION_ATLAS_ACTIVE Project Atlas is active.\n\n${filler('Atlas')}`,
    `# Atlas pauses\nFAST_FOUNDATION_ATLAS_PAUSED Project Atlas is paused while the funding review is unresolved.\n\n${filler('Pause')}`,
    `# Orion\nFAST_FOUNDATION_ORION Orion is my current project. Orion is also the name of a band I listened to in my twenties.\n\n${filler('Orion')}`,
    `# A report\nFAST_FOUNDATION_PILOT David says the workshop costs €500.\n\n${filler('Report')}`,
  ].join('\n\n')
}

test.describe.configure({ mode: 'serial' })

let sessionToken: string | null = null

async function rememberSession(page: import('@playwright/test').Page): Promise<void> {
  const cookie = (await page.context().cookies()).find((item) => item.name === 'datum_session')
  if (cookie) sessionToken = cookie.value
}

async function ensureSignedIn(page: import('@playwright/test').Page): Promise<void> {
  if (sessionToken) {
    await page.context().addCookies([{ name: 'datum_session', value: sessionToken, url: ORIGIN }])
  }
  await page.goto('/')
  await expect(page.getByRole('heading', { name: /Welcome back|Darius/ })).toBeVisible()
  if (
    await page
      .getByLabel('Owner password')
      .isVisible()
      .catch(() => false)
  ) {
    await page.getByLabel('Owner password').fill(OWNER_PASSWORD)
    await page.getByRole('button', { name: 'Sign in' }).click()
    await rememberSession(page)
  }
  await expect(page.getByRole('heading', { name: /Darius/ })).toBeVisible()
}

async function headers(page: import('@playwright/test').Page) {
  const session = (await page.context().cookies()).find((cookie) => cookie.name === 'datum_session')
  return {
    origin: ORIGIN,
    cookie: `datum_session=${session!.value}`,
    'content-type': 'application/json',
  }
}

test('first run creates the owner and reaches the desk', async ({ page }) => {
  await page.goto('/')
  await expect(page.getByRole('heading', { name: 'Create your instrument' })).toBeVisible()
  await page.getByLabel('Your name').fill('Darius')
  await page.getByLabel('Password', { exact: true }).fill(OWNER_PASSWORD)
  await page.getByLabel('Confirm password').fill(OWNER_PASSWORD)
  await page.getByRole('button', { name: 'Begin using Datum' }).click()
  await expect(page.getByRole('heading', { name: /Darius/ })).toBeVisible()
  await expect(page.getByRole('textbox', { name: 'Capture' })).toBeVisible()
  await rememberSession(page)
})

test('captures a sentence and leaves it stored before interpretation', async ({ page }) => {
  await ensureSignedIn(page)
  await page.getByRole('textbox', { name: 'Capture' }).fill(CAPTURE)
  await page.getByRole('button', { name: 'Save', exact: true }).click()
  await expect(page.getByText(/Saved\. Watching|Original saved|Saved\./).first()).toBeVisible()
  await expect(page.getByRole('textbox', { name: 'Capture' })).toHaveValue('')
  await expect(page.getByRole('link', { name: /Met Daniel today/ }).first()).toBeVisible()

  await page.getByRole('button', { name: 'New task' }).click()
  const dialog = page.getByRole('dialog')
  await dialog.getByLabel('Action').fill('Renew passport')
  await dialog.getByRole('button', { name: 'Record task' }).click()
  await expect(page.getByText('Task recorded')).toBeVisible()
})

test('keeps an uploaded attachment with the saved original', async ({ page }) => {
  await ensureSignedIn(page)
  await page.goto('/')
  await page.locator('input[type="file"]').setInputFiles({
    name: 'notes.txt',
    mimeType: 'text/plain',
    buffer: Buffer.from('A small attachment for the E2E workflow.'),
  })
  await expect(page.getByText('notes.txt')).toBeVisible()
  await page.getByRole('textbox', { name: 'Capture' }).fill('Capture with an attachment.')
  await page.getByRole('button', { name: 'Save', exact: true }).click()
  await page
    .getByRole('link', { name: /Capture with an attachment/ })
    .first()
    .click()
  await expect(page.getByRole('heading', { name: 'Capture with an attachment.' })).toBeVisible()
  await expect(page.getByText('notes.txt')).toBeVisible()
})

test('finds a capture through unified exploration and opens its record', async ({ page }) => {
  await ensureSignedIn(page)
  await page.goto('/search?q=Daniel%20embedded')
  await expect(page).toHaveURL(/\/explore/)
  await expect(page.getByLabel('Search query')).toHaveValue('Daniel embedded')
  const result = page.getByRole('button', { name: /Met Daniel today/ }).first()
  await expect(result).toBeVisible()
  await result.click()
  await page.getByRole('link', { name: /Open full record/ }).click()
  await expect(page.getByRole('heading', { name: /Met Daniel today/ })).toBeVisible()
  await expect(page.getByText(/Met Daniel at the café|Met Daniel today/).first()).toBeVisible()
  await expect(page.getByRole('tab', { name: /Evidence/ })).toBeVisible()
})

test('asks one useful question without blocking the original', async ({ page }) => {
  await ensureSignedIn(page)
  await page.goto('/')
  await page
    .getByRole('textbox', { name: 'Capture' })
    .fill('Clarify Me: Met Mira at the print shop. She mentioned a new paper stock.')
  await page.getByRole('button', { name: 'Save', exact: true }).click()
  const question = page.getByText('Is this the same Mira from the studio?')
  await expect(question).toBeVisible({ timeout: 15_000 })
  await page.getByRole('button', { name: 'Same Mira' }).click()
  await page.getByLabel('Answer the clarification').fill('Same Mira. She runs the paper orders.')
  await page.getByRole('button', { name: 'Save answer' }).click()
  await expect(page.getByText('Answer saved')).toBeVisible()
  await expect(question).toHaveCount(0)
  await expect(page.getByText(/Same Mira\. She runs the paper orders/).first()).toBeVisible()

  const response = await page.request.get('/api/clarifications?status=open', {
    headers: await headers(page),
  })
  expect(response.ok()).toBe(true)
  const open = (await response.json()) as Array<{ question: string }>
  expect(open.some((item) => item.question.includes('same Mira'))).toBe(false)
})

test('integrates an unambiguous statement and shows what changed', async ({ page }) => {
  await ensureSignedIn(page)
  await page.goto('/')
  await page
    .getByRole('textbox', { name: 'Capture' })
    .fill('Approve Me: My sister Leila lives in Lisbon.')
  await page.getByRole('button', { name: 'Save', exact: true }).click()
  await expect(page.getByText(/1 claim recorded/).first()).toBeVisible({ timeout: 15_000 })

  await expect
    .poll(
      async () => {
        const search = await page.request.post('/api/search', {
          headers: await headers(page),
          data: { query: 'Leila', mode: 'lexical', limit: 10 },
        })
        const hits = (await search.json()) as { hits: Array<{ id: string; label: string }> }
        return hits.hits.some((hit) => hit.label === 'Leila')
      },
      { timeout: 10_000 },
    )
    .toBe(true)
})

test('keeps a reported claim for judgment instead of silently accepting it', async ({ page }) => {
  await ensureSignedIn(page)
  await page.goto('/')
  await page
    .getByRole('textbox', { name: 'Capture' })
    .fill('Needs review: David says the workshop costs €500.')
  await page.getByRole('button', { name: 'Save', exact: true }).click()
  await expect(page.getByText(/waiting for your judgment/).first()).toBeVisible({
    timeout: 15_000,
  })
  await page.getByRole('link', { name: 'Inspect' }).first().click()
  const decision = page.getByRole('dialog')
  await expect(decision).toBeVisible()
  await expect(
    decision.getByText(/workshop costs|David reported a workshop cost/).first(),
  ).toBeVisible()
})

test('survives an interpretation failure without losing the original', async ({ page }) => {
  await ensureSignedIn(page)
  await page.goto('/')
  await page
    .getByRole('textbox', { name: 'Capture' })
    .fill('FAIL_INTERPRETATION — the original must survive this model failure.')
  await page.getByRole('button', { name: 'Save', exact: true }).click()
  await expect(page.getByText(/The original is safe\. Interpretation failed/)).toBeVisible({
    timeout: 15_000,
  })
  await expect(page.getByText(/FAIL_INTERPRETATION/).first()).toBeVisible()
  await page.getByRole('button', { name: 'Retry' }).first().click()
  await expect(page.getByText(/The original is safe\. Interpretation failed/)).toBeVisible({
    timeout: 15_000,
  })
})

test('routes a long brain dump into the connected narrative reader automatically', async ({
  page,
}) => {
  await ensureSignedIn(page)
  await page.goto('/')
  const longText = `# A long capture\n${'The evening held one more ordinary detail worth keeping. '.repeat(620)}`
  expect(longText.length).toBeGreaterThan(30_000)
  await page.getByRole('textbox', { name: 'Capture' }).fill(longText)
  await page.getByRole('button', { name: 'Save', exact: true }).click()
  await expect(page.getByText(/Saved\. Reading as one connected narrative/)).toBeVisible({
    timeout: 15_000,
  })
  const view = page.getByRole('link', { name: 'View reading' })
  await expect(view).toBeVisible()
  await view.click()
  await expect(page).toHaveURL(/\/foundation\//)
  await expect(page.getByText(/long capture|A long capture/i).first()).toBeVisible()
})

test('brings a long narrative in and leaves it readable', async ({ page }) => {
  await ensureSignedIn(page)
  await page.goto('/foundation')
  await expect(page.getByRole('heading', { name: /Bring what you already know/ })).toBeVisible()
  await page.getByLabel('A name for this narrative').fill('Foundation E2E')
  await page.getByRole('textbox', { name: 'Narrative', exact: true }).fill(foundationNarrative())
  await page.getByRole('button', { name: 'Begin reading' }).click()
  await expect(page).toHaveURL(/\/foundation\/[0-9a-f-]+/)
  await expect(page.getByText('Reading complete')).toBeVisible({ timeout: 60_000 })
  await expect(page.getByRole('link', { name: 'Nadia' })).toBeVisible()
  await expect(page.getByText('Findings that need judgment')).toBeVisible()
  await expect(page.getByText('Whole-narrative check')).toBeVisible()

  const question = page.getByText(/Are the .*Orion.* entries the same identity or different/)
  await expect(question).toBeVisible()
  await page.getByRole('button', { name: 'Different identities' }).click()
  await page
    .getByLabel('Answer the clarification')
    .fill('Different identities: a project and a band.')
  await page.getByRole('button', { name: 'Save answer' }).click()
  await expect(page.getByText('Answer saved')).toBeVisible()
  await expect(question).toHaveCount(0)

  await page.getByRole('link', { name: 'Open Decisions' }).click()
  await expect(page.getByText('From a long narrative').first()).toBeVisible()
})

test('captures in the context of an existing object', async ({ page }) => {
  await ensureSignedIn(page)
  const created = await page.request.post('/api/commands', {
    headers: await headers(page),
    data: {
      idempotencyKey: 'e2e-context-person',
      commands: [{ kind: 'createEntity', label: 'Context Person', typeKeys: ['core.person'] }],
    },
  })
  const body = (await created.json()) as {
    affectedObjects: Array<{ id: string; label: string }>
  }
  const person = body.affectedObjects.find((object) => object.label === 'Context Person')!
  await page.goto(`/objects/${person.id}`)
  await page.getByRole('button', { name: 'Add to this' }).click()
  await page
    .getByRole('textbox', { name: 'Add information to Context Person' })
    .fill('Context Person is learning to sail on the Wannsee.')
  await page.getByRole('button', { name: 'Save to this object' }).click()
  await expect(page.getByText('Saved to Context Person')).toBeVisible()
  const trail = await page.request.get('/api/trail?limit=10', { headers: await headers(page) })
  const entries = (await trail.json()) as {
    entries: Array<{
      source: { excerpt: string; contextObjectIds: string[]; threadId: string | null }
    }>
  }
  const entry = entries.entries.find((item) => item.source.excerpt.includes('learning to sail'))
  expect(entry?.source.contextObjectIds).toContain(person.id)
  expect(entry?.source.threadId).toBeTruthy()
  await page.goto('/')
  await expect(page.getByRole('link', { name: 'Context Person' }).first()).toBeVisible()
})

test('captures from anywhere and from the command surface', async ({ page }) => {
  await ensureSignedIn(page)
  await page.goto('/explore')
  await page.getByRole('heading', { name: 'Move through the record' }).click()
  await page.keyboard.press('c')
  const dialog = page.getByRole('dialog')
  await expect(dialog).toBeVisible()
  await dialog.getByRole('textbox', { name: 'Capture' }).fill('A quick thought from the keyboard.')
  await dialog.getByRole('button', { name: /Save and close/ }).click()
  await expect(page.getByText('Saved', { exact: true }).first()).toBeVisible()
  await page.goto('/')
  await expect(page.getByText('A quick thought from the keyboard.').first()).toBeVisible()

  await page.keyboard.press('Meta+k')
  await expect(page.getByPlaceholder(/Find something/)).toBeVisible()
  await page.getByPlaceholder(/Find something/).fill('Palette thought')
  await page.getByText('Capture this').click()
  await expect(page.getByRole('dialog').getByRole('textbox', { name: 'Capture' })).toHaveValue(
    'Palette thought',
  )
  await page.keyboard.press('Escape')
})

test('holds a read-only conversation without becoming knowledge', async ({ page }) => {
  await ensureSignedIn(page)
  await page.goto('/')
  await page.getByRole('button', { name: 'Open a conversation' }).click()
  await page.getByLabel('Your question').fill('What is still open?')
  await page.getByLabel('Your question').press('Enter')
  await expect(page.getByText(/This is a read-only answer/)).toBeVisible({ timeout: 15_000 })
  await page.getByRole('button', { name: 'Back to capture' }).first().click()
  await expect(page.getByRole('textbox', { name: 'Capture' })).toBeVisible()
  await expect(page.getByText('This is a read-only answer')).toHaveCount(0)
})

test('opens a deterministic daily brief', async ({ page }) => {
  await ensureSignedIn(page)
  const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Berlin' }).format(new Date())
  const requestHeaders = await headers(page)
  const created = await page.request.post('/api/commands', {
    headers: requestHeaders,
    data: {
      idempotencyKey: 'e2e-brief-task',
      commands: [{ kind: 'createTask', label: 'Brief task', due: today }],
    },
  })
  expect(created.ok()).toBe(true)
  await page.goto('/brief')
  await expect(page.getByRole('heading', { name: 'What matters now' })).toBeVisible()
  await expect(page.getByText('Brief task').first()).toBeVisible()
  await page.getByRole('link', { name: 'Brief', exact: true }).first().click()
  await expect(page.getByRole('heading', { name: 'What matters now' })).toBeVisible()
})

test('opens a dossier and explains a claim from its evidence', async ({ page }) => {
  await ensureSignedIn(page)
  const requestHeaders = await headers(page)
  const created = await page.request.post('/api/commands', {
    headers: requestHeaders,
    data: {
      idempotencyKey: 'e2e-dossier-person',
      commands: [{ kind: 'createEntity', label: 'Dossier Person', typeKeys: ['core.person'] }],
    },
  })
  const personId = (
    (await created.json()) as { affectedObjects: Array<{ id: string; label: string }> }
  ).affectedObjects.find((object) => object.label === 'Dossier Person')!.id
  const captured = await page.request.post('/api/captures', {
    headers: requestHeaders,
    data: {
      text: 'Dossier Person lives in Berlin.',
      sourceKind: 'capture',
      interpret: false,
      idempotencyKey: 'e2e-dossier-source',
      contextObjectIds: [personId],
    },
  })
  const sourceRevisionId = ((await captured.json()) as { sourceRevisionId: string })
    .sourceRevisionId
  const claim = await page.request.post('/api/commands', {
    headers: requestHeaders,
    data: {
      idempotencyKey: 'e2e-dossier-claim',
      commands: [
        {
          kind: 'recordProperty',
          subjectId: personId,
          propertyKey: 'core.note',
          value: { kind: 'text', value: 'Lives in Berlin' },
          basis: 'stated',
          status: 'accepted',
          modality: 'actual',
          polarity: 'positive',
          evidence: [
            {
              sourceRevisionId,
              excerpt: 'Dossier Person lives in Berlin',
            },
          ],
        },
      ],
    },
  })
  expect(claim.ok()).toBe(true)

  await page.goto(`/objects/${personId}`)
  await expect(page.getByRole('heading', { name: 'Dossier Person' })).toBeVisible()
  await page.getByRole('tab', { name: 'Dossier' }).click()
  await expect(page.getByText('At a glance')).toBeVisible()
  await expect(page.getByText('Dossier Person lives in Berlin.').first()).toBeVisible()
  await page.getByRole('tab', { name: 'Overview' }).click()
  await page.getByRole('button', { name: 'Why this?' }).click()
  const dialog = page.getByRole('dialog')
  await expect(dialog.getByText('Why this claim?')).toBeVisible()
  await expect(dialog.getByText('Lives in Berlin').first()).toBeVisible()
  await expect(dialog.getByText('Dossier Person lives in Berlin').first()).toBeVisible()
})

test('creates a read-only calendar feed link without exposing another API scope', async ({
  page,
}) => {
  await ensureSignedIn(page)
  await page.goto('/settings')
  await page.getByRole('button', { name: 'Create feed link' }).click()
  const link = page.locator('code').filter({ hasText: '/api/calendar.ics' })
  await expect(link).toBeVisible()
  const url = (await link.textContent()) ?? ''
  expect(url).toMatch(/\/api\/calendar\.ics\?token=datum_cal_/)
  const response = await page.request.get(url)
  expect(response.ok()).toBe(true)
  expect(response.headers()['content-type']).toContain('text/calendar')
})

test('renders a focused semantic graph and a recorded timeline', async ({ page }) => {
  await ensureSignedIn(page)
  const requestHeaders = await headers(page)
  const created = await page.request.post('/api/commands', {
    headers: requestHeaders,
    data: {
      idempotencyKey: 'e2e-graph-seed',
      commands: [
        { kind: 'createEntity', label: 'Graph Person', typeKeys: ['core.person'] },
        { kind: 'createEntity', label: 'Graph Skill', typeKeys: ['core.skill'] },
      ],
    },
  })
  expect(created.ok()).toBe(true)
  const body = (await created.json()) as { affectedObjects: Array<{ id: string; label: string }> }
  const person = body.affectedObjects.find((object) => object.label === 'Graph Person')!
  const skill = body.affectedObjects.find((object) => object.label === 'Graph Skill')!
  const relation = await page.request.post('/api/commands', {
    headers: requestHeaders,
    data: {
      idempotencyKey: 'e2e-graph-relation',
      commands: [
        {
          kind: 'recordRelation',
          typeKey: 'core.expertise',
          roles: { person: { entityId: person.id }, skill: { entityId: skill.id } },
          basis: 'stated',
          status: 'accepted',
          modality: 'actual',
          polarity: 'positive',
        },
      ],
    },
  })
  expect(relation.ok()).toBe(true)

  await page.goto(`/graph?focus=${person.id}`)
  await expect(page.getByRole('heading', { name: 'A focused neighborhood' })).toBeVisible()
  await expect(page.locator('svg').first()).toBeVisible()
  await expect(page.getByText(/nodes · .* edges/)).toBeVisible()

  await page.goto('/timeline')
  await expect(page.getByRole('heading', { name: 'Time is not one thing' })).toBeVisible()
  await page.getByRole('tab', { name: 'Recorded' }).click()
  await expect(page.getByText(/Met Daniel today/).first()).toBeVisible()
})

test('creates an entity and a role-based relation without a model', async ({ page }) => {
  await ensureSignedIn(page)
  await page.goto('/browse')
  await page.getByRole('button', { name: 'New entity' }).click()
  const entityDialog = page.getByRole('dialog')
  await entityDialog.getByLabel('Label').fill('Manual Person')
  await entityDialog.getByLabel('Entity type').click()
  await page.getByRole('option', { name: 'Person' }).click()
  await entityDialog.getByRole('button', { name: 'Create entity' }).click()
  await expect(page.getByRole('heading', { name: 'Manual Person' })).toBeVisible()

  await page.getByRole('button', { name: 'Add relation' }).click()
  const relationDialog = page.getByRole('dialog')
  await relationDialog.getByLabel('Relation type').click()
  await page.getByRole('option', { name: 'Expertise' }).click()
  const personRole = relationDialog.getByLabel('Search Person')
  await expect(personRole).toBeVisible()
  await personRole.fill('Manual Person')
  await personRole.press('Enter')
  await relationDialog.getByRole('button', { name: /Manual Person/ }).click()
  const skillRole = relationDialog.getByLabel('Search Skill')
  await skillRole.fill('Graph Skill')
  await skillRole.press('Enter')
  await relationDialog.getByRole('button', { name: /Graph Skill/ }).click()
  await relationDialog.getByRole('button', { name: 'Record relation' }).click()
  await expect(page.getByText('Relation recorded')).toBeVisible()
  await expect(page.getByRole('heading', { name: 'Expertise' })).toBeVisible()
})

test('records a payment and completes a task from object actions', async ({ page }) => {
  await ensureSignedIn(page)
  const requestHeaders = await headers(page)
  const sessionBody = (await (
    await page.request.get('/api/session', { headers: requestHeaders })
  ).json()) as {
    user: { ownerEntityId: string }
  }
  const creditorResponse = await page.request.post('/api/commands', {
    headers: requestHeaders,
    data: {
      idempotencyKey: 'e2e-finance-creditor',
      commands: [{ kind: 'createEntity', label: 'E2E Utility', typeKeys: ['core.organization'] }],
    },
  })
  const creditor = (
    (await creditorResponse.json()) as { affectedObjects: Array<{ id: string; label: string }> }
  ).affectedObjects.find((object) => object.label === 'E2E Utility')!
  const obligationResponse = await page.request.post('/api/commands', {
    headers: requestHeaders,
    data: {
      idempotencyKey: 'e2e-finance-obligation',
      commands: [
        {
          kind: 'recordRelation',
          typeKey: 'core.obligation',
          roles: {
            debtor: { entityId: sessionBody.user.ownerEntityId },
            creditor: { entityId: creditor.id },
          },
          properties: [
            {
              propertyKey: 'core.amount',
              value: { kind: 'money', amount: '240', currency: 'EUR' },
            },
          ],
          basis: 'stated',
          status: 'accepted',
          modality: 'actual',
          polarity: 'positive',
        },
      ],
    },
  })
  const obligation = (
    (await obligationResponse.json()) as { affectedObjects: Array<{ id: string; kind: string }> }
  ).affectedObjects.find((object) => object.kind === 'relation')!
  await page.goto(`/objects/${obligation.id}`)
  await page.getByRole('button', { name: 'Record payment' }).click()
  const paymentDialog = page.getByRole('dialog')
  await paymentDialog.getByLabel('Amount').fill('100')
  await paymentDialog.getByRole('button', { name: 'Record payment' }).click()
  await expect(page.getByText('Payment recorded')).toBeVisible()
  const finance = (await (
    await page.request.get('/api/finance', { headers: requestHeaders })
  ).json()) as { rows: Array<{ obligationId: string; balance: string }> }
  expect(finance.rows.find((row) => row.obligationId === obligation.id)?.balance).toBe('140')

  const taskResponse = await page.request.post('/api/tasks', {
    headers: requestHeaders,
    data: { label: 'E2E complete task' },
  })
  const task = (
    (await taskResponse.json()) as { affectedObjects: Array<{ id: string; label: string }> }
  ).affectedObjects.find((object) => object.label === 'E2E complete task')!
  await page.goto(`/objects/${task.id}`)
  await page.getByRole('button', { name: 'Mark complete' }).click()
  const completeDialog = page.getByRole('dialog')
  await completeDialog.getByRole('button', { name: 'Mark complete' }).click()
  await expect(page.getByText('E2E complete task completed')).toBeVisible()
  const tasks = (await (
    await page.request.get('/api/tasks', { headers: requestHeaders })
  ).json()) as { rows: Array<{ taskId: string; status: string }> }
  expect(tasks.rows.find((row) => row.taskId === task.id)?.status).toBe('done')
})

test('creates a saved perspective through the semantic editor', async ({ page }) => {
  await ensureSignedIn(page)
  await page.goto('/views/new')
  await page.getByLabel('Name').fill('All people')
  await page.getByLabel('Base type').click()
  await page.getByRole('option', { name: 'Person' }).click()
  await page.getByRole('button', { name: 'Preview' }).click()
  await expect(page.getByText(/rows ·/)).toBeVisible()
  await page.getByRole('button', { name: 'Save view' }).click()
  await expect(page.getByRole('heading', { name: 'All people' })).toBeVisible()
  await page.getByRole('button', { name: 'Edit', exact: true }).click()
  await page.getByLabel('Name').fill('All people revised')
  await page.getByRole('button', { name: 'Save changes' }).click()
  await expect(page.getByRole('heading', { name: 'All people revised' })).toBeVisible()
})

test('creates an ontology definition and revises it', async ({ page }) => {
  await ensureSignedIn(page)
  await page.goto('/ontology')
  await page.getByRole('button', { name: 'New definition' }).click()
  await page.getByLabel('Stable key').fill('personal.e2e_concept')
  await page.getByLabel('Label').fill('E2E concept')
  await page.getByRole('button', { name: 'Create definition' }).click()
  await expect(page.getByText('E2E concept').first()).toBeVisible()
  await page
    .getByRole('link', { name: /E2E concept/ })
    .first()
    .click()
  await expect(page.getByRole('heading', { name: 'E2E concept' })).toBeVisible()
  await page.getByRole('button', { name: 'Revise', exact: true }).click()
  await page.getByLabel('Label').fill('E2E concept revised')
  await page.getByRole('button', { name: 'Save revision' }).click()
  await expect(page.getByRole('heading', { name: 'E2E concept revised' })).toBeVisible()
})

test('issues an API token once and never shows it again', async ({ page }) => {
  await ensureSignedIn(page)
  await page.goto('/settings')
  await page.getByRole('button', { name: 'New token' }).click()
  await page.getByLabel('Name', { exact: true }).fill('Laptop CLI')
  await page.getByRole('button', { name: 'Create token' }).click()
  await expect(page.getByText(/datum_[A-Za-z0-9_-]+/)).toBeVisible()
  await page.getByRole('button', { name: 'Done' }).click()
  await expect(page.getByText('Laptop CLI')).toBeVisible()
  await expect(page.getByText(/datum_[A-Za-z0-9_-]+/)).toHaveCount(0)
})

test('captures comfortably from a phone-sized screen', async ({ page }) => {
  await ensureSignedIn(page)
  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto('/')
  await expect(page.getByRole('link', { name: 'Explore', exact: true })).toBeVisible()
  await page.getByRole('textbox', { name: 'Capture' }).fill('A note written on a phone.')
  await page.getByRole('button', { name: 'Save', exact: true }).click()
  await expect(page.getByText('A note written on a phone.').first()).toBeVisible()
})

test('keeps a failed session check separate from sign-out and recovers', async ({ page }) => {
  test.setTimeout(30_000)
  await ensureSignedIn(page)
  await page.route('**/api/session', (route) => route.abort())
  await page.reload()
  await expect(page.getByRole('heading', { name: "Datum can't be reached" })).toBeVisible({
    timeout: 15_000,
  })
  await page.unroute('**/api/session')
  await page.getByRole('button', { name: 'Try again' }).click()
  await expect(page.getByRole('heading', { name: /Darius/ })).toBeVisible({ timeout: 15_000 })
})

test('has no serious accessibility violations on the main surfaces', async ({ page }) => {
  await ensureSignedIn(page)
  for (const path of ['/', '/brief', '/explore', '/foundation', '/views', '/review', '/settings']) {
    await page.goto(path)
    await page.waitForLoadState('networkidle')
    const results = await new AxeBuilder({ page })
      .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'])
      .analyze()
    const serious = results.violations.filter(
      (violation) => violation.impact === 'serious' || violation.impact === 'critical',
    )
    expect(serious, `${path}: ${JSON.stringify(serious, null, 2)}`).toEqual([])
  }
})

test('traps focus in the mobile navigation and restores it on close', async ({ page }) => {
  await ensureSignedIn(page)
  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto('/')
  const trigger = page.getByRole('button', { name: 'Open menu' })
  await trigger.focus()
  await trigger.click()
  const dialog = page.getByRole('dialog', { name: 'Navigation' })
  await expect(dialog).toBeVisible()
  await expect(dialog.getByRole('link', { name: 'Datum desk' })).toBeFocused()
  await page.keyboard.press('Escape')
  await expect(dialog).toHaveCount(0)
  await expect(trigger).toBeFocused()
})

test('signs out and protects the workspace', async ({ page }) => {
  await ensureSignedIn(page)
  await page.getByRole('link', { name: 'Settings' }).first().click()
  await page.getByRole('button', { name: 'Sign out' }).click()
  await expect(page.getByRole('heading', { name: 'Welcome back' })).toBeVisible()
  await page.goto('/explore')
  await expect(page.getByRole('heading', { name: 'Welcome back' })).toBeVisible()
})
