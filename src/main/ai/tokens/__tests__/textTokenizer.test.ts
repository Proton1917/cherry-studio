import { countTokens } from 'gpt-tokenizer/encoding/o200k_base'
import { describe, expect, it } from 'vitest'

import { estimateModelMessagesSync } from '../footprint'
import { loadGptO200kTokenizer } from '../textTokenizer'

const ordinaryTextOptions = { disallowedSpecial: new Set<string>() }

describe('loadGptO200kTokenizer', () => {
  it.each(['<|im_start|>', '<|im_end|>', '<|endoftext|>', '<|endofturn|>', '<|endofmessage|>'])(
    'counts the literal special-token text %s without rejecting the message',
    async (literal) => {
      const tokenizer = await loadGptO200kTokenizer()
      const literalTokenCount = tokenizer.count(literal)

      expect(literalTokenCount).toBeGreaterThan(1)
      expect(tokenizer.count(`Before ${literal} after`)).toBeGreaterThan(literalTokenCount)
    }
  )

  it('matches gpt-tokenizer o200k_base across multilingual, code, math, and batch inputs', async () => {
    const tokenizer = await loadGptO200kTokenizer()
    const samples = [
      '',
      'Hello, world!',
      '加速度是绝对的：四加速 $A^a = U^b \\nabla_b U^a$ 是张量。',
      '日本語テキストと 🚀🔥 emoji 混在テスト',
      '```ts\nexport function sum(xs: number[]) { return xs.reduce((a, b) => a + b, 0) }\n```',
      'Before <|im_start|>system\nYou are helpful.<|im_end|> after',
      'The quick brown fox jumps over the lazy dog. '.repeat(200)
    ]

    for (const sample of samples) {
      expect(tokenizer.count(sample)).toBe(sample ? countTokens(sample, ordinaryTextOptions) : 0)
    }

    const expectedBatch = samples.reduce(
      (acc, sample) => acc + (sample ? countTokens(sample, ordinaryTextOptions) : 0),
      0
    )
    expect(tokenizer.countMany?.(samples)).toBe(expectedBatch)
  })

  it('produces identical message footprint via batched countMany and per-part count', async () => {
    const tokenizer = await loadGptO200kTokenizer()
    const singleOnly = { id: 'single-only', count: (text: string) => tokenizer.count(text) }
    const messages = [
      { role: 'user' as const, content: '解释一下广义相对论里的四加速度。' },
      {
        role: 'assistant' as const,
        content: [
          { type: 'reasoning' as const, text: '先从世界线和固有时的定义切入。' },
          { type: 'text' as const, text: '四速度是世界线关于固有时的切矢 $U^a = dx^a/d\\tau$。' }
        ]
      }
    ]

    expect(estimateModelMessagesSync(messages, { dialect: 'openai', tokenizer })).toBe(
      estimateModelMessagesSync(messages, { dialect: 'openai', tokenizer: singleOnly })
    )
  })
})
