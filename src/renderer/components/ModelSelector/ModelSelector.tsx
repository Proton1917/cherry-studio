import { first } from 'es-toolkit/compat'
import { Check, CircleSlash, Maximize2, Minimize2, Pin, Settings2 } from 'lucide-react'
import {
  type KeyboardEvent,
  memo,
  startTransition,
  useCallback,
  useDeferredValue,
  useEffect,
  useEffectEvent,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState
} from 'react'
import { useTranslation } from 'react-i18next'

import { Avatar, AvatarFallback, Button, Checkbox, Tooltip } from '@cherrystudio/ui'
import { DeferredTooltip } from '@cherrystudio/ui/components/primitives/tooltip'
import { useIcon } from '@cherrystudio/ui/icons'
import { cn } from '@cherrystudio/ui/lib/utils'
import { usePersistCache } from '@data/hooks/useCache'
import { loggerService } from '@logger'
import { SlidingRowLens } from '@renderer/components/chat/resourceList/base/SlidingRowLens'
import { ModelTag } from '@renderer/components/tags/Model'
import { DynamicVirtualList, type DynamicVirtualListRef } from '@renderer/components/VirtualList'
import { useCommandHandler } from '@renderer/hooks/command'
import { openSettingsTab } from '@renderer/services/mainWindowNavigation'
import { toast } from '@renderer/services/toast'
import { getModelLogoRef } from '@renderer/utils/model'
import { isDev, isMac } from '@renderer/utils/platform'
import { isUniqueModelId, type Model, type UniqueModelId } from '@shared/data/types/model'
import type { Provider } from '@shared/data/types/provider'
import type { SettingsPath } from '@shared/data/types/settingsPath'

import type { SelectorShellBottomAction, SelectorShellLayout } from '../SelectorShell'
import { SelectorShell } from '../SelectorShell'
import type { ModelSelectorTag } from './filters'
import { ModelSelectorDetailCard, ModelSelectorHoverCard } from './ModelSelectorDetailCard'
import { ModelSelectorRow, ModelSelectorRowActionButton } from './ModelSelectorRow'
import { computeCollapsedSelection, computeToggledSelection } from './selection'
import type {
  FlatListItem,
  ModelSelectorActionItem,
  ModelSelectorFilter,
  ModelSelectorModelItem,
  ModelSelectorNavigableItem,
  ModelSelectorProps,
  ModelSelectorPresentation,
  ModelSelectorSelectionType
} from './types'
import { useModelListKeyboardNav } from './useModelListKeyboardNav'
import { useModelSelectorData } from './useModelSelectorData'
import { getProviderDisplayName } from './utils'

const logger = loggerService.withContext('ModelSelector')

const ITEM_HEIGHT = 36
const GROUP_HEADER_HEIGHT = 28
const MODEL_SELECTOR_LIST_VERTICAL_PADDING = 8
const MODEL_SELECTOR_EMPTY_HEIGHT = 88
const ROW_TAG_SIZE = 9
const FILTER_TAG_SIZE = 10
const FILTER_TAG_FADE_WIDTH_PX = 24
export const MODEL_SELECTOR_CONTENT_HEIGHT = 440
export const MODEL_SELECTOR_WIDTH = 400
const MODEL_SELECTOR_DIALOG_WIDTH = 560
const MODEL_SELECTOR_DIALOG_HEIGHT = 560
const DEFAULT_PRIORITIZED_PROVIDER_IDS: readonly string[] = []
const MODEL_SELECTOR_NAVIGATION_KEYS = new Set(['ArrowUp', 'ArrowDown', 'PageUp', 'PageDown', 'Enter'])
const DEFAULT_MODEL_SELECTOR_KEYBOARD_PAGE_SIZE = Math.max(1, Math.floor(MODEL_SELECTOR_CONTENT_HEIGHT / ITEM_HEIGHT))

type ModelSelectorScrollAlign = NonNullable<Parameters<DynamicVirtualListRef['scrollToIndex']>[1]>['align']

function getModelSelectorOptionDomId(listboxId: string, itemKey: string) {
  return `${listboxId}-option-${encodeURIComponent(itemKey)}`
}

type ModelSelectorValue = Model | UniqueModelId | Model[] | UniqueModelId[] | undefined
type ModelSelectorSelectionSnapshot = {
  multiple: boolean
  selectionType?: ModelSelectorSelectionType
  value: ModelSelectorValue
}

function dedupeSelectedIds(ids: readonly UniqueModelId[]): UniqueModelId[] {
  const nextSelectedIds: UniqueModelId[] = []
  const seen = new Set<UniqueModelId>()

  for (const modelId of ids) {
    if (seen.has(modelId)) {
      continue
    }

    seen.add(modelId)
    nextSelectedIds.push(modelId)
  }

  return nextSelectedIds
}

function getMalformedSelectionWarning({
  multiple,
  selectionType,
  value
}: ModelSelectorSelectionSnapshot): { message: string; context: Record<string, unknown> } | null {
  if (multiple) {
    if (selectionType === 'id') {
      return value !== undefined && !Array.isArray(value)
        ? {
            message: 'normalizeSelectedIdsFromValue: multiple=true but value is not an array; coercing to []',
            context: { selectionType: 'id', valueType: typeof value }
          }
        : null
    }

    return value !== undefined && !Array.isArray(value)
      ? {
          message: 'normalizeSelectedIdsFromValue: multiple=true but value is not an array; coercing to []',
          context: { selectionType: 'model', valueType: typeof value }
        }
      : null
  }

  if (selectionType === 'id') {
    return value !== undefined && Array.isArray(value)
      ? {
          message: 'normalizeSelectedIdsFromValue: multiple=false but value is an array; coercing to []',
          context: { selectionType: 'id', valueLength: value.length }
        }
      : null
  }

  return value !== undefined && Array.isArray(value)
    ? {
        message: 'normalizeSelectedIdsFromValue: multiple=false but value is an array; coercing to []',
        context: { selectionType: 'model', valueLength: value.length }
      }
    : null
}

function normalizeSelectedIdsFromValue({
  multiple,
  selectionType,
  value
}: ModelSelectorSelectionSnapshot): UniqueModelId[] {
  if (multiple) {
    if (selectionType === 'id') {
      const ids = Array.isArray(value)
        ? value.filter((modelId): modelId is UniqueModelId => typeof modelId === 'string' && isUniqueModelId(modelId))
        : []
      return dedupeSelectedIds(ids)
    }

    const modelValues = Array.isArray(value) ? value : []
    const ids = modelValues.flatMap((candidate) =>
      typeof candidate === 'object' && candidate?.id ? [candidate.id] : []
    )
    return dedupeSelectedIds(ids)
  }

  if (selectionType === 'id') {
    return typeof value === 'string' && isUniqueModelId(value) ? dedupeSelectedIds([value]) : []
  }

  return typeof value === 'object' && !Array.isArray(value) && value?.id ? dedupeSelectedIds([value.id]) : []
}

function modelsFromSelectedIds(
  selectedIds: readonly UniqueModelId[],
  selectableModelsById: ReadonlyMap<UniqueModelId, Model>
) {
  return selectedIds.flatMap((modelId) => {
    const model = selectableModelsById.get(modelId)
    return model ? [model] : []
  })
}

const ModelRow = memo(function ModelRow({
  item,
  getPresentation,
  optionId,
  isFocused,
  onPin,
  onSelect,
  showCheckbox,
  showPinActions,
  isPinActionDisabled,
  isSelected,
  detailPortalContainer,
  t
}: {
  item: ModelSelectorModelItem
  getPresentation: (model: Model, provider: Provider) => ModelSelectorPresentation
  optionId: string
  isFocused: boolean
  onPin: (modelId: UniqueModelId) => void
  onSelect: (item: ModelSelectorModelItem) => void
  showCheckbox: boolean
  showPinActions: boolean
  isPinActionDisabled: boolean
  isSelected: boolean
  detailPortalContainer?: SelectorShellLayout['portalContainer']
  t: (key: string) => string
}) {
  const { badge, description, tags, disabled = false } = getPresentation(item.model, item.provider)
  const icon = useIcon(getModelLogoRef(item.model, item.provider.id))
  const providerName = getProviderDisplayName(item.provider)
  const disambiguationLabel = item.showIdentifier
    ? item.groupKind === 'pinned'
      ? `${providerName} · ${item.modelIdentifier}`
      : item.modelIdentifier
    : item.groupKind === 'pinned'
      ? providerName
      : undefined
  const hasDescription = description != null && description !== '' && typeof description !== 'boolean'
  const descriptionId = hasDescription ? `${optionId}-description` : undefined

  const leading = icon ? (
    <icon.Avatar size={24} className="border border-border" />
  ) : (
    <Avatar size="sm" className="border border-border">
      <AvatarFallback>{first(item.model.name) || 'M'}</AvatarFallback>
    </Avatar>
  )

  const checkbox = showCheckbox ? (
    <Checkbox
      checked={isSelected}
      size="sm"
      tabIndex={-1}
      aria-hidden="true"
      className="pointer-events-none ml-1"
      data-testid={`model-selector-checkbox-${item.modelId}`}
    />
  ) : null

  const trailing =
    badge || tags.length > 0 ? (
      <div className="ml-2 flex h-[18px] max-w-[65%] shrink-0 items-center justify-end gap-1 overflow-hidden">
        {badge}
        {tags.map((tag) => (
          <ModelTag
            key={`${item.key}-${tag}`}
            tag={tag}
            size={ROW_TAG_SIZE}
            showLabel={false}
            showTooltip
            deferTooltip
            className="h-full [cursor:inherit]! items-center"
          />
        ))}
      </div>
    ) : null

  const pinAction = !showPinActions ? null : (
    <ModelSelectorRowActionButton
      disabled={isPinActionDisabled}
      aria-label={t(item.isPinned ? 'models.action.unpin' : 'models.action.pin')}
      className="size-4 rounded-sm hover:bg-transparent"
      pinned={item.isPinned}
      selected={isSelected}
      onClick={() => onPin(item.modelId)}>
      <Pin className="size-3" />
    </ModelSelectorRowActionButton>
  )
  const showCheck = isMac && !showCheckbox
  const actions =
    showCheck || pinAction || hasDescription ? (
      <>
        {showCheck && (
          <span aria-hidden className="flex w-4 shrink-0 items-center justify-center text-primary">
            {isSelected && <Check size={14} strokeWidth={2.5} data-model-picker-check />}
          </span>
        )}
        {pinAction}
        {hasDescription ? (
          <span id={descriptionId} className="sr-only">
            {description}
          </span>
        ) : null}
      </>
    ) : null

  return (
    <ModelSelectorDetailCard
      item={item}
      provider={item.provider}
      portalContainer={detailPortalContainer}
      description={description}
      tags={tags}>
      <ModelSelectorRow
        disabled={disabled}
        selected={isSelected}
        focused={isFocused}
        showSelectedIndicator={!isMac && !showCheckbox && isSelected}
        checkbox={checkbox}
        leading={leading}
        trailing={trailing}
        actions={actions}
        onSelect={() => onSelect(item)}
        rootProps={{ className: 'pr-0.5', 'data-model-picker-focused': isFocused || undefined }}
        optionProps={{
          id: optionId,
          'aria-describedby': descriptionId,
          'data-testid': `model-selector-item-${item.modelId}`
        }}>
        <DeferredTooltip content={item.model.name} delay={300} overflowOnly>
          <span className="model-display-name min-w-0 max-w-full shrink-0 truncate">{item.model.name}</span>
        </DeferredTooltip>
        {disambiguationLabel && (
          <span className="min-w-0 flex-[1_999_0%] truncate text-muted-foreground text-xs" title={disambiguationLabel}>
            | {disambiguationLabel}
          </span>
        )}
      </ModelSelectorRow>
    </ModelSelectorDetailCard>
  )
})

export function ModelSelectorFilterTags({
  tags,
  tagSelection,
  onToggleTag
}: {
  tags: readonly ModelSelectorTag[]
  tagSelection: Record<ModelSelectorTag, boolean>
  onToggleTag: (tag: ModelSelectorTag) => void
}) {
  const scrollRef = useRef<HTMLDivElement>(null)
  const [fadeState, setFadeState] = useState({ left: false, right: false })

  const updateFadeState = useCallback(() => {
    const element = scrollRef.current
    if (!element) return

    // 容差 1px:缩放下 scrollWidth/clientWidth 有亚像素误差,精确等式会让右侧渐隐永不消失
    const left = element.scrollLeft > 0
    const right = element.scrollLeft + element.clientWidth < element.scrollWidth - 1
    setFadeState((prev) => (prev.left === left && prev.right === right ? prev : { left, right }))
  }, [])

  useLayoutEffect(() => {
    updateFadeState()
  })

  useLayoutEffect(() => {
    const element = scrollRef.current
    if (!element || typeof ResizeObserver === 'undefined') {
      return undefined
    }

    const observer = new ResizeObserver(updateFadeState)
    observer.observe(element)
    return () => observer.disconnect()
  }, [updateFadeState])

  const maskImage =
    fadeState.left && fadeState.right
      ? `linear-gradient(to right, transparent, black ${FILTER_TAG_FADE_WIDTH_PX}px, black calc(100% - ${FILTER_TAG_FADE_WIDTH_PX}px), transparent)`
      : fadeState.right
        ? `linear-gradient(to right, black calc(100% - ${FILTER_TAG_FADE_WIDTH_PX}px), transparent)`
        : fadeState.left
          ? `linear-gradient(to right, transparent, black ${FILTER_TAG_FADE_WIDTH_PX}px)`
          : undefined

  return (
    <div
      ref={scrollRef}
      onScroll={updateFadeState}
      style={maskImage ? { maskImage } : undefined}
      className="flex min-w-0 flex-1 flex-nowrap items-center gap-1.5 overflow-x-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
      data-testid="model-selector-filter-tags">
      {tags.map((tag) => (
        <ModelTag
          key={`filter-${tag}`}
          tag={tag}
          size={FILTER_TAG_SIZE}
          showLabel
          inactive={!tagSelection[tag]}
          aria-pressed={Boolean(tagSelection[tag])}
          onClick={() => onToggleTag(tag)}
          className="h-5 shrink-0 items-center transition-colors"
        />
      ))}
    </div>
  )
}

export function ModelSelector(props: ModelSelectorProps) {
  const {
    trigger,
    open: openProp,
    onOpenChange,
    filter,
    showTagFilter = true,
    showPinnedModels = true,
    showPinActions = true,
    isModelDisabled,
    includeAgentOnlyModels = false,
    prioritizedProviderIds = DEFAULT_PRIORITIZED_PROVIDER_IDS,
    side = 'bottom',
    align = 'start',
    sideOffset = 4,
    contentClassName,
    portalContainer,
    mountStrategy = 'destroy',
    preloadData = false,
    allowPresentationSwitch = false,
    multiSelectMode: multiSelectModeProp,
    defaultMultiSelectMode = false,
    onMultiSelectModeChange,
    onSettingsNavigate,
    shortcut,
    composition
  } = props
  const { t } = useTranslation()
  const [savedPresentation, setPresentation] = usePersistCache('ui.model_selector.presentation')
  const presentation = allowPresentationSwitch ? savedPresentation : 'popover'
  const isDialog = presentation === 'dialog'
  const listboxId = useId()
  // `multiple` is required-literal on the union, so reading it directly gives
  // a proper boolean for conditional UI branches. Narrowing to the specific
  // variant happens at the `onSelect` / `value` touchpoints below (see
  // `emitSelection` / `normalizeSelectedIdsFromValue`).
  const multiple = props.multiple
  const noneOptionLabel = props.multiple ? undefined : props.noneOptionLabel
  const selectionType = props.selectionType
  const selectedValue = props.value
  const [internalOpen, setInternalOpen] = useState(false)
  const [internalMultiSelectMode, setInternalMultiSelectMode] = useState(defaultMultiSelectMode)
  const [shellKey, setShellKey] = useState(0)
  const [searchText, setSearchText] = useState('')
  const deferredSearchText = useDeferredValue(searchText)
  const [focusedItemKey, _setFocusedItemKey] = useState('')
  const [hasActivatedLazyData, setHasActivatedLazyData] = useState(false)
  // 用 startTransition 包裹：滚动时虚拟列表内部可能已进入 layout lifecycle（flushSync），
  // 此时 onMouseEnter 同步 setState 会与之冲突，转为 transition 避免竞争。
  const setFocusedItemKey = useCallback((key: string) => {
    startTransition(() => _setFocusedItemKey(key))
  }, [])
  const inputRef = useRef<HTMLInputElement>(null)
  const [virtualList, setVirtualList] = useState<DynamicVirtualListRef | null>(null)
  const skipNextFocusScroll = useRef(false)
  const ignoreNextMultiSelectCloseRef = useRef(false)
  const ignoreNextMultiSelectCloseTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const focusScrollFrameRef = useRef<number | null>(null)
  const malformedSelectionWarningKeyRef = useRef<string | null>(null)
  const hasActiveTagFilterRef = useRef(false)
  const [renderedOpen, setRenderedOpen] = useState(false)
  // 标记列表是否正在滚动：滚动期间 onMouseEnter 跳过 setFocusedItemKey，
  // 避免与 virtualizer measureElement 的 flushSync 在同一 commit phase 冲突。
  const isScrollingRef = useRef(false)
  const scrollIdleTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)

  const handleListScroll = useCallback(() => {
    isScrollingRef.current = true
    if (scrollIdleTimerRef.current) clearTimeout(scrollIdleTimerRef.current)
    scrollIdleTimerRef.current = setTimeout(() => {
      isScrollingRef.current = false
    }, 150)
  }, [])

  useEffect(() => {
    return () => {
      if (scrollIdleTimerRef.current) clearTimeout(scrollIdleTimerRef.current)
      if (ignoreNextMultiSelectCloseTimerRef.current) clearTimeout(ignoreNextMultiSelectCloseTimerRef.current)
      if (focusScrollFrameRef.current !== null) {
        window.cancelAnimationFrame(focusScrollFrameRef.current)
      }
    }
  }, [])

  const open = openProp ?? internalOpen
  const dataEnabled = preloadData || open || (mountStrategy === 'lazy-keep' && hasActivatedLazyData)

  // A lazy-kept filtered list still owns Radix hover-card anchors. Adjusting the key while
  // rendering the open->closed transition unmounts it in that same commit, so the closed-state
  // effect below can never reset the tags on the stale rows.
  if (renderedOpen !== open) {
    setRenderedOpen(open)
    if (!open && mountStrategy === 'lazy-keep' && hasActiveTagFilterRef.current) {
      setShellKey((key) => key + 1)
    }
  }

  const multiSelectMode = multiple ? (multiSelectModeProp ?? internalMultiSelectMode) : false
  const multiSelectModeRef = useRef(multiSelectMode)
  multiSelectModeRef.current = multiSelectMode

  const setOpen = useCallback(
    (nextOpen: boolean) => {
      if (!nextOpen && ignoreNextMultiSelectCloseRef.current) {
        ignoreNextMultiSelectCloseRef.current = false
        if (ignoreNextMultiSelectCloseTimerRef.current) {
          clearTimeout(ignoreNextMultiSelectCloseTimerRef.current)
          ignoreNextMultiSelectCloseTimerRef.current = null
        }
        return
      }

      if (openProp === undefined) {
        setInternalOpen(nextOpen)
      }
      onOpenChange?.(nextOpen)
    },
    [onOpenChange, openProp]
  )

  const [recoveryProviderId, setRecoveryProviderId] = useState<string>()
  const handleShortcut = useCallback(
    (args?: unknown) => {
      setRecoveryProviderId(
        typeof args === 'object' && args !== null && 'providerId' in args && typeof args.providerId === 'string'
          ? args.providerId
          : undefined
      )
      setOpen(true)
    },
    [setOpen]
  )
  useEffect(() => {
    if (!open) setRecoveryProviderId(undefined)
  }, [open])
  const recoveryFilter = useCallback<ModelSelectorFilter>(
    (model) => !recoveryProviderId || model.providerId === recoveryProviderId,
    [recoveryProviderId]
  )
  const recoveryActionFilter = useCallback(
    (action: ModelSelectorActionItem) => !recoveryProviderId || action.providerId === recoveryProviderId,
    [recoveryProviderId]
  )

  const setMultiSelectMode = useCallback(
    (nextEnabled: boolean) => {
      if (!multiple) {
        return
      }

      multiSelectModeRef.current = nextEnabled
      if (multiSelectModeProp === undefined) {
        setInternalMultiSelectMode(nextEnabled)
      }
      onMultiSelectModeChange?.(nextEnabled)
    },
    [multiSelectModeProp, multiple, onMultiSelectModeChange]
  )

  const rawSelectedModelIds = useMemo(
    () => normalizeSelectedIdsFromValue({ multiple, selectionType, value: selectedValue }),
    [multiple, selectionType, selectedValue]
  )

  const {
    availableTags,
    getModelPresentation,
    isLoading,
    isPinActionDisabled,
    listItems,
    navigableItems,
    refetchModels,
    refetchPinnedModels,
    refetchProviders,
    resetTags,
    resolvedSelectedModelIds,
    selectableModelsById,
    selectedTags,
    tagSelection,
    togglePin,
    toggleTag,
    visibleSelectedModelIdSet
  } = useModelSelectorData({
    enabled: dataEnabled,
    includeAgentOnlyModels,
    selectedModelIds: rawSelectedModelIds,
    maxSelectedCount: multiple && multiSelectMode ? undefined : 1,
    searchText: deferredSearchText,
    filter,
    visibilityFilter: recoveryFilter,
    prioritizedProviderIds,
    showPinnedModels,
    showTagFilter,
    composition,
    actionVisibilityFilter: recoveryActionFilter
  })
  const getRowPresentation = useCallback(
    (model: Model, provider: Provider) => {
      const presentation = getModelPresentation(model, provider)
      return !presentation.disabled && isModelDisabled?.(model, provider)
        ? { ...presentation, disabled: true }
        : presentation
    },
    [getModelPresentation, isModelDisabled]
  )
  const listItemsRef = useRef(listItems)
  const navigableItemsRef = useRef(navigableItems)
  const visibleSelectedModelIdSetRef = useRef(visibleSelectedModelIdSet)
  listItemsRef.current = listItems
  navigableItemsRef.current = navigableItems
  visibleSelectedModelIdSetRef.current = visibleSelectedModelIdSet
  hasActiveTagFilterRef.current = selectedTags.length > 0

  const estimateItemSize = useCallback(
    (index: number) => (listItems[index]?.type === 'group' ? GROUP_HEADER_HEIGHT : ITEM_HEIGHT),
    [listItems]
  )
  const listHeight = useMemo(
    () =>
      listItems.length > 0
        ? listItems.reduce((height, _, index) => height + estimateItemSize(index), MODEL_SELECTOR_LIST_VERTICAL_PADDING)
        : MODEL_SELECTOR_EMPTY_HEIGHT,
    [listItems, estimateItemSize]
  )
  const getOpeningScrollOffset = () => {
    if (deferredSearchText || selectedTags.length > 0 || visibleSelectedModelIdSet.size === 0) return 0
    let offset = 0
    for (const item of listItems) {
      if (item.type === 'model' && visibleSelectedModelIdSet.has(item.modelId)) {
        return Math.max(0, offset - GROUP_HEADER_HEIGHT)
      }
      offset += item.type === 'group' ? GROUP_HEADER_HEIGHT : ITEM_HEIGHT
    }
    return 0
  }
  const pageSize = DEFAULT_MODEL_SELECTOR_KEYBOARD_PAGE_SIZE
  const navigableKeys = useMemo(() => navigableItems.map((item) => item.key).join('\0'), [navigableItems])
  const selectedTagsKey = useMemo(() => selectedTags.join('|'), [selectedTags])
  const getListItemKey = useCallback((index: number) => listItems[index].key, [listItems])
  const isStickyListItem = useCallback((index: number) => listItems[index].type === 'group', [listItems])
  const focusedListItemIndex = useMemo(
    () => listItems.findIndex((item) => item.key === focusedItemKey),
    [focusedItemKey, listItems]
  )
  const keepMountedIndexes = useMemo(
    () => (focusedListItemIndex >= 0 ? [focusedListItemIndex] : []),
    [focusedListItemIndex]
  )

  const emitSelection = useCallback(
    (nextSelectedIds: UniqueModelId[]) => {
      // Switch on the discriminator pair; TS narrows `props` (and therefore
      // `props.onSelect`) to the matching variant in each branch. No casts.
      if (props.multiple) {
        if (props.selectionType === 'id') {
          props.onSelect(nextSelectedIds)
          return
        }

        props.onSelect(modelsFromSelectedIds(nextSelectedIds, selectableModelsById))
        return
      }

      const nextSelectedId = nextSelectedIds[0]
      if (props.selectionType === 'id') {
        props.onSelect(nextSelectedId)
        return
      }

      props.onSelect(nextSelectedId ? selectableModelsById.get(nextSelectedId) : undefined)
    },
    // Narrow deps to the actual reads — `props` as a whole is a fresh
    // object reference every render, which would cancel memoisation.
    // eslint-disable-next-line react-hooks/exhaustive-deps -- intentional narrow
    [props.multiple, props.selectionType, props.onSelect, selectableModelsById]
  )

  const focusItem = useCallback(
    (key: string, align: ModelSelectorScrollAlign = 'auto') => {
      setFocusedItemKey(key)
      const index = listItemsRef.current.findIndex((item) => item.key === key)
      if (index >= 0) {
        if (focusScrollFrameRef.current !== null) {
          window.cancelAnimationFrame(focusScrollFrameRef.current)
        }
        focusScrollFrameRef.current = window.requestAnimationFrame(() => {
          focusScrollFrameRef.current = null
          virtualList?.scrollToIndex(index, { align })
        })
      }
    },
    [setFocusedItemKey, virtualList]
  )

  const focusItemBeforePaint = useCallback(
    (key: string, align: ModelSelectorScrollAlign = 'auto') => {
      setFocusedItemKey(key)
      const index = listItemsRef.current.findIndex((item) => item.key === key)
      if (index < 0) return

      if (focusScrollFrameRef.current !== null) {
        window.cancelAnimationFrame(focusScrollFrameRef.current)
        focusScrollFrameRef.current = null
      }
      virtualList?.scrollToIndex(index, { align })
    },
    [setFocusedItemKey, virtualList]
  )

  const handleSelectItem = useCallback(
    (item: ModelSelectorNavigableItem) => {
      if (item.type === 'action') {
        setOpen(false)
        item.onAction()
        return
      }
      const { disabled, onAction } = getRowPresentation(item.model, item.provider)
      if (disabled) return
      if (onAction) {
        setOpen(false)
        onAction()
        return
      }
      skipNextFocusScroll.current = true

      if (multiple && multiSelectModeRef.current) {
        ignoreNextMultiSelectCloseRef.current = true
        if (ignoreNextMultiSelectCloseTimerRef.current) {
          clearTimeout(ignoreNextMultiSelectCloseTimerRef.current)
        }
        ignoreNextMultiSelectCloseTimerRef.current = setTimeout(() => {
          ignoreNextMultiSelectCloseRef.current = false
          ignoreNextMultiSelectCloseTimerRef.current = null
        }, 0)
        emitSelection(computeToggledSelection(rawSelectedModelIds, item.modelId))
        return
      }

      emitSelection([item.modelId])
      setOpen(false)
    },
    [emitSelection, getRowPresentation, multiple, rawSelectedModelIds, setOpen]
  )

  const handleClose = useCallback(() => {
    setOpen(false)
  }, [setOpen])

  const pendingCloseActionRef = useRef<(() => void) | null>(null)
  const runPendingCloseAction = useCallback(() => {
    const action = pendingCloseActionRef.current
    if (!action) return

    pendingCloseActionRef.current = null
    action()
  }, [])
  const closeBeforeAction = useCallback(
    (action: () => void) => {
      pendingCloseActionRef.current = action
      if (!open) {
        setShellKey((key) => key + 1)
        runPendingCloseAction()
        return
      }

      if (mountStrategy !== 'lazy-keep' || !hasActiveTagFilterRef.current) {
        setShellKey((key) => key + 1)
      }
      setOpen(false)
    },
    [mountStrategy, open, runPendingCloseAction, setOpen]
  )

  const closeBeforeSettingsNavigation = useCallback(
    (path: SettingsPath) => {
      closeBeforeAction(() => {
        const navigate = () => openSettingsTab(path)
        if (onSettingsNavigate) {
          onSettingsNavigate(navigate)
          return
        }

        navigate()
      })
    },
    [closeBeforeAction, onSettingsNavigate]
  )

  const handleNavigateToProviderSettings = useCallback(
    (providerId: string) => {
      closeBeforeSettingsNavigation(`/settings/provider?id=${encodeURIComponent(providerId)}`)
    },
    [closeBeforeSettingsNavigation]
  )

  const handleNavigateToCustomModelSettings = useCallback(() => {
    closeBeforeSettingsNavigation('/settings/provider')
  }, [closeBeforeSettingsNavigation])

  const handleSelectNone = useCallback(() => {
    emitSelection([])
    setOpen(false)
  }, [emitSelection, setOpen])

  const handleTogglePin = useCallback(
    (modelId: UniqueModelId) => {
      if (isPinActionDisabled) {
        return
      }

      skipNextFocusScroll.current = true
      togglePin(modelId).catch((error) => {
        logger.error('Failed to toggle model pin', error as Error, { modelId })
        toast.error(t('common.error'))
      })
    },
    [isPinActionDisabled, t, togglePin]
  )

  const handleMultiSelectModeChange = useCallback(
    (nextEnabled: boolean) => {
      if (!multiple) {
        return
      }

      skipNextFocusScroll.current = true
      setMultiSelectMode(nextEnabled)

      // 只在关闭方向回写业务 value：塌缩到首个有效 ID，保证 UI 和 value 一致（稳定性诉求）。
      // 打开方向不 emit —— 业务 value 保持原样，由 visibleSelectedModelIdSet 自行决定 UI 显示。
      if (nextEnabled) {
        return
      }

      const collapsed = computeCollapsedSelection(resolvedSelectedModelIds, rawSelectedModelIds)
      if (collapsed !== null) {
        emitSelection(collapsed)
      }
    },
    [emitSelection, multiple, rawSelectedModelIds, resolvedSelectedModelIds, setMultiSelectMode]
  )

  useModelListKeyboardNav({
    open,
    focusedItemKey,
    items: navigableItems,
    onClose: handleClose,
    onFocusItem: focusItem,
    onSelectItem: handleSelectItem,
    pageSize
  })

  useEffect(() => {
    if (!isDev) {
      return
    }

    const warning = getMalformedSelectionWarning({ multiple, selectionType, value: selectedValue })
    if (!warning) {
      return
    }

    const warningKey = `${warning.message}:${JSON.stringify(warning.context)}`
    if (malformedSelectionWarningKeyRef.current === warningKey) {
      return
    }

    malformedSelectionWarningKeyRef.current = warningKey
    logger.warn(warning.message, warning.context)
  }, [multiple, selectionType, selectedValue])

  const activateRetainedData = useEffectEvent(() => {
    if (hasActivatedLazyData) {
      inputRef.current?.focus({ preventScroll: true })
      void refetchModels()
      void refetchProviders()
      if (showPinnedModels) void refetchPinnedModels()
    }
    setHasActivatedLazyData(true)
  })
  useEffect(() => {
    if (open && mountStrategy === 'lazy-keep') activateRetainedData()
  }, [open, mountStrategy])

  useEffect(() => {
    if (!open) {
      skipNextFocusScroll.current = false
      setSearchText('')
      setFocusedItemKey('')
      resetTags()
    }
  }, [open, resetTags, setFocusedItemKey])

  useEffect(() => {
    if (open) {
      return undefined
    }

    const frameId = window.requestAnimationFrame(runPendingCloseAction)
    return () => window.cancelAnimationFrame(frameId)
  }, [open, runPendingCloseAction])

  useLayoutEffect(() => {
    const currentNavigableItems = navigableItemsRef.current
    if (!open || isLoading || currentNavigableItems.length === 0) {
      return
    }

    if (skipNextFocusScroll.current) {
      skipNextFocusScroll.current = false
      return
    }

    const targetKey =
      deferredSearchText || selectedTagsKey.length > 0
        ? currentNavigableItems[0]?.key
        : (currentNavigableItems.find(
            (item) => item.type === 'model' && visibleSelectedModelIdSetRef.current.has(item.modelId)
          )?.key ?? currentNavigableItems[0]?.key)

    if (targetKey) {
      // Position the virtual list before paint so opening does not briefly show
      // the first rows before jumping to the selected model on the next frame.
      focusItemBeforePaint(targetKey, 'start')
    }
  }, [deferredSearchText, focusItemBeforePaint, isLoading, navigableKeys, open, selectedTagsKey])

  const rowRenderer = useCallback(
    (item: FlatListItem, detailPortalContainer?: SelectorShellLayout['portalContainer']) => {
      if (item.type === 'group') {
        const groupTitle =
          item.groupKind === 'pinned' ? t('models.pinned') : item.provider ? getProviderDisplayName(item.provider) : ''
        const groupActionInset = cn(showPinActions && 'mr-2.5', isMac && !(multiple && multiSelectMode) && 'mr-7')

        return (
          <div
            data-model-picker-group
            className="group flex h-7 items-center gap-1 bg-popover px-4 text-[11px] text-muted-foreground">
            <span className="flex h-4 items-center truncate leading-4">{groupTitle}</span>
            {item.titleAction}
            {item.provider && item.canNavigateToSettings && (
              <Tooltip content={t('navigate.provider_settings')} delay={500}>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-sm"
                  aria-label={t('navigate.provider_settings')}
                  className="size-4 shrink-0 p-0 text-muted-foreground opacity-0 transition hover:opacity-100! focus-visible:opacity-100 group-hover:opacity-60"
                  onClick={(event) => {
                    event.stopPropagation()
                    handleNavigateToProviderSettings(item.provider!.id)
                  }}>
                  <Settings2 className="block size-3" />
                </Button>
              </Tooltip>
            )}
            {item.trailing ? <div className={cn('ml-auto', groupActionInset)}>{item.trailing}</div> : null}
          </div>
        )
      }

      if (item.type === 'action') {
        const row = (
          <ModelSelectorRow
            selected={false}
            focused={focusedItemKey === item.key}
            leading={item.leading}
            trailing={item.trailing}
            actions={showPinActions ? <span aria-hidden="true" className="size-4 shrink-0" /> : undefined}
            onSelect={() => handleSelectItem(item)}
            rootProps={{ className: 'pr-0.5', 'data-model-picker-focused': focusedItemKey === item.key || undefined }}
            optionProps={{ id: getModelSelectorOptionDomId(listboxId, item.key) }}>
            <span className="min-w-0 max-w-full shrink-0 truncate" title={item.label}>
              {item.label}
            </span>
          </ModelSelectorRow>
        )
        return (
          <div
            data-sliding-row-slot
            className="px-1 py-0.5"
            onMouseEnter={() => {
              if (!isScrollingRef.current) setFocusedItemKey(item.key)
            }}>
            {item.detail ? (
              <ModelSelectorHoverCard content={item.detail} portalContainer={detailPortalContainer}>
                {row}
              </ModelSelectorHoverCard>
            ) : (
              row
            )}
          </div>
        )
      }
      return (
        // 静态时 onMouseEnter 同步 focusedItemKey（让 Enter 命中鼠标所在行）。
        // 滚动中通过 isScrollingRef 跳过 setState，避免与 virtualizer flushSync 竞争。
        <div
          data-sliding-row-slot
          className="px-1 py-0.5"
          onMouseEnter={() => {
            if (isScrollingRef.current) return
            setFocusedItemKey(item.key)
          }}>
          <ModelRow
            item={item}
            getPresentation={getRowPresentation}
            optionId={getModelSelectorOptionDomId(listboxId, item.key)}
            isFocused={focusedItemKey === item.key}
            isPinActionDisabled={isPinActionDisabled}
            isSelected={visibleSelectedModelIdSet.has(item.modelId)}
            onPin={handleTogglePin}
            onSelect={handleSelectItem}
            showCheckbox={multiple && multiSelectMode}
            showPinActions={showPinActions}
            detailPortalContainer={detailPortalContainer}
            t={t}
          />
        </div>
      )
    },
    [
      focusedItemKey,
      handleNavigateToProviderSettings,
      handleSelectItem,
      handleTogglePin,
      getRowPresentation,
      isPinActionDisabled,
      listboxId,
      multiple,
      multiSelectMode,
      setFocusedItemKey,
      showPinActions,
      t,
      visibleSelectedModelIdSet
    ]
  )

  const handleSearchKeyDown = useCallback((event: KeyboardEvent<HTMLInputElement>) => {
    if (MODEL_SELECTOR_NAVIGATION_KEYS.has(event.key)) {
      event.preventDefault()
    }
  }, [])

  const focusedOption = listItems[focusedListItemIndex]
  const activeDescendant =
    open && focusedOption && focusedOption.type !== 'group'
      ? getModelSelectorOptionDomId(listboxId, focusedOption.key)
      : undefined
  const hasNavigableItems = navigableItems.length > 0
  const searchConfig = useMemo(
    () => ({
      inputRef,
      value: searchText,
      onChange: setSearchText,
      placeholder: t('models.search.placeholder'),
      ariaControls: hasNavigableItems ? listboxId : undefined,
      activeDescendant,
      dataTestId: 'model-selector-search',
      onKeyDown: handleSearchKeyDown
    }),
    [activeDescendant, handleSearchKeyDown, hasNavigableItems, listboxId, searchText, t]
  )

  const filterContent = useMemo(() => {
    if (!showTagFilter || availableTags.length === 0) {
      return undefined
    }

    return <ModelSelectorFilterTags tags={availableTags} tagSelection={tagSelection} onToggleTag={toggleTag} />
  }, [availableTags, showTagFilter, tagSelection, toggleTag])

  const multiSelectConfig = useMemo(
    () =>
      multiple
        ? {
            label: t('models.multi_select.label'),
            ariaLabel: t('models.multi_select.label'),
            tooltip: t('models.multi_select.tooltip'),
            checked: multiSelectMode,
            placement: 'search-badge' as const,
            onCheckedChange: handleMultiSelectModeChange,
            dataTestId: 'model-selector-multi-select-switch',
            rowTestId: 'model-selector-multi-select-row'
          }
        : undefined,
    [handleMultiSelectModeChange, multiSelectMode, multiple, t]
  )

  const bottomActions = useMemo<SelectorShellBottomAction[]>(() => {
    const actions: SelectorShellBottomAction[] = [
      {
        icon: <Settings2 className="size-3.5" />,
        label: t('models.action.configure_custom'),
        onClick: handleNavigateToCustomModelSettings
      }
    ]

    if (noneOptionLabel) {
      actions.push({
        type: 'selectable',
        icon: <CircleSlash className="size-3.5" />,
        label: noneOptionLabel,
        selected: rawSelectedModelIds.length === 0,
        onClick: handleSelectNone
      })
    }

    return actions
  }, [handleNavigateToCustomModelSettings, handleSelectNone, noneOptionLabel, rawSelectedModelIds.length, t])

  const fitPopoverContent = isMac && !isDialog
  const initialListHeight = Math.min(listHeight, MODEL_SELECTOR_CONTENT_HEIGHT)

  return (
    <>
      {shortcut ? <ShortcutBinding shortcut={shortcut} onTrigger={handleShortcut} /> : null}
      <SelectorShell
        key={shellKey}
        trigger={trigger}
        open={open}
        onOpenChange={setOpen}
        search={searchConfig}
        filterContent={filterContent}
        multiSelect={multiSelectConfig}
        presentation={presentation}
        dialogLabel={t('button.select_model')}
        width={isDialog ? MODEL_SELECTOR_DIALOG_WIDTH : MODEL_SELECTOR_WIDTH}
        footerEnd={
          allowPresentationSwitch ? (
            <Tooltip content={t(isDialog ? 'models.action.switch_to_dropdown' : 'models.action.switch_to_dialog')}>
              <Button
                type="button"
                variant="ghost"
                size="icon-sm"
                className="text-muted-foreground"
                aria-label={t(isDialog ? 'models.action.switch_to_dropdown' : 'models.action.switch_to_dialog')}
                onClick={() => setPresentation(isDialog ? 'popover' : 'dialog')}>
                {isDialog ? <Minimize2 className="size-3.5" /> : <Maximize2 className="size-3.5" />}
              </Button>
            </Tooltip>
          ) : undefined
        }
        side={side}
        align={align}
        sideOffset={sideOffset}
        portalContainer={portalContainer}
        contentClassName={cn('model-picker', contentClassName)}
        mountStrategy={mountStrategy}
        contentHeight={isDialog ? MODEL_SELECTOR_DIALOG_HEIGHT : MODEL_SELECTOR_CONTENT_HEIGHT}
        fitContent={fitPopoverContent}
        bottomAction={bottomActions}
        data-testid="model-selector-content">
        {({ availableListHeight, portalContainer: detailPortalContainer }) => {
          const visibleListHeight = fitPopoverContent
            ? Math.min(initialListHeight, availableListHeight ?? initialListHeight)
            : (availableListHeight ?? initialListHeight)
          const virtualListHeight = Math.max(0, visibleListHeight - MODEL_SELECTOR_LIST_VERTICAL_PADDING)

          return listItems.length > 0 ? (
            <div
              id={listboxId}
              className="mac-sliding-row-list overflow-hidden py-1"
              role="listbox"
              aria-multiselectable={multiple && multiSelectMode}
              style={{ height: visibleListHeight }}>
              <SlidingRowLens
                keyboardRef={inputRef}
                rowSelector="[data-model-selector-row]:not(:has([aria-disabled='true']))"
                selectedSelector="[data-model-selector-row]:has([aria-selected='true'])"
              />
              <DynamicVirtualList
                ref={setVirtualList}
                enabled={open}
                list={listItems}
                size={virtualListHeight}
                initialRect={{
                  width: isDialog ? MODEL_SELECTOR_DIALOG_WIDTH : MODEL_SELECTOR_WIDTH,
                  height: virtualListHeight
                }}
                initialOffset={getOpeningScrollOffset}
                estimateSize={estimateItemSize}
                fixedItemSizes
                getItemKey={getListItemKey}
                isSticky={isStickyListItem}
                keepMountedIndexes={keepMountedIndexes}
                scrollPaddingStart={GROUP_HEADER_HEIGHT}
                onScroll={handleListScroll}
                autoHideScrollbar
                overscan={6}>
                {(item) => rowRenderer(item, detailPortalContainer)}
              </DynamicVirtualList>
            </div>
          ) : (
            <div
              className="flex flex-col items-center justify-center gap-2 px-3 py-4 text-muted-foreground text-xs"
              style={{ height: visibleListHeight }}
              data-testid="model-selector-empty">
              {t('models.no_matches')}
              {searchText.length === 0 ? composition?.emptyContent : null}
            </div>
          )
        }}
      </SelectorShell>
    </>
  )
}

/**
 * Renders nothing — its only job is to register a shortcut for the parent
 * ModelSelector. Extracted as a sub-component so the hook is only called when
 * `shortcut` is set (extracting it via a conditional return inside ModelSelector
 * itself would violate the rules-of-hooks).
 */
function ShortcutBinding({
  shortcut,
  onTrigger
}: {
  shortcut: NonNullable<ModelSelectorProps['shortcut']>
  onTrigger: (args?: unknown) => void
}) {
  useCommandHandler(shortcut, onTrigger)
  return null
}
