import { getToolName, isToolUIPart } from 'ai'

import { GENERATE_IMAGE_TOOL_NAME, generateImageOutputSchema } from '@shared/ai/generateImageTool'
import type { FileEntryId } from '@shared/data/types/file'
import type { MessageData } from '@shared/data/types/message'

export function generatedImageFileIds(data: MessageData | null | undefined): Set<FileEntryId> {
  const ids = new Set(data?.proGeneratedImageFileIds)
  for (const part of data?.parts ?? []) {
    if (!isToolUIPart(part) || part.state !== 'output-available' || getToolName(part) !== GENERATE_IMAGE_TOOL_NAME) {
      continue
    }
    const output = generateImageOutputSchema.safeParse(part.output)
    if (output.success) for (const { id } of output.data) ids.add(id)
  }
  return ids
}
