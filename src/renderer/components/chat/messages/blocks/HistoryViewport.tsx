import { type ReactNode, useEffect, useLayoutEffect, useRef, useState } from 'react'

import { ImageCaptureEvent, waitForCaptureAssets } from '@renderer/utils/image'

const subscribers = new WeakMap<Element, (entry: IntersectionObserverEntry) => void>()
let observer: IntersectionObserver

export function HistoryViewport({
  estimate,
  text,
  retainOnInteraction,
  children
}: {
  estimate: string
  text?: string
  retainOnInteraction?: boolean
  children: ReactNode
}) {
  const root = useRef<HTMLDivElement>(null)
  const interacted = useRef(false)
  const height = useRef<number>(undefined)
  const [visible, setVisible] = useState(false)
  const [capture, setCapture] = useState<PromiseWithResolvers<void> | null>(null)

  // 工具卡片在 useEffect 中注册截图监听器，等子组件注册后再收集其内容。
  useEffect(() => capture?.resolve(), [capture])

  useLayoutEffect(() => {
    const element = root.current!
    let mounted = false
    observer ??= new IntersectionObserver(
      (entries) => {
        for (const entry of entries) subscribers.get(entry.target)?.(entry)
      },
      { rootMargin: '240px 0px' }
    )
    subscribers.set(element, (entry) => {
      if (mounted === entry.isIntersecting) return
      if (mounted) {
        if (
          interacted.current ||
          element.contains(document.activeElement) ||
          document.getSelection()?.containsNode(element, true)
        )
          return
        height.current = entry.boundingClientRect.height
      }
      mounted = entry.isIntersecting
      setVisible(mounted)
    })
    observer.observe(element)
    let activeCapture: PromiseWithResolvers<void> | null = null
    let captures = 0
    const onCapture = (event: Event) => {
      if (!(event instanceof ImageCaptureEvent)) return
      activeCapture ??= Promise.withResolvers<void>()
      captures++
      setCapture(activeCapture)
      event.mounts.push(activeCapture.promise)
      event.preparations.push(
        Promise.resolve(() => {
          if (--captures === 0) {
            activeCapture = null
            setCapture(null)
          }
        })
      )
      event.preparations.push(activeCapture.promise.then(() => waitForCaptureAssets(element)).then(() => () => {}))
    }
    element.addEventListener(ImageCaptureEvent.type, onCapture)
    return () => {
      activeCapture?.resolve()
      observer.unobserve(element)
      subscribers.delete(element)
      element.removeEventListener(ImageCaptureEvent.type, onCapture)
    }
  }, [])

  return (
    <div
      ref={root}
      data-image-capture-group
      onPointerDownCapture={
        retainOnInteraction
          ? () => {
              interacted.current = true
            }
          : undefined
      }>
      {visible || capture ? (
        children
      ) : (
        <div
          className="overflow-clip break-words whitespace-pre-wrap"
          style={{ height: height.current ?? estimate, contain: 'strict', contentVisibility: 'auto' }}>
          {text}
        </div>
      )}
    </div>
  )
}
