import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { expect, it, vi } from 'vitest'

vi.unmock('@cherrystudio/ui')

import { ModelSelectorRow, ModelSelectorRowActionButton } from '../ModelSelectorRow'

it('selects once from the row padding, its check gutter, or the option label', async () => {
  const user = userEvent.setup()
  const onSelect = vi.fn()
  render(
    <ModelSelectorRow selected onSelect={onSelect} actions={<span aria-hidden="true">✓</span>}>
      Model A
    </ModelSelectorRow>
  )
  const option = screen.getByRole('option', { name: 'Model A' })
  await user.click(option.closest('[data-model-selector-row]')!)
  expect(onSelect).toHaveBeenCalledTimes(1)
  await user.click(screen.getByText('✓'))
  expect(onSelect).toHaveBeenCalledTimes(2)
  await user.click(option)
  expect(onSelect).toHaveBeenCalledTimes(3)
})

it('preserves independent pinning and blocks both disabled actions and disabled selection', async () => {
  const user = userEvent.setup()
  const onSelect = vi.fn()
  const onPin = vi.fn()
  const row = ({ disabled = false, pinDisabled = false } = {}) => (
    <ModelSelectorRow
      selected={false}
      disabled={disabled}
      onSelect={onSelect}
      actions={
        <ModelSelectorRowActionButton disabled={pinDisabled} onClick={onPin}>
          Pin model
        </ModelSelectorRowActionButton>
      }>
      Model A
    </ModelSelectorRow>
  )
  const { rerender } = render(row())
  await user.click(screen.getByRole('button', { name: 'Pin model' }))
  expect(onPin).toHaveBeenCalledTimes(1)
  expect(onSelect).not.toHaveBeenCalled()

  rerender(row({ pinDisabled: true }))
  await user.click(screen.getByRole('button', { name: 'Pin model' }))
  expect(onPin).toHaveBeenCalledTimes(1)
  expect(onSelect).not.toHaveBeenCalled()

  rerender(row({ disabled: true }))
  const option = screen.getByRole('option', { name: 'Model A' })
  await user.click(option.closest('[data-model-selector-row]')!)
  await user.click(option)
  expect(onSelect).not.toHaveBeenCalled()
})
