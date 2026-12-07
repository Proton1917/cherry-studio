import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'

import { SidebarIcon } from '@renderer/components/app/sidebarIcons'
import type { Tab } from '@renderer/hooks/tab'

import { TabIcon } from '../TabIcon'

vi.unmock('@cherrystudio/ui')

class TestImage {
  complete = true
  naturalWidth = 0
  addEventListener() {}
  removeEventListener() {}
  set src(value: string) {
    this.naturalWidth = value.includes('/working') ? 16 : 0
  }
}

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

it('uses the same glyph for the gateway tab and Launchpad tile', () => {
  const tab: Tab = { id: 'gateway', type: 'route', url: '/app/api-gateway', title: 'Unified Gateway' }
  const tabIcon = render(<TabIcon tab={tab} size={16} />)
  const tileIcon = render(<SidebarIcon icon="api_gateway" size={36} />)

  // Compare the decorative glyphs because a chat fallback has the same tab label.
  const tilePath = tileIcon.container.querySelector('svg path')?.getAttribute('d')
  expect(tilePath).toBeTruthy()
  expect(tabIcon.container.querySelector('svg path')).toHaveAttribute('d', tilePath)
})

it('shows the website favicon and falls back to a globe when it is missing or fails to load', () => {
  vi.stubGlobal('Image', TestImage)
  const tab: Tab = { id: 'browser', type: 'route', url: '/app/browser?url=https://example.com', title: 'Example' }
  const view = render(<TabIcon tab={tab} size={16} />)
  // The decorative icon has no accessible name; the globe glyph is the visual fallback contract.
  const globe = () => view.container.querySelector('svg.lucide-globe')
  expect(globe()).toBeInTheDocument()
  view.rerender(<TabIcon tab={{ ...tab, icon: 'https://example.com/working.ico' }} size={16} />)
  expect(screen.getByRole('presentation')).toHaveAttribute('src', 'https://example.com/working.ico')
  expect(globe()).not.toBeInTheDocument()
  view.rerender(<TabIcon tab={{ ...tab, icon: 'https://example.com/broken.ico' }} size={16} />)
  expect(globe()).toBeInTheDocument()
  expect(screen.queryByRole('presentation')).not.toBeInTheDocument()
  view.rerender(<TabIcon tab={{ ...tab, icon: 'https://another.test/working.png' }} size={16} />)
  expect(screen.getByRole('presentation')).toHaveAttribute('src', 'https://another.test/working.png')
  expect(globe()).not.toBeInTheDocument()
})

// Catches avatars or emoji resurfacing in a chat tab after assistant avatars were retired.
it('shows the chat glyph for a chat tab even when an old avatar or emoji was stored', () => {
  for (const icon of ['emoji:🦊', 'file:///avatar.png']) {
    const view = render(
      <TabIcon tab={{ id: 'chat', type: 'route', url: '/app/chat', title: 'Chat', icon }} size={16} />
    )
    expect(view.queryByText('🦊')).toBeNull()
    expect(view.container.querySelector('img')).toBeNull()
    expect(view.container.querySelector('svg')).toBeInTheDocument()
    view.unmount()
  }
})
