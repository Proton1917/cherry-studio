import type { BrowserWindow, MenuItemConstructorOptions } from 'electron'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const {
  applicationMock,
  menuMock,
  shellMock,
  appMock,
  preferenceServiceMock,
  openSettingsInMainWindowMock,
  commandServiceMock
} = vi.hoisted(() => {
  const preferenceServiceMock = {
    get: vi.fn(),
    subscribeChange: vi.fn(() => ({ dispose: vi.fn() }))
  }
  const openSettingsInMainWindowMock = vi.fn()
  const commandServiceMock = {
    execute: vi.fn()
  }

  return {
    preferenceServiceMock,
    openSettingsInMainWindowMock,
    commandServiceMock,
    applicationMock: {
      get: vi.fn((name: string) => {
        if (name === 'PreferenceService') return preferenceServiceMock
        if (name === 'CommandService') return commandServiceMock
        return undefined
      })
    },
    menuMock: {
      buildFromTemplate: vi.fn((template: MenuItemConstructorOptions[]) => ({ template })),
      setApplicationMenu: vi.fn()
    },
    shellMock: {
      openExternal: vi.fn()
    },
    appMock: {
      name: 'Cherry Studio',
      getLocale: vi.fn(() => 'en-US'),
      on: vi.fn(),
      off: vi.fn()
    }
  }
})

vi.mock('@application', () => ({
  application: applicationMock
}))

vi.mock('@main/core/lifecycle', () => {
  class MockBaseService {
    protected readonly _disposables: Array<{ dispose: () => void } | (() => void)> = []

    protected registerDisposable<T extends { dispose: () => void } | (() => void)>(disposable: T): T {
      this._disposables.push(disposable)
      return disposable
    }
  }

  return {
    BaseService: MockBaseService,
    Conditional: () => (target: unknown) => target,
    Injectable: () => (target: unknown) => target,
    onPlatform: () => () => true,
    ServicePhase: () => (target: unknown) => target,
    Phase: { WhenReady: 'whenReady' }
  }
})

vi.mock('electron', () => ({
  app: appMock,
  Menu: menuMock,
  shell: shellMock
}))

vi.mock('@main/services/mainWindowNavigation', () => ({
  openSettingsInMainWindow: openSettingsInMainWindowMock
}))


import { AppMenuService } from '../AppMenuService'

const latestTemplate = () => menuMock.buildFromTemplate.mock.calls.at(-1)?.[0] as MenuItemConstructorOptions[]

const REAL_PLATFORM = process.platform

describe('AppMenuService', () => {
  let service: AppMenuService

  beforeEach(() => {
    vi.clearAllMocks()
    // AppMenuService is darwin-only; pin the platform so platform-gated
    // accelerators resolve identically on every CI runner.
    Object.defineProperty(process, 'platform', { value: 'darwin', configurable: true })
    preferenceServiceMock.get.mockReturnValue(undefined)
    service = new AppMenuService()
  })

  afterEach(() => {
    Object.defineProperty(process, 'platform', { value: REAL_PLATFORM, configurable: true })
  })

  it('opens settings from the native app menu', async () => {
    await (service as any).onInit()

    const appSubmenu = latestTemplate().flatMap(
      (item) => (item.submenu as MenuItemConstructorOptions[] | undefined) ?? []
    )
    const settingsItem = appSubmenu.find((item) => item.label === 'Settings')

    settingsItem?.click?.(undefined as never, undefined, undefined as never)

    expect(commandServiceMock.execute).toHaveBeenCalledWith('app.settings.open', undefined)
  })

  it('omits the About page from the application menu', async () => {
    await (service as any).onInit()
    const submenu = latestTemplate()[0].submenu as MenuItemConstructorOptions[]
    expect(submenu.some((item) => item.label?.startsWith('About'))).toBe(false)
  })

  it('uses the native macOS Close Window menu role', async () => {
    await (service as any).onInit()
    const file = latestTemplate()[1].submenu as MenuItemConstructorOptions[]
    expect(file[0]).toMatchObject({ role: 'close', accelerator: undefined })
  })

  it('executes zoom commands for the clicked window', async () => {
    await (service as any).onInit()

    const window = { id: 1 } as BrowserWindow
    const viewSubmenu = latestTemplate().flatMap(
      (item) => (item.submenu as MenuItemConstructorOptions[] | undefined) ?? []
    )
    const zoomInItem = viewSubmenu.find((item) => item.label === 'Zoom In')
    const zoomOutItem = viewSubmenu.find((item) => item.label === 'Zoom Out')
    const zoomResetItem = viewSubmenu.find((item) => item.label === 'Actual Size')

    zoomInItem?.click?.(undefined as never, window, undefined as never)
    zoomOutItem?.click?.(undefined as never, window, undefined as never)
    zoomResetItem?.click?.(undefined as never, window, undefined as never)

    expect(commandServiceMock.execute).toHaveBeenCalledWith('app.zoom.in', window)
    expect(commandServiceMock.execute).toHaveBeenCalledWith('app.zoom.out', window)
    expect(commandServiceMock.execute).toHaveBeenCalledWith('app.zoom.reset', window)
  })
})
