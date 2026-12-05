import { type RefObject, useLayoutEffect, useRef } from 'react'

import { isMac } from '@renderer/utils/platform'

export function SlidingRowLens({
  keyboardRef,
  rowSelector,
  selectedSelector,
  selectionOnly = false
}: {
  keyboardRef?: RefObject<HTMLElement | null>
  rowSelector: string
  selectedSelector: string
  selectionOnly?: boolean
}) {
  const lensRef = useRef<HTMLSpanElement>(null)

  useLayoutEffect(() => {
    const lens = lensRef.current
    const container = lens?.parentElement
    if (!isMac || !container || !lens) return
    const keyboard = keyboardRef?.current

    let hovered: HTMLElement | null = null
    let pointer: { x: number; y: number } | null = null
    let selected: HTMLElement | null = null
    let frame = 0
    let resume = 0
    let snap = false
    let followsKeyboard = true
    let refreshSelection = true
    const findRow = (target: EventTarget | null) => {
      const row = target instanceof Element ? target.closest<HTMLElement>(rowSelector) : null
      return row && container.contains(row) ? row : null
    }
    const rowAtTarget = (target: Element) =>
      findRow(target) ?? target.closest('[data-sliding-row-slot]')?.querySelector<HTMLElement>(rowSelector) ?? null

    const position = () => {
      frame = 0
      if (pointer) {
        const hit = document.elementFromPoint(pointer.x, pointer.y)
        if (hit && container.contains(hit)) {
          hovered = rowAtTarget(hit)
          const scrolling = hit.closest('[data-virtual-scrolling="true"]')
          if (!hovered && scrolling) {
            // 滚动期间列表暂停行的鼠标事件，按已挂载行的实际位置定位。
            for (const slot of scrolling.querySelectorAll<HTMLElement>('[data-sliding-row-slot]')) {
              const rect = slot.getBoundingClientRect()
              if (
                pointer.y >= rect.top &&
                pointer.y < rect.bottom &&
                pointer.x >= rect.left &&
                pointer.x < rect.right
              ) {
                hovered = slot.querySelector<HTMLElement>(rowSelector)
                break
              }
            }
          }
        } else {
          hovered = null
        }
      }
      if (refreshSelection) selected = container.querySelector<HTMLElement>(selectedSelector)
      refreshSelection = false
      const focused = document.activeElement
      const focusRow =
        !selectionOnly && followsKeyboard && focused?.matches(':focus-visible')
          ? (findRow(document.getElementById(focused.getAttribute('aria-activedescendant') ?? '')) ?? findRow(focused))
          : null
      const row = pointer ? hovered : (focusRow ?? selected)
      const bounds = row?.getBoundingClientRect()
      if (!row || !bounds || !bounds.height) {
        lens.removeAttribute('data-visible')
        return
      }
      const viewport = row.closest('[role="listbox"]')?.getBoundingClientRect()
      const outer = container.getBoundingClientRect()
      const clip = viewport ?? outer
      const topHit = keyboard && document.elementFromPoint?.(bounds.left + bounds.width / 2, bounds.top + 1)
      if (
        bounds.top < clip.top - 1 ||
        bounds.bottom > clip.bottom + 1 ||
        topHit?.closest('[data-model-picker-group]')
      ) {
        lens.removeAttribute('data-visible')
        return
      }
      if (snap || !lens.hasAttribute('data-visible')) {
        lens.setAttribute('data-snap', '')
        cancelAnimationFrame(resume)
        resume = requestAnimationFrame(() => {
          resume = requestAnimationFrame(() => lens.removeAttribute('data-snap'))
        })
      }
      snap = false
      // 弹出动画会缩放视口中的矩形。位移和尺寸换回布局坐标后，高亮随容器同步缩放。
      const style = getComputedStyle(container)
      let layoutWidth = Number.parseFloat(style.width)
      let layoutHeight = Number.parseFloat(style.height)
      if (style.boxSizing === 'content-box') {
        layoutWidth +=
          Number.parseFloat(style.paddingLeft) +
          Number.parseFloat(style.paddingRight) +
          Number.parseFloat(style.borderLeftWidth) +
          Number.parseFloat(style.borderRightWidth)
        layoutHeight +=
          Number.parseFloat(style.paddingTop) +
          Number.parseFloat(style.paddingBottom) +
          Number.parseFloat(style.borderTopWidth) +
          Number.parseFloat(style.borderBottomWidth)
      }
      const scaleX = layoutWidth / outer.width
      const scaleY = layoutHeight / outer.height
      const x = (bounds.left - outer.left) * scaleX - container.clientLeft + container.scrollLeft
      const y = (bounds.top - outer.top) * scaleY - container.clientTop + container.scrollTop
      lens.style.width = `${bounds.width * scaleX}px`
      lens.style.height = `${bounds.height * scaleY}px`
      lens.style.transform = `translate3d(${x}px, ${y}px, 0)`
      lens.toggleAttribute('data-current', row === selected)
      lens.toggleAttribute('data-keyboard', row === focusRow && !hovered)
      lens.setAttribute('data-visible', '')
    }
    const schedule = () => {
      if (!frame) frame = requestAnimationFrame(position)
    }
    const onPointer = (event: PointerEvent) => {
      if (event.pointerType === 'touch') return
      const target = event.target
      if (!(target instanceof Element)) return
      if (!target.closest('[role="listbox"]')) {
        onLeave()
        return
      }
      const row = rowAtTarget(target)
      const sameRow = pointer !== null && row === hovered
      pointer = { x: event.clientX, y: event.clientY }
      followsKeyboard = false
      if (sameRow) return
      hovered = row
      schedule()
    }
    const onLeave = () => {
      if (!pointer) return
      pointer = null
      hovered = null
      schedule()
    }
    const onScroll = () => {
      snap = true
      schedule()
    }
    const onKey = () => {
      followsKeyboard = true
      pointer = null
      hovered = null
      schedule()
    }
    const onFocus = (event: FocusEvent) => {
      if (event.target instanceof Element && event.target.matches(':focus-visible')) followsKeyboard = true
      schedule()
    }
    const changes = new MutationObserver(() => {
      refreshSelection = true
      schedule()
    })
    changes.observe(container, {
      subtree: true,
      childList: true,
      attributes: true,
      attributeFilter: [
        'aria-selected',
        'aria-current',
        'aria-activedescendant',
        'data-resource-current',
        'data-virtual-scrolling'
      ]
    })
    if (keyboard) changes.observe(keyboard, { attributes: true, attributeFilter: ['aria-activedescendant'] })
    const resize = new ResizeObserver(schedule)
    resize.observe(container)
    if (!selectionOnly) {
      container.addEventListener('pointerover', onPointer)
      container.addEventListener('pointermove', onPointer)
      container.addEventListener('pointerleave', onLeave)
      container.addEventListener('focusin', onFocus)
      container.addEventListener('focusout', schedule)
      container.addEventListener('keydown', onKey)
    }
    container.addEventListener('scroll', onScroll, true)
    keyboard?.addEventListener('keydown', onKey)
    keyboard?.addEventListener('focus', onFocus)
    keyboard?.addEventListener('blur', schedule)
    position()
    return () => {
      cancelAnimationFrame(frame)
      cancelAnimationFrame(resume)
      changes.disconnect()
      resize.disconnect()
      container.removeEventListener('pointerover', onPointer)
      container.removeEventListener('pointermove', onPointer)
      container.removeEventListener('pointerleave', onLeave)
      container.removeEventListener('scroll', onScroll, true)
      container.removeEventListener('focusin', onFocus)
      container.removeEventListener('focusout', schedule)
      container.removeEventListener('keydown', onKey)
      keyboard?.removeEventListener('keydown', onKey)
      keyboard?.removeEventListener('focus', onFocus)
      keyboard?.removeEventListener('blur', schedule)
    }
  }, [keyboardRef, rowSelector, selectedSelector, selectionOnly])

  return isMac ? <span ref={lensRef} className="mac-sliding-row-lens" aria-hidden="true" /> : null
}
