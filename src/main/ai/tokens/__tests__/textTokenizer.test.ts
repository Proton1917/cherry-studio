import { countTokens } from 'gpt-tokenizer/encoding/o200k_base'
import { estimateTokenCount } from 'tokenx'
import { describe, expect, it } from 'vitest'

import { estimateModelMessagesSync } from '../footprint'
import { loadGptO200kTokenizer, tokenxTokenizer } from '../textTokenizer'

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

describe('tokenxTokenizer (Rust parity with JS tokenx)', () => {
  it('matches JS tokenx across all character classes, languages, punctuation, and surrogates', () => {
    const samples = [
      '',
      '   \n\t\r\u00A0\u3000\uFEFF  ',
      'a',
      'ab',
      'abc',
      'abcd',
      'internationalization',
      '1234567890',
      '3.14159',
      '1,000,000.50',
      '.',
      '..',
      '...',
      '....',
      '.....',
      '----------',
      'Übergrößenträger Straße ẞ',
      'François résumé naïve œuvre café español niño',
      'Żółć gęślą jaźń příliš žluťoučký kůň',
      '中文测试：加速度是绝对的，速度是相对的。',
      '日本語のひらがなとカタカナと漢字、한국어 테스트',
      '😀🚀𠮷👨‍👩‍👧‍👦',
      'function foo_bar(x: number): boolean { return x >= 0 && x !== 42; }',
      '<|im_start|>system\nYou are helpful.<|im_end|>'
    ]

    for (const sample of samples) {
      expect(tokenxTokenizer.count(sample)).toBe(estimateTokenCount(sample))
    }

    const expectedBatch = samples.reduce((sum, s) => sum + estimateTokenCount(s), 0)
    expect(tokenxTokenizer.countMany?.(samples)).toBe(expectedBatch)
  })

  it('matches JS tokenx across 100 deterministic fuzz inputs', () => {
    const fragments = [
      'hello ',
      'world! ',
      'Über ',
      'café ',
      'žluťoučký ',
      '中文。',
      'カタカナ',
      '한국어 ',
      '123.45 ',
      '....',
      '---',
      '\n\n\t\u3000',
      '😀𠮷',
      'foo_bar(a,b) ',
      'x'
    ]
    let seed = 0x12345678
    const rand = () => {
      seed = (seed * 1103515245 + 12345) & 0x7fffffff
      return seed / 0x7fffffff
    }

    const batch: string[] = []
    for (let i = 0; i < 100; i++) {
      const n = Math.floor(rand() * 30)
      let text = ''
      for (let j = 0; j < n; j++) {
        text += fragments[Math.floor(rand() * fragments.length)]
      }
      batch.push(text)
      expect(tokenxTokenizer.count(text)).toBe(estimateTokenCount(text))
    }
    expect(tokenxTokenizer.countMany?.(batch)).toBe(batch.reduce((s, t) => s + estimateTokenCount(t), 0))
  })
})
