import { render, screen } from '@testing-library/react'
import { beforeEach, expect, it, vi } from 'vitest'

const moduleMocks = vi.hoisted(() => ({
  assistantLoaded: vi.fn()
}))

vi.mock('../AssistantHistoryRecords', () => {
  moduleMocks.assistantLoaded()
  return { default: () => <div>Assistant history implementation</div> }
})

import HistoryRecordsView from '../HistoryRecordsView'

beforeEach(() => {
  moduleMocks.assistantLoaded.mockClear()
})

it('loads assistant history when the panel opens', async () => {
  const props = { onClose: vi.fn(), onRecordSelect: vi.fn() }
  const { rerender } = render(<HistoryRecordsView {...props} mode="assistant" open={false} />)

  expect(moduleMocks.assistantLoaded).not.toHaveBeenCalled()

  rerender(<HistoryRecordsView {...props} mode="assistant" open />)

  expect(await screen.findByText('Assistant history implementation')).toBeInTheDocument()
  expect(moduleMocks.assistantLoaded).toHaveBeenCalledOnce()
})
