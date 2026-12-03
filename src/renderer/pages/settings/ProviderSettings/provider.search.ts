import type { SettingsSearchEntry } from '../settingsSearch/types'

// Indexed rows = the provider detail column, which always mounts for the
// selected provider (persisted last selection, else the first visible one).
// The login-flow entries carry providerId so the jump selects the provider
// via ?id= and flashes its auth section (setting-provider-auth-<id>, rendered
// by AuthConnectionSlotsLayout). Registry meta can still hide the key/host
// fields per provider — declared exception: the focus scroll gives up
// silently by design and the jump still lands on the page.
export const route = '/settings/provider'

export const entries: SettingsSearchEntry[] = [
  {
    anchorId: 'api-key',
    titleKey: 'settings.provider.api_key.label',
    aliases: ['api key', 'key', 'secret']
  },
  {
    anchorId: 'api-host',
    titleKey: 'settings.provider.api_host',
    aliases: ['endpoint', 'base url', '端点', '接口地址']
  },
  {
    anchorId: 'model-list',
    titleKey: 'settings.models.list_title'
  }
]
