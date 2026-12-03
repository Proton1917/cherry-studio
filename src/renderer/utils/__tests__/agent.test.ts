import { describe, expect, it } from 'vitest'

import { getAgentAvatar, getAgentAvatarFromConfiguration } from '../agent'

describe('agent utilities', () => {
  it('preserves non-blank stored avatars after trimming', () => {
    expect(getAgentAvatar('  🦞  ')).toBe('🦞')
  })

  it('prefers an uploaded image while retaining the configured emoji fallback', () => {
    expect(getAgentAvatarFromConfiguration({ avatar: '🌟' }, 'file:///avatar.webp')).toBe('file:///avatar.webp')
    expect(getAgentAvatarFromConfiguration({ avatar: '🌟' })).toBe('🌟')
  })
})
