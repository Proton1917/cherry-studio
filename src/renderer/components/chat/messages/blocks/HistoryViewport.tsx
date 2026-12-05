import { type ReactNode, useLayoutEffect, useRef, useState } from 'react'
import { flushSync } from 'react-dom'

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
  const [capturing, setCapturing] = useState(false)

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
    const onCapture = (event: Event) => {
      if (!(event instanceof ImageCaptureEvent)) return
      flushSync(() => setCapturing(true))
      event.preparations.push(Promise.resolve(() => setCapturing(false)))
      event.preparations.push(waitForCaptureAssets(element).then(() => () => {}))
    }
    element.addEventListener(ImageCaptureEvent.type, onCapture)
    return () => {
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
      {visible || capturing ? (
        children
      ) : (
        <div
          className="overflow-clip whitespace-pre-wrap break-words"
          style={{ height: height.current ?? estimate, contain: 'strict', contentVisibility: 'auto' }}>
          {text}
        </div>
      )}
    </div>
  )
}
