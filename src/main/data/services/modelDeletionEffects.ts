import { notifyDataApiDataChange } from '@data/dataApiDataChange'

export function notifyModelsDeleted(uniqueModelIds: readonly string[]): void {
  if (uniqueModelIds.length === 0) return
  notifyDataApiDataChange([{ endpoint: '/models', kind: 'membership', entityIds: [...uniqueModelIds] }])
}
