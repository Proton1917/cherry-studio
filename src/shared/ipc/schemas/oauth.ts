import * as z from 'zod'

import { defineRoute } from '../define'

export const oauthRequestSchemas = {
  'oauth.tokendance.authorize_api_key': defineRoute({ input: z.void(), output: z.string().min(1) })
}
