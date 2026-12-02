const RETIRED_PROVIDER_IDS = new Set([
  'cephalon',
  'cherryai',
  'cherryai-subscription',
  'cherryin',
  'github',
  'hunyuan',
  'tencent-cloud-ti',
  'tokenflux',
  'yi'
])

export function isRetiredProvider(providerId: string | null | undefined, presetProviderId?: string | null): boolean {
  return (
    (providerId != null && RETIRED_PROVIDER_IDS.has(providerId)) ||
    (presetProviderId != null && RETIRED_PROVIDER_IDS.has(presetProviderId))
  )
}
