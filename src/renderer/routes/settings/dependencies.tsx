import { createFileRoute, useLocation, useNavigate, useSearch } from '@tanstack/react-router'
import { useEffect, useRef } from 'react'

import { DoctorPopup } from '@renderer/components/doctor'
import { SettingsContentColumn } from '@renderer/components/SettingsPrimitives'
import EnvironmentDependencies from '@renderer/pages/settings/DependenciesSettings/EnvironmentDependencies'
import { DOCTOR_OPEN_QUERY_PARAM, type DoctorPanel } from '@shared/utils/doctor'

type DependenciesSearch = Partial<Record<typeof DOCTOR_OPEN_QUERY_PARAM, DoctorPanel>>

const DOCTOR_PANEL_VALUES = {
  checks: true,
  export: true,
  report: true
} as const satisfies Record<DoctorPanel, true>

function isDoctorPanel(value: unknown): value is DoctorPanel {
  return typeof value === 'string' && Object.hasOwn(DOCTOR_PANEL_VALUES, value)
}

const DependenciesWrapper = () => {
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

  return (
    <SettingsContentColumn className="bg-transparent">
      <EnvironmentDependencies />
    </SettingsContentColumn>
  )
}

export const Route = createFileRoute('/settings/dependencies')({
  component: DependenciesWrapper,
  validateSearch: (search: Record<string, unknown>): DependenciesSearch => {
    const validated = { ...search }
    if (!isDoctorPanel(validated[DOCTOR_OPEN_QUERY_PARAM])) {
      delete validated[DOCTOR_OPEN_QUERY_PARAM]
    }
    return validated
  }
})
