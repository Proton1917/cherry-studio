// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest'
import { fireEvent, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { useState } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { Slider } from '../slider'

function Controlled({ snapOnRelease = true }: { snapOnRelease?: boolean }) {
  const [value, setValue] = useState([0])
  return (
    <>
      <Slider
        aria-label="Effort track"
        getThumbAriaLabel={() => 'Effort'}
        min={0}
        max={5}
        value={value}
        snapOnRelease={snapOnRelease}
        onValueChange={setValue}
      />
      <output aria-label="Selected effort">{value[0]}</output>
    </>
  )
}

beforeEach(() => {
  vi.stubGlobal('PointerEvent', MouseEvent)
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({
    x: 0,
    y: 0,
    left: 0,
    top: 0,
    right: 500,
    bottom: 20,
    width: 500,
    height: 20,
    toJSON: () => ({})
  })
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    }
  )
  HTMLElement.prototype.setPointerCapture = vi.fn()
  HTMLElement.prototype.releasePointerCapture = vi.fn()
  HTMLElement.prototype.hasPointerCapture = () => true
})

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

describe('Slider release snapping', () => {
  it('tracks fractional pointer positions without sending fractional selections, then settles on release', () => {
    render(<Controlled />)
    const thumb = screen.getByRole('slider', { name: 'Effort' })
    fireEvent.pointerDown(thumb, { button: 0, clientX: 0 })
    fireEvent.pointerMove(thumb, { clientX: 235 })
    expect(thumb).toHaveAttribute('aria-valuenow', '2.35')
    expect(screen.getByLabelText('Selected effort')).toHaveTextContent('2')
    fireEvent.pointerUp(thumb, { clientX: 235 })
    fireEvent.lostPointerCapture(thumb)
    expect(thumb).toHaveAttribute('aria-valuenow', '2')
  })

  it('settles after cancellation and still allows full-step keyboard changes', async () => {
    const user = userEvent.setup()
    render(<Controlled />)
    const thumb = screen.getByRole('slider', { name: 'Effort' })
    fireEvent.pointerDown(thumb, { button: 0 })
    fireEvent.pointerMove(thumb, { clientX: 270 })
    fireEvent.pointerCancel(thumb)
    expect(thumb).toHaveAttribute('aria-valuenow', '3')
    thumb.focus()
    await user.keyboard('{ArrowRight}')
    expect(screen.getByLabelText('Selected effort')).toHaveTextContent('4')
    await user.keyboard('{End}')
    expect(screen.getByLabelText('Selected effort')).toHaveTextContent('5')
  })

  it('keeps immediate step snapping when the option is disabled', () => {
    render(<Controlled snapOnRelease={false} />)
    const thumb = screen.getByRole('slider', { name: 'Effort' })
    fireEvent.pointerDown(thumb, { button: 0 })
    fireEvent.pointerMove(thumb, { clientX: 235 })
    expect(thumb).toHaveAttribute('aria-valuenow', '2')
    expect(screen.getByLabelText('Selected effort')).toHaveTextContent('2')
  })

  it('ignores sub-threshold pointer jitter on track clicks so discrete glides do not teleport or bounce', () => {
    render(<Controlled />)
    const root = screen.getByLabelText('Effort track')
    const track = root.querySelector('[data-slot=slider-track]') as HTMLElement
    const thumb = screen.getByRole('slider', { name: 'Effort' })

    // Click off-center near stop 2 (2.25 -> snaps to 2) and jitter 3px like a macOS trackpad click.
    fireEvent.pointerDown(track, { button: 0, clientX: 225 })
    expect(screen.getByLabelText('Selected effort')).toHaveTextContent('2')
    expect(root).not.toHaveAttribute('data-dragging')

    fireEvent.pointerMove(track, { clientX: 228 })
    expect(root).not.toHaveAttribute('data-dragging')
    expect(thumb).toHaveAttribute('aria-valuenow', '2')

    // Dragging past the threshold enters continuous drag smoothly and disables glide transitions.
    fireEvent.pointerMove(track, { clientX: 245 })
    expect(root).toHaveAttribute('data-dragging', 'true')
    expect(root).not.toHaveAttribute('data-ready')
    expect(thumb).toHaveAttribute('aria-valuenow', '2.45')

    fireEvent.pointerUp(track, { clientX: 245 })
    expect(root).not.toHaveAttribute('data-dragging')
    expect(thumb).toHaveAttribute('aria-valuenow', '2')
  })

  it('aligns pointer coordinates with thumb-center travel bounds and preserves thumb grab offset', () => {
    // 5-stop macOS pill geometry: root width 239px, thumb 32px -> stop centers span [16, 223] (207px).
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      if (this.dataset?.slot === 'slider-thumb') {
        return {
          x: 155.25,
          y: 0,
          left: 155.25,
          top: 0,
          right: 187.25,
          bottom: 32,
          width: 32,
          height: 32,
          toJSON: () => ({})
        }
      }
      return { x: 0, y: 0, left: 0, top: 0, right: 239, bottom: 56, width: 239, height: 56, toJSON: () => ({}) }
    })

    function FiveStopSlider() {
      const [val, setVal] = useState([3])
      return (
        <Slider
          aria-label="Effort track"
          getThumbAriaLabel={() => 'Effort'}
          min={0}
          max={4}
          value={val}
          snapOnRelease
          onValueChange={setVal}
        />
      )
    }

    render(<FiveStopSlider />)
    const thumb = screen.getByRole('slider', { name: 'Effort' })
    Object.defineProperty(thumb, 'offsetWidth', { configurable: true, value: 32 })

    // Grab thumb at stop 3 (center 171.25) with +8px offset (179.25) and drag 1px left -> stays near 3, no jump.
    fireEvent.pointerDown(thumb, { button: 0, clientX: 179.25 })
    fireEvent.pointerMove(thumb, { clientX: 178.25 })
    expect(Number(thumb.getAttribute('aria-valuenow'))).toBeCloseTo(2.981, 2)

    // Drag to stop 2 center (119.5 + 8 grab offset = 127.5) -> exact 2.
    fireEvent.pointerMove(thumb, { clientX: 127.5 })
    expect(thumb).toHaveAttribute('aria-valuenow', '2')

    // Drag to stop 0 center (16 + 8 grab offset = 24) -> exact 0 (previously stuck at 0.268 and snapped -14px).
    fireEvent.pointerMove(thumb, { clientX: 24 })
    expect(thumb).toHaveAttribute('aria-valuenow', '0')
    fireEvent.pointerUp(thumb, { clientX: 24 })
    expect(thumb).toHaveAttribute('aria-valuenow', '0')
  })
})
