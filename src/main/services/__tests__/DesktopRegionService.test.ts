import { app } from 'electron'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { DesktopRegionService, inferDesktopEdition } from '../DesktopRegionService'

describe('DesktopRegionService', () => {
  beforeEach(() => {
    const localeOptions = new Intl.DateTimeFormat().resolvedOptions()
    vi.spyOn(Intl.DateTimeFormat.prototype, 'resolvedOptions').mockReturnValue({
      ...localeOptions,
      timeZone: 'Etc/UTC'
    })
    vi.spyOn(app, 'getLocaleCountryCode').mockReturnValue('US')
  })

  afterEach(() => {
    vi.restoreAllMocks()
    DesktopRegionService.resetInstances()
  })

  it.each([
    ['Asia/Shanghai', 'US', 'en-US', 'cn'],
    ['Etc/UTC', 'CN', 'en-US', 'cn'],
    ['Etc/UTC', '', 'zh-Hans-CN', 'cn'],
    ['Etc/UTC', '', 'zh-Hans', 'global']
  ])('infers region from %s, %s and %s', (zone, country, language, expected) => {
    expect(inferDesktopEdition(zone, country, language)).toBe(expected)
  })

  it('resolves edition from system locale settings on init', async () => {
    const service = new DesktopRegionService()
    await service._doInit()
    expect(service.getEdition()).toBe('global')
    await service._doStop()
  })
})
