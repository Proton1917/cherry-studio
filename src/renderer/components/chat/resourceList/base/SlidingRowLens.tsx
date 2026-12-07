import { useLayoutEffect, useRef } from 'react'

import { isMac } from '@renderer/utils/platform'

/**
 * A glass lens that sits on the selected row and slides when the selection changes.
 * Hover and keyboard focus are styled on the rows themselves (resource-navigation.css).
 */
export function SlidingRowLens({ rowSelector, selectedSelector }: { rowSelector: string; selectedSelector: string }) {
  const lensRef = useRef<HTMLSpanElement>(null)

  useLayoutEffect(() => {
    const lens = lensRef.current
    const container = lens?.parentElement
    if (!isMac || !container || !lens) return

    let frame = 0
    let resume = 0
    let snap = false

    const hide = () => lens.removeAttribute('data-visible')
    const position = () => {
      frame = 0
      const selected = container.querySelector<HTMLElement>(selectedSelector)
      const row = selected?.matches(rowSelector) ? selected : null
      const bounds = row?.getBoundingClientRect()
      if (!row || !bounds?.height) return hide()

      const outer = container.getBoundingClientRect()
      const clip = row.closest('[role="listbox"]')?.getBoundingClientRect() ?? outer
      // A sticky group header can cover a row that is still inside the viewport.
      const topHit = document.elementFromPoint?.(bounds.left + bounds.width / 2, bounds.top + 1)
      if (
        bounds.top < clip.top - 1 ||
        bounds.bottom > clip.bottom + 1 ||
        topHit?.closest('[data-model-picker-group]')
      ) {
        return hide()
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
      const scaleX = container.offsetWidth / outer.width
      const scaleY = container.offsetHeight / outer.height
      const x = (bounds.left - outer.left) * scaleX - container.clientLeft + container.scrollLeft
      const y = (bounds.top - outer.top) * scaleY - container.clientTop + container.scrollTop
      lens.style.width = `${bounds.width * scaleX}px`
      lens.style.height = `${bounds.height * scaleY}px`
      lens.style.transform = `translate3d(${x}px, ${y}px, 0)`
      lens.setAttribute('data-visible', '')
    }
    const schedule = () => {
      if (!frame) frame = requestAnimationFrame(position)
    }
    const onScroll = () => {
      snap = true
      schedule()
    }

    const changes = new MutationObserver(schedule)
    changes.observe(container, {
      subtree: true,
      childList: true,
      attributes: true,
      attributeFilter: ['aria-selected', 'aria-current', 'data-resource-current', 'data-virtual-scrolling']
    })
    const resize = new ResizeObserver(schedule)
    resize.observe(container)
    container.addEventListener('scroll', onScroll, true)
    position()
    return () => {
      cancelAnimationFrame(frame)
      cancelAnimationFrame(resume)
      changes.disconnect()
      resize.disconnect()
      container.removeEventListener('scroll', onScroll, true)
    }
  }, [rowSelector, selectedSelector])

  return isMac ? <span ref={lensRef} className="mac-sliding-row-lens" aria-hidden="true" /> : null
}
