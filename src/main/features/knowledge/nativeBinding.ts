import { createRequire } from 'node:module'

import * as z from 'zod'

import { application } from '@application'

import type { ChunkedKnowledgeContent } from './pipeline/indexing/chunk'

export interface FusedUnitScore {
  unitId: string
  score: number
}

export interface MergedRerankItem {
  originalIndex: number
  score: number
  rank: number
}

const addonSchema = z.object({
  refineChunksByTokenLimit: z.custom<
    (
      chunked: ChunkedKnowledgeContent,
      maxTokens: number,
      overlapTokens: number,
      countTokens?: (text: string) => number
    ) => ChunkedKnowledgeContent
  >((value) => typeof value === 'function'),
  estimateTokenx: z.custom<(text: string) => number>((value) => typeof value === 'function'),
  fuseWithRrfIds: z.custom<
    (vectorUnitIds: string[], bm25UnitIds: string[], alpha: number, topK: number) => FusedUnitScore[]
  >((value) => typeof value === 'function'),
  mergeRerankOrder: z.custom<
    (
      resultCount: number,
      rerankResults: Array<{ originalIndex: number; score?: number | null }>,
      defaultScore: number
    ) => MergedRerankItem[]
  >((value) => typeof value === 'function')
})

export type NativeKnowledgeCoreAddon = z.infer<typeof addonSchema>

const nativeRequire = createRequire(import.meta.url)
let cachedAddon: NativeKnowledgeCoreAddon | undefined

export function loadNativeKnowledgeCoreAddon(): NativeKnowledgeCoreAddon {
  cachedAddon ??= addonSchema.parse(nativeRequire(application.getPath('feature.knowledge_core.native_file')))
  return cachedAddon
}
