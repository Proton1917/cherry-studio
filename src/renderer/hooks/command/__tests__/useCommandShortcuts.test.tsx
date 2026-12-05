// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest'
import { act, renderHook } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

import type { PreferenceShortcutType } from '@shared/data/preference/preferenceTypes'

const mocks = vi.hoisted(() => ({
  preferenceValues: {} as Partial<Record<string, PreferenceShortcutType>>,
  setValues: vi.fn(),
  context: {} as Record<string, boolean>
}))

vi.mock('@renderer/utils/platform', () => ({
  platform: 'darwin'
}))

vi.mock('@data/hooks/usePreference', () => ({
  useMultiplePreferences: () => [mocks.preferenceValues, mocks.setValues]
}))

vi.mock('@renderer/hooks/command/useCommandContext', () => ({
  useCommandContextReader: () => mocks.context
}))

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key })
}))

import { useCommandShortcuts } from '../useCommandShortcuts'

afterEach(() => {
  mocks.preferenceValues = {}
  mocks.context = {}
  mocks.setValues.mockReset()
})

describe('useCommandShortcuts', () => {
  it('keeps configured shortcuts in settings when their keyboard focus condition is inactive', () => {
    mocks.context = { 'webview.focused': true }
    mocks.preferenceValues = {
      'app.sidebar.open_1': { binding: ['CommandOrControl', 'Alt', '1'], enabled: false }
    }
    const { result } = renderHook(() => useCommandShortcuts())

    expect(result.current.shortcuts.find((item) => item.command === 'app.sidebar.open_1')?.preference).toEqual({
      binding: ['CommandOrControl', 'Alt', '1'],
      enabled: false
    })
  })

  it('lists Quote in the chat group independently of the active selection', () => {
    mocks.context = { 'input.focused': true }
    const { result } = renderHook(() => useCommandShortcuts())
    expect(result.current.shortcuts.find((item) => item.command === 'chat.message.quote_selection')).toMatchObject({
      group: 'chat',
      label: 'chat.message.quote',
      preference: { binding: ['CommandOrControl', 'Shift', 'Y'], enabled: true }
    })
  })

  it('retains feature availability filtering independently of keyboard focus', () => {
    mocks.context = { 'feature.quick_assistant.enabled': false }
    const { result, rerender } = renderHook(() => useCommandShortcuts())
    expect(result.current.shortcuts.some((item) => item.command === 'quick_assistant.toggle')).toBe(false)

    mocks.context = { 'feature.quick_assistant.enabled': true, 'webview.focused': true }
    rerender()
    expect(result.current.shortcuts.some((item) => item.command === 'quick_assistant.toggle')).toBe(true)
  })

  it('keeps the platform default binding when only toggling enabled', async () => {
    const { result } = renderHook(() => useCommandShortcuts())

    await act(async () => {
      await result.current.updatePreference('shortcut.topic.next', { enabled: false })
    })

    expect(mocks.setValues).toHaveBeenCalledWith({
      'topic.next': {
        binding: ['CommandOrControl', 'Alt', 'Down'],
        enabled: false
      }
    })
  })

  it('persists a user-recorded binding verbatim', async () => {
    const { result } = renderHook(() => useCommandShortcuts())

    await act(async () => {
      await result.current.updatePreference('shortcut.topic.next', { binding: ['CommandOrControl', 'Alt', 'Tab'] })
    })

    expect(mocks.setValues).toHaveBeenCalledWith({
      'topic.next': {
        binding: ['CommandOrControl', 'Alt', 'Tab'],
        enabled: true
      }
    })
  })
})
