import type { Page } from '@playwright/test'
import { expect } from '@playwright/test'

export async function openSettings(page: Page): Promise<void> {
  const settings = page.locator('[data-ui~="settings.view"]:visible')
  if (await settings.isVisible()) return
  await page
    .getByRole('button', { name: /^(Settings|设置)$/, exact: true })
    .first()
    .click()
  await expect(settings).toBeVisible()
}
