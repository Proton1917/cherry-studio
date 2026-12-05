import type { PreferenceShortcutType } from '@shared/data/preference/preferenceTypes'
import type { CommandShortcutPreferenceKey, SupportedPlatform } from '@shared/types/command'
import {
  type CommandId,
  commandShortcutPreferenceKey,
  getCommandDefaultShortcutPreference
} from '@shared/utils/command'

export const CONVERSATION_NUMBER_COMMANDS = [
  'app.sidebar.open_1',
  'app.sidebar.open_2',
  'app.sidebar.open_3',
  'app.sidebar.open_4',
  'app.sidebar.open_5',
  'app.sidebar.open_6',
  'app.sidebar.open_7',
  'app.sidebar.open_8',
  'app.sidebar.open_9'
] as const satisfies readonly CommandId[]

export const NUMBER_COMMANDS = CONVERSATION_NUMBER_COMMANDS
export const isNumberShortcut = (command: CommandId): boolean => NUMBER_COMMANDS.some((id) => id === command)
export type NumberShortcutMode = 'conversation' | 'off'

export function getNumberShortcutPreset(mode: NumberShortcutMode, platform?: SupportedPlatform) {
  return Object.fromEntries(
    NUMBER_COMMANDS.map((command) => [
      command,
      { ...getCommandDefaultShortcutPreference(command, platform)!, enabled: mode === 'conversation' }
    ])
  ) as Partial<Record<CommandId, PreferenceShortcutType>>
}

export function getNumberShortcutMode(
  preferences: Partial<Record<CommandId, PreferenceShortcutType>>,
  platform?: SupportedPlatform
) {
  for (const mode of ['conversation', 'off'] as const) {
    const preset = getNumberShortcutPreset(mode, platform)
    if (
      NUMBER_COMMANDS.every((command) => {
        const actual = preferences[command] ?? getCommandDefaultShortcutPreference(command, platform)
        const expected = preset[command]
        return (
          actual &&
          expected &&
          actual.enabled === expected.enabled &&
          actual.binding.length === expected.binding.length &&
          actual.binding.every((token, index) => token === expected.binding[index])
        )
      })
    )
      return mode
  }
  return 'custom'
}

export function getNumberShortcutUpdates(mode: NumberShortcutMode, platform?: SupportedPlatform) {
  const preset = getNumberShortcutPreset(mode, platform)
  const updates: Partial<Record<CommandShortcutPreferenceKey<CommandId>, PreferenceShortcutType>> = {}
  for (const command of NUMBER_COMMANDS) {
    const preference = preset[command]
    if (preference) updates[commandShortcutPreferenceKey(command)] = preference
  }
  return updates
}
