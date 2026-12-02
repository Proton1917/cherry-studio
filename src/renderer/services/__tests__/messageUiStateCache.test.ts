import { expect, it } from 'vitest'

import {
  getCachedMessageUiState,
  invalidateCachedMessageUiStates,
  subscribeCachedMessageUiState,
  updateCachedMessageUiState
} from '../messageUiStateCache'

it('preserves the open disclosure for an observed message and releases older inactive choices', () => {
  const active = 'visible'
  const ids = Array.from({ length: 300 }, (_, i) => `history-${i}`)
  const release = subscribeCachedMessageUiState(active, () => {})
  try {
    updateCachedMessageUiState(active, { disclosures: { reasoning: true } })
    for (const id of ids) {
      const leave = subscribeCachedMessageUiState(id, () => {})
      updateCachedMessageUiState(id, { disclosures: { reasoning: true } })
      leave()
    }
    expect(getCachedMessageUiState(active).disclosures?.reasoning).toBe(true)
    expect(getCachedMessageUiState(ids[0]).disclosures).toBeUndefined()
    expect(getCachedMessageUiState(ids.at(-1)!).disclosures?.reasoning).toBe(true)
  } finally {
    release()
    invalidateCachedMessageUiStates([active, ...ids])
  }
})
