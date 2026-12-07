import { resolveRegistryBaseUrl } from '@main/services/ProviderRegistryUpdaterService'

import type { NetworkEndpoint } from './types'

export async function builtinEndpoints(): Promise<readonly NetworkEndpoint[]> {
  return [{ id: 'registry', url: `${await resolveRegistryBaseUrl()}/manifest.json` }]
}
