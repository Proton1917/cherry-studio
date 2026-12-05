import { act, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { useState } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'

vi.unmock('@cherrystudio/ui')

import { SelectorShell } from '../SelectorShell'

afterEach(() => vi.useRealTimers())

describe('SelectorShell close animation', () => {
  function RetainedSelector() {
    const [open, setOpen] = useState(false)
    return (
      <>
        <SelectorShell
          trigger={<button type="button">Choose</button>}
          open={open}
          onOpenChange={setOpen}
          search={{ value: '', onChange: () => {}, placeholder: 'Find a model' }}
          mountStrategy="lazy-keep">
          <button type="button">An option</button>
        </SelectorShell>
        <button type="button">Outside</button>
      </>
    )
  }

  it('returns keyboard focus to the retained selector trigger on Escape and can reopen with Enter', async () => {
    const user = userEvent.setup()
    render(<RetainedSelector />)
    const trigger = screen.getByRole('button', { name: 'Choose' })
    await user.click(trigger)
    expect(screen.getByPlaceholderText('Find a model')).toHaveFocus()

    await user.keyboard('{Escape}')
    expect(trigger).toHaveFocus()
    await user.keyboard('{Enter}')
    expect(screen.getByRole('dialog')).toHaveAttribute('data-state', 'open')
  })

  it('keeps focus on the control clicked outside a retained selector', async () => {
    const user = userEvent.setup()
    render(<RetainedSelector />)
    await user.click(screen.getByRole('button', { name: 'Choose' }))
    const dialog = screen.getByRole('dialog')
    const outside = screen.getByRole('button', { name: 'Outside' })
    await user.click(outside)
    expect(outside).toHaveFocus()
    expect(dialog).toHaveAttribute('data-state', 'closed')
  })

  it('keeps a lazy-kept selector visible for its exit and preserves its input on reopening', async () => {
    const user = userEvent.setup()
    const view = (open: boolean) => (
      <SelectorShell
        trigger={<button type="button">Choose</button>}
        open={open}
        onOpenChange={vi.fn()}
        mountStrategy="lazy-keep">
        <input aria-label="Selector draft" />
      </SelectorShell>
    )
    const { rerender } = render(view(true))
    await user.type(screen.getByRole('textbox', { name: 'Selector draft' }), 'Keep this')
    const content = screen.getByRole('dialog')

    vi.useFakeTimers()
    rerender(view(false))
    expect(content).toHaveAttribute('data-state', 'closed')
    expect(content).toBeVisible()
    expect(content).toHaveAttribute('inert')

    await act(() => vi.advanceTimersByTime(119))
    expect(content).toBeVisible()
    await act(() => vi.advanceTimersByTime(1))
    expect(content).not.toBeVisible()

    rerender(view(true))
    expect(screen.getByRole('textbox', { name: 'Selector draft' })).toHaveValue('Keep this')
    expect(content).toBeVisible()
    expect(content).not.toHaveAttribute('inert')
  })

  it('does not hide a selector reopened before its old exit finishes', async () => {
    vi.useFakeTimers()
    const view = (open: boolean) => (
      <SelectorShell
        trigger={<button type="button">Choose</button>}
        open={open}
        onOpenChange={vi.fn()}
        mountStrategy="lazy-keep">
        <button type="button">An option</button>
      </SelectorShell>
    )
    const { rerender } = render(view(true))

    rerender(view(false))
    await act(() => vi.advanceTimersByTime(60))
    rerender(view(true))
    await act(() => vi.advanceTimersByTime(120))

    expect(screen.getByRole('button', { name: 'An option' })).toBeVisible()
    expect(screen.getByRole('dialog')).toHaveAttribute('data-state', 'open')
  })
})
