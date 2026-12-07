import { createRequire } from 'node:module'

import * as z from 'zod'

import { application } from '@application'

const addonSchema = z.object({
  warmupO200K: z.custom<() => void>((value) => typeof value === 'function'),
  countO200K: z.custom<(text: string) => number>((value) => typeof value === 'function'),
  countO200KBatch: z.custom<(texts: string[]) => number>((value) => typeof value === 'function'),
  countTokenx: z.custom<(text: string) => number>((value) => typeof value === 'function'),
  countTokenxBatch: z.custom<(texts: string[]) => number>((value) => typeof value === 'function'),
  splitTextOffsets: z.custom<
    (
      text: string,
      chunkSize: number,
      chunkOverlap: number,
      separator: string | undefined,
      structured: boolean
    ) => number[]
  >((value) => typeof value === 'function')
})

export type NativeTokensAddon = z.infer<typeof addonSchema>

const nativeRequire = createRequire(import.meta.url)
let cachedAddon: NativeTokensAddon | undefined

export function loadNativeTokensAddon(): NativeTokensAddon {
  cachedAddon ??= addonSchema.parse(nativeRequire(application.getPath('feature.tokens.native_file')))
  return cachedAddon
}
