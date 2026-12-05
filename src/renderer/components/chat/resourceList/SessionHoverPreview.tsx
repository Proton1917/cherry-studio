import {
  createContext,
  type ReactElement,
  type ReactNode,
  use,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore
} from 'react'

import { HoverCard, HoverCardContent, HoverCardTrigger } from '@cherrystudio/ui'

type PreviewGroup = {
  isOpen: (id: string) => boolean
  subscribe: (id: string, listener: () => void) => () => void
  enter: (id: string) => void
  leave: (id: string) => void
  change: (id: string, open: boolean) => void
  remove: (id: string) => void
  contextMenuChange: (id: string, open: boolean) => void
}

const PreviewContext = createContext<PreviewGroup | null>(null)

export function SessionHoverPreviewGroup({ children, enabled = true }: { children: ReactNode; enabled?: boolean }) {
  const activeId = useRef<string | null>(null)
  const listenersById = useRef(new Map<string, Set<() => void>>())
  const setActiveId = useCallback((id: string | null) => {
    const previous = activeId.current
    if (previous === id) return
    activeId.current = id
    if (previous !== null) listenersById.current.get(previous)?.forEach((listener) => listener())
    if (id !== null) listenersById.current.get(id)?.forEach((listener) => listener())
  }, [])
  const contextMenus = useRef(new Set<string>())
  const warm = useRef(false)
  const candidate = useRef<string | null>(null)
  const reset = useCallback(() => {
    warm.current = false
    candidate.current = null
    setActiveId(null)
  }, [setActiveId])
  const contextMenuChange = useCallback(
    (id: string, open: boolean) => {
      if (open) contextMenus.current.add(id)
      else if (!contextMenus.current.delete(id)) return
      reset()
    },
    [reset]
  )
  const remove = useCallback(
    (id: string) => {
      if (candidate.current === id) candidate.current = null
      if (activeId.current === id) setActiveId(null)
    },
    [setActiveId]
  )

  useEffect(() => {
    if (!enabled) reset()
  }, [enabled, reset])
  useEffect(() => {
    // Hovering a title does not move keyboard focus out of the message editor.
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') reset()
    }
    document.addEventListener('keydown', onKeyDown, true)
    window.addEventListener('blur', reset)
    document.addEventListener('visibilitychange', reset)
    return () => {
      document.removeEventListener('keydown', onKeyDown, true)
      window.removeEventListener('blur', reset)
      document.removeEventListener('visibilitychange', reset)
      reset()
    }
  }, [reset])

  const group = useMemo<PreviewGroup>(
    () => ({
      isOpen: (id) => enabled && activeId.current === id,
      subscribe(id, listener) {
        const listeners = listenersById.current.get(id) ?? new Set<() => void>()
        listeners.add(listener)
        listenersById.current.set(id, listeners)
        return () => {
          listeners.delete(listener)
          if (listeners.size === 0) listenersById.current.delete(id)
        }
      },
      enter(id) {
        if (!enabled || contextMenus.current.size > 0) return
        candidate.current = id
        if (activeId.current === id) warm.current = true
        if (warm.current) setActiveId(id)
      },
      leave(id) {
        if (candidate.current === id) candidate.current = null
      },
      change(id, open) {
        if (open) {
          // Ignore delayed opens after scrolling, dismissal, or moving to another row.
          if (!enabled || contextMenus.current.size > 0 || candidate.current !== id) return
          warm.current = true
          setActiveId(id)
        } else if (activeId.current === id) {
          setActiveId(null)
        }
      },
      remove,
      contextMenuChange
    }),
    [enabled, remove, contextMenuChange, setActiveId]
  )

  return (
    <PreviewContext value={group}>
      <div
        className="contents"
        onPointerLeave={() => {
          warm.current = false
        }}
        onScrollCapture={reset}
        onPointerDownCapture={(event) => {
          if (!(event.target instanceof Element && event.target.closest('[data-slot="hover-card-content"]'))) reset()
        }}>
        {children}
      </div>
    </PreviewContext>
  )
}

export function useSessionHoverPreviewContextMenu(id: string) {
  const contextMenuChange = use(PreviewContext)?.contextMenuChange
  useEffect(() => () => contextMenuChange?.(id, false), [contextMenuChange, id])
  return useCallback((open: boolean) => contextMenuChange?.(id, open), [contextMenuChange, id])
}

export function SessionHoverPreview({
  id,
  content,
  children
}: {
  id: string
  content: ReactNode
  children: ReactElement
}) {
  const group = use(PreviewContext)
  if (!group) throw new Error('SessionHoverPreview requires SessionHoverPreviewGroup')
  const { remove } = group
  useEffect(() => () => remove(id), [id, remove])
  const subscribe = useCallback((listener: () => void) => group.subscribe(id, listener), [group, id])
  const getSnapshot = useCallback(() => group.isOpen(id), [group, id])
  const open = useSyncExternalStore(subscribe, getSnapshot)
  const triggerRef = useRef<HTMLAnchorElement>(null)
  const [sideOffset, setSideOffset] = useState(12)

  useLayoutEffect(() => {
    if (!open || !triggerRef.current) return
    const trigger = triggerRef.current
    const boundary = trigger.closest('[role="option"]')
    if (!boundary) return

    const updateOffset = () => {
      setSideOffset(Math.max(0, boundary.getBoundingClientRect().right - trigger.getBoundingClientRect().right) + 12)
    }
    updateOffset()
    const observer = new ResizeObserver(updateOffset)
    observer.observe(trigger)
    observer.observe(boundary)
    return () => observer.disconnect()
  }, [open])

  return (
    <HoverCard open={open} onOpenChange={(next) => group.change(id, next)} openDelay={500} closeDelay={100}>
      <HoverCardTrigger
        ref={triggerRef}
        asChild
        className="content-center self-stretch"
        onPointerEnter={(event) => {
          if (event.pointerType !== 'touch') group.enter(id)
        }}
        onPointerLeave={(event) => {
          if (event.pointerType !== 'touch') group.leave(id)
        }}>
        {children}
      </HoverCardTrigger>
      {open && (
        <HoverCardContent
          side="right"
          sideOffset={sideOffset}
          className="w-auto max-w-80 animate-none! p-3 text-xs break-words"
          onPointerEnter={(event) => {
            if (event.pointerType !== 'touch') group.enter(id)
          }}
          onPointerLeave={(event) => {
            if (event.pointerType !== 'touch') group.leave(id)
          }}
          onClick={(event) => event.stopPropagation()}>
          {content}
        </HoverCardContent>
      )}
    </HoverCard>
  )
}
