import { MockUseCacheUtils } from '@test-mocks/renderer/useCache'
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import type { ComponentProps, ReactNode } from 'react'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import type * as CherryStudioUi from '@cherrystudio/ui'
import type { ResolvedAction } from '@renderer/components/chat/actions/actionTypes'
import type { ResourceEntityRailItem } from '@renderer/components/chat/resourceList/ResourceEntityRail'
import type { AssistantTopicsSource } from '@renderer/hooks/resourceViewSources'
import { popup } from '@renderer/services/popup'
import type * as RecycleBinFeedback from '@renderer/services/recycleBinFeedback'
import { toast } from '@renderer/services/toast'
import { DataApiErrorFactory } from '@shared/data/api/errors'
import { createSidebarShortcutId, type SidebarShortcutTarget } from '@shared/data/preference/preferenceTypes'
import { getDefaultValue } from '@shared/data/preference/preferenceUtils'
import { IpcError } from '@shared/ipc/errors/IpcError'
import { trashErrorCodes } from '@shared/ipc/errors/trash'

import { AssistantResourceList } from '../AssistantResourceList'

const assistantDataMocks = vi.hoisted(() => ({
  avatarSrc: undefined as string | undefined,
  assistants: [
    {
      id: 'assistant-1',
      name: 'Assistant 1',
      orderKey: 'a',
      emoji: 'A',
      modelId: 'openai::gpt-4o',
      modelName: 'GPT-4o'
    },
    {
      id: 'assistant-2',
      name: 'Assistant 2',
      orderKey: 'b',
      emoji: 'B',
      modelId: 'openai::gpt-4o',
      modelName: 'GPT-4o'
    }
  ],
  deleteTopicsByAssistantId: vi.fn(),
  deleteAssistant: vi.fn(),
  pinnedIds: [] as string[],
  restoreAssistant: vi.fn(),
  restoreTopic: vi.fn(),
  refreshTopics: vi.fn(),
  refetchAssistants: vi.fn(),
  topics: [
    { id: 'topic-1', assistantId: 'assistant-1', name: 'Topic 1' },
    { id: 'topic-2', assistantId: 'assistant-2', name: 'Topic 2' }
  ] as Array<{ id: string; assistantId?: string; name: string }>
}))

const agentDataMocks = vi.hoisted(() => ({
  error: null as Error | null,
  getActiveResource: vi.fn(),
  isLoading: false,
  agents: [
    {
      id: 'agent-1',
      name: 'Agent 1',
      orderKey: 'a',
      configuration: {},
      model: 'anthropic::claude-sonnet-4',
      modelName: 'Claude Sonnet 4'
    }
  ],
  deleteAgent: vi.fn(),
  deleteAgentSessions: vi.fn(),
  invalidate: vi.fn(),
  ipcRequest: vi.fn(),
  refetchAgents: vi.fn(),
  restoreAgent: vi.fn(),
  restoreSession: vi.fn(),
  toggleAgentPin: vi.fn()
}))

const recycleBinFeedbackMocks = vi.hoisted(() => ({
  showRecycleBinBatchUndo: vi.fn(),
  showRecycleBinUndo: vi.fn()
}))

const loggerMocks = vi.hoisted(() => ({
  error: vi.fn(),
  info: vi.fn(),
  warn: vi.fn()
}))

const preferenceMocks = vi.hoisted(() => ({
  setPreference: vi.fn(),
  sortType: 'list' as 'list' | 'tags',
  setSortType: vi.fn(),
  values: new Map<string, unknown>()
}))

const resourceEntityRailMocks = vi.hoisted(() => ({
  collapsedGroupId: 'resource-entity-rail:section:["group","group-work"]',
  permanentDelete: undefined as
    | {
        isItemEligible?: (item: ResourceEntityRailItem) => boolean
        onDelete: (item: ResourceEntityRailItem) => void | Promise<void>
      }
    | undefined
}))

const commandMocks = vi.hoisted(() => ({
  shortcutLabel: 'Ctrl+Backspace'
}))

vi.mock('@renderer/hooks/command', async () => {
  const actual = await vi.importActual<Record<string, unknown>>('@renderer/hooks/command')
  return {
    ...actual,
    useResolvedCommand: (command: string) => ({
      id: command,
      label: command,
      enabled: true,
      shortcutLabel: command === 'resource.delete_permanently' ? commandMocks.shortcutLabel : '',
      execute: () => undefined
    })
  }
})

const tabsContextMocks = vi.hoisted(() => ({
  closeConversationTabs: vi.fn()
}))

const archiveSessionsPopupMocks = vi.hoisted(() => ({ show: vi.fn() }))

vi.mock('@renderer/components/chat/archiveAgentSessionsPopup', () => ({
  archiveAgentSessionsPopup: archiveSessionsPopupMocks
}))

const conversationOwnerPopupMocks = vi.hoisted(() => ({ show: vi.fn() }))
const permanentDeletePopupMocks = vi.hoisted(() => ({ show: vi.fn() }))

vi.mock('@renderer/components/chat/DeleteConversationOwnerConfirmDialog', () => ({
  deleteConversationOwnerPopup: conversationOwnerPopupMocks,
  permanentDeletePopup: permanentDeletePopupMocks
}))

vi.mock('@cherrystudio/ui', async (importOriginal) => ({
  ...(await importOriginal<typeof CherryStudioUi>()),
  Button: ({ children, onClick, ...props }: { children?: ReactNode; onClick?: () => void }) => (
    <button {...props} type="button" onClick={onClick}>
      {children}
    </button>
  ),
  EmojiIcon: ({ emoji }: { emoji: string }) => <span>{emoji}</span>,
  MenuItem: ({ icon, label, onClick }: { icon?: ReactNode; label: ReactNode; onClick?: () => void }) => (
    <button type="button" onClick={onClick}>
      {icon}
      {label}
    </button>
  ),
  Tooltip: ({ children }: { children?: ReactNode }) => <>{children}</>,
  MenuDivider: () => <hr />,
  MenuList: ({ children }: { children?: ReactNode }) => <div>{children}</div>,
  Popover: ({ children }: { children?: ReactNode }) => <div>{children}</div>,
  PopoverContent: ({ children }: { children?: ReactNode }) => <div>{children}</div>,
  PopoverTrigger: ({ children }: { children?: ReactNode }) => <>{children}</>
}))

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string) => key
  })
}))

vi.mock('@data/hooks/usePreference', () => ({
  usePreference: (key: string) => {
    if (key === 'assistant.tab.sort_type') {
      return [
        preferenceMocks.sortType,
        (value: unknown) => {
          preferenceMocks.sortType = value as 'list' | 'tags'
          preferenceMocks.setSortType(value)
          preferenceMocks.setPreference(key, value)
        }
      ]
    }

    const defaultValue =
      key === 'topic.tab.display_mode' ? 'assistant' : key === 'agent.session.display_mode' ? 'agent' : undefined

    return [
      preferenceMocks.values.get(key) ?? defaultValue,
      (value: unknown) => {
        preferenceMocks.values.set(key, value)
        preferenceMocks.setPreference(key, value)
        // Sidebar shortcut mutations call `.catch` on the returned
        // promise; resolve so those toggle paths do not throw.
        return Promise.resolve()
      }
    ]
  }
}))

vi.mock('@renderer/data/PreferenceService', () => ({
  preferenceService: {
    get: vi.fn(async (key: string) => preferenceMocks.values.get(key)),
    set: vi.fn(async (key: string, value: unknown) => {
      preferenceMocks.values.set(key, value)
      preferenceMocks.setPreference(key, value)
    })
  }
}))

vi.mock('@logger', () => ({
  loggerService: {
    withContext: () => loggerMocks
  }
}))

vi.mock('@renderer/components/Avatar/ModelAvatar', () => ({
  default: () => <span data-testid="model-avatar" />
}))

vi.mock('@renderer/components/resourceCatalog/dialogs/edit', () => ({
  ResourceEditDialogHost: () => null
}))

vi.mock('@renderer/components/chat/resourceList/ResourceEntityRail', () => ({
  ResourceEntityRail: ({
    collapsedState,
    getContextMenuActions,
    groupByGroup,
    headerActions,
    items,
    onCollapsedStateChange,
    onContextMenuAction,
    onGroupReorder,
    onReorder,
    onSelect,
    onSelectedClick,
    permanentDelete,
    reorderEnabled = true,
    selectedId,
    selectedClickId,
    selectionSuppressed
  }: {
    collapsedState?: readonly string[]
    getContextMenuActions?: (item: ResourceEntityRailItem) => readonly ResolvedAction[]
    groupByGroup?: boolean
    headerActions?: ReactNode
    items: readonly ResourceEntityRailItem[]
    onCollapsedStateChange?: (collapsedIds: string[]) => void
    onContextMenuAction?: (item: ResourceEntityRailItem, action: ResolvedAction) => void | Promise<void>
    onGroupReorder?: (groupId: string, anchor: { before: string }) => void | Promise<void>
    onReorder?: unknown
    onSelect: (item: ResourceEntityRailItem) => void | Promise<void>
    onSelectedClick?: (item: ResourceEntityRailItem) => void | Promise<void>
    permanentDelete?: {
      isItemEligible?: (item: ResourceEntityRailItem) => boolean
      onDelete: (item: ResourceEntityRailItem) => void | Promise<void>
    }
    reorderEnabled?: boolean
    selectedId?: string | null
    selectedClickId?: string | null
    selectionSuppressed?: boolean
  }) => {
    const flattenActions = (actions: readonly ResolvedAction[]): readonly ResolvedAction[] =>
      actions.flatMap((action) => [action, ...flattenActions(action.children)])
    resourceEntityRailMocks.permanentDelete = permanentDelete

    return (
      <div
        data-testid="resource-entity-rail"
        data-group-by-group={String(!!groupByGroup)}
        data-reorder={(onReorder || onGroupReorder) && reorderEnabled ? 'enabled' : 'disabled'}
        data-item-reorder={onReorder && reorderEnabled ? 'enabled' : 'disabled'}
        data-group-reorder={onGroupReorder && reorderEnabled ? 'enabled' : 'disabled'}
        data-sortable-container={onReorder || onGroupReorder ? 'enabled' : 'disabled'}
        data-collapsed-state={collapsedState?.join(',') ?? 'uncontrolled'}
        data-selected-id={selectionSuppressed ? '' : (selectedId ?? '')}
        data-selected-click-id={selectedClickId ?? ''}
        data-selection-suppressed={String(!!selectionSuppressed)}>
        <button
          type="button"
          aria-label="Collapse work group"
          onClick={() => onCollapsedStateChange?.([resourceEntityRailMocks.collapsedGroupId])}
        />
        {headerActions}
        {items.map((item) => {
          const actions = getContextMenuActions?.(item) ?? []
          const renderedActions = flattenActions(actions)

          return (
            <section key={item.id} aria-label={item.name} title={item.tooltip}>
              <button
                type="button"
                aria-label={`Select ${item.name}`}
                onClick={() =>
                  selectedClickId === item.id && onSelectedClick ? onSelectedClick(item) : onSelect(item)
                }
              />
              {item.icon}
              <div data-testid={`${item.id}-context-menu`}>
                {renderedActions.map((action) => (
                  <button
                    key={`context-${action.id}`}
                    type="button"
                    data-action-id={action.id}
                    data-danger={action.danger ? 'true' : 'false'}
                    data-shortcut={action.shortcut ?? ''}
                    disabled={!action.availability.enabled}
                    onClick={() => onContextMenuAction?.(item, action)}>
                    {action.label}
                  </button>
                ))}
              </div>
              <div data-testid={`${item.id}-more-menu`}>
                {renderedActions.map((action) => (
                  <button
                    key={`more-${action.id}`}
                    type="button"
                    data-action-id={action.id}
                    data-danger={action.danger ? 'true' : 'false'}
                    data-shortcut={action.shortcut ?? ''}
                    disabled={!action.availability.enabled}
                    onClick={() => onContextMenuAction?.(item, action)}>
                    {action.label}
                  </button>
                ))}
              </div>
              {item.trailingAction}
            </section>
          )
        })}
      </div>
    )
  }
}))

vi.mock('@renderer/hooks/useAssistant', () => ({
  useAssistantMutations: () => ({
    deleteAssistant: assistantDataMocks.deleteAssistant,
    restoreAssistant: assistantDataMocks.restoreAssistant
  }),
  useAssistantsApi: () => ({
    assistants: assistantDataMocks.assistants.map((assistant) => ({
      ...assistant,
      avatarSrc: assistant.id === 'assistant-1' ? assistantDataMocks.avatarSrc : undefined
    })),
    error: null,
    hasLoaded: true,
    isLoading: false,
    refetch: assistantDataMocks.refetchAssistants
  })
}))

vi.mock('@renderer/data/DataApiService', () => ({
  dataApiService: { get: agentDataMocks.getActiveResource }
}))

vi.mock('@renderer/hooks/agent/useAgent', () => ({
  useAgents: () => ({
    agents: agentDataMocks.agents,
    deleteAgent: agentDataMocks.deleteAgent,
    error: agentDataMocks.error,
    isLoading: agentDataMocks.isLoading,
    refetch: agentDataMocks.refetchAgents
  })
}))

vi.mock('@renderer/hooks/usePins', () => ({
  usePins: () => ({
    isLoading: false,
    isMutating: false,
    isRefreshing: false,
    pinnedIds: assistantDataMocks.pinnedIds,
    togglePin: agentDataMocks.toggleAgentPin
  })
}))

vi.mock('@renderer/hooks/tab', () => ({
  useCloseConversationTabs: () => tabsContextMocks.closeConversationTabs
}))

vi.mock('@renderer/hooks/useGroups', () => ({
  useGroups: () => ({ groups: [], isLoading: false, error: undefined }),
  useGroupReorder: () => ({ reorderGroup: vi.fn() })
}))

function createAssistantTopicsSource(overrides: Partial<AssistantTopicsSource> = {}): AssistantTopicsSource {
  return {
    error: null,
    hasNext: false,
    isFullyLoaded: true,
    isLoading: false,
    isLoadingAll: false,
    isRefreshing: false,
    loadNext: vi.fn(),
    mutate: vi.fn(),
    pages: [],
    refetch: vi.fn(),
    loadLatestTopic: vi.fn().mockResolvedValue(null),
    reuseOrCreateTopic: vi.fn(),
    topics: assistantDataMocks.topics,
    // The mocked mapApiTopicToRendererTopic is the identity, so the shared
    // renderer view is the same list.
    rendererTopics: assistantDataMocks.topics,
    orderSignature: '',
    ...overrides
  } as unknown as AssistantTopicsSource
}

function TestAssistantResourceList({
  assistantTopicsSource = createAssistantTopicsSource(),
  onClearActiveTopic = vi.fn(),
  ...props
}: Omit<ComponentProps<typeof AssistantResourceList>, 'assistantTopicsSource' | 'onClearActiveTopic'> & {
  assistantTopicsSource?: AssistantTopicsSource
  onClearActiveTopic?: ComponentProps<typeof AssistantResourceList>['onClearActiveTopic']
}) {
  return (
    <AssistantResourceList
      assistantTopicsSource={assistantTopicsSource}
      onClearActiveTopic={onClearActiveTopic}
      {...props}
    />
  )
}

vi.mock('@renderer/hooks/useTopic', () => ({
  mapApiTopicToRendererTopic: (topic: unknown) => topic,
  useTopicMutations: () => ({
    deleteTopicsByAssistantId: assistantDataMocks.deleteTopicsByAssistantId,
    refreshTopics: assistantDataMocks.refreshTopics,
    restoreTopic: assistantDataMocks.restoreTopic
  })
}))

vi.mock('@renderer/data/hooks/useDataApi', () => ({
  useInvalidateCache: () => agentDataMocks.invalidate,
  useMutation: () => ({ trigger: vi.fn() })
}))

vi.mock('@renderer/services/recycleBinFeedback', async (importOriginal) => ({
  ...(await importOriginal<typeof RecycleBinFeedback>()),
  ...recycleBinFeedbackMocks
}))

vi.mock('@renderer/ipc', () => ({
  ipcApi: {
    request: (route: string, input: unknown) =>
      route === 'ai.agent.restore'
        ? agentDataMocks.restoreAgent(input)
        : route === 'ai.agent.session.restore'
          ? agentDataMocks.restoreSession(input)
          : agentDataMocks.ipcRequest(route, input),
    on: vi.fn(() => () => undefined)
  }
}))

vi.mock('@renderer/utils/chat/topicsHelpers', () => ({
  sortTopicsForDisplayGroups: (topics: unknown[]) => topics
}))

vi.mock('@renderer/utils/chat/sessionListHelpers', () => ({
  SESSION_UNKNOWN_AGENT_GROUP_ID: 'session:agent:unknown',
  sortSessionsForDisplayGroups: (sessions: unknown[]) => sessions
}))

vi.mock('@renderer/utils/agent', () => ({
  getAgentAvatarFromConfiguration: () => 'A'
}))

vi.mock('@renderer/utils/error', () => ({
  formatErrorMessageWithPrefix: (_error: unknown, prefix: string) => prefix,
  getErrorMessage: (error: unknown) => (error instanceof Error ? error.message : String(error))
}))

describe('classic layout entity resource list actions', () => {
  const sidebarShortcut = (providerId: string, resourceId: string, fallbackLabel?: string) => {
    const target: SidebarShortcutTarget = { kind: 'resource', locator: { providerId, resourceId } }
    return {
      type: 'shortcut' as const,
      id: createSidebarShortcutId(target),
      target,
      ...(fallbackLabel ? { fallbackLabel } : {})
    }
  }

  beforeEach(() => {
    assistantDataMocks.avatarSrc = undefined
    MockUseCacheUtils.resetMocks()
    agentDataMocks.agents = [
      {
        id: 'agent-1',
        name: 'Agent 1',
        orderKey: 'a',
        configuration: {},
        model: 'anthropic::claude-sonnet-4',
        modelName: 'Claude Sonnet 4'
      }
    ]
    agentDataMocks.error = null
    agentDataMocks.isLoading = false
    preferenceMocks.sortType = 'list'
    preferenceMocks.values.clear()
    preferenceMocks.values.set('chat.topics.sort', getDefaultValue('chat.topics.sort'))
    preferenceMocks.values.set('agent.session.sort', getDefaultValue('agent.session.sort'))
    preferenceMocks.setPreference.mockClear()
    preferenceMocks.setSortType.mockClear()
    assistantDataMocks.assistants = [
      {
        id: 'assistant-1',
        name: 'Assistant 1',
        orderKey: 'a',
        emoji: 'A',
        modelId: 'openai::gpt-4o',
        modelName: 'GPT-4o'
      },
      {
        id: 'assistant-2',
        name: 'Assistant 2',
        orderKey: 'b',
        emoji: 'B',
        modelId: 'openai::gpt-4o',
        modelName: 'GPT-4o'
      }
    ]
    assistantDataMocks.pinnedIds = []
    assistantDataMocks.topics = [
      { id: 'topic-1', assistantId: 'assistant-1', name: 'Topic 1' },
      { id: 'topic-2', assistantId: 'assistant-2', name: 'Topic 2' }
    ]
    assistantDataMocks.deleteTopicsByAssistantId.mockResolvedValue({ deletedIds: ['topic-1'], deletedCount: 1 })
    assistantDataMocks.deleteTopicsByAssistantId.mockClear()
    assistantDataMocks.deleteAssistant.mockResolvedValue({ deleted: true, deletedTopicIds: [] })
    assistantDataMocks.deleteAssistant.mockClear()
    assistantDataMocks.restoreAssistant.mockResolvedValue(undefined)
    assistantDataMocks.restoreAssistant.mockClear()
    assistantDataMocks.restoreTopic.mockResolvedValue(undefined)
    assistantDataMocks.restoreTopic.mockClear()
    assistantDataMocks.refreshTopics.mockResolvedValue(undefined)
    assistantDataMocks.refreshTopics.mockClear()
    assistantDataMocks.refetchAssistants.mockResolvedValue(undefined)
    assistantDataMocks.refetchAssistants.mockClear()
    agentDataMocks.deleteAgent.mockResolvedValue({ deleted: true, deletedSessionIds: [] })
    agentDataMocks.deleteAgent.mockClear()
    agentDataMocks.deleteAgentSessions.mockResolvedValue({ deletedIds: [] })
    agentDataMocks.deleteAgentSessions.mockClear()
    agentDataMocks.invalidate.mockResolvedValue(undefined)
    agentDataMocks.invalidate.mockClear()
    agentDataMocks.ipcRequest.mockImplementation((route, input) =>
      route === 'ai.agent.sessions.delete'
        ? agentDataMocks.deleteAgentSessions({ params: { agentId: input.agentId } })
        : agentDataMocks.deleteAgent({
            params: { agentId: input.agentId },
            query: { deleteSessions: input.deleteSessions }
          })
    )
    agentDataMocks.ipcRequest.mockClear()
    agentDataMocks.refetchAgents.mockResolvedValue(undefined)
    agentDataMocks.refetchAgents.mockClear()
    agentDataMocks.restoreAgent.mockResolvedValue(undefined)
    agentDataMocks.restoreAgent.mockClear()
    agentDataMocks.restoreSession.mockResolvedValue(undefined)
    agentDataMocks.restoreSession.mockClear()
    agentDataMocks.getActiveResource.mockResolvedValue({ id: 'active-resource' })
    agentDataMocks.getActiveResource.mockClear()
    agentDataMocks.toggleAgentPin.mockResolvedValue(undefined)
    agentDataMocks.toggleAgentPin.mockClear()
    tabsContextMocks.closeConversationTabs.mockClear()
    loggerMocks.error.mockClear()
    loggerMocks.info.mockClear()
    loggerMocks.warn.mockClear()
    vi.mocked(toast.error).mockClear()
    vi.mocked(toast.info).mockClear()
    vi.mocked(toast.success).mockClear()
    recycleBinFeedbackMocks.showRecycleBinBatchUndo.mockClear()
    recycleBinFeedbackMocks.showRecycleBinUndo.mockClear()
    conversationOwnerPopupMocks.show.mockClear()
    archiveSessionsPopupMocks.show.mockReset()
    archiveSessionsPopupMocks.show.mockImplementation(async ({ action }: { action: () => Promise<void> }) => {
      await action()
      return true
    })
    conversationOwnerPopupMocks.show.mockImplementation(
      async ({ action }: { action: (deleteChildren: boolean) => void | Promise<void> }) => {
        await action(false)
        return true
      }
    )
    permanentDeletePopupMocks.show.mockReset()
    permanentDeletePopupMocks.show.mockResolvedValue(false)
  })

  it('shows assistant image icons and preserves the emoji fallback', () => {
    assistantDataMocks.avatarSrc = 'file:///avatar.webp'
    const { rerender } = render(
      <TestAssistantResourceList activeAssistantId="assistant-1" onSelectTopic={vi.fn()} onCreateTopic={vi.fn()} />
    )
    const image = screen.getByAltText('')
    expect(image).toHaveAttribute('src', 'file:///avatar.webp')
    fireEvent.error(image)
    expect(screen.getByText('A')).toBeVisible()
    assistantDataMocks.avatarSrc = undefined
    rerender(
      <TestAssistantResourceList activeAssistantId="assistant-1" onSelectTopic={vi.fn()} onCreateTopic={vi.fn()} />
    )
    expect(screen.getByText('A')).toBeVisible()
  })

  it('uses archive-assistant actions for the classic layout assistant context and more menus', async () => {
    const onCreateTopic = vi.fn()
    const onActiveAssistantDeleted = vi.fn()

    render(
      <TestAssistantResourceList
        activeAssistantId="assistant-1"
        activeTopicId="topic-1"
        onSelectTopic={vi.fn()}
        onCreateTopic={onCreateTopic}
        onActiveAssistantDeleted={onActiveAssistantDeleted}
      />
    )

    const assistantRow = screen.getByRole('region', { name: 'Assistant 1' })
    expect(within(assistantRow).getByTestId('assistant-1-context-menu')).toHaveTextContent('common.archive')
    expect(within(assistantRow).getByTestId('assistant-1-more-menu')).toHaveTextContent('common.archive')
    expect(within(assistantRow).getByTestId('assistant-1-more-menu')).not.toHaveTextContent('common.delete_permanently')
    expect(screen.getByTestId('assistant-1-more-menu')).toHaveTextContent('assistants.clear.menu_title')

    fireEvent.click(within(screen.getByTestId('assistant-1-more-menu')).getByText('common.archive'))

    await waitFor(() =>
      expect(assistantDataMocks.deleteAssistant).toHaveBeenCalledWith('assistant-1', {
        deleteTopics: false
      })
    )
    expect(onActiveAssistantDeleted).not.toHaveBeenCalled()
    expect(tabsContextMocks.closeConversationTabs).not.toHaveBeenCalled()
    expect(onCreateTopic).not.toHaveBeenCalled()
    expect(recycleBinFeedbackMocks.showRecycleBinUndo).toHaveBeenCalledWith({
      itemName: 'Assistant 1',
      onUndo: expect.any(Function)
    })

    await recycleBinFeedbackMocks.showRecycleBinUndo.mock.calls.at(-1)?.[0].onUndo()

    expect(assistantDataMocks.restoreAssistant).toHaveBeenCalledWith('assistant-1')
    expect(assistantDataMocks.refetchAssistants).toHaveBeenCalled()
    expect(assistantDataMocks.refreshTopics).toHaveBeenCalled()
  })

  it('cascades an Assistant delete only to returned Topics and reconciles the returned active Topic', async () => {
    const onActiveAssistantDeleted = vi.fn()
    conversationOwnerPopupMocks.show.mockImplementationOnce(
      async ({ action }: { action: (deleteChildren: boolean) => void | Promise<void> }) => {
        await action(true)
        return true
      }
    )
    assistantDataMocks.deleteAssistant.mockResolvedValueOnce({
      deleted: true,
      deletedTopicIds: ['topic-1', 'topic-not-loaded']
    })

    render(
      <TestAssistantResourceList
        activeAssistantId="assistant-1"
        activeTopicId="topic-1"
        onSelectTopic={vi.fn()}
        onCreateTopic={vi.fn()}
        onActiveAssistantDeleted={onActiveAssistantDeleted}
      />
    )
    fireEvent.click(within(screen.getByTestId('assistant-1-more-menu')).getByText('common.archive'))

    await waitFor(() =>
      expect(assistantDataMocks.deleteAssistant).toHaveBeenCalledWith('assistant-1', {
        deleteTopics: true
      })
    )
    expect(tabsContextMocks.closeConversationTabs).toHaveBeenCalledWith('assistants', ['topic-1', 'topic-not-loaded'])
    expect(onActiveAssistantDeleted).toHaveBeenCalledWith('assistant-1')

    await recycleBinFeedbackMocks.showRecycleBinUndo.mock.calls.at(-1)?.[0].onUndo()

    expect(assistantDataMocks.restoreAssistant).toHaveBeenCalledWith('assistant-1')
    expect(assistantDataMocks.restoreTopic).toHaveBeenCalledWith('topic-1')
    expect(assistantDataMocks.restoreTopic).toHaveBeenCalledWith('topic-not-loaded')
  })

  it('does not offer permanent delete for the unknown assistant bucket', () => {
    assistantDataMocks.topics = [
      { id: 'topic-1', assistantId: 'assistant-1', name: 'Topic 1' },
      { id: 'topic-missing', assistantId: 'missing-assistant', name: 'Orphan' }
    ]

    render(
      <TestAssistantResourceList activeAssistantId="assistant-1" onSelectTopic={vi.fn()} onCreateTopic={vi.fn()} />
    )

    const unknown = screen.getByRole('region', { name: 'chat.topics.group.unknown_assistant' })
    expect(within(unknown).queryByRole('button', { name: 'common.delete_permanently' })).not.toBeInTheDocument()
    expect(within(unknown).queryByRole('button', { name: 'common.archive' })).not.toBeInTheDocument()
  })

  it.each(['selection reconciliation', 'Assistant refresh', 'Topic refresh'] as const)(
    'offers Assistant Undo when post-delete %s fails',
    async (failureStage) => {
      conversationOwnerPopupMocks.show.mockImplementationOnce(
        async ({ action }: { action: (deleteChildren: boolean) => void | Promise<void> }) => {
          await action(true)
          return true
        }
      )
      assistantDataMocks.deleteAssistant.mockResolvedValueOnce({ deleted: true, deletedTopicIds: ['topic-1'] })
      const onActiveAssistantDeleted = vi.fn().mockResolvedValue(undefined)
      if (failureStage === 'selection reconciliation') {
        onActiveAssistantDeleted.mockRejectedValueOnce(new Error('selection failed'))
      } else if (failureStage === 'Assistant refresh') {
        assistantDataMocks.refetchAssistants.mockRejectedValueOnce(new Error('Assistant refresh failed'))
      } else {
        assistantDataMocks.refreshTopics.mockRejectedValueOnce(new Error('Topic refresh failed'))
      }

      render(
        <TestAssistantResourceList
          activeAssistantId="assistant-1"
          activeTopicId="topic-1"
          onSelectTopic={vi.fn()}
          onCreateTopic={vi.fn()}
          onActiveAssistantDeleted={onActiveAssistantDeleted}
        />
      )

      fireEvent.click(within(screen.getByTestId('assistant-1-more-menu')).getByText('common.archive'))

      await waitFor(() => expect(recycleBinFeedbackMocks.showRecycleBinUndo).toHaveBeenCalled())
      expect(assistantDataMocks.refetchAssistants).toHaveBeenCalled()
      expect(assistantDataMocks.refreshTopics).toHaveBeenCalled()
      expect(loggerMocks.warn).toHaveBeenCalled()
      expect(toast.error).not.toHaveBeenCalled()
    }
  )

  it('does not fail Assistant Undo when restore succeeds but follow-up refreshes reject', async () => {
    assistantDataMocks.refetchAssistants
      .mockResolvedValueOnce(undefined)
      .mockRejectedValueOnce(new Error('restore Assistant refresh failed'))
    assistantDataMocks.refreshTopics
      .mockResolvedValueOnce(undefined)
      .mockRejectedValueOnce(new Error('restore Topic refresh failed'))

    render(
      <TestAssistantResourceList activeAssistantId="assistant-1" onSelectTopic={vi.fn()} onCreateTopic={vi.fn()} />
    )
    fireEvent.click(within(screen.getByTestId('assistant-1-more-menu')).getByText('common.archive'))
    await waitFor(() => expect(recycleBinFeedbackMocks.showRecycleBinUndo).toHaveBeenCalled())

    await expect(recycleBinFeedbackMocks.showRecycleBinUndo.mock.calls.at(-1)?.[0].onUndo()).resolves.toBeUndefined()

    expect(assistantDataMocks.restoreAssistant).toHaveBeenCalledWith('assistant-1')
    expect(loggerMocks.warn).toHaveBeenCalled()
  })

  it('treats Assistant restore NOT_FOUND as complete only after refresh confirms the Assistant is active', async () => {
    assistantDataMocks.restoreAssistant.mockRejectedValueOnce(DataApiErrorFactory.notFound('Assistant', 'assistant-1'))

    render(
      <TestAssistantResourceList activeAssistantId="assistant-1" onSelectTopic={vi.fn()} onCreateTopic={vi.fn()} />
    )
    fireEvent.click(within(screen.getByTestId('assistant-1-more-menu')).getByText('common.archive'))
    await waitFor(() => expect(recycleBinFeedbackMocks.showRecycleBinUndo).toHaveBeenCalled())

    await expect(recycleBinFeedbackMocks.showRecycleBinUndo.mock.calls.at(-1)?.[0].onUndo()).resolves.toBeUndefined()

    expect(agentDataMocks.getActiveResource).toHaveBeenCalledWith('/assistants/assistant-1')
  })

  it('creates a new topic for the hovered assistant row', () => {
    const onCreateTopic = vi.fn()

    render(
      <TestAssistantResourceList
        activeAssistantId="assistant-1"
        onSelectTopic={vi.fn()}
        onCreateTopic={onCreateTopic}
      />
    )

    fireEvent.click(screen.getAllByRole('button', { name: 'chat.conversation.new' })[0])

    expect(onCreateTopic).toHaveBeenCalledWith('assistant-1')
  })

  it('clears assistant topics from the classic layout assistant context menu', async () => {
    const onSelectTopic = vi.fn()
    const nextTopic = { id: 'topic-2', assistantId: 'assistant-2', name: 'Topic 2' }
    const assistantTopicsSource = createAssistantTopicsSource({
      loadLatestTopic: vi.fn().mockResolvedValue(nextTopic)
    })

    render(
      <TestAssistantResourceList
        activeAssistantId="assistant-1"
        assistantTopicsSource={assistantTopicsSource}
        onSelectTopic={onSelectTopic}
        onCreateTopic={vi.fn()}
      />
    )

    fireEvent.click(
      within(screen.getByTestId('assistant-1-context-menu')).getByRole('button', {
        name: 'assistants.clear.menu_title'
      })
    )

    await waitFor(() => expect(assistantDataMocks.deleteTopicsByAssistantId).toHaveBeenCalledWith('assistant-1'))
    expect(popup.confirm).not.toHaveBeenCalled()
    await waitFor(() => expect(assistantDataMocks.refreshTopics).toHaveBeenCalledTimes(1))
    expect(onSelectTopic).toHaveBeenCalledWith(nextTopic)
    expect(recycleBinFeedbackMocks.showRecycleBinBatchUndo).toHaveBeenCalledWith({
      itemCount: 1,
      onUndo: expect.any(Function)
    })
    expect(toast.success).not.toHaveBeenCalled()

    await recycleBinFeedbackMocks.showRecycleBinBatchUndo.mock.calls.at(-1)?.[0].onUndo()
    expect(assistantDataMocks.restoreTopic).toHaveBeenCalledExactlyOnceWith('topic-1')
  })

  it('offers Topic Undo when post-delete refresh and active reconciliation fail', async () => {
    assistantDataMocks.refreshTopics.mockRejectedValueOnce(new Error('refresh failed'))
    const assistantTopicsSource = createAssistantTopicsSource({
      loadLatestTopic: vi.fn().mockRejectedValue(new Error('selection failed'))
    })

    render(
      <TestAssistantResourceList
        activeAssistantId="assistant-1"
        assistantTopicsSource={assistantTopicsSource}
        onSelectTopic={vi.fn()}
        onCreateTopic={vi.fn()}
      />
    )

    fireEvent.click(
      within(screen.getByTestId('assistant-1-context-menu')).getByRole('button', {
        name: 'assistants.clear.menu_title'
      })
    )

    await waitFor(() => expect(recycleBinFeedbackMocks.showRecycleBinBatchUndo).toHaveBeenCalledTimes(1))
    expect(toast.error).not.toHaveBeenCalled()
  })

  it('reports already moved when clearing Assistant Topics changes no rows', async () => {
    assistantDataMocks.deleteTopicsByAssistantId.mockResolvedValueOnce({ deletedIds: [], deletedCount: 0 })

    render(
      <TestAssistantResourceList activeAssistantId="assistant-1" onSelectTopic={vi.fn()} onCreateTopic={vi.fn()} />
    )

    fireEvent.click(
      within(screen.getByTestId('assistant-1-context-menu')).getByRole('button', {
        name: 'assistants.clear.menu_title'
      })
    )

    await waitFor(() => expect(toast.info).toHaveBeenCalledExactlyOnceWith('recycle_bin.already_moved'))
    expect(assistantDataMocks.refreshTopics).toHaveBeenCalledOnce()
    expect(recycleBinFeedbackMocks.showRecycleBinBatchUndo).not.toHaveBeenCalled()
    expect(toast.success).not.toHaveBeenCalled()
  })

  it('keeps Assistant Topics active when one is still generating', async () => {
    assistantDataMocks.deleteTopicsByAssistantId.mockRejectedValueOnce(
      new IpcError(trashErrorCodes.TRASH_TOPIC_BUSY, 'Topic is busy', { topicIds: ['topic-1'] })
    )

    render(
      <TestAssistantResourceList activeAssistantId="assistant-1" onSelectTopic={vi.fn()} onCreateTopic={vi.fn()} />
    )

    fireEvent.click(
      within(screen.getByTestId('assistant-1-context-menu')).getByRole('button', {
        name: 'assistants.clear.menu_title'
      })
    )

    await waitFor(() => expect(toast.info).toHaveBeenCalledExactlyOnceWith('recycle_bin.move.blocked_generation'))
    expect(recycleBinFeedbackMocks.showRecycleBinBatchUndo).not.toHaveBeenCalled()
    expect(assistantDataMocks.refreshTopics).not.toHaveBeenCalled()
    expect(toast.error).not.toHaveBeenCalled()
  })

  it('does not offer the clear action when an assistant has no topics', () => {
    assistantDataMocks.topics = [{ id: 'topic-2', assistantId: 'assistant-2', name: 'Topic 2' }]

    const props = {
      activeAssistantId: 'assistant-1',
      onSelectTopic: vi.fn(),
      onCreateTopic: vi.fn()
    }
    render(<TestAssistantResourceList {...props} />)

    expect(screen.queryByTestId('assistant-1-context-menu')).not.toBeInTheDocument()
    expect(assistantDataMocks.deleteTopicsByAssistantId).not.toHaveBeenCalled()
  })

  it('keeps assistant-less topics under a non-actionable unlinked assistant entry in the classic rail', () => {
    assistantDataMocks.topics = [
      { id: 'topic-default', name: 'Default topic' },
      { id: 'topic-1', assistantId: 'assistant-1', name: 'Topic 1' }
    ]
    const onCreateTopic = vi.fn()

    render(<TestAssistantResourceList activeAssistantId={null} onSelectTopic={vi.fn()} onCreateTopic={onCreateTopic} />)

    const unlinkedAssistantRegion = screen.getByRole('region', { name: 'chat.topics.group.unknown_assistant' })
    const assistantRegion = screen.getByRole('region', { name: 'Assistant 1' })

    expect(unlinkedAssistantRegion).toBeInTheDocument()

    expect(assistantRegion).toBeInTheDocument()

    expect(screen.getByTestId('assistant-entity:unlinked-context-menu')).toBeEmptyDOMElement()

    expect(within(unlinkedAssistantRegion).queryByRole('button', { name: 'chat.conversation.new' })).toBeNull()
  })

  it('does not create an ownerless Topic when the unlinked Assistant has no retained Topic', async () => {
    const user = userEvent.setup()
    assistantDataMocks.topics = [
      { id: 'topic-unlinked', name: 'Unlinked topic' },
      { id: 'topic-1', assistantId: 'assistant-1', name: 'Topic 1' }
    ]
    const loadLatestTopic = vi.fn().mockResolvedValue(null)
    const onCreateTopic = vi.fn().mockResolvedValue(null)
    const onSelectTopic = vi.fn()

    render(
      <TestAssistantResourceList
        activeAssistantId="assistant-1"
        assistantTopicsSource={createAssistantTopicsSource({ loadLatestTopic })}
        onSelectTopic={onSelectTopic}
        onCreateTopic={onCreateTopic}
      />
    )

    await user.click(
      within(screen.getByRole('region', { name: 'chat.topics.group.unknown_assistant' })).getByRole('button', {
        name: 'Select chat.topics.group.unknown_assistant'
      })
    )

    await waitFor(() => expect(loadLatestTopic).toHaveBeenCalledExactlyOnceWith(null))
    expect(onCreateTopic).not.toHaveBeenCalled()
    expect(onSelectTopic).not.toHaveBeenCalled()
  })

  it('groups dangling assistant topics under the unlinked assistant entry in the classic rail', () => {
    assistantDataMocks.topics = [
      { id: 'topic-unlinked', assistantId: 'missing-assistant', name: 'Unlinked topic' },
      { id: 'topic-1', assistantId: 'assistant-1', name: 'Topic 1' }
    ]

    render(
      <TestAssistantResourceList
        activeAssistantId="missing-assistant"
        onSelectTopic={vi.fn()}
        onCreateTopic={vi.fn()}
      />
    )

    expect(screen.getByRole('region', { name: 'chat.topics.group.unknown_assistant' })).toBeInTheDocument()
  })

  it('clears the active topic after clearing the only classic assistant topics', async () => {
    assistantDataMocks.topics = [{ id: 'topic-2', assistantId: 'assistant-2', name: 'Topic 2' }]
    assistantDataMocks.deleteTopicsByAssistantId.mockResolvedValueOnce({ deletedIds: ['topic-2'], deletedCount: 1 })
    const onClearActiveTopic = vi.fn()

    render(
      <TestAssistantResourceList
        activeAssistantId="assistant-2"
        onSelectTopic={vi.fn()}
        onClearActiveTopic={onClearActiveTopic}
        onCreateTopic={vi.fn()}
      />
    )

    fireEvent.click(
      within(screen.getByTestId('assistant-2-context-menu')).getByRole('button', {
        name: 'assistants.clear.menu_title'
      })
    )

    await waitFor(() => expect(assistantDataMocks.deleteTopicsByAssistantId).toHaveBeenCalledWith('assistant-2'))
    await waitFor(() => expect(assistantDataMocks.refreshTopics).toHaveBeenCalledTimes(1))
    expect(onClearActiveTopic).toHaveBeenCalledOnce()
    expect(toast.error).not.toHaveBeenCalled()
  })

  it('restores collapsed assistant groups after the classic rail unmounts and remounts', () => {
    preferenceMocks.sortType = 'tags'
    const props = { activeAssistantId: 'assistant-1', onSelectTopic: vi.fn(), onCreateTopic: vi.fn() }
    const firstMount = render(<TestAssistantResourceList {...props} />)

    fireEvent.click(screen.getByRole('button', { name: 'Collapse work group' }))
    firstMount.unmount()
    render(<TestAssistantResourceList {...props} />)

    expect(screen.getByTestId('resource-entity-rail')).toHaveAttribute(
      'data-collapsed-state',
      resourceEntityRailMocks.collapsedGroupId
    )
  })

  it('toggles assistant tag grouping from the context menu (list → tags)', () => {
    render(
      <TestAssistantResourceList activeAssistantId="assistant-1" onSelectTopic={vi.fn()} onCreateTopic={vi.fn()} />
    )

    // sort_type === 'list' → the menu offers "group by tag".
    const menu = screen.getByTestId('assistant-1-context-menu')
    expect(menu).toHaveTextContent('assistants.groups.group_by')
    expect(menu).not.toHaveTextContent('assistants.groups.ungroup')

    fireEvent.click(screen.getAllByRole('button', { name: 'assistants.groups.group_by' })[0])
    expect(preferenceMocks.setSortType).toHaveBeenCalledWith('tags')
  })

  it('lets the classic assistant rail switch icon display mode from the context menu', () => {
    render(
      <TestAssistantResourceList activeAssistantId="assistant-1" onSelectTopic={vi.fn()} onCreateTopic={vi.fn()} />
    )

    expect(screen.getByTestId('assistant-1-context-menu')).toHaveTextContent('assistants.icon.type')

    fireEvent.click(screen.getAllByRole('button', { name: 'settings.assistant.icon.type.model' })[0])

    expect(preferenceMocks.setPreference).toHaveBeenCalledWith('assistant.icon_type', 'model')
  })

  it('offers turning tag grouping off when already grouping (tags → list)', () => {
    preferenceMocks.sortType = 'tags'

    render(
      <TestAssistantResourceList activeAssistantId="assistant-1" onSelectTopic={vi.fn()} onCreateTopic={vi.fn()} />
    )

    expect(screen.getByTestId('assistant-1-context-menu')).toHaveTextContent('assistants.groups.ungroup')

    fireEvent.click(screen.getAllByRole('button', { name: 'assistants.groups.ungroup' })[0])
    expect(preferenceMocks.setSortType).toHaveBeenCalledWith('list')
  })

  it('lets the classic assistant rail switch back to the time topic view', async () => {
    render(
      <TestAssistantResourceList activeAssistantId="assistant-1" onSelectTopic={vi.fn()} onCreateTopic={vi.fn()} />
    )

    const user = userEvent.setup()
    await user.click(screen.getByRole('button', { name: 'chat.list.options' }))
    await user.click(screen.getByRole('menuitem', { name: /^chat.topics.display.title/ }))
    await user.keyboard('{ArrowRight}{Enter}')

    await waitFor(() => {
      expect(preferenceMocks.setPreference).toHaveBeenCalledWith('topic.tab.display_mode', 'time')
    })
  })

  it('opens history from the classic assistant rail list menu', async () => {
    const onOpenHistoryRecords = vi.fn()

    render(
      <TestAssistantResourceList
        activeAssistantId="assistant-1"
        onOpenHistoryRecords={onOpenHistoryRecords}
        onSelectTopic={vi.fn()}
        onCreateTopic={vi.fn()}
      />
    )

    const user = userEvent.setup()
    await user.click(screen.getByRole('button', { name: 'chat.list.options' }))
    await user.click(screen.getByRole('menuitem', { name: 'history.records.shortTitle' }))

    expect(onOpenHistoryRecords).toHaveBeenCalledTimes(1)
  })

  it('opens assistant management from the classic rail list menu', async () => {
    const onManageAssistants = vi.fn()

    render(
      <TestAssistantResourceList
        activeAssistantId="assistant-1"
        manageAssistantsActive
        onManageAssistants={onManageAssistants}
        onSelectTopic={vi.fn()}
        onCreateTopic={vi.fn()}
      />
    )

    const user = userEvent.setup()
    await user.click(screen.getByRole('button', { name: 'chat.list.options' }))
    await user.click(screen.getByRole('menuitem', { name: 'assistants.presets.manage.title' }))

    expect(onManageAssistants).toHaveBeenCalledTimes(1)
  })

  it('refreshes an already-moved Assistant without closing tabs, reconciling selection, or offering Undo', async () => {
    const onActiveAssistantDeleted = vi.fn()
    assistantDataMocks.deleteAssistant.mockRejectedValueOnce(
      new IpcError(trashErrorCodes.TRASH_TARGET_NOT_FOUND, 'Assistant already archived')
    )

    render(
      <TestAssistantResourceList
        activeAssistantId="assistant-1"
        onSelectTopic={vi.fn()}
        onCreateTopic={vi.fn()}
        onActiveAssistantDeleted={onActiveAssistantDeleted}
      />
    )

    fireEvent.click(screen.getAllByRole('button', { name: 'common.archive' })[0])

    await waitFor(() => expect(toast.info).toHaveBeenCalledWith('recycle_bin.already_moved'))
    expect(tabsContextMocks.closeConversationTabs).not.toHaveBeenCalled()
    expect(onActiveAssistantDeleted).not.toHaveBeenCalled()
    expect(recycleBinFeedbackMocks.showRecycleBinUndo).not.toHaveBeenCalled()
    expect(assistantDataMocks.refetchAssistants).toHaveBeenCalled()
    expect(assistantDataMocks.refreshTopics).toHaveBeenCalled()
  })

  it('offers toggling an assistant into the sidebar from the classic rail context menu', async () => {
    render(
      <TestAssistantResourceList activeAssistantId="assistant-1" onSelectTopic={vi.fn()} onCreateTopic={vi.fn()} />
    )

    const menu = screen.getByTestId('assistant-1-context-menu')
    expect(menu).toHaveTextContent('launchpad.pin_to_sidebar')

    fireEvent.click(within(menu).getByRole('button', { name: 'launchpad.pin_to_sidebar' }))

    await waitFor(() =>
      expect(preferenceMocks.setPreference).toHaveBeenCalledWith('ui.sidebar_shortcut', [
        sidebarShortcut('core.assistant', 'assistant-1', 'Assistant 1')
      ])
    )
  })

  it('toggles an already-pinned assistant out of the sidebar from the classic rail context menu', async () => {
    preferenceMocks.values.set('ui.sidebar_shortcut', [sidebarShortcut('core.assistant', 'assistant-1')])

    render(
      <TestAssistantResourceList activeAssistantId="assistant-1" onSelectTopic={vi.fn()} onCreateTopic={vi.fn()} />
    )

    const menu = screen.getByTestId('assistant-1-context-menu')
    expect(menu).toHaveTextContent('launchpad.unpin_from_sidebar')

    fireEvent.click(within(menu).getByRole('button', { name: 'launchpad.unpin_from_sidebar' }))

    await waitFor(() => expect(preferenceMocks.setPreference).toHaveBeenCalledWith('ui.sidebar_shortcut', []))
  })
})
