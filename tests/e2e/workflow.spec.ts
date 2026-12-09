import { AxeBuilder } from '@axe-core/playwright'
import { expect, test } from '@playwright/test'

const OWNER_PASSWORD = 'correct-horse-battery-staple'
const CAPTURE =
  'Met Daniel today. He develops embedded systems. Need to pay €240 electricity bill before December 15.'
const ORIGIN = 'http://localhost:5173'

function foundationNarrative(): string {
  const filler = (topic: string) =>
    `${topic} The years around this time also held ordinary routines, small changes, unfinished conversations and the practical details of daily life. I did not record every week, and I do not want an ordinary sentence to become a precise date or a stronger claim than I actually made. `.repeat(
      20,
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
  await expect(page.getByRole('heading', { name: /^Datum$|, Jordan/ })).toBeVisible()
  if (
    await page
      .getByLabel('Password', { exact: true })
      .isVisible()
      .catch(() => false)
  ) {
    await page.getByLabel('Password', { exact: true }).fill(OWNER_PASSWORD)
    await page.getByRole('button', { name: 'Sign in' }).click()
    await rememberSession(page)
  }
  await expect(page.getByRole('heading', { name: /, Jordan/ })).toBeVisible()
}

async function headers(page: import('@playwright/test').Page) {
  const session = (await page.context().cookies()).find((cookie) => cookie.name === 'datum_session')
  return {
    origin: ORIGIN,
    cookie: `datum_session=${session!.value}`,
    'content-type': 'application/json',
  }
}

test('first run creates the owner and reaches home', async ({ page }) => {
  await page.goto('/')
  await expect(page.getByRole('heading', { name: 'Set up Datum' })).toBeVisible()
  await page.getByLabel('Your name').fill('Jordan')
  await page.getByLabel('Password', { exact: true }).fill(OWNER_PASSWORD)
  await page.getByLabel('Confirm password').fill(OWNER_PASSWORD)
  await page.getByRole('button', { name: 'Continue' }).click()
  await expect(page.getByRole('heading', { name: /, Jordan/ })).toBeVisible()
  await expect(page.getByRole('textbox', { name: 'Write or ask anything' })).toBeVisible()
  await rememberSession(page)
})

test('captures a sentence and leaves it stored before interpretation', async ({ page }) => {
  await ensureSignedIn(page)
  await page.getByRole('textbox', { name: 'Write or ask anything' }).fill(CAPTURE)
  await page.getByRole('button', { name: 'Save', exact: true }).click()
  await expect(page.getByRole('textbox', { name: 'Write or ask anything' })).toHaveValue('')
  await expect(page.getByRole('link', { name: /Met Daniel today/ }).first()).toBeVisible()

  await page.getByRole('button', { name: 'Add a task' }).click()
  const dialog = page.getByRole('dialog')
  await dialog.getByLabel('What needs doing?').fill('Renew passport')
  await dialog.getByRole('button', { name: 'Add task' }).click()
  await expect(page.getByText('Task added')).toBeVisible()
})

test('keeps an uploaded attachment with the saved original', async ({ page }) => {
  await ensureSignedIn(page)
  await page.goto('/')
  await page.locator('input[type="file"]').setInputFiles({
    name: 'receipt.pdf',
    mimeType: 'application/pdf',
    buffer: Buffer.from('%PDF-1.4 a small attachment for the E2E workflow.'),
  })
  await expect(page.getByText('receipt.pdf')).toBeVisible()
  await page
    .getByRole('textbox', { name: 'Write or ask anything' })
    .fill('Capture with an attachment.')
  await page.getByRole('button', { name: 'Save', exact: true }).click()
  await page
    .getByRole('link', { name: /Capture with an attachment/ })
    .first()
    .click()
  const sheet = page.getByRole('dialog')
  await expect(sheet.getByText('Capture with an attachment.').first()).toBeVisible()
  await expect(sheet.getByText('receipt.pdf')).toBeVisible()
})

test('finds a capture through unified exploration and opens its record', async ({ page }) => {
  await ensureSignedIn(page)
  await page.goto('/explore?q=Daniel%20embedded')
  await expect(page.getByLabel('Search', { exact: true })).toHaveValue('Daniel embedded')
  const result = page.getByRole('link', { name: /Met Daniel today/ }).first()
  await expect(result).toBeVisible()
  await result.click()
  const sheet = page.getByRole('dialog')
  await expect(sheet.getByText(/Met Daniel today/).first()).toBeVisible()
  await sheet.getByRole('link', { name: 'Open full page' }).click()
  await expect(page).toHaveURL(/\/objects\//)
  await expect(page.getByText(/Met Daniel today/).first()).toBeVisible()
  await expect(page.getByRole('tab', { name: /Sources/ })).toBeVisible()
})

test('asks one useful question without blocking the original', async ({ page }) => {
  await ensureSignedIn(page)
  await page.goto('/')
  await page
    .getByRole('textbox', { name: 'Write or ask anything' })
    .fill('Clarify Me: Met Mira at the print shop. She mentioned a new paper stock.')
  await page.getByRole('button', { name: 'Save', exact: true }).click()
  const question = page.getByText('Is this the same Mira from the studio?', { exact: true })
  await expect(question).toBeVisible({ timeout: 15_000 })
  await page.getByRole('button', { name: 'Something else' }).click()
  await page.getByLabel('Your answer').fill('Same Mira. She runs the paper orders.')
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
    .getByRole('textbox', { name: 'Write or ask anything' })
    .fill('Approve Me: My sister Leila lives in Lisbon.')
  await page.getByRole('button', { name: 'Save', exact: true }).click()
  await expect(page.getByText(/Added 1 fact/).first()).toBeVisible({ timeout: 15_000 })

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
    .getByRole('textbox', { name: 'Write or ask anything' })
    .fill('Needs review: David says the workshop costs €500.')
  await page.getByRole('button', { name: 'Save', exact: true }).click()
  await page.getByRole('link', { name: 'Review what was found' }).first().click({
    timeout: 15_000,
  })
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
    .getByRole('textbox', { name: 'Write or ask anything' })
    .fill('FAIL_INTERPRETATION — the original must survive this model failure.')
  await page.getByRole('button', { name: 'Save', exact: true }).click()
  await expect(page.getByText(/Saved, but couldn’t be read/)).toBeVisible({
    timeout: 15_000,
  })
  await expect(page.getByText(/FAIL_INTERPRETATION/).first()).toBeVisible()
  await page.getByRole('button', { name: 'Try again' }).first().click()
  await expect(page.getByText(/Saved, but couldn’t be read/)).toBeVisible({
    timeout: 15_000,
  })
})

test('saves a long text whole and reads it in sections without a special step', async ({
  page,
}) => {
  await ensureSignedIn(page)
  await page.goto('/')
  const longText = `# A long capture\n${'The evening held one more ordinary detail worth keeping. '.repeat(620)}`
  expect(longText.length).toBeGreaterThan(30_000)
  await page.getByRole('textbox', { name: 'Write or ask anything' }).fill(longText)
  await expect(page.getByText('Long text is saved whole, then read in sections.')).toBeVisible()
  await page.getByRole('button', { name: 'Save', exact: true }).click()
  const details = page.getByRole('link', { name: 'Details', exact: true }).first()
  await expect(details).toBeVisible({ timeout: 15_000 })
  await details.click()
  await expect(page).toHaveURL(/\/imports\//)
  await expect(page.getByText(/A long capture/i).first()).toBeVisible()
})

test('reads a long narrative, asks one question and leaves it readable', async ({ page }) => {
  await ensureSignedIn(page)
  await page.goto('/')
  const narrative = foundationNarrative()
  expect(narrative.length).toBeGreaterThan(30_000)
  await page.getByRole('textbox', { name: 'Write or ask anything' }).fill(narrative)
  await page.getByRole('button', { name: 'Save', exact: true }).click()
  await page
    .getByRole('listitem')
    .filter({ hasText: 'FAST_FOUNDATION_FAMILY' })
    .getByRole('link', { name: 'Details', exact: true })
    .click()
  await expect(page).toHaveURL(/\/imports\/[0-9a-f-]+/)
  await expect(page.getByText('Reading complete')).toBeVisible({ timeout: 60_000 })
  await expect(page.getByRole('link', { name: 'Nadia' })).toBeVisible()
  await expect(page.getByText('Needs your review')).toBeVisible()
  await expect(page.getByText('Cross-check')).toBeVisible()

  const question = page.getByText(/Are the .*Orion.* entries the same identity or different/)
  await expect(question).toBeVisible()
  await page.getByRole('button', { name: 'Something else' }).click()
  await page.getByLabel('Your answer').fill('Different identities: a project and a band.')
  await page.getByRole('button', { name: 'Save answer' }).click()
  await expect(page.getByText('Answer saved')).toBeVisible()
  await expect(question).toHaveCount(0)

  await page.getByRole('link', { name: 'Open inbox' }).click()
  await expect(page.getByText('From a long text').first()).toBeVisible()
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
  await page.getByRole('button', { name: 'Add a note' }).click()
  await page
    .getByRole('textbox', { name: 'Note about Context Person' })
    .fill('Context Person is learning to sail on the Wannsee.')
  await page.getByRole('button', { name: 'Save', exact: true }).click()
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
  await expect(page.getByRole('link', { name: /learning to sail/ }).first()).toBeVisible()
})

test('captures from anywhere and from the finder', async ({ page }) => {
  await ensureSignedIn(page)
  await page.goto('/explore')
  await page.getByLabel('Search', { exact: true }).blur()
  await page.keyboard.press('c')
  const dialog = page.getByRole('dialog', { name: 'New note' })
  await expect(dialog).toBeVisible()
  await dialog
    .getByRole('textbox', { name: 'Write or ask anything' })
    .fill('A quick thought from the keyboard.')
  await dialog.getByRole('button', { name: 'Save', exact: true }).click()
  await expect(page.getByText('Saved', { exact: true }).first()).toBeVisible()
  await page.goto('/')
  await expect(page.getByText('A quick thought from the keyboard.').first()).toBeVisible()

  await page.keyboard.press('Control+k')
  const finder = page.getByPlaceholder(/Search, ask a question/)
  await expect(finder).toBeVisible()
  await finder.fill('Palette thought')
  await page.getByText('Save as a note').click()
  await expect(
    page.getByRole('dialog', { name: 'New note' }).getByRole('textbox', {
      name: 'Write or ask anything',
    }),
  ).toHaveValue('Palette thought')
  await page.keyboard.press('Escape')
})

test('holds a read-only conversation without becoming knowledge', async ({ page }) => {
  await ensureSignedIn(page)
  await page.goto('/')
  await page.getByRole('textbox', { name: 'Write or ask anything' }).fill('What is still open?')
  await page.getByRole('button', { name: 'Ask', exact: true }).click()
  await expect(page.getByText(/This is a read-only answer/)).toBeVisible({ timeout: 15_000 })
  await page.getByRole('button', { name: 'Back to writing' }).first().click()
  await expect(page.getByRole('textbox', { name: 'Write or ask anything' })).toBeVisible()
  await expect(page.getByText('This is a read-only answer')).toHaveCount(0)
})

test('shows what is coming up on home', async ({ page }) => {
  await ensureSignedIn(page)
  const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'UTC' }).format(new Date())
  const created = await page.request.post('/api/commands', {
    headers: await headers(page),
    data: {
      idempotencyKey: 'e2e-brief-task',
      commands: [{ kind: 'createTask', label: 'Brief task', due: today }],
    },
  })
  expect(created.ok()).toBe(true)
  await page.goto('/')
  await expect(page.getByRole('heading', { name: 'Coming up' })).toBeVisible()
  await expect(page.getByText('Brief task').first()).toBeVisible()
})

test('opens a summary and explains a fact from its source', async ({ page }) => {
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
      text: 'Dossier Person lives in Oslo.',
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
          value: { kind: 'text', value: 'Lives in Oslo' },
          basis: 'stated',
          status: 'accepted',
          modality: 'actual',
          polarity: 'positive',
          evidence: [
            {
              sourceRevisionId,
              excerpt: 'Dossier Person lives in Oslo',
            },
          ],
        },
      ],
    },
  })
  expect(claim.ok()).toBe(true)

  await page.goto(`/objects/${personId}`)
  await expect(page.getByRole('heading', { name: 'Dossier Person' })).toBeVisible()
  await page.getByRole('tab', { name: 'Summary' }).click()
  await expect(page.getByText('Summary', { exact: true }).last()).toBeVisible()
  await expect(page.getByText('Dossier Person lives in Oslo.').first()).toBeVisible()
  await page.getByRole('tab', { name: 'Overview' }).click()
  await page.getByRole('button', { name: 'Why this?' }).click()
  const dialog = page.getByRole('dialog')
  await expect(dialog.getByText('Where this comes from')).toBeVisible()
  await expect(dialog.getByText('Lives in Oslo').first()).toBeVisible()
  await expect(dialog.getByText('Dossier Person lives in Oslo').first()).toBeVisible()
})

test('creates a read-only calendar feed link without exposing another API scope', async ({
  page,
}) => {
  await ensureSignedIn(page)
  await page.goto('/settings?section=access')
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

  await page.goto(`/explore?view=graph&focus=${person.id}`)
  await expect(page.getByRole('application', { name: /Graph of connections/ })).toBeVisible()
  await expect(
    page
      .getByRole('application', { name: /Graph of connections/ })
      .getByRole('button', { name: /Graph Skill/ }),
  ).toHaveCount(1)
  await page.getByLabel('Find in this graph').locator('visible=true').fill('skill')
  await page
    .getByRole('button', { name: /^Graph Skill/ })
    .last()
    .click()
  await expect(page.getByRole('heading', { name: 'Graph Skill' })).toBeVisible()

  // Around the owner, one step is only a star, so the graph opens at two once settings load.
  await page.goto('/explore?view=graph')
  await expect(page.getByRole('tab', { name: 'Two steps' })).toHaveAttribute(
    'aria-selected',
    'true',
  )

  await page.goto('/explore?view=timeline')
  await page.getByRole('tab', { name: 'Saved' }).click()
  await expect(page.getByText(/Met Daniel today/).first()).toBeVisible()
})

test('creates an entity and a role-based relation without a model', async ({ page }) => {
  await ensureSignedIn(page)
  await page.goto('/explore')
  await page.getByRole('button', { name: 'New item' }).click()
  const entityDialog = page.getByRole('dialog')
  await entityDialog.getByLabel('Name').fill('Manual Person')
  await entityDialog.getByLabel('Type').click()
  await page.getByRole('option', { name: 'Person' }).click()
  await entityDialog.getByRole('button', { name: 'Create' }).click()
  await expect(page.getByRole('heading', { name: 'Manual Person' })).toBeVisible()

  await page.getByRole('button', { name: 'Add connection' }).click()
  const relationDialog = page.getByRole('dialog')
  await relationDialog.getByLabel('Kind of connection').click()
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
  await relationDialog.getByRole('button', { name: 'Add connection' }).click()
  await expect(page.getByText('Connection added')).toBeVisible()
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
  await page.getByRole('button', { name: 'Add payment' }).click()
  const paymentDialog = page.getByRole('dialog')
  await paymentDialog.getByLabel('Amount').fill('100')
  await paymentDialog.getByRole('button', { name: 'Add payment' }).click()
  await expect(page.getByText('Payment added')).toBeVisible()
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

test('creates a saved view through the editor', async ({ page }) => {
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

test('creates a type and revises it', async ({ page }) => {
  await ensureSignedIn(page)
  await page.goto('/ontology')
  await page.getByRole('button', { name: 'New type' }).click()
  await page.getByLabel('Key', { exact: true }).fill('personal.e2e_concept')
  await page.getByLabel('Label').fill('E2E concept')
  await page.getByRole('button', { name: 'Create type' }).click()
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
  await page.goto('/settings?section=access')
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
  await expect(page.getByRole('button', { name: 'Search or ask' })).toBeVisible()
  await page
    .getByRole('textbox', { name: 'Write or ask anything' })
    .fill('A note written on a phone.')
  await page.getByRole('button', { name: 'Save', exact: true }).click()
  await expect(page.getByText('Saved', { exact: true }).first()).toBeVisible({ timeout: 15_000 })
  await expect(page.getByRole('textbox', { name: 'Write or ask anything' })).toHaveValue('')

  await page
    .getByRole('textbox', { name: 'Write or ask anything' })
    .fill('Needs review: David says the workshop costs €500.')
  await expect(page.getByRole('button', { name: 'Save', exact: true })).toBeEnabled()
  await page.getByRole('button', { name: 'Save', exact: true }).click()
  await page.getByRole('link', { name: 'Review what was found' }).first().click({
    timeout: 15_000,
  })
  const review = page.getByRole('dialog')
  await expect(review).toBeVisible()
  const box = await review.boundingBox()
  expect(box?.width ?? 0).toBeGreaterThan(380)
  expect(box?.height ?? 0).toBeGreaterThan(800)
  const approve = review.getByRole('button', { name: /Add findings|Add as unverified/ })
  await expect(approve).toBeInViewport()

  await page.goto('/explore')
  await page.getByRole('button', { name: 'Write' }).click()
  await expect(page.getByRole('dialog', { name: 'New note' })).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(page.getByRole('dialog', { name: 'New note' })).toHaveCount(0)

  // Quick capture asks as well as writes: the question opens the conversation on home.
  await page.getByRole('button', { name: 'Write' }).click()
  const quick = page.getByRole('dialog', { name: 'New note' })
  await quick.getByRole('textbox').fill('What is still open?')
  await quick.getByRole('button', { name: 'Ask', exact: true }).click()
  await expect(page.getByText(/This is a read-only answer/)).toBeVisible({ timeout: 15_000 })
})

test('keeps what someone else said as theirs until the owner agrees', async ({ page }) => {
  await ensureSignedIn(page)
  const created = await page.request.post('/api/commands', {
    headers: await headers(page),
    data: {
      idempotencyKey: 'e2e-perspective-people',
      commands: [
        { kind: 'createEntity', label: 'Wren Talley', typeKeys: ['core.person'] },
        { kind: 'createEntity', label: 'Oriel Brandt', typeKeys: ['core.person'] },
        { kind: 'createEntity', label: 'Saltmarsh Press', typeKeys: ['core.organization'] },
      ],
    },
  })
  const body = (await created.json()) as { affectedObjects: Array<{ id: string; label: string }> }
  const id = (label: string) => body.affectedObjects.find((object) => object.label === label)!.id
  const said = await page.request.post('/api/commands', {
    headers: await headers(page),
    data: {
      idempotencyKey: 'e2e-perspective-claim',
      commands: [
        {
          kind: 'recordRelation',
          typeKey: 'core.employment',
          roles: {
            employee: { entityId: id('Oriel Brandt') },
            employer: { entityId: id('Saltmarsh Press') },
          },
          basis: 'reported',
          status: 'accepted',
          assertedById: id('Wren Talley'),
        },
      ],
    },
  })
  expect(said.ok()).toBe(true)

  await page.goto(`/objects/${id('Oriel Brandt')}`)
  const connection = page.getByRole('link', { name: /Wren Talley says: Employment/ }).first()
  await expect(connection).toBeVisible()
  await connection.click()
  await page
    .getByRole('link', { name: /Wren Talley says/ })
    .first()
    .click()
  await expect(page.getByText('Wren Talley says this')).toBeVisible()
  await page.getByRole('button', { name: 'I agree' }).click()
  await page.getByRole('link', { name: 'You agree' }).click()
  await expect(page.getByText('says this')).toHaveCount(0)

  await page.goto(`/objects/${id('Oriel Brandt')}`)
  await expect(
    page
      .getByRole('link', { name: /^Employment/ })
      .filter({ hasNotText: 'says' })
      .first(),
  ).toBeVisible()
})

test('corrects a fact’s value and dates from its page, keeping the earlier version', async ({
  page,
}) => {
  await ensureSignedIn(page)
  const created = await page.request.post('/api/commands', {
    headers: await headers(page),
    data: {
      idempotencyKey: 'e2e-correct-person',
      commands: [{ kind: 'createEntity', label: 'Ilse Marrow', typeKeys: ['core.person'] }],
    },
  })
  const person = ((await created.json()) as { affectedObjects: Array<{ id: string }> })
    .affectedObjects[0]!.id
  const recorded = await page.request.post('/api/commands', {
    headers: await headers(page),
    data: {
      idempotencyKey: 'e2e-correct-fact',
      commands: [
        {
          kind: 'recordProperty',
          subjectId: person,
          propertyKey: 'core.note',
          value: { kind: 'text', value: 'Teaches piano' },
        },
      ],
    },
  })
  const fact = (
    (await recorded.json()) as { affectedObjects: Array<{ id: string; kind: string }> }
  ).affectedObjects.find((object) => object.kind === 'assertion')!.id

  await page.goto(`/objects/${fact}`)
  await page.getByRole('button', { name: 'Revise claim' }).click()
  const dialog = page.getByRole('dialog')
  await dialog.getByLabel('Value').fill('Teaches cello')
  await dialog.getByLabel('From').fill('2019-09')
  await dialog.getByLabel('Until').fill('20x')
  await dialog.getByRole('button', { name: /Save|Update/ }).click()
  await expect(dialog.getByText('“20x” is not a date.')).toBeVisible()
  await dialog.getByLabel('Until').fill('')
  await dialog.getByRole('button', { name: /Save|Update/ }).click()
  await expect(dialog).toHaveCount(0)
  await expect(page.getByText(/Teaches cello/).first()).toBeVisible()
  await expect(page.getByText(/2019/).first()).toBeVisible()
  await expect(page.getByText(/revision 2/).first()).toBeVisible()
})

test('shows what is chosen in the graph over the drawing on a phone', async ({ page }) => {
  await ensureSignedIn(page)
  await page.setViewportSize({ width: 390, height: 844 })
  const created = await page.request.post('/api/commands', {
    headers: await headers(page),
    data: {
      idempotencyKey: 'e2e-phone-graph',
      commands: [
        { kind: 'createEntity', label: 'Pocket Person', typeKeys: ['core.person'] },
        { kind: 'createEntity', label: 'Pocket Skill', typeKeys: ['core.skill'] },
      ],
    },
  })
  const body = (await created.json()) as { affectedObjects: Array<{ id: string; label: string }> }
  const person = body.affectedObjects.find((object) => object.label === 'Pocket Person')!
  const skill = body.affectedObjects.find((object) => object.label === 'Pocket Skill')!
  await page.request.post('/api/commands', {
    headers: await headers(page),
    data: {
      idempotencyKey: 'e2e-phone-graph-relation',
      commands: [
        {
          kind: 'recordRelation',
          typeKey: 'core.expertise',
          roles: { person: { entityId: person.id }, skill: { entityId: skill.id } },
          basis: 'stated',
          status: 'accepted',
        },
      ],
    },
  })

  await page.goto(`/explore?view=graph&focus=${person.id}`)
  const graph = page.getByRole('application', { name: /Graph of connections/ })
  await graph.getByRole('button', { name: /Pocket Skill/ }).click()
  const heading = page.getByRole('heading', { name: 'Pocket Skill' }).locator('visible=true')
  await expect(heading).toBeInViewport()
  await page.getByRole('button', { name: 'Close' }).locator('visible=true').click()
  await expect(heading).toHaveCount(0)
})

test('keeps a failed session check separate from sign-out and recovers', async ({ page }) => {
  test.setTimeout(30_000)
  await ensureSignedIn(page)
  await page.route('**/api/session', (route) => route.abort())
  await page.reload()
  await expect(page.getByRole('heading', { name: 'Can’t reach Datum' })).toBeVisible({
    timeout: 15_000,
  })
  await page.unroute('**/api/session')
  await page.getByRole('button', { name: 'Try again' }).click()
  await expect(page.getByRole('heading', { name: /Jordan/ })).toBeVisible({ timeout: 15_000 })
})

test('has no serious accessibility violations on the main surfaces', async ({ page }) => {
  await ensureSignedIn(page)
  for (const path of ['/', '/explore', '/inbox', '/views', '/ontology', '/settings']) {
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

test('keeps focus inside the finder and restores it on close', async ({ page }) => {
  await ensureSignedIn(page)
  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto('/explore')
  const trigger = page.getByRole('button', { name: 'Search or ask' })
  await trigger.focus()
  await trigger.click()
  const dialog = page.getByRole('dialog', { name: 'Search or ask' })
  await expect(dialog).toBeVisible()
  await expect(page.getByPlaceholder(/Search, ask a question/)).toBeFocused()
  await page.keyboard.press('Escape')
  await expect(dialog).toHaveCount(0)
  await expect(trigger).toBeFocused()
})

test('signs out and protects the workspace', async ({ page }) => {
  await ensureSignedIn(page)
  await page.getByRole('button', { name: 'Account and settings' }).click()
  await page.getByRole('menuitem', { name: 'Sign out' }).click()
  await expect(page.getByLabel('Password', { exact: true })).toBeVisible()
  await page.goto('/explore')
  await expect(page.getByLabel('Password', { exact: true })).toBeVisible()
})
