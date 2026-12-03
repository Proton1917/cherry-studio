import { describe, expect, it, vi } from 'vitest'

const { authorizeTokenDanceApiKeyMock } = vi.hoisted(() => ({
  authorizeTokenDanceApiKeyMock: vi.fn(() => Promise.resolve('td-key'))
}))
vi.mock('@main/services/tokenDanceOAuth', () => ({ authorizeTokenDanceApiKey: authorizeTokenDanceApiKeyMock }))

import { oauthHandlers } from '../oauth'

describe('oauthHandlers', () => {
  it('authorizes a TokenDance API key', async () => {
    await expect(oauthHandlers['oauth.tokendance.authorize_api_key'](undefined, { senderId: null })).resolves.toBe(
      'td-key'
    )
    expect(authorizeTokenDanceApiKeyMock).toHaveBeenCalledOnce()
  })
})
