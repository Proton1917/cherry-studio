import { app } from 'electron'

import { BaseService, Injectable, Phase, ServicePhase } from '@main/core/lifecycle'
import type { AppEdition } from '@shared/types/appEdition'

const MAINLAND_TIME_ZONES = new Set([
  'Asia/Shanghai',
  'Asia/Chongqing',
  'Asia/Chungking',
  'Asia/Harbin',
  'Asia/Kashgar',
  'Asia/Urumqi',
  'PRC'
])

export function inferDesktopEdition(timeZone: string, country: string, locale?: string): AppEdition {
  if (MAINLAND_TIME_ZONES.has(timeZone)) return 'cn'
  if (country) return country.toUpperCase() === 'CN' ? 'cn' : 'global'
  try {
    return locale && new Intl.Locale(locale).region === 'CN' ? 'cn' : 'global'
  } catch {
    return 'global'
  }
}

function getSystemEdition(): AppEdition {
  return inferDesktopEdition(
    Intl.DateTimeFormat().resolvedOptions().timeZone,
    app.getLocaleCountryCode(),
    app.getPreferredSystemLanguages()[0]
  )
}

@Injectable('DesktopRegionService')
@ServicePhase(Phase.WhenReady)
export class DesktopRegionService extends BaseService {
  private edition: AppEdition = 'global'

  protected onInit(): void {
    this.edition = getSystemEdition()
  }

  getEdition(): AppEdition {
    return this.edition
  }
}
