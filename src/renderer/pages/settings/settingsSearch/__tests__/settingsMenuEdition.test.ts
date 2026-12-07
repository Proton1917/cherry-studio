import { afterEach, describe, expect, it, vi } from 'vitest'

afterEach(() => vi.unstubAllGlobals())

describe('settings menu edition', () => {
  it.each(['global', 'cn'])('opens with model providers and no retired sections in the %s edition', async (edition) => {
    vi.resetModules()
    vi.stubGlobal('__APP_EDITION__', edition)

    const { settingsMenu } = await import('@renderer/components/settingsMenu')

    expect(settingsMenu[0]?.route).toBe('/settings/provider')
    expect(settingsMenu.some(({ route }) => route === '/settings/profile')).toBe(false)
    expect(settingsMenu.some(({ route }) => route === '/settings/scheduled-tasks')).toBe(false)
  })
})
