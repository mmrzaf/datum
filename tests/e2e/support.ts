import { expect, type Page } from '@playwright/test'

export const OWNER_PASSWORD = 'correct-horse-battery-staple'
export const ORIGIN = 'http://localhost:5173'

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

export async function headers(page: Page) {
  const session = (await page.context().cookies()).find((cookie) => cookie.name === 'datum_session')
  return {
    origin: ORIGIN,
    cookie: `datum_session=${session!.value}`,
    'content-type': 'application/json',
  }
}
