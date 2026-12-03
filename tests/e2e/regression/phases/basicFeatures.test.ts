import { caseDefinition } from '../../../../scripts/e2e/regression/cases'
import { expect, test } from '../fixture'
import { selectSidebarApp } from '../helpers/navigation'

test(...caseDefinition('N-01'), async ({ app, mainWindow }) => {
  let page = mainWindow
  await selectSidebarApp(page, 'Notes')

  const notesView = page.locator('[data-ui~="notes.view"]').first()
  await expect(notesView).toBeVisible()
  const existing = page.getByText('Cherry Regression Note 31415', { exact: true })
  if (!(await existing.isVisible().catch(() => false))) {
    await notesView.getByRole('button', { name: 'Create a new note', exact: true }).first().click()
    const createdNote = notesView.getByRole('treeitem', { selected: true })
    await createdNote.click({ button: 'right' })
    await page.getByRole('menuitem', { name: 'Rename', exact: true }).click()
    const title = createdNote.getByRole('textbox')
    await title.fill('Cherry Regression Note 31415')
    await title.press('Enter')
    const editor = page.locator('[data-ui~="notes.editor"][data-file-edit] [contenteditable="true"]')
    await expect(editor).toBeVisible({ timeout: 60_000 })
    await editor.fill('NOTE_AUTOSAVE_PASS_27182')
    await expect(page.locator('[data-ui~="notes.editor"][data-file-edit]').first()).toContainText(
      'NOTE_AUTOSAVE_PASS_27182'
    )
  }

  await selectSidebarApp(page, 'Chat')
  await selectSidebarApp(page, 'Notes')
  await page.getByText('Cherry Regression Note 31415', { exact: true }).click()
  await expect(page.locator('[data-ui~="notes.view"]')).toContainText('NOTE_AUTOSAVE_PASS_27182')

  page = await app.restart('authenticated')
  await selectSidebarApp(page, 'Notes')
  await page.getByText('Cherry Regression Note 31415', { exact: true }).click()
  await expect(page.locator('[data-ui~="notes.view"]')).toContainText('NOTE_AUTOSAVE_PASS_27182')
})
