import { expect, test } from './fixtures/electron.fixture'

test('switching desktop sections replaces the content of the same window', async ({
  mainWindow: page,
  electronApp
}) => {
  await page.waitForFunction(() => Boolean(window.api?.preference))
  await page.evaluate(() =>
    window.api.preference.setMultiple({
      'app.language': 'en-US',
      'app.onboarding.provider_setup.status': 'skipped'
    })
  )
  await page.reload()

  const content = page.locator('[data-ui~="app.content"]')
  const sidebar = page.getByRole('navigation').filter({ has: page.locator('[aria-current="page"]') })
  const sections = ['chat.view', 'translate.view', 'paintings.view', 'knowledge.view']
  for (const index of [1, 2, 3, 0]) {
    await sidebar.getByRole('button').nth(index).click()
    await expect(content.locator(`[data-ui~="${sections[index]}"]`)).toBeVisible()
    for (const previous of sections.filter((section) => section !== sections[index])) {
      await expect(content.locator(`[data-ui~="${previous}"]`)).toHaveCount(0)
    }
  }
  const detached = await electronApp.evaluate(
    ({ BrowserWindow }) =>
      BrowserWindow.getAllWindows().filter((win) => win.webContents.getURL().includes('/windows/subWindow/')).length
  )
  expect(detached).toBe(0)
})
