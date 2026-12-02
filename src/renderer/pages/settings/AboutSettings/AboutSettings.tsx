import { useLocation, useNavigate, useSearch } from '@tanstack/react-router'
import { useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'

import { Button } from '@cherrystudio/ui'
import { DoctorPopup } from '@renderer/components/doctor'
import SandboxDialog from '@renderer/components/sandbox/SandboxDialog'
import {
  SettingGroup,
  SettingRow,
  SettingRowTitle,
  SettingsContentColumn
} from '@renderer/components/SettingsPrimitives'
import { useTheme } from '@renderer/hooks/useTheme'
import { ipcApi } from '@renderer/ipc'
import { DOCTOR_OPEN_QUERY_PARAM, type DoctorPanel } from '@shared/utils/doctor'

export default function AboutSettings() {
  const { t } = useTranslation()
  const { theme } = useTheme()
  const [version, setVersion] = useState('')
  const [sandboxOpen, setSandboxOpen] = useState(false)
  const location = useLocation()
  const navigate = useNavigate()
  const search: Partial<Record<typeof DOCTOR_OPEN_QUERY_PARAM, DoctorPanel>> = useSearch({ strict: false })
  const consumedDoctorPanelRef = useRef<DoctorPanel | undefined>(undefined)

  useEffect(() => {
    const initialPanel = search[DOCTOR_OPEN_QUERY_PARAM]
    if (!initialPanel) {
      consumedDoctorPanelRef.current = undefined
      return
    }
    if (consumedDoctorPanelRef.current === initialPanel) return
    consumedDoctorPanelRef.current = initialPanel

    void navigate({
      to: location.pathname,
      search: (previous: Record<string, unknown>) => {
        const remaining = { ...previous }
        delete remaining[DOCTOR_OPEN_QUERY_PARAM]
        return remaining
      },
      replace: true
    })
    void DoctorPopup.show({ initialPanel })
  }, [location.pathname, navigate, search])

  useEffect(() => {
    void ipcApi.request('app.get_info').then((info) => setVersion(info.version))
  }, [])

  return (
    <SettingsContentColumn>
      <SettingGroup theme={theme}>
        <SettingRow>
          <SettingRowTitle>Cherry Studio</SettingRowTitle>
          <span>{version}</span>
        </SettingRow>
        <SettingRow id="setting-about-debug-tools">
          <SettingRowTitle>{t('settings.about.debug.title')}</SettingRowTitle>
          <Button variant="outline" onClick={() => void ipcApi.request('system.toggle_dev_tools')}>
            {t('settings.about.debug.open')}
          </Button>
        </SettingRow>
        <SettingRow id="setting-about-sandbox">
          <SettingRowTitle>{t('settings.about.sandbox.title')}</SettingRowTitle>
          <Button variant="outline" onClick={() => setSandboxOpen(true)}>
            {t('common.open')}
          </Button>
        </SettingRow>
      </SettingGroup>
      <SandboxDialog open={sandboxOpen} onOpenChange={setSandboxOpen} />
    </SettingsContentColumn>
  )
}
