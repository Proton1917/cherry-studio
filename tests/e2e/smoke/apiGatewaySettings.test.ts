import { once } from 'node:events'
import { createServer, type AddressInfo } from 'node:net'

import type { Page } from '@playwright/test'

import uiLocale from '../../../src/renderer/i18n/locales/en-us.json'
import { ThemeMode } from '../../../src/shared/data/preference/preferenceTypes'
import { LATEST_PRIVACY_POLICY_VERSION } from '../../../src/shared/utils/constants'
import { expect, test } from './fixtures/electron.fixture'
import { openSettings } from './utils/navigation'
import { uiLocator } from './utils/uiLocator'

async function waitForShell(page: Page) {
  await expect(uiLocator(page, 'app.content').first()).toBeVisible({ timeout: 60000 })
}

async function prepare(page: Page) {
  await page.waitForFunction(() => Boolean(window.api?.preference))
  await page.evaluate(async (version) => {
    await window.api.preference.setMultiple({
      'app.language': 'en-US',
      'app.onboarding.provider_setup.status': 'skipped',
      'app.privacy.policy_version': version
    })
  }, LATEST_PRIVACY_POLICY_VERSION)
  await page.reload()
  await waitForShell(page)
}

const copyBaseUrlName = `${uiLocale['common.copy']} · ${uiLocale['settings.models.base_url']}`

async function openGateway(page: Page) {
  await openSettings(page)
  await uiLocator(page, 'settings.navigation')
    .getByRole('button', { name: uiLocale['apiGateway.title'], exact: true })
    .click()
}

test('settings and device connections reach the gateway', async ({ mainWindow: page }) => {
  await prepare(page)
  await openGateway(page)
  const settingsPanel = uiLocator(uiLocator(page, 'settings.content'), 'api-gateway.panel')
  await expect(settingsPanel).toBeVisible()
  await expect(settingsPanel.getByText(uiLocale['apiGateway.status.stopped'], { exact: true })).toBeVisible()
  await expect(
    settingsPanel.getByRole('button', { name: uiLocale['apiGateway.actions.start'], exact: true })
  ).toBeVisible()

  await uiLocator(page, 'settings.navigation')
    .getByRole('button', { name: uiLocale['deviceConnections.title'], exact: true })
    .click()
  await expect(
    uiLocator(page, 'settings.content').getByRole('heading', { name: uiLocale['deviceConnections.title'], exact: true })
  ).toBeVisible()
  // The gateway action only exists on the connect step.
  await uiLocator(page, 'settings.content')
    .getByRole('button', { name: uiLocale['deviceConnections.guide.continue'] })
    .click()
  await uiLocator(page, 'settings.content')
    .getByRole('button', { name: uiLocale['deviceConnections.gateway.openSettings'] })
    .click()
  await expect(settingsPanel).toBeVisible()
  await expect(settingsPanel.getByText(uiLocale['apiGateway.status.stopped'], { exact: true })).toBeVisible()
  await expect(
    uiLocator(page, 'settings.navigation').getByRole('button', { name: uiLocale['apiGateway.title'], exact: true })
  ).toHaveAttribute('data-active', 'true')
})

test('gateway starts and stops and stays usable in a narrow dark window', async ({
  mainWindow: page,
  electronApp
}, testInfo) => {
  await prepare(page)
  await page.evaluate((theme) => window.api.preference.set('ui.theme_mode', theme), ThemeMode.light)
  await page.setViewportSize({ width: 800, height: 500 })
  await openGateway(page)
  const panel = uiLocator(page, 'api-gateway.panel').filter({ visible: true })
  await expect(panel).toBeVisible()
  await expect(page.locator('body')).toHaveClass(/light/)
  await panel.getByRole('button', { name: uiLocale['common.advanced_settings'], exact: true }).click()
  const available = createServer().listen(0, '127.0.0.1')
  await once(available, 'listening')
  const port = (available.address() as AddressInfo).port
  await new Promise<void>((resolve, reject) => available.close((error) => (error ? reject(error) : resolve())))
  const portField = panel.getByRole('spinbutton', { name: uiLocale['apiGateway.fields.port.label'], exact: true })
  await portField.fill(String(port))
  await portField.blur()
  const url = `http://127.0.0.1:${port}`
  await expect(panel.getByText(`${url}/v1/chat/completions`, { exact: true })).toBeVisible()
  await panel.getByRole('button', { name: uiLocale['apiGateway.actions.start'], exact: true }).click()
  await expect(panel.getByText(uiLocale['apiGateway.status.running'], { exact: true })).toBeVisible()
  await page.setViewportSize({ width: 460, height: 500 })
  const copyBaseUrl = panel.getByRole('button', { name: copyBaseUrlName, exact: true })
  await expect(copyBaseUrl).toBeVisible()
  await copyBaseUrl.click()
  await expect.poll(() => electronApp.evaluate(({ clipboard }) => clipboard.readText())).toBe(`${url}/v1`)
  expect((await fetch(`${url}/v1/models`, { signal: AbortSignal.timeout(5000) })).status).toBe(200)
  await panel.getByRole('button', { name: uiLocale['apiGateway.actions.stop'], exact: true }).click()
  await expect(panel.getByText(uiLocale['apiGateway.status.stopped'], { exact: true })).toBeVisible()
  await expect(fetch(`${url}/health`, { signal: AbortSignal.timeout(5000) })).rejects.toThrow()
  await page.evaluate((theme) => window.api.preference.set('ui.theme_mode', theme), ThemeMode.dark)
  await page.setViewportSize({ width: 460, height: 500 })
  await page.reload()
  await waitForShell(page)
  await openGateway(page)
  await expect(uiLocator(page, 'api-gateway.panel').filter({ visible: true })).toBeVisible()
  await expect(page.locator('body')).toHaveClass(/dark/)
  await page.getByRole('button', { name: uiLocale['common.advanced_settings'], exact: true }).click()
  const darkPort = uiLocator(page, 'api-gateway.panel')
    .filter({ visible: true })
    .getByRole('spinbutton', { name: uiLocale['apiGateway.fields.port.label'], exact: true })
  await darkPort.scrollIntoViewIfNeeded()
  await expect(darkPort).toHaveValue(String(port))
  const screenshot = testInfo.outputPath('dark.png')
  await page.screenshot({ path: screenshot })
  await testInfo.attach('dark', { path: screenshot, contentType: 'image/png' })
})
