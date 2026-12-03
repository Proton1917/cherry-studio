import { beforeEach, describe, expect, it, vi } from 'vitest'

const capture = vi.hoisted(() => ({
  getScreenCapturePermissionStatus: vi.fn(),
  requestScreenCapturePermission: vi.fn(),
  openScreenCaptureSettings: vi.fn()
}))

vi.mock('@main/core/platform', () => ({ isMac: true }))
vi.mock('@main/utils/screenCapturePermission', () => capture)

const { screenCapturePermission } = await import('../permission')
const signal = new AbortController().signal
const ctx = { signal, share: <T>(_key: string, factory: (signal: AbortSignal) => Promise<T>) => factory(signal) }

beforeEach(() => {
  vi.clearAllMocks()
  capture.getScreenCapturePermissionStatus.mockReturnValue('authorized')
  capture.requestScreenCapturePermission.mockResolvedValue('authorized')
})

describe('permission-screen-capture', () => {
  it('does not offer a permission prompt for policy restrictions', async () => {
    capture.getScreenCapturePermissionStatus.mockReturnValue('restricted')
    await expect(screenCapturePermission.run(ctx)).resolves.toMatchObject({
      status: 'warn',
      detail: { variant: 'restricted' },
      actions: []
    })
  })
  it('passes until macOS has explicitly denied screen capture', async () => {
    capture.getScreenCapturePermissionStatus.mockReturnValue('not-determined')
    await expect(screenCapturePermission.run(ctx)).resolves.toEqual({ status: 'pass' })
  })

  it('warns and offers a permission request when access is denied', async () => {
    capture.getScreenCapturePermissionStatus.mockReturnValue('denied')
    await expect(screenCapturePermission.run(ctx)).resolves.toMatchObject({
      status: 'warn',
      attribution: 'user-fixable',
      detail: { variant: 'denied' },
      actions: [{ kind: 'fix', fixId: 'request' }]
    })
  })

  it('opens System Settings when macOS will no longer show the permission prompt', async () => {
    capture.requestScreenCapturePermission.mockResolvedValue('denied')
    capture.getScreenCapturePermissionStatus.mockReturnValue('denied')
    await expect(screenCapturePermission.fixes.request(ctx)).resolves.toMatchObject({ status: 'failed' })
    expect(capture.openScreenCaptureSettings).toHaveBeenCalledOnce()
  })
})
