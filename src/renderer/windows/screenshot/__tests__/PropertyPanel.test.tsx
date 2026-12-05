import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import i18n from 'i18next'
import { useState } from 'react'
import { beforeAll, describe, expect, it, vi } from 'vitest'

import { PropertyPanel } from '../components/PropertyPanel'

const baseProps = {
  toolbarTop: 100,
  toolbarHeight: 38,
  toolbarLeft: 0,
  toolbarBelow: true,
  logicalHeight: 800,
  color: '#F54A45',
  strokeWidth: 4,
  fontSize: 20,
  onColorChange: vi.fn(),
  onStrokeWidthChange: vi.fn(),
  onFontSizeChange: vi.fn()
}

// Real translations, not a passthrough `t`: the colour labels are reached through a lookup
// table, which `i18n:check` cannot follow — so a key that does not exist would otherwise
// only ever surface as a raw `screenshot.property.…` string in the running UI.
describe('PropertyPanel accessible names', () => {
  beforeAll(async () => {
    await i18n.changeLanguage('en-US')
  })

  it('names each swatch and marks the active one, the colour being its only visual cue', () => {
    render(<PropertyPanel {...baseProps} activeTool="rect" />)

    expect(screen.getByRole('button', { name: 'Red' })).toHaveAttribute('aria-pressed', 'true')
    expect(screen.getByRole('button', { name: 'Blue' })).toHaveAttribute('aria-pressed', 'false')
  })

  it('separates the stroke widths, which are otherwise three unlabelled dots', () => {
    render(<PropertyPanel {...baseProps} activeTool="rect" />)

    expect(screen.getByRole('radio', { name: 'Stroke width 2' })).not.toBeChecked()
    expect(screen.getByRole('radio', { name: 'Stroke width 4' })).toBeChecked()
  })

  it('separates the text sizes, which all render the same "A" glyph', () => {
    render(<PropertyPanel {...baseProps} activeTool="text" />)

    expect(screen.getByRole('radio', { name: 'Text size 14' })).not.toBeChecked()
    expect(screen.getByRole('radio', { name: 'Text size 20' })).toBeChecked()
  })

  it('changes the active font size without moving focus away from the annotation', async () => {
    const user = userEvent.setup()

    function TextAnnotation() {
      const [fontSize, setFontSize] = useState(20)
      return (
        <>
          <textarea aria-label="Annotation" />
          <PropertyPanel {...baseProps} activeTool="text" fontSize={fontSize} onFontSizeChange={setFontSize} />
        </>
      )
    }

    render(<TextAnnotation />)
    const annotation = screen.getByRole('textbox', { name: 'Annotation' })
    await user.click(annotation)
    await user.click(screen.getByRole('radio', { name: 'Text size 28' }))
    expect(screen.getByRole('radio', { name: 'Text size 28' })).toBeChecked()
    expect(annotation).toHaveFocus()
  })
})
