import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'

import { estimateTokenCount } from 'tokenx'
import { describe, expect, it } from 'vitest'

import type { ChunkedKnowledgeContent } from '../pipeline/indexing/chunk'
import { refineChunksByTokenLimit } from '../pipeline/indexing/tokenLimit'

interface KnowledgeCoreAddon {
  estimateTokenx(text: string): number
  refineChunksByTokenLimit(
    chunked: ChunkedKnowledgeContent,
    maxTokens: number,
    overlapTokens: number,
    countTokens?: (text: string) => number
  ): ChunkedKnowledgeContent
  fuseWithRrfIds(
    vectorUnitIds: string[],
    bm25UnitIds: string[],
    alpha: number,
    topK: number
  ): Array<{ unitId: string; score: number }>
  mergeRerankOrder(
    resultCount: number,
    rerankResults: Array<{ originalIndex: number; score?: number }>,
    defaultScore: number
  ): Array<{ originalIndex: number; score: number; rank: number }>
}

const require = createRequire(import.meta.url)
const addonPath = path.resolve(
  process.cwd(),
  'resources/binaries',
  `${process.platform}-${process.arch}`,
  'knowledge-core.node'
)
const nativeAddon = require(addonPath) as KnowledgeCoreAddon

const countTokensTokenxAsync = async (text: string) => estimateTokenCount(text)
const countTokensTokenxSync = (text: string) => estimateTokenCount(text)

const PREFERRED_BOUNDARIES = ['\n\n', '\n', '。', '！', '？', '. ', '! ', '? ', '；', '; ', '，', ', ', ' ']

function createSeededRng(seed: number): () => number {
  let state = seed >>> 0
  return () => {
    state = (state + 0x6d2b79f5) | 0
    let t = Math.imul(state ^ (state >>> 15), 1 | state)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

function makeSingleChunk(contentText: string): ChunkedKnowledgeContent {
  return {
    contentText,
    chunks: [{ unitIndex: 0, charStart: 0, charEnd: contentText.length, text: contentText }]
  }
}

async function expectParityWithTokenx(chunked: ChunkedKnowledgeContent, maxTokens: number, overlapTokens: number) {
  const tsResult = await refineChunksByTokenLimit(chunked, {
    maxTokens,
    overlapTokens,
    countTokens: countTokensTokenxAsync
  })
  const rustBuiltin = nativeAddon.refineChunksByTokenLimit(chunked, maxTokens, overlapTokens)
  const rustWithCallback = nativeAddon.refineChunksByTokenLimit(
    chunked,
    maxTokens,
    overlapTokens,
    countTokensTokenxSync
  )

  expect(rustBuiltin).toEqual(tsResult)
  expect(rustWithCallback).toEqual(tsResult)

  for (const chunk of rustBuiltin.chunks) {
    expect(rustBuiltin.contentText.slice(chunk.charStart, chunk.charEnd)).toBe(chunk.text)
  }

  return { tsResult, rustBuiltin }
}

/** Reference implementation matching `KnowledgeIndexStore.ts#fuseWithRrf`. */
function referenceFuseWithRrfIds(vectorUnitIds: string[], bm25UnitIds: string[], alpha: number, topK: number) {
  const RRF_K = 60
  const fused = new Map<string, { unitId: string; score: number }>()

  const accumulate = (ids: string[], weight: number) => {
    ids.forEach((unitId, index) => {
      const contribution = weight / (RRF_K + index + 1)
      const existing = fused.get(unitId)
      if (existing) {
        existing.score += contribution
      } else {
        fused.set(unitId, { unitId, score: contribution })
      }
    })
  }

  accumulate(vectorUnitIds, alpha)
  accumulate(bm25UnitIds, 1 - alpha)

  return [...fused.values()].sort((a, b) => b.score - a.score).slice(0, topK)
}

/** Reference implementation matching `rerank.ts#mergeRerankResults`. */
function referenceMergeRerankOrder(
  resultCount: number,
  rerankResults: Array<{ originalIndex: number; score?: number }>,
  defaultScore: number
) {
  const resultMap = new Map(rerankResults.map((result) => [result.originalIndex, result.score ?? defaultScore]))
  const merged: Array<{ originalIndex: number; score: number }> = []
  for (let index = 0; index < resultCount; index += 1) {
    const score = resultMap.get(index)
    if (score === undefined) continue
    merged.push({ originalIndex: index, score })
  }
  return merged.sort((a, b) => b.score - a.score).map((item, index) => ({ ...item, rank: index + 1 }))
}

describe('knowledge-core Rust vs TS parity', () => {
  it('matches tokenx estimateTokenCount on diverse multilingual and edge-case strings', () => {
    const samples = [
      '',
      '   \t\r\n\u00A0\u3000 ',
      'Hello, world!',
      '日本語のテスト文章です。カタカナと漢字が混ざっています。',
      '中文、English、한국어、12345.6789、😀🚀𠮷混合！',
      'Übermäßig café naïve façade żółć ąćęłńóśźż',
      '..... ---- ==== <<<>>> [[[]]]',
      'export async function refineChunksByTokenLimit(chunked: ChunkedKnowledgeContent) { return chunked }'
    ]

    for (const sample of samples) {
      expect(nativeAddon.estimateTokenx(sample)).toBe(estimateTokenCount(sample))
    }
  })

  it('matches TS on empty chunks and chunks already within token limit', async () => {
    await expectParityWithTokenx({ contentText: '', chunks: [] }, 64, 8)
    await expectParityWithTokenx({ contentText: 'unused body text', chunks: [] }, 16, 4)

    const withinLimit: ChunkedKnowledgeContent = {
      contentText: '  alpha  \n\n  beta  ',
      chunks: [
        { unitIndex: 5, charStart: 0, charEnd: 9, text: '  alpha  ' },
        { unitIndex: 12, charStart: 11, charEnd: 19, text: '  beta  ' }
      ]
    }
    await expectParityWithTokenx(withinLimit, 100, 10)
  })

  it('matches TS on oversized multilingual, code, and punctuation-heavy text', async () => {
    const mixed = [
      'TypeScript and Rust interoperability requires exact UTF-16 offset parity.',
      '中文自然语言切分需要优先考虑段落、句号、感叹号、问号、分号和逗号等边界！',
      '日本語のテキスト処理では、サロゲートペア😀🚀𠮷を壊さないことが重要です。',
      'function fib(n: number): number { return n <= 1 ? n : fib(n - 1) + fib(n - 2); }',
      'Symbols: === --- *** ... ??? !!! ;;; ,,, ((( ))) [[[ ]]] {{{ }}}'
    ].join('\n\n')

    await expectParityWithTokenx(makeSingleChunk(mixed), 24, 6)
    await expectParityWithTokenx(makeSingleChunk(mixed), 12, 0)
    await expectParityWithTokenx(makeSingleChunk(mixed), 8, 7)
  })

  it.each(PREFERRED_BOUNDARIES)('matches TS on preferred boundary %j', async (boundary) => {
    // Use solid CJK blocks without any other preferred boundary characters so the
    // target boundary is guaranteed to be the sole candidate in [minEnd, hardEnd].
    const blockA = '甲乙丙丁戊己庚辛壬癸子丑寅卯辰巳'
    const blockB = '午未申酉戌亥春夏秋冬东西南北中发'
    const blockC = '天地玄黄宇宙洪荒日月盈昃辰宿列张'
    const contentText = `${blockA}${boundary}${blockB}${boundary}${blockC}`

    await expectParityWithTokenx(makeSingleChunk(contentText), 20, 0)
    await expectParityWithTokenx(makeSingleChunk(contentText), 20, 5)
    await expectParityWithTokenx(makeSingleChunk(contentText), 24, 12)
  })

  it('matches TS across overlap=0, small overlap, near-maxTokens overlap, and clamped overlap', async () => {
    const contentText =
      'Alpha beta gamma delta epsilon zeta eta theta iota kappa lambda mu nu xi omicron pi rho sigma tau upsilon.'
    const chunked = makeSingleChunk(contentText)

    await expectParityWithTokenx(chunked, 10, 0)
    await expectParityWithTokenx(chunked, 10, 2)
    await expectParityWithTokenx(chunked, 10, 9)
    await expectParityWithTokenx(chunked, 10, 99)
    await expectParityWithTokenx(chunked, 10, -5)
    await expectParityWithTokenx(chunked, 10.9, 4.7)
  })

  it('matches TS on maxTokens=1 and surrogate pairs without splitting astral code points', async () => {
    const text = 'A😀🚀𠮷B𠮷😀C\u3000🚀😀D'
    const chunked = makeSingleChunk(text)

    await expectParityWithTokenx(chunked, 1, 0)
    await expectParityWithTokenx(chunked, 2, 1)
    await expectParityWithTokenx(chunked, 3, 2)

    // Custom code-point counter callback parity
    const countCodePointsSync = (candidate: string) => {
      expect(candidate.isWellFormed()).toBe(true)
      return [...candidate].length
    }
    const tsCustom = await refineChunksByTokenLimit(chunked, {
      maxTokens: 1,
      overlapTokens: 0,
      countTokens: async (s) => countCodePointsSync(s)
    })
    const rustCustom = nativeAddon.refineChunksByTokenLimit(chunked, 1, 0, countCodePointsSync)
    expect(rustCustom).toEqual(tsCustom)

    const tsCustomOverlap = await refineChunksByTokenLimit(chunked, {
      maxTokens: 2,
      overlapTokens: 1,
      countTokens: async (s) => countCodePointsSync(s)
    })
    const rustCustomOverlap = nativeAddon.refineChunksByTokenLimit(chunked, 2, 1, countCodePointsSync)
    expect(rustCustomOverlap).toEqual(tsCustomOverlap)
  })

  it('matches TS on whitespace-only and heavily padded chunks', async () => {
    const contentText = '   \n\n\t  \u00A0\u3000  hello world   \n  \u3000  '
    const chunked: ChunkedKnowledgeContent = {
      contentText,
      chunks: [
        { unitIndex: 0, charStart: 0, charEnd: 12, text: contentText.slice(0, 12) },
        { unitIndex: 1, charStart: 0, charEnd: contentText.length, text: contentText }
      ]
    }
    await expectParityWithTokenx(chunked, 2, 1)
    await expectParityWithTokenx(chunked, 1, 0)
  })

  it('matches TS on 120 deterministic fuzz inputs', async () => {
    const rng = createSeededRng(20261207)
    const alphabet = [
      'alpha',
      'beta',
      'function',
      'tokenLimit',
      '12345',
      'über',
      'café',
      '中文',
      '测试句子',
      '日本語',
      '😀',
      '🚀',
      '𠮷',
      '...',
      '====',
      '\u00A0',
      '\u3000',
      '\t',
      ...PREFERRED_BOUNDARIES
    ]

    for (let caseIndex = 0; caseIndex < 120; caseIndex += 1) {
      const pieceCount = 15 + Math.floor(rng() * 85)
      let contentText = ''
      for (let i = 0; i < pieceCount; i += 1) {
        contentText += alphabet[Math.floor(rng() * alphabet.length)]
      }

      const chunkCount = 1 + Math.floor(rng() * 4)
      const chunks: ChunkedKnowledgeContent['chunks'] = []
      const step = Math.max(1, Math.floor(contentText.length / chunkCount))
      let pos = 0
      for (let c = 0; c < chunkCount && pos < contentText.length; c += 1) {
        let end = c === chunkCount - 1 ? contentText.length : Math.min(contentText.length, pos + step)
        // Ensure initial chunk boundaries do not cut surrogate pairs in half.
        if (end > 0 && end < contentText.length) {
          const prev = contentText.charCodeAt(end - 1)
          const curr = contentText.charCodeAt(end)
          if (prev >= 0xd800 && prev <= 0xdbff && curr >= 0xdc00 && curr <= 0xdfff) {
            end -= 1
          }
        }
        if (end > pos) {
          chunks.push({
            unitIndex: c * 3,
            charStart: pos,
            charEnd: end,
            text: contentText.slice(pos, end)
          })
          pos = end
        }
      }

      const maxTokensChoices = [1, 2, 3, 5, 8, 16, 32, 64]
      const maxTokens = maxTokensChoices[Math.floor(rng() * maxTokensChoices.length)]
      const overlapTokens = Math.floor(rng() * (maxTokens + 3)) - 1

      await expectParityWithTokenx({ contentText, chunks }, maxTokens, overlapTokens)
    }
  })

  it('matches TS on real 84KB AiService.ts document', async () => {
    const aiServicePath = path.resolve(process.cwd(), 'src/main/ai/AiService.ts')
    const contentText = readFileSync(aiServicePath, 'utf8')
    expect(contentText.length).toBeGreaterThan(50_000)

    const chunked = makeSingleChunk(contentText)
    await expectParityWithTokenx(chunked, 256, 32)
  })

  it('matches TS reference for fuseWithRrfIds and mergeRerankOrder across 50 deterministic fuzz cases', () => {
    const rng = createSeededRng(998244353)

    for (let i = 0; i < 50; i += 1) {
      const poolSize = 5 + Math.floor(rng() * 40)
      const vecLen = Math.floor(rng() * 35)
      const bm25Len = Math.floor(rng() * 35)
      const vectorIds = Array.from({ length: vecLen }, () => `unit-${Math.floor(rng() * poolSize)}`)
      const bm25Ids = Array.from({ length: bm25Len }, () => `unit-${Math.floor(rng() * poolSize)}`)
      const alpha = [0, 0.25, 0.5, 0.7, 1][Math.floor(rng() * 5)]
      const topK = Math.floor(rng() * 30)

      const tsRrf = referenceFuseWithRrfIds(vectorIds, bm25Ids, alpha, topK)
      const rustRrf = nativeAddon.fuseWithRrfIds(vectorIds, bm25Ids, alpha, topK)
      expect(rustRrf).toEqual(tsRrf)

      const resultCount = Math.floor(rng() * 40)
      const rerankLen = Math.floor(rng() * (resultCount + 10))
      const rerankInputs = Array.from({ length: rerankLen }, () => ({
        originalIndex: Math.floor(rng() * (resultCount + 5)),
        score: rng() < 0.2 ? undefined : Math.round(rng() * 10) / 10
      }))
      const defaultScore = 0.3

      const tsRerank = referenceMergeRerankOrder(resultCount, rerankInputs, defaultScore)
      const rustRerank = nativeAddon.mergeRerankOrder(resultCount, rerankInputs, defaultScore)
      expect(rustRerank).toEqual(tsRerank)
    }
  })
})
