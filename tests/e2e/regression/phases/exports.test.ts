import { caseDefinition } from '../../../../scripts/e2e/regression/cases'
import { test } from '../fixture'
import { exportConversationWithImages } from '../scenarios/exportConversationWithImages'

test(...caseDefinition('MP-11'), async ({ app, mainWindow }, testInfo) => {
  await exportConversationWithImages(app, mainWindow, testInfo)
})
