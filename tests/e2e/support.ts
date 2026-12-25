import { expect, type Page } from '@playwright/test'

export const OWNER_PASSWORD = 'correct-horse-battery-staple'
export const ORIGIN = `http://localhost:${process.env.E2E_WEB_PORT ?? 5173}`

let sessionToken: string | null = null

export async function rememberSession(page: Page): Promise<void> {
  const cookie = (await page.context().cookies()).find((item) => item.name === 'datum_session')
  if (cookie) sessionToken = cookie.value
}

export async function ensureSignedIn(page: Page): Promise<void> {
  if (sessionToken) {
    await page.context().addCookies([{ name: 'datum_session', value: sessionToken, url: ORIGIN }])
  }
  await page.goto('/')
  await expect(page.getByRole('heading', { name: /^(Datum|Talk)$/ })).toBeVisible()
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
  await expect(talkBox(page)).toBeVisible()
}

export const talkBox = (page: Page) => page.getByRole('textbox', { name: 'Talk to Datum' })

/** Says something on the first page and waits until Datum has answered. */
export async function say(page: Page, text: string): Promise<void> {
  await page.goto('/')
  await expect(page.locator('.shimmer')).toHaveCount(0)
  await talkBox(page).fill(text)
  await page.getByRole('button', { name: 'Send' }).click()
  await expect(talkBox(page)).toHaveValue('')
  await expect(page.getByText(REPLY).last()).toBeVisible({ timeout: 15_000 })
  await expect(page.getByRole('button', { name: 'Stop' })).toHaveCount(0)
}

/** What the scripted model says to everything. */
export const REPLY = 'I hear you. That sounds like a full day.'

/** Writes a plain note, without talking. */
export async function write(page: Page, text: string): Promise<void> {
  await page.goto('/notes')
  await page.getByRole('button', { name: 'Write a note' }).click()
  const dialog = page.getByRole('dialog', { name: 'New note' })
  await dialog.getByRole('textbox', { name: 'Your note' }).fill(text)
  await dialog.getByRole('button', { name: 'Save', exact: true }).click()
  await expect(dialog).toHaveCount(0)
}

export async function headers(page: Page) {
  const session = (await page.context().cookies()).find((cookie) => cookie.name === 'datum_session')
  return {
    origin: ORIGIN,
    cookie: `datum_session=${session!.value}`,
    'content-type': 'application/json',
  }
}
