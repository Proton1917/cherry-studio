import { artifactService } from '@data/services/ArtifactService'
import { assistantDataService } from '@data/services/AssistantService'
import { toDataApiError } from '@shared/data/api/errors'
import {
  type ArtifactSchemas,
  type ListArtifactsQuery,
  ListArtifactsQuerySchema
} from '@shared/data/api/schemas/artifacts'
import type { HandlersFor } from '@shared/data/api/types'

function parseQuery(query: unknown): ListArtifactsQuery {
  const parsed = ListArtifactsQuerySchema.safeParse(query ?? {})
  if (!parsed.success) throw toDataApiError(parsed.error)
  return parsed.data
}

export const artifactHandlers: HandlersFor<ArtifactSchemas> = {
  '/assistants/:id/artifacts': {
    GET: async ({ params, query }) => {
      const parsed = parseQuery(query)
      assistantDataService.getById(params.id)
      return artifactService.list(params.id, parsed)
    }
  }
}
