import { Slot } from '@radix-ui/react-slot'
import type { KeyboardEvent, PointerEvent, ReactElement, ReactNode } from 'react'
import { createContext, use, useCallback, useLayoutEffect, useRef } from 'react'

import { cn } from '@cherrystudio/ui/lib/utils'

export const GlassControlsContext = createContext(false)

interface GlassSelectionProps {
  as?: 'nav' | 'div'
  renderRoot?: (content: ReactNode) => ReactElement
  orientation: 'horizontal' | 'vertical'
  value?: string
  className?: string
  role?: 'group'
  nativeKeyboard?: boolean
  nativeInteraction?: boolean
  preservePointerFocus?: boolean
  'aria-label'?: string
  children: ReactNode
}

interface Choice {
  button: HTMLButtonElement
  x: number
  y: number
  width: number
  height: number
  center: number
}

interface Gesture {
  pointerId: number
  start: number
  layoutUnitsPerViewportPixel: number
  origin: Choice
  choices: Choice[]
  preview?: Choice
}

const CHOICE_SELECTOR = 'button[data-glass-choice]'
const DRAG_THRESHOLD = 4

function measureChoices(group: HTMLElement, horizontal: boolean): Choice[] {
  return Array.from(group.querySelectorAll<HTMLButtonElement>(CHOICE_SELECTOR), (button) => {
    const { offsetWidth: width, offsetHeight: height } = button
    let x = button.offsetLeft
    let y = button.offsetTop
    // 选中层使用容器的布局坐标，弹层打开时的缩放对两者一起生效。
    for (
      let parent = button.offsetParent;
      parent instanceof HTMLElement && parent !== group;
      parent = parent.offsetParent
    ) {
      x += parent.offsetLeft + parent.clientLeft
      y += parent.offsetTop + parent.clientTop
    }
    return { button, x, y, width, height, center: horizontal ? x + width / 2 : y + height / 2 }
  }).sort((a, b) => a.center - b.center)
}

function choiceFromTarget(target: EventTarget | null) {
  return target instanceof Element ? target.closest<HTMLButtonElement>(`${CHOICE_SELECTOR}:not(:disabled)`) : null
}

export function GlassSelection({
  as = 'div',
  renderRoot,
  orientation,
  value,
  className,
  role,
  nativeKeyboard = false,
  nativeInteraction = false,
  preservePointerFocus = false,
  children,
  'aria-label': label
}: GlassSelectionProps) {
  const isMac = use(GlassControlsContext)
  const Group = renderRoot ? Slot : as
  const handleGesture = isMac && !nativeInteraction
  const groupRef = useRef<HTMLElement>(null)
  const lensRef = useRef<HTMLSpanElement>(null)
  const gesture = useRef<Gesture>(null)
  const suppressPointerClick = useRef(false)
  const horizontal = orientation === 'horizontal'
  const setGroupRef = useCallback((element: HTMLElement | null) => {
    groupRef.current = element
  }, [])

  const placeLens = useCallback(
    (choice: Choice, center = choice.center) => {
      const lens = lensRef.current
      if (!lens) return
      const x = horizontal ? center - choice.width / 2 : choice.x
      const y = horizontal ? choice.y : center - choice.height / 2
      const width = `${choice.width}px`
      const height = `${choice.height}px`
      const transform = `translate3d(${x}px, ${y}px, 0px)`
      // 首次显示直接定位，已有位置之间的变化继续使用滑动过渡。
      if (!lens.hasAttribute('data-glass-visible')) {
        lens.style.transitionProperty = 'opacity'
      } else if (lens.style.transform !== transform || lens.style.width !== width || lens.style.height !== height) {
        lens.style.removeProperty('transition-property')
      }
      lens.style.width = width
      lens.style.height = height
      lens.style.transform = transform
      lens.toggleAttribute('data-glass-visible', true)
    },
    [horizontal]
  )

  const showSelection = useCallback(() => {
    const group = groupRef.current
    if (!group || gesture.current?.preview) return
    const choices = measureChoices(group, horizontal)
    const first = choices[0]
    const last = choices.at(-1)
    if (first && last) {
      group.style.setProperty('--glass-strip-x', `${first.x}px`)
      group.style.setProperty('--glass-strip-y', `${first.y}px`)
      group.style.setProperty('--glass-strip-width', `${last.x + last.width - first.x}px`)
      group.style.setProperty('--glass-strip-height', `${last.y + last.height - first.y}px`)
    }
    const selected = choices.find(({ button }) =>
      value === undefined ? button.dataset.state === 'active' : button.dataset.glassChoice === value
    )
    if (selected) placeLens(selected)
    else lensRef.current?.removeAttribute('data-glass-visible')
  }, [horizontal, placeLens, value])

  useLayoutEffect(() => {
    const group = groupRef.current
    if (!isMac || !group) return
    showSelection()
    const observer = new ResizeObserver(showSelection)
    observer.observe(group)
    const changes = nativeInteraction ? new MutationObserver(showSelection) : undefined
    changes?.observe(group, { subtree: true, childList: true, attributes: true, attributeFilter: ['data-state'] })
    return () => {
      observer.disconnect()
      changes?.disconnect()
    }
  }, [isMac, nativeInteraction, showSelection])

  const startGesture = (event: PointerEvent<HTMLElement>) => {
    if (!event.isPrimary || event.button !== 0 || gesture.current) return
    const button = choiceFromTarget(event.target)
    if (!button) return
    const group = event.currentTarget
    const choices = measureChoices(group, horizontal).filter((choice) => !choice.button.disabled)
    const origin = choices.find((choice) => choice.button === button)
    if (!origin) return
    const start = horizontal ? event.clientX : event.clientY
    const bounds = group.getBoundingClientRect()
    const layoutUnitsPerViewportPixel = horizontal
      ? group.offsetWidth / bounds.width
      : group.offsetHeight / bounds.height
    gesture.current = { pointerId: event.pointerId, start, layoutUnitsPerViewportPixel, origin, choices }
    suppressPointerClick.current = false
    button.setPointerCapture(event.pointerId)
    event.currentTarget.dataset.glassPressing = 'true'
  }

  const moveGesture = (event: PointerEvent<HTMLElement>) => {
    const current = gesture.current
    if (!current || current.pointerId !== event.pointerId) return
    const viewportDelta = (horizontal ? event.clientX : event.clientY) - current.start
    if (!current.preview && Math.abs(viewportDelta) < DRAG_THRESHOLD) return
    const delta = viewportDelta * current.layoutUnitsPerViewportPixel
    const first = current.choices[0]
    const last = current.choices[current.choices.length - 1]
    const center = Math.min(last.center, Math.max(first.center, current.origin.center + delta))
    const closest = current.choices.reduce((nearest, choice) =>
      Math.abs(choice.center - center) < Math.abs(nearest.center - center) ? choice : nearest
    )
    if (current.preview !== closest) {
      current.preview?.button.removeAttribute('data-glass-preview')
      closest.button.dataset.glassPreview = 'true'
      current.preview = closest
    }
    event.currentTarget.dataset.glassDragging = 'true'
    placeLens(closest, center)
  }

  const finishGesture = (event: PointerEvent<HTMLElement>, commit: boolean) => {
    const current = gesture.current
    if (!current || current.pointerId !== event.pointerId) return
    gesture.current = null
    event.currentTarget.removeAttribute('data-glass-pressing')
    event.currentTarget.removeAttribute('data-glass-dragging')
    const preview = current.preview
    preview?.button.removeAttribute('data-glass-preview')
    if (commit && preview) {
      suppressPointerClick.current = true
      placeLens(preview)
      if (!preservePointerFocus) preview.button.focus({ preventScroll: true })
      if (preview.button.dataset.glassChoice !== value) preview.button.click()
    } else {
      showSelection()
    }
  }

  const navigate = (event: KeyboardEvent<HTMLElement>) => {
    if (event.altKey || event.metaKey || event.ctrlKey || event.shiftKey) return
    const previous = horizontal ? 'ArrowLeft' : 'ArrowUp'
    const next = horizontal ? 'ArrowRight' : 'ArrowDown'
    if (![previous, next, 'Home', 'End'].includes(event.key)) return
    const button = choiceFromTarget(event.target)
    if (!button) return
    const choices = measureChoices(event.currentTarget, horizontal).filter((choice) => !choice.button.disabled)
    const current = choices.findIndex((choice) => choice.button === button)
    const index =
      event.key === 'Home' ? 0 : event.key === 'End' ? choices.length - 1 : current + (event.key === next ? 1 : -1)
    event.preventDefault()
    event.stopPropagation()
    const target = choices[index]?.button
    target?.focus({ preventScroll: true })
    if (target && target.dataset.glassChoice !== value) target.click()
  }

  const content = (
    <>
      {isMac && <span ref={lensRef} aria-hidden data-glass-indicator />}
      {children}
    </>
  )
  return (
    <Group
      ref={setGroupRef}
      role={role}
      aria-label={label}
      className={cn(className, isMac && 'mac-glass-selection')}
      data-glass-selection={isMac ? orientation : undefined}
      onPointerDown={handleGesture ? startGesture : undefined}
      onPointerMove={handleGesture ? moveGesture : undefined}
      onPointerUp={handleGesture ? (event) => finishGesture(event, true) : undefined}
      onPointerCancel={handleGesture ? (event) => finishGesture(event, false) : undefined}
      onLostPointerCapture={handleGesture ? (event) => finishGesture(event, false) : undefined}
      onClickCapture={
        handleGesture
          ? (event) => {
              if (!suppressPointerClick.current || event.detail === 0) return
              suppressPointerClick.current = false
              event.preventDefault()
              event.stopPropagation()
            }
          : undefined
      }
      onKeyDown={handleGesture && !nativeKeyboard ? navigate : undefined}>
      {renderRoot ? renderRoot(content) : content}
    </Group>
  )
}
