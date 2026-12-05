import { expect, it } from 'vitest'

import { getReasoningLines } from '../reasoningLines'

it('shows an unfinished first line immediately', () => {
  expect(getReasoningLines('starting the comparison')).toEqual(['starting the comparison'])
  expect(getReasoningLines('\n \n')).toEqual([])
})

it('shows the most recent five nonblank lines, including the current line', () => {
  expect(getReasoningLines('A\nB\nC\nD\nE\npartial\n\n \nnext\nunfinished')).toEqual([
    'D',
    'E',
    'partial',
    'next',
    'unfinished'
  ])
})
