import { Settings2 } from 'lucide-react'
import { useCallback, useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'

import { ComposerPanelSymbol } from '@renderer/components/composer/quickPanel'
import type { ComposerToolFooterAction } from '@renderer/components/composer/toolLauncher'
import { usePreference } from '@renderer/data/hooks/usePreference'
import { toast } from '@renderer/services/toast'
import { getDefaultValue } from '@shared/data/preference/preferenceUtils'

const defaultPinnedIds = getDefaultValue('chat.input.toolbar.pinned_tools')

export function useComposerToolbarPinnedTools() {
  const { t } = useTranslation()
  const [pinnedIds, persistPinnedIds] = usePreference('chat.input.toolbar.pinned_tools')
  const [customizeOpen, setCustomizeOpen] = useState(false)

  const setPinnedIds = useCallback(
    (next: string[]) => {
      void persistPinnedIds(next).catch(() => {
        toast.error(t('common.error'))
      })
    },
    [persistPinnedIds, t]
  )

  const isDefault = useMemo(
    () => pinnedIds.length === defaultPinnedIds.length && pinnedIds.every((id, i) => id === defaultPinnedIds[i]),
    [pinnedIds]
  )
  const resetPinnedIds = useCallback(() => setPinnedIds([...defaultPinnedIds]), [setPinnedIds])

  const customizeFooterAction = useMemo<ComposerToolFooterAction>(() => {
    const label = t('chat.input.toolbar.customize')
    return {
      id: 'composer:customize-toolbar',
      panelSymbol: ComposerPanelSymbol.Root,
      order: 10,
      label,
      ariaLabel: label,
      tooltip: label,
      hideWhenSearching: true,
      icon: <Settings2 size={16} />,
      action: () => setCustomizeOpen(true)
    }
  }, [t])

  return { pinnedIds, setPinnedIds, resetPinnedIds, isDefault, customizeOpen, setCustomizeOpen, customizeFooterAction }
}
