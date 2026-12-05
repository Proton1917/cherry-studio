import { ArrowDownUp, ChevronsDownUp, ChevronsUpDown, Group, MoreHorizontal } from 'lucide-react'
import type { ReactNode } from 'react'
import { useState } from 'react'
import { useTranslation } from 'react-i18next'

import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuPortal,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
  Tooltip
} from '@cherrystudio/ui'
import { type CommandContextMenuExtraItem, CommandPopupMenu } from '@renderer/components/command'
import { cn } from '@renderer/utils/style'
import type { ConversationListSort, ConversationListSortBy } from '@shared/data/types/conversationList'

import { ResourceList } from './ResourceList'
import { useResourceListSectionToggle } from './ResourceListContext'

type ConversationListOption<TMode extends string> = {
  label: string
  value: TMode
}

type ConversationListMenuAction = {
  active?: boolean
  icon: ReactNode
  label: string
  onSelect: () => void | Promise<void>
}

type ConversationListSectionToggle = {
  collapseLabel: string
  expandLabel: string
  ids: readonly string[]
}

type ConversationListOptionsMenuProps<TMode extends string> = {
  historyAction?: ConversationListMenuAction
  manageAction?: ConversationListMenuAction
  mode: TMode
  native?: boolean
  onChange: (mode: TMode) => void
  options: readonly ConversationListOption<TMode>[]
  sectionToggle?: ConversationListSectionToggle
  title: string
  sort: ConversationListSort
  onSortChange: (sort: ConversationListSort) => void
}

const SORT_LABEL_KEYS: Record<ConversationListSortBy, string> = {
  lastActivityAt: 'chat.list.sort.last_updated',
  createdAt: 'chat.list.sort.date_created',
  name: 'chat.list.sort.name',
  orderKey: 'chat.list.sort.manually'
}
const SORT_OPTIONS: ConversationListSortBy[] = ['lastActivityAt', 'createdAt', 'name', 'orderKey']

export function ConversationListOptionsMenu<TMode extends string>({
  historyAction,
  manageAction,
  mode,
  native = false,
  onChange,
  options,
  sectionToggle,
  title,
  sort,
  onSortChange
}: ConversationListOptionsMenuProps<TMode>) {
  const { t } = useTranslation()
  const [open, setOpen] = useState(false)
  const [skipExitAnimation, setSkipExitAnimation] = useState(false)
  const nativeSectionToggle = useResourceListSectionToggle(native ? sectionToggle?.ids : undefined)
  const selectedOption = options.find((option) => option.value === mode)
  const runAfterMenuClose = (action: () => void) => {
    setOpen(false)
    window.setTimeout(action, 0)
  }

  const changeSortBy = (by: ConversationListSortBy) => {
    onSortChange(by === 'orderKey' ? { by } : { by, direction: sort.by === 'orderKey' ? 'desc' : sort.direction })
  }

  if (native) {
    const directionItems: CommandContextMenuExtraItem[] =
      sort.by === 'orderKey'
        ? []
        : [
            { type: 'separator' },
            ...(['desc', 'asc'] as const).map((direction) => ({
              type: 'item' as const,
              id: `direction:${direction}`,
              label: t(direction === 'desc' ? 'chat.list.sort.descending' : 'chat.list.sort.ascending'),
              checked: sort.direction === direction,
              onSelect: () => onSortChange({ ...sort, direction })
            }))
          ]
    const items: CommandContextMenuExtraItem[] = [
      {
        type: 'submenu',
        id: 'grouping',
        label: title,
        children: options.map((option) => ({
          type: 'item',
          id: `grouping:${option.value}`,
          label: option.label,
          checked: option.value === mode,
          onSelect: () => onChange(option.value)
        }))
      },
      {
        type: 'submenu',
        id: 'sorting',
        label: t('chat.list.sort.title'),
        children: [
          ...SORT_OPTIONS.map((by) => ({
            type: 'item' as const,
            id: `sorting:${by}`,
            label: t(SORT_LABEL_KEYS[by]),
            checked: by === sort.by,
            onSelect: () => changeSortBy(by)
          })),
          ...directionItems
        ]
      }
    ]
    if (nativeSectionToggle && sectionToggle) {
      items.push({
        type: 'item',
        id: 'toggle-groups',
        label: nativeSectionToggle.hasExpandedGroup ? sectionToggle.collapseLabel : sectionToggle.expandLabel,
        enabled: nativeSectionToggle.enabled,
        onSelect: nativeSectionToggle.toggle
      })
    }
    if (historyAction || manageAction) items.push({ type: 'separator' })
    for (const [id, action] of [
      ['history', historyAction],
      ['manage', manageAction]
    ] as const) {
      if (action) {
        items.push({
          type: 'item',
          id,
          label: action.label,
          checked: action.active || undefined,
          onSelect: action.onSelect
        })
      }
    }

    return (
      <Tooltip title={t('chat.list.options')} delay={500}>
        <CommandPopupMenu
          location="webcontents.context"
          presentationMode="native"
          deferActionsUntilClosed
          extraItems={items}
          onOpenChange={setOpen}>
          <ResourceList.HeaderActionButton
            type="button"
            aria-label={t('chat.list.options')}
            aria-haspopup="menu"
            aria-expanded={open}
            data-state={open ? 'open' : 'closed'}>
            <MoreHorizontal className="block" />
          </ResourceList.HeaderActionButton>
        </CommandPopupMenu>
      </Tooltip>
    )
  }

  const renderAction = (action: ConversationListMenuAction) => (
    <DropdownMenuItem
      aria-current={action.active ? 'page' : undefined}
      className={action.active ? 'bg-accent' : undefined}
      onSelect={() => {
        // Navigation hides the trigger before an animated exit can finish.
        setSkipExitAnimation(true)
        setOpen(false)
        void action.onSelect()
      }}>
      {action.icon}
      <span>{action.label}</span>
    </DropdownMenuItem>
  )

  return (
    <DropdownMenu
      open={open}
      onOpenChange={(nextOpen) => {
        if (nextOpen) setSkipExitAnimation(false)
        setOpen(nextOpen)
      }}>
      <Tooltip title={t('chat.list.options')} delay={500}>
        <DropdownMenuTrigger asChild>
          <ResourceList.HeaderActionButton type="button" aria-label={t('chat.list.options')}>
            <MoreHorizontal className="block" />
          </ResourceList.HeaderActionButton>
        </DropdownMenuTrigger>
      </Tooltip>
      <DropdownMenuContent
        align="end"
        className={cn(
          'w-max min-w-48 max-w-(--radix-dropdown-menu-content-available-width)',
          skipExitAnimation && 'data-[state=closed]:animate-none!'
        )}>
        <DropdownMenuSub>
          <DropdownMenuSubTrigger>
            <Group size={16} />
            <span className="flex-1">{title}</span>
            <span className="text-muted-foreground text-xs">{selectedOption?.label}</span>
          </DropdownMenuSubTrigger>
          <DropdownMenuPortal>
            <DropdownMenuSubContent>
              <DropdownMenuRadioGroup value={mode} aria-label={title}>
                {options.map((option) => (
                  <DropdownMenuRadioItem
                    key={option.value}
                    value={option.value}
                    onSelect={() => runAfterMenuClose(() => onChange(option.value))}>
                    {option.label}
                  </DropdownMenuRadioItem>
                ))}
              </DropdownMenuRadioGroup>
            </DropdownMenuSubContent>
          </DropdownMenuPortal>
        </DropdownMenuSub>
        <DropdownMenuSub>
          <DropdownMenuSubTrigger>
            <ArrowDownUp size={16} />
            <span className="flex-1">{t('chat.list.sort.title')}</span>
            <span className="text-muted-foreground text-xs">{t(SORT_LABEL_KEYS[sort.by])}</span>
          </DropdownMenuSubTrigger>
          <DropdownMenuPortal>
            <DropdownMenuSubContent>
              <DropdownMenuRadioGroup value={sort.by} aria-label={t('chat.list.sort.title')}>
                {SORT_OPTIONS.map((by) => (
                  <DropdownMenuRadioItem key={by} value={by} onSelect={() => runAfterMenuClose(() => changeSortBy(by))}>
                    {t(SORT_LABEL_KEYS[by])}
                  </DropdownMenuRadioItem>
                ))}
              </DropdownMenuRadioGroup>
              {sort.by !== 'orderKey' && (
                <>
                  <DropdownMenuSeparator />
                  <DropdownMenuRadioGroup value={sort.direction} aria-label={t('chat.list.sort.direction')}>
                    {(['desc', 'asc'] as const).map((direction) => (
                      <DropdownMenuRadioItem
                        key={direction}
                        value={direction}
                        onSelect={() => runAfterMenuClose(() => onSortChange({ ...sort, direction }))}>
                        {t(direction === 'desc' ? 'chat.list.sort.descending' : 'chat.list.sort.ascending')}
                      </DropdownMenuRadioItem>
                    ))}
                  </DropdownMenuRadioGroup>
                </>
              )}
            </DropdownMenuSubContent>
          </DropdownMenuPortal>
        </DropdownMenuSub>
        {sectionToggle && sectionToggle.ids.length > 0 && (
          <DropdownMenuItem asChild>
            <ResourceList.SectionToggleMenuItem
              className="gap-2 rounded-sm px-2"
              expandIcon={<ChevronsUpDown size={16} />}
              collapseIcon={<ChevronsDownUp size={16} />}
              sectionIds={sectionToggle.ids}
              expandLabel={sectionToggle.expandLabel}
              collapseLabel={sectionToggle.collapseLabel}
              onClick={() => setOpen(false)}
            />
          </DropdownMenuItem>
        )}
        {(historyAction || manageAction) && (
          <>
            <DropdownMenuSeparator />
            {historyAction && renderAction(historyAction)}
            {manageAction && renderAction(manageAction)}
          </>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
