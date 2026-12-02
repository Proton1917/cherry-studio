import { expect, it } from 'vitest'

import type { CherryMessagePart } from '@shared/data/types/message'

import { appendReasoningLines, getReasoningLines } from '../reasoningLines'

it('updates the five completed preview lines across appends and a replacement', () => {
  let part: Extract<CherryMessagePart, { type: 'reasoning' }> = { type: 'reasoning', text: 'A\nB\nC\nD\nE\npar' }
  expect(getReasoningLines(part.text, part)).toEqual(['A', 'B', 'C', 'D', 'E'])
  for (const delta of ['ti', 'al\n\n ', '\nnext\nunfinished']) {
    const next = { ...part, text: part.text + delta }
    appendReasoningLines(part, next, delta)
    part = next
  }
  expect(getReasoningLines(part.text, part)).toEqual(['C', 'D', 'E', 'partial', 'next'])
  const corrected = { ...part, text: 'corrected\nnew tail' }
  expect(getReasoningLines(corrected.text, corrected)).toEqual(['corrected'])
})
