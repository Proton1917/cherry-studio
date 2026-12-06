import { ArrowLeft } from 'lucide-react'
import { useLayoutEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'

import { Button, Tooltip } from '@cherrystudio/ui'
import { OpenInNewWindowIcon } from '@renderer/components/icons/WindowIcons'
import { useLeadingWindowControlsOverlay } from '@renderer/hooks/useLeadingWindowControlsOverlay'
import useMacTransparentWindow from '@renderer/hooks/useMacTransparentWindow'
import { isMac, isWin } from '@renderer/utils/platform'
import { cn } from '@renderer/utils/style'

import { WindowControls } from '../WindowControls'
import { ShellTabBarActions } from './ShellTabBarActions'

import './ShellNavigation.css'

interface MainWindowTitleBarProps {
  activeTabId: string
  showBack: boolean
  showDetach?: boolean
  isFullscreen: boolean
  closeTab: (id: string) => void
  detachTab: (id: string) => void
}

export function MainWindowTitleBar({
  activeTabId,
  showBack,
  showDetach = true,
  isFullscreen,
  closeTab,
  detachTab
}: MainWindowTitleBarProps) {
  const { t } = useTranslation()
  const transparent = useMacTransparentWindow()
  const hasLeadingWindowControls = useLeadingWindowControlsOverlay()
  const [macWindowControls, setMacWindowControls] = useState<{
    width: number
    height: number
    scale: number
  } | null>(null)
  useLayoutEffect(() => {
    if (!isMac) return
    const overlay = (
      navigator as Navigator & {
        windowControlsOverlay?: EventTarget & { visible: boolean; getTitlebarAreaRect(): DOMRect }
      }
    ).windowControlsOverlay
    if (!overlay) return
    const update = () => {
      const { x, width, height } = overlay.getTitlebarAreaRect()
      if (!overlay.visible || height <= 0 || Math.abs(x + width - window.innerWidth) > 1) return
      const scale = window.devicePixelRatio
      setMacWindowControls((current) =>
        current?.height === height && current.scale === scale
          ? current
          : { width: window.innerWidth - width, height, scale }
      )
    }
    update()
    overlay.addEventListener('geometrychange', update)
    window.addEventListener('resize', update)
    return () => {
      overlay.removeEventListener('geometrychange', update)
      window.removeEventListener('resize', update)
    }
  }, [])
  const leadingWindowControlsWidth =
    isMac && macWindowControls ? `${macWindowControls.width}px` : 'env(titlebar-area-x, 0px)'
  return (
    <header
      data-ui="app.title-bar"
      className={cn(
        'flex h-11 w-full shrink-0 select-none items-center [-webkit-app-region:drag]',
        transparent ? 'bg-transparent' : 'bg-sidebar'
      )}
      style={{
        minHeight: isWin ? 'env(titlebar-area-height, 0px)' : undefined,
        paddingLeft:
          (isMac || hasLeadingWindowControls) && !isFullscreen ? `calc(${leadingWindowControlsWidth} + 2px)` : undefined
      }}>
      {showBack && (
        <Button
          type="button"
          variant="ghost"
          onClick={() => closeTab(activeTabId)}
          className="gap-1 text-muted-foreground [-webkit-app-region:no-drag]">
          <ArrowLeft size={16} />
          {t('common.back')}
        </Button>
      )}
      <div className="flex-1" />
      {showBack ? (
        <>
          {showDetach && (
            <Tooltip content={t('tab.open_in_new_window')} placement="bottom">
              <Button
                type="button"
                variant="ghost"
                size="icon"
                aria-label={t('tab.open_in_new_window')}
                onClick={() => detachTab(activeTabId)}
                className="mr-2 [-webkit-app-region:no-drag]">
                <OpenInNewWindowIcon size={16} />
              </Button>
            </Tooltip>
          )}
          <WindowControls />
        </>
      ) : (
        <ShellTabBarActions />
      )}
    </header>
  )
}
