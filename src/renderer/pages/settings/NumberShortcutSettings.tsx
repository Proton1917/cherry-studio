import { useTranslation } from 'react-i18next'

import { Select, SelectTrigger, SelectValue, SelectContent, SelectItem } from '@cherrystudio/ui'
import { SettingGroup, SettingRow } from '@renderer/components/SettingsPrimitives'
import type { NumberShortcutMode } from '@renderer/utils/numberShortcuts'
import { isMac } from '@renderer/utils/platform'

export function NumberShortcutSettings({
  mode,
  saving,
  onChange
}: {
  mode: NumberShortcutMode | 'custom'
  saving: boolean
  onChange: (mode: NumberShortcutMode) => void
}) {
  const { t } = useTranslation()
  const primary = isMac ? '⌘' : 'Ctrl+'
  const conversationLabel = `${primary} 1–9 ${t('settings.shortcuts.number_keys.conversations')}`
  return (
    <SettingGroup className="mb-6">
      <SettingRow id="setting-shortcut-number-keys" className="scroll-mt-6">
        <div className="min-w-0">
          <div className="text-sm font-medium">{t('settings.shortcuts.number_keys.title')}</div>
          {mode !== 'conversation' && (
            <div className="mt-1 text-sm text-muted-foreground">
              {t(
                mode === 'custom'
                  ? 'settings.shortcuts.number_keys.custom_description'
                  : 'settings.shortcuts.number_keys.off_description'
              )}
            </div>
          )}
        </div>
        <Select
          value={mode}
          disabled={saving}
          onValueChange={(value) => {
            if (value === 'conversation' || value === 'off') onChange(value)
          }}>
          <SelectTrigger className="w-auto shrink-0 rounded-lg" aria-label={t('settings.shortcuts.number_keys.title')}>
            <SelectValue>
              {mode === 'conversation'
                ? conversationLabel
                : mode === 'off'
                  ? t('settings.shortcuts.number_keys.off')
                  : t('settings.shortcuts.number_keys.custom')}
            </SelectValue>
          </SelectTrigger>
          <SelectContent align="end" position="popper">
            <SelectItem value="conversation">{conversationLabel}</SelectItem>
            <SelectItem value="off">{t('settings.shortcuts.number_keys.off')}</SelectItem>
          </SelectContent>
        </Select>
      </SettingRow>
    </SettingGroup>
  )
}
