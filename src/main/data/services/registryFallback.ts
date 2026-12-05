import type { RegistryCatalog } from '@cherrystudio/provider-registry'
import {
  readModelRegistry,
  readProviderModelRegistry,
  readProviderRegistry
} from '@cherrystudio/provider-registry/node'

import modelsPath from '../../../../packages/provider-registry/data/models.json?asset'
import providerModelsPath from '../../../../packages/provider-registry/data/provider-models.json?asset'
import providersPath from '../../../../packages/provider-registry/data/providers.json?asset'

export const registryFallback: RegistryCatalog = {
  get models() {
    return readModelRegistry(modelsPath)
  },
  get providers() {
    return readProviderRegistry(providersPath)
  },
  get providerModels() {
    return readProviderModelRegistry(providerModelsPath)
  }
}
