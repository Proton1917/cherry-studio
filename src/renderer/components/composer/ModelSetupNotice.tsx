import { Settings } from 'lucide-react'
import { useTranslation } from 'react-i18next'

import { Button } from '@cherrystudio/ui'
import { useCommandRuntime } from '@renderer/hooks/command'
import { openSettingsTab } from '@renderer/services/mainWindowNavigation'

export function ModelSetupNotice() {
  const { t } = useTranslation()
  const commands = useCommandRuntime()

  return (
    <div role="status" className="mx-2 mb-2 flex items-center gap-2 rounded-lg border border-border px-3 py-2">
      <span className="flex-1 text-sm text-muted-foreground">{t('code.model_placeholder')}</span>
      <Button type="button" size="sm" variant="outline" onClick={() => openSettingsTab('/settings/provider')}>
        <Settings size={14} />
        {t('settings.provider.title')}
      </Button>
      <Button type="button" size="sm" onClick={() => commands.execute('chat.model.select')}>
        {t('chat.input.quota_notice.switch_model')}
      </Button>
    </div>
  )
}
