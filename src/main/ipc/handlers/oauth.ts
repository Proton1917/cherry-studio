import { authorizeTokenDanceApiKey } from '@main/services/tokenDanceOAuth'
import type { oauthRequestSchemas } from '@shared/ipc/schemas/oauth'
import type { IpcHandlersFor } from '@shared/ipc/types'

export const oauthHandlers: IpcHandlersFor<typeof oauthRequestSchemas> = {
  'oauth.tokendance.authorize_api_key': () => authorizeTokenDanceApiKey()
}
