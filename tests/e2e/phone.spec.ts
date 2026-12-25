import { expect, test } from '@playwright/test'
import { ensureSignedIn, headers, REPLY, say, talkBox, write } from './support'

// Runs in the phone project: a touch screen at phone size, after the desktop workflow set up the owner.
test.describe.configure({ mode: 'serial' })

test('talks and decides comfortably on a phone-sized screen', async ({ page }) => {
  await ensureSignedIn(page)
  await say(page, 'A thought from the train.')
  await expect(talkBox(page)).toBeInViewport()
  await expect(page.getByText(REPLY).last()).toBeInViewport()
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  )
  expect(overflow).toBeLessThanOrEqual(0)

  await write(page, 'Needs review: David says the workshop costs €500.')
  await page.getByRole('link', { name: 'Something to check' }).first().click({ timeout: 15_000 })
  const review = page.getByRole('dialog')
  await expect(review).toBeVisible()
  const box = await review.boundingBox()
  expect(box?.width ?? 0).toBeGreaterThan(380)
  expect(box?.height ?? 0).toBeGreaterThan(800)
  await expect(
    review.getByRole('button', { name: /Add findings|Add as unverified/ }),
  ).toBeInViewport()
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
  await page.goto('/notes')
  const trigger = page.getByRole('button', { name: 'Search', exact: true })
  await trigger.focus()
  await trigger.click()
  const dialog = page.getByRole('dialog', { name: 'Search', exact: true })
  await expect(dialog).toBeVisible()
  await expect(page.getByPlaceholder('Search, or say something…')).toBeFocused()
  await page.keyboard.press('Escape')
  await expect(dialog).toHaveCount(0)
  await expect(trigger).toBeFocused()
})
