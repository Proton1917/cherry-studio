import { Archive, BrushCleaning, Edit3, PinIcon, PinOffIcon, Plus, Smile, Tags } from 'lucide-react'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'

import { Tooltip } from '@cherrystudio/ui'
import { usePersistCache } from '@data/hooks/useCache'
import { usePreference } from '@data/hooks/usePreference'
import { loggerService } from '@logger'
import type { ResolvedAction } from '@renderer/components/chat/actions/actionTypes'
import NewConversationIcon from '@renderer/components/icons/NewConversationIcon'
import SidebarShortcutIcon from '@renderer/components/icons/SidebarShortcutIcon'
import {
  ResourceEditDialogHost,
  type ResourceEditDialogTarget
} from '@renderer/components/resourceCatalog/dialogs/edit'
import { dataApiService } from '@renderer/data/DataApiService'
import { useMutation } from '@renderer/data/hooks/useDataApi'
import type { AssistantTopicsSource } from '@renderer/hooks/resourceViewSources'
import { useAssistantMutations, useAssistantsApi } from '@renderer/hooks/useAssistant'
import { useGroupReorder, useGroups } from '@renderer/hooks/useGroups'
import { usePins } from '@renderer/hooks/usePins'
import { useSidebarShortcuts } from '@renderer/hooks/useSidebarShortcuts'
import { mapApiTopicToRendererTopic, useTopicMutations } from '@renderer/hooks/useTopic'
import {
  restoreRecycleBinItems,
  restoreRecycleBinItem,
  showRecycleBinBatchUndo,
  showRecycleBinUndo
} from '@renderer/services/recycleBinFeedback'
import { toast } from '@renderer/services/toast'
import type { Topic } from '@renderer/types/topic'
import { formatErrorMessageWithPrefix } from '@renderer/utils/error'
import {
  createSidebarShortcutTarget,
  getSidebarShortcutResourceIds,
  SIDEBAR_SHORTCUT_PROVIDER_IDS
} from '@renderer/utils/sidebar'
import type { AssistantIconType } from '@shared/data/preference/preferenceTypes'
import { isTrashTargetNotFoundError, isTrashTopicBusyError } from '@shared/ipc/errors/trash'

import {
  buildResolvedIconTypeMenuAction,
  buildResolvedResourceEntityMenuAction,
  renderAssistantEntityIcon,
  ResourceList,
  TopicListOptionsMenu
} from './base'
import { ResourceEntityRail, type ResourceEntityRailItem } from './ResourceEntityRail'
import { type ResourceEntityRailReorderAnchor, useResourceEntityRail } from './useResourceEntityRail'

const logger = loggerService.withContext('AssistantResourceList')

const ASSISTANT_ENTITY_EDIT_ACTION_ID = 'assistant-entity.edit'
const ASSISTANT_ENTITY_TOGGLE_PIN_ACTION_ID = 'assistant-entity.toggle-pin'
const ASSISTANT_ENTITY_CLEAR_TOPICS_ACTION_ID = 'assistant-entity.clear-topics'
const ASSISTANT_ENTITY_TOGGLE_GROUPING_ACTION_ID = 'assistant-entity.toggle-grouping'
const ASSISTANT_ENTITY_ICON_TYPE_ACTION_ID = 'assistant-entity.icon-type'
const ASSISTANT_ENTITY_ARCHIVE_ACTION_ID = 'assistant-entity.archive'
const ASSISTANT_ENTITY_TOGGLE_SIDEBAR_ACTION_ID = 'assistant-entity.toggle-sidebar'
const UNLINKED_ASSISTANT_ENTITY_ID = 'assistant-entity:unlinked'

type AssistantResourceListProps = {
  activeAssistantId?: string | null
  activeTopicId?: string | null
  dataEnabled?: boolean
  historyRecordsActive?: boolean
  manageAssistantsActive?: boolean
  assistantTopicsSource: AssistantTopicsSource
  onAddAssistant?: () => void | Promise<void>
  onOpenHistoryRecords?: () => void
  onManageAssistants?: () => void | Promise<void>
  onSelectTopic: (topic: Topic) => void | boolean
  onClearActiveTopic: () => void
  onSelectedAssistantClick?: () => void | Promise<void>
  onCreateTopic: (assistantId: string | null) => Promise<Topic | null>
  /**
   * Called after the currently-active assistant is deleted so the classic-layout page
   * can settle (select the latest remaining topic / fall back). This is the old
   * layout's reset and is distinct from `onCreateTopic`.
   */
  onActiveAssistantDeleted?: (assistantId: string) => void | Promise<void>
}

export function AssistantResourceList({
  activeAssistantId,
  dataEnabled = true,
  historyRecordsActive = false,
  manageAssistantsActive = false,
  assistantTopicsSource,
  onAddAssistant,
  onOpenHistoryRecords,
  onManageAssistants,
  onSelectTopic,
  onClearActiveTopic,
  onSelectedAssistantClick,
  onCreateTopic
}: AssistantResourceListProps) {
  const { t } = useTranslation()
  const [assistantSortType, setAssistantSortType] = usePreference('assistant.tab.sort_type')
  const [assistantIconType, setAssistantIconType] = usePreference('assistant.icon_type')
  const [defaultModelId] = usePreference('chat.default_model_id')
  const [topicDisplayMode, setTopicDisplayMode] = usePreference('topic.tab.display_mode')
  const [collapsedGroupIds, setCollapsedGroupIds] = usePersistCache('ui.assistant.entity_rail.expansion')
  // Keep the persisted legacy token (`tags`) for preference compatibility; runtime grouping uses Group rows.
  const isGroupGrouping = assistantSortType === 'tags'
  const {
    assistants,
    hasLoaded: hasAssistantsLoaded,
    isLoading: isAssistantsLoading,
    error: assistantsError,
    refetch: refreshAssistants
  } = useAssistantsApi()
  const {
    groups: assistantGroups,
    isLoading: isAssistantGroupsLoading,
    error: assistantGroupsError
  } = useGroups('assistant', { enabled: dataEnabled && isGroupGrouping })
  const { reorderGroup: reorderAssistantGroup } = useGroupReorder()
  const {
    topics: apiTopics,
    rendererTopics,
    isLoadingAll: isTopicsLoadingAll,
    isFullyLoaded: isTopicsFullyLoaded,
    isRefreshing: isTopicsRefreshing,
    error: topicsError,
    loadLatestTopic
  } = assistantTopicsSource
  const { isLoading: isTopicPinsLoading, pinnedIds: topicPinnedIds } = usePins('topic', { enabled: dataEnabled })
  const {
    isLoading: isAssistantPinsLoading,
    isMutating: isAssistantPinsMutating,
    isRefreshing: isAssistantPinsRefreshing,
    pinnedIds: assistantPinnedIds,
    togglePin: toggleAssistantPin
  } = usePins('assistant', { enabled: dataEnabled })
  const { deleteAssistant, restoreAssistant } = useAssistantMutations()
  const { deleteTopicsByAssistantId, refreshTopics, restoreTopic } = useTopicMutations()
  const topicPinnedIdSet = useMemo(() => new Set(topicPinnedIds), [topicPinnedIds])
  const [deletingAssistantId, setDeletingAssistantId] = useState<string | null>(null)
  const [clearingTopicsAssistantId, setClearingTopicsAssistantId] = useState<string | null>(null)
  const [editDialogTarget, setEditDialogTarget] = useState<ResourceEditDialogTarget | null>(null)
  const assistantPinnedIdSet = useMemo(() => new Set(assistantPinnedIds), [assistantPinnedIds])
  const assistantIdSet = useMemo(() => new Set(assistants.map((assistant) => assistant.id)), [assistants])
  const {
    shortcuts: sidebarShortcuts,
    setPinned: setSidebarShortcutPinned,
    remove: removeSidebarShortcut
  } = useSidebarShortcuts()
  const sidebarAssistantFavoriteIdSet = useMemo(
    () => getSidebarShortcutResourceIds(sidebarShortcuts, SIDEBAR_SHORTCUT_PROVIDER_IDS.ASSISTANT),
    [sidebarShortcuts]
  )
  const assistantGroupById = useMemo(
    () => new Map(assistantGroups.map((group) => [group.id, group] as const)),
    [assistantGroups]
  )
  const isAssistantPinActionDisabled = isAssistantPinsLoading || isAssistantPinsRefreshing || isAssistantPinsMutating
  // The shared mapped list carries `pinned: false`, so only pinned rows need a copy.
  const topics = useMemo(
    () => rendererTopics.map((topic) => (topicPinnedIdSet.has(topic.id) ? { ...topic, pinned: true } : topic)),
    [rendererTopics, topicPinnedIdSet]
  )
  const topicsRef = useRef(topics)
  const assistantsRef = useRef(assistants)
  const assistantArchiveLock = useRef(false)
  useEffect(() => {
    topicsRef.current = topics
  }, [topics])
  assistantsRef.current = assistants

  const createTopicForAssistant = useCallback(
    (assistantId: string) => {
      if (assistantId === UNLINKED_ASSISTANT_ENTITY_ID) return Promise.resolve(null)
      return onCreateTopic(assistantId)
    },
    [onCreateTopic]
  )
  const handleActivationError = useCallback(
    (error: unknown) => {
      logger.error('Failed to activate assistant resource from classic-layout rail', { error })
      toast.error(formatErrorMessageWithPrefix(error, t('common.error')))
    },
    [t]
  )
  const handleCreateTopic = useCallback(
    async (assistantId: string) => {
      try {
        const topic = await createTopicForAssistant(assistantId)
        if (topic) onSelectTopic(topic)
      } catch (error) {
        handleActivationError(error)
      }
    },
    [createTopicForAssistant, handleActivationError, onSelectTopic]
  )
  const getAssistantEntityId = useCallback(
    (assistantId: string | null | undefined) =>
      assistantId && (!hasAssistantsLoaded || assistantIdSet.has(assistantId))
        ? assistantId
        : UNLINKED_ASSISTANT_ENTITY_ID,
    [assistantIdSet, hasAssistantsLoaded]
  )
  const hasUnlinkedAssistantTopics = useMemo(
    () => apiTopics.some((topic) => getAssistantEntityId(topic.assistantId) === UNLINKED_ASSISTANT_ENTITY_ID),
    [apiTopics, getAssistantEntityId]
  )
  const entities = useMemo<ResourceEntityRailItem[]>(() => {
    const unlinkedAssistantEntity: ResourceEntityRailItem[] = hasUnlinkedAssistantTopics
      ? [
          {
            id: UNLINKED_ASSISTANT_ENTITY_ID,
            name: t('chat.topics.group.unknown_assistant'),
            tooltip: t('chat.topics.group.unknown_assistant_tip'),
            reorderable: false
            // No "new topic" action: this is only a display bucket for topics whose
            // assistant is absent or no longer available.
          }
        ]
      : []

    return [
      ...assistants.map((assistant) => {
        const group = assistant.groupId ? assistantGroupById.get(assistant.groupId) : undefined
        const icon = renderAssistantEntityIcon(
          assistantIconType,
          {
            emoji: assistant.emoji,
            avatarSrc: assistant.avatarSrc,
            modelId: assistant.modelId,
            modelName: assistant.modelName
          },
          defaultModelId
        )

        return {
          id: assistant.id,
          name: assistant.name,
          orderKey: assistant.orderKey,
          pinned: assistantPinnedIdSet.has(assistant.id),
          groupId: group?.id,
          groupName: group?.name,
          groupOrderKey: group?.orderKey,
          icon,
          trailingAction: (
            <Tooltip title={t('chat.conversation.new')} delay={500}>
              <ResourceList.GroupHeaderActionButton
                type="button"
                aria-label={t('chat.conversation.new')}
                onClick={() => {
                  void handleCreateTopic(assistant.id)
                }}>
                <NewConversationIcon className="block" />
              </ResourceList.GroupHeaderActionButton>
            </Tooltip>
          )
        }
      }),
      ...unlinkedAssistantEntity
    ]
  }, [
    assistantGroupById,
    assistantIconType,
    assistants,
    assistantPinnedIdSet,
    defaultModelId,
    handleCreateTopic,
    hasUnlinkedAssistantTopics,
    t
  ])

  const loadLatestTopicForAssistant = useCallback(
    async (assistantId: string) => {
      const topic = await loadLatestTopic(assistantId === UNLINKED_ASSISTANT_ENTITY_ID ? null : assistantId)
      return topic ? mapApiTopicToRendererTopic(topic) : null
    },
    [loadLatestTopic]
  )
  const activeAssistantEntityId = getAssistantEntityId(activeAssistantId)
  const { trigger: reorderAssistantOrder } = useMutation('PATCH', '/assistants/:id/order', { refresh: ['/assistants'] })
  const reorderAssistant = useCallback(
    async (assistantId: string, anchor: ResourceEntityRailReorderAnchor) => {
      if (assistantId === UNLINKED_ASSISTANT_ENTITY_ID) return

      await reorderAssistantOrder({ params: { id: assistantId }, body: anchor })
    },
    [reorderAssistantOrder]
  )
  const handleReorderError = useCallback(
    (error: unknown) => {
      logger.error('Failed to reorder assistant classic-layout rail', { error })
      toast.error(formatErrorMessageWithPrefix(error, t('assistants.reorder.error.failed')))
    },
    [t]
  )
  const handleGroupReorder = useCallback(
    async (groupId: string, anchor: ResourceEntityRailReorderAnchor) => {
      try {
        await reorderAssistantGroup(groupId, anchor)
      } catch (error) {
        logger.error('Failed to reorder assistant groups in classic-layout rail', { groupId, error })
        toast.error(formatErrorMessageWithPrefix(error, t('assistants.reorder.error.failed')))
      }
    },
    [reorderAssistantGroup, t]
  )

  const { items, listStatus, selectedId, handleSelect, handleReorder } = useResourceEntityRail({
    entities,
    activeEntityId: activeAssistantEntityId,
    isLoading:
      isAssistantsLoading ||
      (isGroupGrouping && isAssistantGroupsLoading) ||
      isTopicsLoadingAll ||
      !isTopicsFullyLoaded ||
      isTopicPinsLoading,
    isError: !!(assistantsError || (isGroupGrouping && assistantGroupsError) || topicsError),
    onPickResource: onSelectTopic,
    loadResourceForEntity: loadLatestTopicForAssistant,
    onCreateResource: createTopicForAssistant,
    onActivationError: handleActivationError,
    reorder: reorderAssistant,
    refetchEntities: refreshAssistants,
    onReorderError: handleReorderError
  })

  const openAssistantEditor = useCallback((assistantId: string) => {
    setEditDialogTarget({ kind: 'assistant', id: assistantId })
  }, [])

  const handleToggleAssistantPin = useCallback(
    async (assistantId: string) => {
      if (isAssistantPinActionDisabled) return

      try {
        await toggleAssistantPin(assistantId)
        await refreshAssistants()
      } catch (err) {
        logger.error('Failed to toggle assistant pin from classic-layout rail', { assistantId, err })
        toast.error(t('common.error'))
      }
    },
    [isAssistantPinActionDisabled, refreshAssistants, t, toggleAssistantPin]
  )

  const handleClearAssistantTopics = useCallback(
    async (assistantId: string) => {
      if (clearingTopicsAssistantId || deletingAssistantId) return

      const targetTopics = topicsRef.current.filter((topic) => topic.assistantId === assistantId)
      if (targetTopics.length === 0) return

      setClearingTopicsAssistantId(assistantId)
      try {
        const result = await deleteTopicsByAssistantId(assistantId)
        if (result.deletedIds.length === 0) {
          await refreshTopics().catch((err) => {
            logger.warn('Failed to refresh Topics after stale clear from classic-layout rail', { assistantId, err })
          })
          toast.info(t('recycle_bin.already_moved'))
          return
        }

        const deletedIds = [...result.deletedIds]
        showRecycleBinBatchUndo({
          itemCount: deletedIds.length,
          onUndo: () =>
            restoreRecycleBinItems({
              ids: deletedIds,
              restore: restoreTopic,
              getActive: (id) => dataApiService.get(`/topics/${id}`),
              refresh: refreshTopics
            })
        })

        try {
          await refreshTopics()
        } catch (err) {
          logger.warn('Failed to refresh Topics after clear from classic-layout rail', { assistantId, err })
        }
        if (activeAssistantId === assistantId) {
          try {
            const nextTopic = await loadLatestTopic()
            if (nextTopic) onSelectTopic(mapApiTopicToRendererTopic(nextTopic))
            else onClearActiveTopic()
          } catch (err) {
            logger.warn('Failed to reconcile active Topic after clear from classic-layout rail', { assistantId, err })
          }
        }
      } catch (err) {
        logger.error('Failed to clear assistant topics from classic-layout rail', { assistantId, err })
        if (isTrashTopicBusyError(err)) toast.info(t('recycle_bin.move.blocked_generation'))
        else if (isTrashTargetNotFoundError(err)) toast.info(t('recycle_bin.already_moved'))
        else toast.error(t('chat.topics.manage.delete.error'))
      } finally {
        setClearingTopicsAssistantId(null)
      }
    },
    [
      clearingTopicsAssistantId,
      deleteTopicsByAssistantId,
      deletingAssistantId,
      activeAssistantId,
      loadLatestTopic,
      onClearActiveTopic,
      onSelectTopic,
      refreshTopics,
      restoreTopic,
      t
    ]
  )

  const refreshAfterRestore = useCallback(async () => {
    const outcomes = await Promise.allSettled([refreshAssistants(), refreshTopics()])
    for (const outcome of outcomes) {
      if (outcome.status === 'rejected') {
        logger.warn('Failed to refresh Assistant resources after restore from classic-layout rail', {
          err: outcome.reason
        })
      }
    }
  }, [refreshAssistants, refreshTopics])

  const archiveAssistant = useCallback(
    async (assistantId: string) => {
      const assistant = assistantsRef.current.find((item) => item.id === assistantId)
      if (!assistant || assistantArchiveLock.current) return
      assistantArchiveLock.current = true
      setDeletingAssistantId(assistantId)
      try {
        await deleteAssistant(assistantId, { deleteTopics: false })
        showRecycleBinUndo({
          itemName: assistant.name,
          onUndo: () =>
            restoreRecycleBinItem({
              id: assistantId,
              restore: restoreAssistant,
              getActive: (id) => dataApiService.get(`/assistants/${id}`),
              refresh: refreshAfterRestore
            })
        })
        await refreshAfterRestore()
      } catch (err) {
        if (isTrashTargetNotFoundError(err)) toast.info(t('recycle_bin.already_moved'))
        else toast.error(formatErrorMessageWithPrefix(err, t('common.error')))
      } finally {
        assistantArchiveLock.current = false
        setDeletingAssistantId(null)
      }
    },
    [deleteAssistant, refreshAfterRestore, restoreAssistant, t]
  )

  const getContextMenuActions = useCallback(
    (item: ResourceEntityRailItem): ResolvedAction[] => {
      if (item.id === UNLINKED_ASSISTANT_ENTITY_ID) return []

      const pinned = assistantPinnedIdSet.has(item.id)
      const sidebarPinned = sidebarAssistantFavoriteIdSet.has(item.id)

      return [
        buildResolvedResourceEntityMenuAction({
          id: ASSISTANT_ENTITY_EDIT_ACTION_ID,
          label: t('assistants.edit.title'),
          icon: <Edit3 size={14} />,
          order: 10
        }),
        buildResolvedResourceEntityMenuAction({
          id: ASSISTANT_ENTITY_TOGGLE_PIN_ACTION_ID,
          label: pinned ? t('assistants.unpin.title') : t('assistants.pin.title'),
          icon: pinned ? <PinOffIcon size={14} /> : <PinIcon size={14} />,
          order: 20,
          availability: { visible: true, enabled: !isAssistantPinActionDisabled }
        }),
        buildResolvedResourceEntityMenuAction({
          id: ASSISTANT_ENTITY_TOGGLE_SIDEBAR_ACTION_ID,
          label: sidebarPinned ? t('launchpad.unpin_from_sidebar') : t('launchpad.pin_to_sidebar'),
          icon: <SidebarShortcutIcon size={14} pinned={sidebarPinned} />,
          order: 22
        }),
        buildResolvedResourceEntityMenuAction({
          id: ASSISTANT_ENTITY_CLEAR_TOPICS_ACTION_ID,
          label: t('assistants.clear.menu_title'),
          icon: <BrushCleaning size={14} />,
          order: 25,
          availability: { visible: true, enabled: !clearingTopicsAssistantId && !deletingAssistantId }
        }),
        buildResolvedIconTypeMenuAction(
          ASSISTANT_ENTITY_ICON_TYPE_ACTION_ID,
          t('assistants.icon.type'),
          <Smile size={14} />,
          30,
          assistantIconType,
          t
        ),
        buildResolvedResourceEntityMenuAction({
          id: ASSISTANT_ENTITY_TOGGLE_GROUPING_ACTION_ID,
          label: isGroupGrouping ? t('assistants.groups.ungroup') : t('assistants.groups.group_by'),
          icon: <Tags size={14} />,
          order: 35
        }),
        buildResolvedResourceEntityMenuAction({
          id: ASSISTANT_ENTITY_ARCHIVE_ACTION_ID,
          label: t('common.archive'),
          icon: <Archive size={14} />,
          group: 'danger',
          order: 30,
          availability: { visible: true, enabled: deletingAssistantId === null }
        })
      ]
    },
    [
      assistantIconType,
      assistantPinnedIdSet,
      clearingTopicsAssistantId,
      deletingAssistantId,
      isAssistantPinActionDisabled,
      isGroupGrouping,
      sidebarAssistantFavoriteIdSet,
      t
    ]
  )

  const handleContextMenuAction = useCallback(
    (item: ResourceEntityRailItem, action: ResolvedAction) => {
      if (action.id === ASSISTANT_ENTITY_EDIT_ACTION_ID) {
        openAssistantEditor(item.id)
        return
      }
      if (action.id === ASSISTANT_ENTITY_TOGGLE_PIN_ACTION_ID) {
        void handleToggleAssistantPin(item.id)
        return
      }
      if (action.id === ASSISTANT_ENTITY_TOGGLE_SIDEBAR_ACTION_ID) {
        const target = createSidebarShortcutTarget(SIDEBAR_SHORTCUT_PROVIDER_IDS.ASSISTANT, item.id)
        if (sidebarAssistantFavoriteIdSet.has(item.id)) removeSidebarShortcut(target)
        else setSidebarShortcutPinned(target, true, item.name)
        return
      }
      if (action.id === ASSISTANT_ENTITY_CLEAR_TOPICS_ACTION_ID) {
        void handleClearAssistantTopics(item.id)
        return
      }
      if (action.id === ASSISTANT_ENTITY_TOGGLE_GROUPING_ACTION_ID) {
        void setAssistantSortType(isGroupGrouping ? 'list' : 'tags')
        return
      }
      if (action.id.startsWith(`${ASSISTANT_ENTITY_ICON_TYPE_ACTION_ID}.`)) {
        void setAssistantIconType(action.id.slice(ASSISTANT_ENTITY_ICON_TYPE_ACTION_ID.length + 1) as AssistantIconType)
        return
      }
      if (action.id === ASSISTANT_ENTITY_ARCHIVE_ACTION_ID) {
        void archiveAssistant(item.id)
        return
      }
    },
    [
      archiveAssistant,
      handleClearAssistantTopics,
      handleToggleAssistantPin,
      isGroupGrouping,
      openAssistantEditor,
      removeSidebarShortcut,
      setAssistantIconType,
      setAssistantSortType,
      sidebarAssistantFavoriteIdSet,
      setSidebarShortcutPinned
    ]
  )

  return (
    <>
      <ResourceEntityRail
        active={dataEnabled}
        variant="assistant"
        items={items.map((item) =>
          item.id === UNLINKED_ASSISTANT_ENTITY_ID
            ? item
            : {
                ...item,
                trailingAction: (
                  <>
                    <Tooltip title={t('common.archive')} delay={350}>
                      <ResourceList.GroupHeaderActionButton
                        type="button"
                        aria-label={t('common.archive')}
                        onClick={(event) => {
                          event.stopPropagation()
                          void archiveAssistant(item.id)
                        }}>
                        <Archive size={14} />
                      </ResourceList.GroupHeaderActionButton>
                    </Tooltip>
                    {item.trailingAction}
                  </>
                )
              }
        )}
        selectedId={selectedId}
        selectedClickId={manageAssistantsActive ? null : activeAssistantEntityId}
        selectionSuppressed={manageAssistantsActive || historyRecordsActive}
        status={listStatus}
        ariaLabel={t('assistants.abbr')}
        defaultGroupLabel={t('assistants.abbr')}
        groupByGroup={isGroupGrouping}
        collapsedState={collapsedGroupIds}
        addIcon={<Plus />}
        addLabel={t('chat.add.assistant.title')}
        onAdd={onAddAssistant ?? (() => handleCreateTopic(UNLINKED_ASSISTANT_ENTITY_ID))}
        headerActions={
          <TopicListOptionsMenu
            historyRecordsActive={historyRecordsActive}
            manageAssistantsActive={manageAssistantsActive}
            mode={topicDisplayMode}
            onChange={(nextMode) => void setTopicDisplayMode(nextMode)}
            onManageAssistants={onManageAssistants}
            onOpenHistoryRecords={onOpenHistoryRecords}
          />
        }
        onSelect={handleSelect}
        onSelectedClick={() => void onSelectedAssistantClick?.()}
        onCollapsedStateChange={setCollapsedGroupIds}
        onReorder={isGroupGrouping ? undefined : handleReorder}
        onGroupReorder={isGroupGrouping ? handleGroupReorder : undefined}
        reorderEnabled={isTopicsFullyLoaded && !isTopicsLoadingAll && !isTopicsRefreshing}
        getContextMenuActions={getContextMenuActions}
        onContextMenuAction={handleContextMenuAction}
      />
      <ResourceEditDialogHost
        target={editDialogTarget}
        onOpenChange={(open) => {
          if (!open) setEditDialogTarget(null)
        }}
      />
    </>
  )
}
