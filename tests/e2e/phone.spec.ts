import { expect, test } from '@playwright/test'
import { ensureSignedIn, headers } from './support'

// Runs in the phone project: a touch screen at phone size, after the desktop workflow set up the owner.
test.describe.configure({ mode: 'serial' })

test('captures comfortably from a phone-sized screen', async ({ page }) => {
  await ensureSignedIn(page)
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

test('shows what is chosen in the graph over the drawing on a phone', async ({ page }) => {
  await ensureSignedIn(page)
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

test('keeps focus inside the finder and restores it on close', async ({ page }) => {
  await ensureSignedIn(page)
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
