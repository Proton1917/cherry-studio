import { mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'

import { expect, type Page, type TestInfo } from '@playwright/test'

import { createUniqueModelId } from '@shared/data/types/model'
import type { IpcResult } from '@shared/ipc/errors/IpcError'

import { getSensitiveConfigValues } from '../../../../scripts/e2e/regression/config'
import { captureMaskedScreenshot } from '../../../../scripts/e2e/regression/screenshotEvidence'
import { chooseNativeFile } from '../../../../scripts/e2e/regression/systemAutomation'
import { startMockChatServer } from '../../../helpers/http/mockChatServer'
import { openAttachmentPicker, submitChatMarker } from '../helpers/chat'
import { selectSidebarApp } from '../helpers/navigation'
import { revealVirtualized } from '../helpers/virtualList'
import type { RegressionApp } from '../RegressionApp'

export async function exportConversationWithImages(app: RegressionApp, page: Page, testInfo: TestInfo): Promise<void> {
  const directory = join(app.paths.evidence, 'MP-11')
  // 时间戳命名的导出文件须与本轮验收结果对应。
  await rm(directory, { recursive: true, force: true })
  const original = await page.evaluate(async () => ({
    exportPath: await window.api.preference.get('data.export.markdown.path'),
    naming: await window.api.preference.get('topic.naming.enabled'),
    menu: await window.api.preference.get('menu.presentation_mode')
  }))
  const screenshot = async (name: string) => {
    const path = testInfo.outputPath(`${name}.png`)
    await writeFile(path, await captureMaskedScreenshot(page, getSensitiveConfigValues()))
    await testInfo.attach(name, { path, contentType: 'image/png' })
  }
  const server = await startMockChatServer()
  testInfo.annotations.push({
    type: 'data-source',
    description:
      'Loopback mock chat replies; real Electron UI, IPC and persisted data. Does not validate external model quality.'
  })
  const providerId = `mp11-${Date.now()}`
  const topicName = app.resourceName('MP11 export conversation')
  const assistantName = app.resourceName('MP11 mock assistant')
  const code = 'print("MP11 persistent code")'
  const png =
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAACXBIWXMAAAPoAAAD6AG1e1JrAAAADUlEQVQImWNQTX79HwAElwJzdIqk6AAAAABJRU5ErkJggg=='
  const answer = `MP11 completed answer\n\n\`\`\`python\n${code}\n\`\`\``
  let assistantId: string | undefined
  try {
    await page.evaluate(async () => {
      await window.api.preference.setMultiple({
        'topic.naming.enabled': false,
        'menu.presentation_mode': 'cherry'
      })
    })

    // Mock supplies deterministic content; the real UI, persistence and exporter remain under test.
    const setup = await page.evaluate(
      async ({ providerId, baseUrl, modelId, assistantName, topicName, uniqueModel }) => {
        const request = window.api.dataApi.request
        const provider = await request({
          id: 'mp11-provider',
          method: 'POST',
          path: '/providers',
          body: {
            providerId,
            name: 'MP11 mock',
            defaultChatEndpoint: 'openai-chat-completions',
            endpointConfigs: { 'openai-chat-completions': { baseUrl } },
            apiKeys: [{ id: 'mock', key: 'mock-api-key', isEnabled: true }]
          }
        })
        const enabled = await request({
          id: 'mp11-enable',
          method: 'PATCH',
          path: `/providers/${providerId}`,
          body: { isEnabled: true }
        })
        const model = await request({
          id: 'mp11-model',
          method: 'POST',
          path: '/models',
          body: [
            { providerId, modelId, endpointTypes: ['openai-chat-completions'], inputModalities: ['text', 'image'] }
          ]
        })
        const assistant = await request({
          id: 'mp11-assistant',
          method: 'POST',
          path: '/assistants',
          body: { name: assistantName, modelId: uniqueModel }
        })
        const assistantId = (assistant.data as { id: string }).id
        const topic = await request({
          id: 'mp11-topic',
          method: 'POST',
          path: '/topics',
          body: { name: topicName, assistantId }
        })
        return {
          statuses: [provider.status, enabled.status, model.status, assistant.status, topic.status],
          assistantId
        }
      },
      {
        providerId,
        baseUrl: server.baseUrl,
        modelId: server.modelId,
        assistantName,
        topicName,
        uniqueModel: createUniqueModelId(providerId, server.modelId)
      }
    )
    assistantId = setup.assistantId
    expect(setup.statuses).toEqual([201, 200, 201, 201, 201])
    await page.reload()
    await selectSidebarApp(page, 'Chat')
    const chat = page.locator('[data-ui~="chat.view"]:visible')
    const showSidebar = chat.getByRole('button', { name: 'Show Sidebar', exact: true })
    if (await showSidebar.isVisible()) await showSidebar.click()
    const group = chat.locator('[data-ui~="chat.group-header"]').filter({ hasText: assistantName }).first()
    await revealVirtualized(page, chat.locator('[data-virtual-scrolling]').first(), group)
    await group.hover()
    const expand = group.getByRole('button', { name: 'Expand', exact: true })
    if (await expand.isVisible()) await expand.click()
    const topicRow = chat.getByTestId('topic-list-row').filter({ hasText: topicName })
    await topicRow.click()
    const imageName = 'mp11-export-image.png'
    const imagePath = join(app.paths.fixtures, imageName)
    await writeFile(imagePath, Buffer.from(png, 'base64'))
    const composer = chat.locator('[data-ui~="chat.composer"]')
    await composer.locator('[contenteditable="true"]').first().fill('MP11 provide code for the attached image.')
    await openAttachmentPicker(page, composer)
    chooseNativeFile(app.record.platform, app.paths, imagePath)
    await expect(
      chat.locator('[data-ui~="chat.composer"] [data-composer-token-kind="file"]').filter({ hasText: imageName })
    ).toBeVisible()
    const [messageId] = await Promise.all([
      submitChatMarker(page, 'MP11 completed answer'),
      server.nextRequest().then((request) => {
        expect(request.body.messages).toContainEqual(
          expect.objectContaining({
            role: 'user',
            content: expect.arrayContaining([expect.objectContaining({ type: 'image_url' })])
          })
        )
        request.complete(answer)
      })
    ])
    const message = chat.locator(`[data-ui~="chat.message"][data-message-id="${messageId}"]`)
    await expect(message.locator('pre')).toContainText(code)

    for (const [mode, label] of [
      ['embed', 'Embed in file (default)'],
      ['folder', 'Export as image folder'],
      ['none', 'Without images']
    ] as const) {
      const exportDirectory = join(directory, mode)
      // ExportService stamps Markdown file names, so a previous run would leave several exports.
      await rm(exportDirectory, { recursive: true, force: true })
      await mkdir(exportDirectory, { recursive: true })
      await page.evaluate((path) => window.api.preference.set('data.export.markdown.path', path), exportDirectory)
      await topicRow.click({ button: 'right' })
      await page.getByRole('menuitem', { name: 'Export', exact: true }).hover()
      await page.getByRole('menuitem', { name: 'Export as Markdown', exact: true }).click()
      const dialog = page.getByRole('dialog', { name: 'Export images', exact: true })
      await expect(dialog).toBeVisible()
      await dialog.getByText(label, { exact: true }).click()
      await screenshot(`MP-11 export image option ${mode}`)
      await dialog.getByRole('button', { name: 'Confirm', exact: true }).click()
      await expect
        .poll(async () => (await readdir(exportDirectory)).filter((name) => name.endsWith('.md')).length)
        .toBe(1)
      const file = (await readdir(exportDirectory)).find((name) => name.endsWith('.md'))!
      const path = join(exportDirectory, file)
      const markdown = await readFile(path, 'utf8')
      expect(markdown).toContain('MP11 completed answer')
      expect(markdown).toContain('```python\n' + code + '\n```')
      if (mode === 'embed') expect(markdown).toContain(`data:image/png;base64,${png}`)
      if (mode === 'none') expect(markdown).not.toMatch(/!\[|data:image/)
      if (mode === 'folder') {
        const image = markdown.match(/!\[[^\]]*\]\(([^)]+)\)/)
        expect(image).not.toBeNull()
        await expect
          .poll(async () => (await readFile(resolve(exportDirectory, image![1]))).toString('base64'))
          .toBe(png)
      }
      await testInfo.attach(`MP-11 ${mode} exported Markdown`, { path, contentType: 'text/markdown' })
    }
  } finally {
    await server.close()
    await page.evaluate(
      async ({ original, assistantId, providerId }) => {
        await window.api.preference.setMultiple({
          'data.export.markdown.path': original.exportPath,
          'topic.naming.enabled': original.naming,
          'menu.presentation_mode': original.menu
        })
        if (assistantId) {
          const deleted = (await window.api.ipcApi.request('trash.assistant.delete_permanently', {
            assistantId,
            deleteTopics: true
          })) as IpcResult<unknown>
          if (!deleted.ok) throw new Error(deleted.error.message)
        }
        await window.api.dataApi.request({ id: 'mp11-delete', method: 'DELETE', path: `/providers/${providerId}` })
      },
      { original, assistantId, providerId }
    )
  }
}
