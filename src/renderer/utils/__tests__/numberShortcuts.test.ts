import { describe, expect, it } from 'vitest'

import { resolveCommandByKeybinding } from '@shared/utils/command'

import { getNumberShortcutMode, getNumberShortcutPreset, getNumberShortcutUpdates } from '../numberShortcuts'

describe('conversation number shortcuts', () => {
  it.each(['darwin', 'win32', 'linux'] as const)(
    'selects each conversation with the primary modifier on %s',
    (platform) => {
      const preferences = getNumberShortcutPreset('conversation', platform)
      for (const digit of ['1', '2', '3', '4', '5', '6', '7', '8', '9'] as const) {
        expect(
          resolveCommandByKeybinding({
            preferences,
            platform,
            context: {},
            scope: 'renderer',
            binding: ['CommandOrControl', digit]
          })
        ).toBe(`app.sidebar.open_${digit}`)
      }
    }
  )
  it('keeps custom bindings distinguishable from disabled shortcuts', () => {
    expect(getNumberShortcutMode({ 'app.sidebar.open_1': { binding: ['Alt', 'K'], enabled: true } }, 'darwin')).toBe(
      'custom'
    )
    expect(getNumberShortcutMode(getNumberShortcutPreset('off', 'darwin'), 'darwin')).toBe('off')
    expect(getNumberShortcutUpdates('off', 'darwin')['shortcut.app.sidebar.open_9']?.enabled).toBe(false)
  })
})
