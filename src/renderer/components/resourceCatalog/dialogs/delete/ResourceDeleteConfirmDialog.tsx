import type { FC } from 'react'
import { useCallback, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'

import { ConfirmDialog } from '@cherrystudio/ui'
import { loggerService } from '@logger'
import { DeleteConversationOwnerConfirmDialog } from '@renderer/components/chat/DeleteConversationOwnerConfirmDialog'
import { dataApiService } from '@renderer/data/DataApiService'
import { useInvalidateCache, useMutation } from '@renderer/data/hooks/useDataApi'
import { useAssistantMutationsById, usePromptMutationsById } from '@renderer/hooks/resourceCatalog'
import { useCloseConversationTabs } from '@renderer/hooks/tab'
import { useExitPresence } from '@renderer/hooks/useExitPresence'
import { restoreRecycleBinUndoGroup, showRecycleBinUndo } from '@renderer/services/recycleBinFeedback'
import { toast } from '@renderer/services/toast'
import type { ResourceItem } from '@renderer/types/resourceCatalog'
import { isTrashTargetNotFoundError, isTrashTopicBusyError } from '@shared/ipc/errors/trash'

const logger = loggerService.withContext('ResourceDeleteConfirmDialog')

interface Props {
  resource: ResourceItem | null
  onClose: () => void
}

/**
 * Delete confirmation for library resources. Dispatches the destructive
 * action by `resource.type` — assistants and agents go through their
 * domain owner, while skills retain their IPC-backed uninstall behavior.
 */
export const ResourceDeleteConfirmDialog: FC<Props> = ({ resource, onClose }) => {
  const { value: retainedResource } = useExitPresence(resource)
  if (!retainedResource) return null
  return (
    <DeleteDialogBody
      key={`${retainedResource.type}:${retainedResource.id}`}
      resource={retainedResource}
      open={resource !== null}
      onClose={onClose}
    />
  )
}

const DeleteDialogBody: FC<{ resource: ResourceItem; open: boolean; onClose: () => void }> = ({
  resource,
  open,
  onClose
}) => {
  if (resource.type === 'assistant') return <AssistantDeleteDialog resource={resource} open={open} onClose={onClose} />
  return resource.type === 'prompt' ? <PromptDeleteDialog resource={resource} open={open} onClose={onClose} /> : null
}

const AssistantDeleteDialog: FC<{
  resource: Extract<ResourceItem, { type: 'assistant' }>
  open: boolean
  onClose: () => void
}> = ({ resource, open, onClose }) => {
  const { t } = useTranslation()
  const { deleteAssistant } = useAssistantMutationsById(resource.id)
  const invalidate = useInvalidateCache()
  const closeConversationTabs = useCloseConversationTabs()
  const { trigger: restoreAssistant } = useMutation('POST', '/assistants/:id/restore', {
    refresh: ['/assistants', '/assistants/*']
  })
  const { trigger: restoreTopic } = useMutation('POST', '/topics/:id/restore', { refresh: ['/topics'] })
  const refreshAffected = useCallback(async () => {
    const outcomes = await Promise.allSettled(['/assistants', '/assistants/*', '/topics'].map((key) => invalidate(key)))
    for (const outcome of outcomes) {
      if (outcome.status === 'rejected') {
        logger.warn('Failed to refresh Assistant resources after catalog deletion', { err: outcome.reason })
      }
    }
  }, [invalidate])
  const onDelete = useCallback(
    async (deleteTopics: boolean) => {
      let deletedTopicIds: string[] = []
      try {
        const result = await deleteAssistant({ deleteTopics })
        await refreshAffected()
        if (!result.deleted) {
          toast.info(t('recycle_bin.already_moved'))
          return
        }
        deletedTopicIds = result.deletedTopicIds ?? []
        if (deletedTopicIds.length > 0) closeConversationTabs('assistants', deletedTopicIds)
      } catch (error) {
        if (!isTrashTargetNotFoundError(error)) throw error
        await refreshAffected()
        toast.info(t('recycle_bin.already_moved'))
        return
      }

      showRecycleBinUndo({
        itemName: resource.name,
        onUndo: () =>
          restoreRecycleBinUndoGroup({
            primary: {
              id: resource.id,
              restore: (id) => restoreAssistant({ params: { id } }),
              getActive: (id) => dataApiService.get(`/assistants/${id}`)
            },
            related: {
              ids: deletedTopicIds,
              restore: (id) => restoreTopic({ params: { id } }),
              getActive: (id) => dataApiService.get(`/topics/${id}`)
            },
            refresh: refreshAffected
          })
      })
    },
    [
      closeConversationTabs,
      deleteAssistant,
      refreshAffected,
      resource.id,
      resource.name,
      restoreAssistant,
      restoreTopic,
      t
    ]
  )

  return <ConversationOwnerDeleteDialogContent resource={resource} open={open} onClose={onClose} onDelete={onDelete} />
}

const PromptDeleteDialog: FC<{
  resource: Extract<ResourceItem, { type: 'prompt' }>
  open: boolean
  onClose: () => void
}> = ({ resource, open, onClose }) => {
  const { deletePrompt } = usePromptMutationsById(resource.id)
  return <DeleteDialogContent open={open} onClose={onClose} onDelete={deletePrompt} />
}

const DeleteDialogContent: FC<{
  onClose: () => void
  onDelete: () => Promise<void>
  open: boolean
}> = ({ open, onClose, onDelete }) => {
  const { t } = useTranslation()
  const [pending, setPending] = useState(false)

  const handleConfirm = useCallback(async () => {
    setPending(true)
    try {
      await onDelete()
    } catch (error) {
      toast.error(error instanceof Error ? error.message : t('common.delete_failed'))
      throw error
    } finally {
      setPending(false)
    }
  }, [onDelete, t])

  const title = t('settings.prompts.delete')
  const description = t('settings.prompts.deleteConfirm')
  const confirmText = t('common.delete')

  return (
    <ConfirmDialog
      open={open}
      onOpenChange={(open) => {
        if (!open && !pending) onClose()
      }}
      title={title}
      description={description}
      confirmText={confirmText}
      cancelText={t('common.cancel')}
      destructive
      confirmLoading={pending}
      onConfirm={handleConfirm}
    />
  )
}

const ConversationOwnerDeleteDialogContent: FC<{
  resource: Extract<ResourceItem, { type: 'agent' | 'assistant' }>
  onClose: () => void
  onDelete: (deleteChildren: boolean) => Promise<void>
  open: boolean
}> = ({ resource, open, onClose, onDelete }) => {
  const { t } = useTranslation()
  const [pending, setPending] = useState(false)
  const completedRef = useRef(false)

  const handleConfirm = useCallback(
    async (deleteChildren: boolean) => {
      setPending(true)
      try {
        await onDelete(deleteChildren)
        completedRef.current = true
        onClose()
      } catch (error) {
        if (isTrashTopicBusyError(error)) toast.info(t('recycle_bin.move.blocked_generation'))
        else toast.error(error instanceof Error ? error.message : t('common.delete_failed'))
        throw error
      } finally {
        setPending(false)
      }
    },
    [onClose, onDelete, t]
  )

  return (
    <DeleteConversationOwnerConfirmDialog
      key={`${resource.type}:${resource.id}`}
      type={resource.type}

      open={open}
      pending={pending}
      onOpenChange={(open) => {
        if (!open && !pending && !completedRef.current) onClose()
      }}
      onConfirm={handleConfirm}
    />
  )
}
