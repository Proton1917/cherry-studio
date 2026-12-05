import type { ReactNode } from 'react'
import { useCallback, useMemo } from 'react'

import { CommandContextMenu, type CommandContextMenuExtraItem } from '@renderer/components/command'
import ConfirmActionPopup from '@renderer/components/popups/ConfirmActionPopup'

import { type ResourceListItemBase, useResourceListActions, useResourceListItemAccessors } from '../resourceList/base'
import { useSessionHoverPreviewContextMenu } from '../resourceList/SessionHoverPreview'
import { actionsToCommandMenuExtraItems } from './actionMenuItems'
import type { ResolvedAction } from './actionTypes'

type ResourceListActionContextMenuProps<T extends ResourceListItemBase, TActionContext = unknown> = {
  actions?: readonly ResolvedAction<TActionContext>[]
  getActions?: () => readonly ResolvedAction<TActionContext>[]
  item: T
  children: ReactNode
  onAction: (action: ResolvedAction<TActionContext>) => void | Promise<void>
}

const EMPTY_ACTIONS: readonly ResolvedAction[] = []
const EMPTY_EXTRA_ITEMS: readonly CommandContextMenuExtraItem[] = []

/** 资源列表的行菜单使用现有命令菜单，需要确认的动作由 ConfirmActionPopup 执行。 */
export function ResourceListActionContextMenu<T extends ResourceListItemBase, TActionContext = unknown>({
  actions,
  getActions,
  item,
  children,
  onAction
}: ResourceListActionContextMenuProps<T, TActionContext>) {
  const listActions = useResourceListActions()
  const { getItemId } = useResourceListItemAccessors<T>()
  const onContextMenuOpenChange = useSessionHoverPreviewContextMenu(getItemId(item))

  const runAction = useCallback(
    async (action: ResolvedAction<TActionContext>) => {
      if (!action.availability.enabled) return
      const confirm = action.confirm
      if (confirm) {
        // Confirm gates a fallible action: ConfirmActionPopup runs it in-dialog and
        // surfaces failures (toast + retry), so a rejected action is never silent.
        await ConfirmActionPopup.show({
          title: confirm.title,
          content: confirm.description ?? confirm.content,
          okText: confirm.confirmText,
          cancelText: confirm.cancelText,
          danger: confirm.destructive,
          action: () => onAction(action)
        })
        return
      }
      await onAction(action)
    },
    [onAction]
  )

  const extraItems = useMemo(
    () =>
      actionsToCommandMenuExtraItems(
        actions ?? (EMPTY_ACTIONS as readonly ResolvedAction<TActionContext>[]),
        runAction
      ),
    [actions, runAction]
  )
  const getExtraItems = useCallback(
    () => (getActions ? actionsToCommandMenuExtraItems(getActions(), runAction) : extraItems),
    [extraItems, getActions, runAction]
  )

  // Set the active context-menu item on the right-click itself, not via `onOpenChange`:
  // open-change does not include the clicked row, while this wrapper fires for both
  // Cherry and native presentation modes.
  const markActiveItem = useCallback(() => listActions.openContextMenu(getItemId(item)), [listActions, getItemId, item])

  return (
    <CommandContextMenu
      location="webcontents.context"
      nativeOnMac
      onOpenChange={onContextMenuOpenChange}
      extraItems={getActions ? EMPTY_EXTRA_ITEMS : extraItems}
      getExtraItems={getActions ? getExtraItems : undefined}>
      <span className="contents" onContextMenu={markActiveItem}>
        {children}
      </span>
    </CommandContextMenu>
  )
}
