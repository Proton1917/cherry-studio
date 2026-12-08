import * as SliderPrimitive from '@radix-ui/react-slider'
import { cva, type VariantProps } from 'class-variance-authority'
import * as React from 'react'

import { cn } from '@cherrystudio/ui/lib/utils'

type SliderMark = {
  value: number
  label: React.ReactNode
}

const sliderTrackVariants = cva(
  cn(
    'relative grow overflow-hidden rounded-full bg-primary/10',
    'data-[orientation=horizontal]:w-full data-[orientation=vertical]:h-full'
  ),
  {
    variants: {
      size: {
        sm: 'data-[orientation=horizontal]:h-1 data-[orientation=vertical]:w-1',
        md: 'data-[orientation=horizontal]:h-1.5 data-[orientation=vertical]:w-1.5',
        lg: 'data-[orientation=horizontal]:h-2 data-[orientation=vertical]:w-2'
      }
    },
    defaultVariants: {
      size: 'md'
    }
  }
)

const sliderThumbVariants = cva(
  cn(
    'block shrink-0 rounded-full border border-background bg-primary shadow-xs transition-[color,box-shadow]',
    'ring-primary/30 hover:ring-4 focus-visible:ring-2 focus-visible:outline-hidden focus-visible:ring-inset',
    'disabled:pointer-events-none disabled:opacity-50'
  ),
  {
    variants: {
      size: {
        sm: 'size-3.5',
        md: 'size-4',
        lg: 'size-5'
      }
    },
    defaultVariants: {
      size: 'md'
    }
  }
)

const sliderMarkLabelVariants = cva('absolute top-0 leading-none whitespace-nowrap text-muted-foreground', {
  variants: {
    size: {
      sm: 'text-[10px]',
      md: 'text-xs',
      lg: 'text-sm'
    }
  },
  defaultVariants: {
    size: 'md'
  }
})

const sliderValueLabelVariants = cva(
  cn(
    'pointer-events-none absolute left-1/2 -translate-x-1/2 -translate-y-full',
    'rounded bg-primary px-1.5 py-0.5 text-primary-foreground',
    'scale-0 opacity-0 transition-all group-hover:scale-100 group-hover:opacity-100'
  ),
  {
    variants: {
      size: {
        sm: '-top-1 text-[10px]',
        md: '-top-1.5 text-xs',
        lg: '-top-2 text-sm'
      }
    },
    defaultVariants: {
      size: 'md'
    }
  }
)

const DRAG_THRESHOLD_PX = 6

function Slider({
  className,
  defaultValue,
  value,
  min = 0,
  max = 100,
  step = 1,
  snapOnRelease = false,
  size,
  marks,
  orientation = 'horizontal',
  showValueLabel,
  formatValueLabel,
  getThumbAriaLabel,
  getThumbAriaValueText,
  onValueChange,
  onValueCommit,
  ref,
  ...props
}: React.ComponentProps<typeof SliderPrimitive.Root> &
  VariantProps<typeof sliderTrackVariants> & {
    /** Single-thumb sliders can track the pointer continuously and settle onto a step on release. */
    snapOnRelease?: boolean
    marks?: SliderMark[]
    showValueLabel?: boolean
    formatValueLabel?: (value: number) => React.ReactNode
    getThumbAriaLabel?: (index: number) => string
    getThumbAriaValueText?: (value: number, index: number) => string
  }) {
  const [localValues, setLocalValues] = React.useState(() =>
    Array.isArray(value) ? value : Array.isArray(defaultValue) ? defaultValue : [min]
  )

  React.useEffect(() => {
    if (Array.isArray(value)) {
      setLocalValues(value)
    }
  }, [value])

  const rootRef = React.useRef<HTMLSpanElement | null>(null)
  const [dragValues, setDragValues] = React.useState<number[] | null>(null)
  const [transitionsReady, setTransitionsReady] = React.useState(false)
  const latestValuesRef = React.useRef<number[]>(Array.isArray(value) ? value : localValues)
  if (Array.isArray(value)) {
    latestValuesRef.current = value
  }
  const pointerStateRef = React.useRef<{
    startCoord: number
    grabOffset: number
    isDragging: boolean
  } | null>(null)
  const canSnap = snapOnRelease && localValues.length === 1
  const dragging = canSnap && dragValues !== null

  // Defer glide transitions until after initial thumb measurement so opening a popover never slides the thumb in.
  React.useEffect(() => {
    if (!canSnap) return
    const frameId = requestAnimationFrame(() => setTransitionsReady(true))
    return () => cancelAnimationFrame(frameId)
  }, [canSnap])
  const snapValues = (values: number[]) =>
    values.map((val) => Math.min(max, Math.max(min, Number((min + Math.round((val - min) / step) * step).toFixed(10)))))
  const isVertical = orientation === 'vertical'

  const setMergedRootRef = React.useCallback(
    (node: HTMLSpanElement | null) => {
      rootRef.current = node
      if (typeof ref === 'function') ref(node)
      else if (ref) ref.current = node
    },
    [ref]
  )

  // Map pointer coordinates across the actual thumb-center travel span instead of the outer root box.
  const valueFromPointerCoord = (coord: number, grabOffset: number): number | null => {
    const root = rootRef.current
    if (!root || max === min) return null
    const rect = root.getBoundingClientRect()
    const axisSize = isVertical ? rect.height : rect.width
    if (axisSize <= 0) return null
    const thumbEl = root.querySelector<HTMLElement>('[data-slot=slider-thumb]')
    const thumbSize = thumbEl ? (isVertical ? thumbEl.offsetHeight : thumbEl.offsetWidth) : 0
    const inset = thumbSize > 0 && axisSize > thumbSize ? thumbSize / 2 : 0
    const span = axisSize - inset * 2
    const startEdge = (isVertical ? rect.top : rect.left) + inset
    const ratio = Math.min(1, Math.max(0, (coord - grabOffset - startEdge) / span))
    const isRtl = !isVertical && (props.dir === 'rtl' || (!props.dir && getComputedStyle(root).direction === 'rtl'))
    const progress = isVertical
      ? props.inverted
        ? ratio
        : 1 - ratio
      : isRtl !== Boolean(props.inverted)
        ? 1 - ratio
        : ratio
    const fineStep = step / 1000
    const rawValue = min + progress * (max - min)
    return Math.min(max, Math.max(min, Number((min + Math.round((rawValue - min) / fineStep) * fineStep).toFixed(10))))
  }

  const commitSnappedValues = (nextValues: number[]) => {
    if (nextValues.some((val, index) => val !== latestValuesRef.current[index])) {
      latestValuesRef.current = nextValues
      setLocalValues(nextValues)
      onValueChange?.(nextValues)
    }
  }

  const endPointerInteraction = () => {
    pointerStateRef.current = null
    setDragValues(null)
  }

  const sliderElement = (
    <SliderPrimitive.Root
      ref={setMergedRootRef}
      data-slot="slider"
      data-size={size}
      defaultValue={defaultValue}
      value={dragging ? dragValues : canSnap ? (value ?? localValues) : value}
      step={dragging ? step / 1000 : step}
      data-dragging={dragging || undefined}
      data-ready={canSnap && transitionsReady && !dragging ? 'true' : undefined}
      min={min}
      max={max}
      orientation={orientation}
      onValueChange={(newValues) => {
        if (canSnap && pointerStateRef.current) return
        const nextValues = canSnap ? snapValues(newValues) : newValues
        if (!canSnap) {
          latestValuesRef.current = nextValues
          setLocalValues(nextValues)
          onValueChange?.(nextValues)
          return
        }
        commitSnappedValues(nextValues)
      }}
      onValueCommit={(newValues) => onValueCommit?.(canSnap ? latestValuesRef.current : newValues)}
      className={cn(
        'relative flex w-full touch-none items-center select-none data-[disabled]:opacity-50 data-[orientation=vertical]:h-full data-[orientation=vertical]:min-h-44 data-[orientation=vertical]:w-auto data-[orientation=vertical]:flex-col',
        canSnap && [
          'data-[ready=true]:[&_[data-slot=slider-range]]:transition-[left,right,top,bottom] data-[ready=true]:[&>span:has(>[data-slot=slider-thumb])]:transition-[left,right,top,bottom]',
          'data-[ready=true]:[&_[data-slot=slider-range]]:duration-250 data-[ready=true]:[&>span:has(>[data-slot=slider-thumb])]:duration-250',
          'data-[ready=true]:[&_[data-slot=slider-range]]:ease-[cubic-bezier(0.22,1,0.36,1)] data-[ready=true]:[&>span:has(>[data-slot=slider-thumb])]:ease-[cubic-bezier(0.22,1,0.36,1)]',
          '[&_[data-slot=slider-thumb]]:transition-[scale,box-shadow] [&_[data-slot=slider-thumb]]:duration-150',
          'data-[dragging=true]:[&_[data-slot=slider-range]]:transition-none data-[dragging=true]:[&_[data-slot=slider-thumb]]:scale-110 data-[dragging=true]:[&>span:has(>[data-slot=slider-thumb])]:transition-none',
          'motion-reduce:[&_[data-slot=slider-range]]:transition-none motion-reduce:[&_[data-slot=slider-thumb]]:scale-100 motion-reduce:[&_[data-slot=slider-thumb]]:transition-none motion-reduce:[&>span:has(>[data-slot=slider-thumb])]:transition-none'
        ],
        !marks?.length && className
      )}
      {...props}
      onPointerDownCapture={(event) => {
        props.onPointerDownCapture?.(event)
        if (canSnap && !props.disabled && !event.defaultPrevented && event.button === 0) {
          const coord = isVertical ? event.clientY : event.clientX
          const thumbEl = (event.target as HTMLElement).closest<HTMLElement>('[data-slot=slider-thumb]')
          if (thumbEl) {
            const thumbSize = isVertical ? thumbEl.offsetHeight : thumbEl.offsetWidth
            let grabOffset = 0
            if (thumbSize > 0) {
              const thumbRect = thumbEl.getBoundingClientRect()
              const thumbCenter = isVertical
                ? thumbRect.top + thumbRect.height / 2
                : thumbRect.left + thumbRect.width / 2
              grabOffset = coord - thumbCenter
            }
            pointerStateRef.current = { startCoord: coord, grabOffset, isDragging: true }
            setDragValues(latestValuesRef.current)
          } else {
            pointerStateRef.current = { startCoord: coord, grabOffset: 0, isDragging: false }
            const exact = valueFromPointerCoord(coord, 0)
            if (exact !== null) commitSnappedValues(snapValues([exact]))
          }
        }
      }}
      onPointerMoveCapture={(event) => {
        props.onPointerMoveCapture?.(event)
        const state = pointerStateRef.current
        if (!canSnap || !state || event.defaultPrevented) return
        const coord = isVertical ? event.clientY : event.clientX
        if (!state.isDragging) {
          if (Math.abs(coord - state.startCoord) < DRAG_THRESHOLD_PX) return
          state.isDragging = true
        }
        const exact = valueFromPointerCoord(coord, state.grabOffset)
        if (exact !== null) {
          setDragValues([exact])
          commitSnappedValues(snapValues([exact]))
        }
      }}
      onPointerUp={(event) => {
        endPointerInteraction()
        props.onPointerUp?.(event)
      }}
      onLostPointerCapture={(event) => {
        endPointerInteraction()
        props.onLostPointerCapture?.(event)
      }}
      onPointerCancel={(event) => {
        endPointerInteraction()
        props.onPointerCancel?.(event)
      }}>
      <SliderPrimitive.Track data-slot="slider-track" className={sliderTrackVariants({ size })}>
        <SliderPrimitive.Range
          data-slot="slider-range"
          className={cn('absolute bg-primary data-[orientation=horizontal]:h-full data-[orientation=vertical]:w-full')}
        />
      </SliderPrimitive.Track>
      {localValues.map((val, index) => (
        <SliderPrimitive.Thumb
          data-slot="slider-thumb"
          key={index}
          aria-label={getThumbAriaLabel?.(index)}
          aria-valuetext={getThumbAriaValueText?.(val, index)}
          className={cn(sliderThumbVariants({ size }), showValueLabel && 'group')}>
          {showValueLabel && (
            <span data-slot="slider-value-label" className={sliderValueLabelVariants({ size })}>
              {formatValueLabel ? formatValueLabel(val) : val}
            </span>
          )}
        </SliderPrimitive.Thumb>
      ))}
    </SliderPrimitive.Root>
  )

  if (!marks?.length) {
    return sliderElement
  }

  return (
    <div
      data-slot="slider-container"
      className={cn('relative', isVertical ? 'flex h-full items-stretch' : '', className)}>
      {sliderElement}
      <div
        data-slot="slider-marks"
        className={cn('relative', isVertical ? 'ml-2 flex h-full flex-col justify-between' : 'mt-1.5 h-4 w-full')}>
        {marks.map((mark) => {
          const range = max - min
          if (range === 0) return null
          const percentage = ((mark.value - min) / range) * 100
          const transform =
            percentage <= 0 ? 'translateX(0)' : percentage >= 100 ? 'translateX(-100%)' : 'translateX(-50%)'
          return (
            <span
              key={mark.value}
              data-slot="slider-mark"
              className={sliderMarkLabelVariants({ size })}
              style={
                isVertical
                  ? { top: `${100 - percentage}%`, transform: 'translateY(-50%)' }
                  : { left: `${percentage}%`, transform }
              }>
              {mark.label}
            </span>
          )
        })}
      </div>
    </div>
  )
}

export { Slider, type SliderMark }
