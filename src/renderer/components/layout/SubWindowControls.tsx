import { Pin } from 'lucide-react'
import { useState } from 'react'
import { useTranslation } from 'react-i18next'

import { Tooltip } from '@cherrystudio/ui'
import { loggerService } from '@logger'
import { BackToMainWindowIcon } from '@renderer/components/icons/WindowIcons'
import NavbarIcon from '@renderer/components/NavbarIcon'
import { useTabs } from '@renderer/hooks/tab'
import { ipcApi } from '@renderer/ipc'
import { cn } from '@renderer/utils/style'

const logger = loggerService.withContext('SubWindowControls')

export const SubWindowControls = () => {
  const { t } = useTranslation()
  const { activeTab: tab } = useTabs()
  const [pinned, setPinned] = useState(false)

  const handleTogglePin = async () => {
    const next = !pinned
    const ok = await ipcApi.request('window.sub.set_always_on_top', next)
    if (ok) setPinned(next)
  }

  const handleBackToMain = () => {

    if (!tab) return
    ipcApi.request('tab.attach', tab).catch((err) => {
      logger.error('Back to main window failed', err as Error)
    })
  }

  const pinLabel = pinned ? t('subWindow.unpin') : t('subWindow.pin')

  return (
    <>
      <Tooltip placement="bottom" content={pinLabel} delay={400}>
        <NavbarIcon
          aria-label={pinLabel}
          aria-pressed={pinned}
          onClick={handleTogglePin}
          className={cn(pinned && 'text-primary! hover:text-primary!')}>
          <Pin className={pinned ? 'fill-current' : undefined} />
        </NavbarIcon>
      </Tooltip>
      <Tooltip placement="bottom" content={t('subWindow.back_to_main')} delay={400}>
        <NavbarIcon aria-label={t('subWindow.back_to_main')} onClick={handleBackToMain}>
          <BackToMainWindowIcon />
        </NavbarIcon>
      </Tooltip>
    </>
  )
}
