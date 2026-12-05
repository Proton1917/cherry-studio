import { Copy, FolderClosed, Pencil, Trash2 } from 'lucide-react'
import { useTranslation } from 'react-i18next'

import { loggerService } from '@logger'
import { CommandContextMenu, type CommandContextMenuExtraItem } from '@renderer/components/command'
import SidebarShortcutIcon from '@renderer/components/icons/SidebarShortcutIcon'
import { toast } from '@renderer/services/toast'
import { isMac } from '@renderer/utils/platform'

import type { FileItem } from './fileDisplay'

const logger = loggerService.withContext('FileContextMenu')

export interface FileContextMenuActions {
  isSidebarPinned: (id: string) => boolean
  onRename: (id: string) => void
  onDelete: (id: string) => void
  onShowInFolder: (id: string) => void
  onToggleSidebar: (file: FileItem) => void
}

export function FileContextMenu({
  file,
  actions,
  children,
  showRename = true,
  showDelete = true,
  deleteDisabled = false
}: {
  file: FileItem
  actions: FileContextMenuActions
  children: React.ReactNode
  showRename?: boolean
  showDelete?: boolean
  deleteDisabled?: boolean
}) {
  const { t } = useTranslation()
  const { sourcePath } = file
  const sidebarPinned = actions.isSidebarPinned(file.id)

  const copyPath = async (path: string) => {
    try {
      await navigator.clipboard.writeText(path)
      toast.success(t('common.copied'))
    } catch (error) {
      logger.error('Failed to copy file path', error as Error)
      toast.error(t('common.copy_failed'))
    }
  }

  const items: CommandContextMenuExtraItem[] = []
  if (!file.isMissing && showRename) {
    items.push({
      type: 'item',
      id: 'file.rename',
      label: t('files.rename'),
      icon: <Pencil size={12} />,
      onSelect: () => actions.onRename(file.id)
    })
  }
  if (!file.isMissing) {
    items.push({
      type: 'item',
      id: 'file.show-in-folder',
      label: t('files.show_in_folder'),
      icon: <FolderClosed size={12} />,
      onSelect: () => actions.onShowInFolder(file.id)
    })
  }
  if (sourcePath) {
    items.push({
      type: 'item',
      id: 'file.copy-path',
      label: t('agent.preview_pane.copy_path'),
      icon: <Copy size={12} />,
      onSelect: () => void copyPath(sourcePath)
    })
  }
  if (!file.isMissing || sidebarPinned) {
    items.push({
      type: 'item',
      id: 'file.toggle-sidebar',
      label: t(sidebarPinned ? 'launchpad.unpin_from_sidebar' : 'launchpad.pin_to_sidebar'),
      icon: <SidebarShortcutIcon pinned={sidebarPinned} size={12} />,
      onSelect: () => actions.onToggleSidebar(file)
    })
  }
  if (showDelete) {
    if (items.length) items.push({ type: 'separator' })
    items.push({
      type: 'item',
      id: 'file.delete',
      label: file.origin === 'external' ? t('files.remove_from_library') : t('files.delete.label'),
      icon: <Trash2 size={12} />,
      enabled: !deleteDisabled,
      destructive: true,
      onSelect: () => actions.onDelete(file.id)
    })
  }

  return (
    <CommandContextMenu
      location="webcontents.context"
      nativeOnMac
      presentationMode={isMac ? undefined : 'cherry'}
      extraItems={items}
      contentClassName="min-w-32">
      {children}
    </CommandContextMenu>
  )
}
