/**
 * Speed popover for a model: reasoning effort, reasoning summary, service tier
 * and fast mode. Every row hides itself unless the model declares the knob;
 * the three optional ones also need a handler, so a surface with nowhere to
 * persist a selection is not offered it. The whole popover hides when no row
 * survives.
 */

import './ModelSpeedControl.css'
import { ChevronDown, Gauge, Zap } from 'lucide-react'
import { type ComponentProps, type ReactNode, useCallback, useMemo, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'

import { Button, Popover, PopoverContent, PopoverTrigger, RadioGroup, RadioGroupItem, Slider } from '@cherrystudio/ui'
import { GlassSelection } from '@cherrystudio/ui/components/primitives/glass-selection'
import type { ThinkingOption } from '@renderer/types/reasoning'
import { isMac } from '@renderer/utils/platform'
import { cn } from '@renderer/utils/style'
import { deriveThinkingOptions } from '@shared/ai/reasoning'
import {
  type Model,
  type ReasoningSummary,
  type ServiceTierSelection,
  ServiceTierSelectionSchema
} from '@shared/data/types/model'

const SLIDER_EFFORT_ORDER: readonly ThinkingOption[] = [
  'default',
  'none',
  'auto',
  'minimal',
  'low',
  'medium',
  'high',
  'xhigh',
  'max',
  'ultra'
]

const SUMMARY_LABEL_KEYS: Record<ReasoningSummary, string> = {
  auto: 'agent.speed.summary.auto',
  concise: 'agent.speed.summary.concise',
  detailed: 'agent.speed.summary.detailed'
}

const SERVICE_TIER_LABEL_KEYS: Record<ServiceTierSelection, string> = {
  standard: 'agent.speed.service_tier.standard',
  auto: 'agent.speed.service_tier.auto',
  fast: 'agent.speed.service_tier.fast',
  ultrafast: 'agent.speed.service_tier.ultrafast',
  flex: 'agent.speed.service_tier.flex'
}

const WHEEL_STEP_THRESHOLD = 40
const WHEEL_IDLE_RESET_MS = 120

function EffortGauge({ position }: { position: number }) {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      className="size-[17px] shrink-0">
      <path d="M3.34 19a10 10 0 1 1 17.32 0" />
      <path
        className="model-speed-gauge-needle"
        d="M12 14v-6.5"
        style={{ transform: `rotate(${position * 240 - 120}deg)` }}
      />
    </svg>
  )
}

interface ModelSpeedControlProps {
  model: Model
  reasoningEffort: ThinkingOption
  serviceTier?: ServiceTierSelection
  fastMode?: boolean
  proMode?: { enabled: boolean; standardModel?: Model; onChange?: (enabled: boolean, effort?: ThinkingOption) => void }
  /** Which way the popover opens; defaults to 'top', but a top bar wants 'bottom'. */
  side?: ComponentProps<typeof PopoverContent>['side']
  /** Omit both to hide the summary row — surfaces where the selection has nowhere to persist. */
  reasoningSummary?: ReasoningSummary
  onReasoningEffortChange: (effort: ThinkingOption) => void
  onReasoningSummaryChange?: (summary: ReasoningSummary) => void
  onServiceTierChange?: (tier: ServiceTierSelection) => void
  /** Omitting the handler hides the fast toggle — a surface with nowhere to persist it. */
  onFastModeChange?: (enabled: boolean) => void
}

export interface ReasoningEffortControlOption {
  value: string
  label: string
  /** Normalized tier key used for ordering and default/off quick buttons (e.g. 'default', 'none', 'off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'ultra'). */
  tier?: string
}

export interface ReasoningEffortControlProps {
  options: readonly ReasoningEffortControlOption[]
  currentValue: string
  disabled?: boolean
  readOnlyNotice?: string
  side?: ComponentProps<typeof PopoverContent>['side']
  onChange: (value: string) => void
}

interface OrderedEffortOption extends ReasoningEffortControlOption {
  normalizedTier?: string
}

function normalizeEffortTier(tier?: string): string | undefined {
  const normalized = tier?.trim().toLowerCase()
  if (!normalized) return undefined
  return normalized === 'off' ? 'none' : normalized
}

function sortEffortOptions(options: readonly ReasoningEffortControlOption[]): OrderedEffortOption[] {
  return options
    .map((option, originalIndex) => ({
      option: {
        ...option,
        normalizedTier: normalizeEffortTier(option.tier ?? option.value)
      },
      originalIndex
    }))
    .sort((a, b) => {
      const aRank = a.option.normalizedTier
        ? SLIDER_EFFORT_ORDER.indexOf(a.option.normalizedTier as ThinkingOption)
        : -1
      const bRank = b.option.normalizedTier
        ? SLIDER_EFFORT_ORDER.indexOf(b.option.normalizedTier as ThinkingOption)
        : -1
      const aOrder = aRank >= 0 ? aRank : SLIDER_EFFORT_ORDER.length + a.originalIndex
      const bOrder = bRank >= 0 ? bRank : SLIDER_EFFORT_ORDER.length + b.originalIndex
      return aOrder - bOrder
    })
    .map((entry) => entry.option)
}

interface WheelStepControlProps {
  children: ReactNode
  className?: string
  disabled?: boolean
  min: number
  max: number
  value: number
  onValueChange: (value: number) => void
}

function normalizeWheelDelta(event: WheelEvent): number {
  if (event.deltaMode === WheelEvent.DOM_DELTA_PIXEL) return event.deltaY
  return Math.sign(event.deltaY) * WHEEL_STEP_THRESHOLD
}

function WheelStepControl({
  children,
  className,
  disabled = false,
  min,
  max,
  value,
  onValueChange
}: WheelStepControlProps) {
  const wheelDeltaRef = useRef(0)
  const wheelIdleTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)

  const handleWheel = useCallback(
    (event: WheelEvent) => {
      if (disabled || event.ctrlKey || event.metaKey || event.deltaY === 0) return

      const normalizedDelta = normalizeWheelDelta(event)
      const direction = normalizedDelta < 0 ? 1 : -1
      const nextValue = Math.min(Math.max(value + direction, min), max)

      if (nextValue === value) {
        wheelDeltaRef.current = 0
        return
      }

      event.preventDefault()
      event.stopPropagation()

      if (Math.sign(wheelDeltaRef.current) !== Math.sign(normalizedDelta)) wheelDeltaRef.current = 0
      wheelDeltaRef.current += normalizedDelta

      if (wheelIdleTimerRef.current) clearTimeout(wheelIdleTimerRef.current)
      wheelIdleTimerRef.current = setTimeout(() => {
        wheelDeltaRef.current = 0
      }, WHEEL_IDLE_RESET_MS)

      if (Math.abs(wheelDeltaRef.current) < WHEEL_STEP_THRESHOLD) return

      wheelDeltaRef.current = 0
      onValueChange(nextValue)
    },
    [disabled, max, min, onValueChange, value]
  )

  const setWheelTargetRef = useCallback(
    (wheelTarget: HTMLDivElement | null) => {
      if (!wheelTarget) return

      wheelTarget.addEventListener('wheel', handleWheel, { passive: false })
      return () => {
        wheelTarget.removeEventListener('wheel', handleWheel)
        wheelDeltaRef.current = 0
        if (wheelIdleTimerRef.current) clearTimeout(wheelIdleTimerRef.current)
        wheelIdleTimerRef.current = null
      }
    },
    [handleWheel]
  )

  return (
    <div ref={setWheelTargetRef} className={className}>
      {children}
    </div>
  )
}

/**
 * Coerce a selection to something this model declares, falling back to provider
 * Default rather than guessing a neighbouring effort. The control displays this
 * value; a caller that submits should send the same one so the wire matches the
 * UI. Whether the coerced value is written back is the caller's policy.
 */
export function resolveSupportedReasoningEffort(model: Model, effort: ThinkingOption): ThinkingOption {
  const reasoningOptions = deriveThinkingOptions(model) ?? []

  return reasoningOptions.includes(effort) ? effort : 'default'
}

/** Coerce a selection to one this model's endpoint declares — its default tier, or Standard when it declares no tiers at all. */
export function resolveSupportedServiceTier(model: Model, tier: ServiceTierSelection): ServiceTierSelection {
  const control = model.requestControls?.serviceTier
  if (!control) return 'standard'
  return control.options.includes(tier) ? tier : control.default
}

interface ModelSpeedChoice {
  value: string
  label: string
  disabled?: boolean
  title?: string
}

function ModelSpeedChoices({
  label,
  value,
  options,
  onValueChange,
  className,
  kind
}: {
  label: string
  value?: string
  options: readonly ModelSpeedChoice[]
  onValueChange: (value: string) => void
  className?: string
  kind: 'effort' | 'service-tier'
}) {
  return (
    <RadioGroup
      value={value}
      orientation="horizontal"
      aria-label={label}
      data-slot="model-speed-choices"
      data-speed-choice-kind={kind}
      className={cn('block overflow-x-auto p-0.5', className)}
      onValueChange={onValueChange}>
      <GlassSelection
        orientation="horizontal"
        value={value}
        nativeKeyboard
        className="flex w-max min-w-full items-stretch gap-0.5">
        {options.map((option) => (
          <label key={option.value} title={option.title} className="flex flex-1">
            <RadioGroupItem
              value={option.value}
              aria-label={option.label}
              aria-description={option.title}
              disabled={option.disabled}
              data-glass-choice={option.value}
              className="h-7 w-full min-w-max flex-1 cursor-pointer rounded-full border-0 px-2 text-xs font-medium whitespace-nowrap text-muted-foreground hover:text-foreground data-[state=checked]:border-0 data-[state=checked]:bg-accent data-[state=checked]:text-foreground">
              {option.label}
            </RadioGroupItem>
          </label>
        ))}
      </GlassSelection>
    </RadioGroup>
  )
}

interface ReasoningEffortSectionProps {
  supportsReasoning: boolean
  showEffortSlider: boolean
  effortControlLabel: string
  effortLabel: string
  headerFallbackLabel?: string
  defaultAction?: { label: string; onClick: () => void }
  disableAction?: { label: string; onClick: () => void }
  headerExtra?: ReactNode
  showTierNames?: boolean
  proEnabled?: boolean
  sliderOptions: readonly { value: string; label: string }[]
  currentIndex: number
  isPeakEffort: boolean
  peakBurst: number
  onSliderValueChange: (index: number) => void
  radioValue?: string
  radioOptions: readonly { value: string; label: string }[]
  onRadioValueChange: (value: string) => void
  disabled?: boolean
  readOnlyNotice?: string
}

function ReasoningEffortSection({
  supportsReasoning,
  showEffortSlider,
  effortControlLabel,
  effortLabel,
  headerFallbackLabel,
  defaultAction,
  disableAction,
  headerExtra,
  showTierNames = false,
  proEnabled = false,
  sliderOptions,
  currentIndex,
  isPeakEffort,
  peakBurst,
  onSliderValueChange,
  radioValue,
  radioOptions,
  onRadioValueChange,
  disabled = false,
  readOnlyNotice
}: ReasoningEffortSectionProps) {
  const { t } = useTranslation()
  const showHeaderActions = showEffortSlider || Boolean(headerExtra)

  return (
    <>
      {readOnlyNotice ? (
        <p role="status" className="mb-2 text-xs text-muted-foreground">
          {readOnlyNotice}
        </p>
      ) : null}
      {supportsReasoning || headerFallbackLabel ? (
        <div className="flex min-h-7 items-center gap-3">
          {supportsReasoning ? (
            <div className="flex min-w-0 items-baseline gap-1.5 text-xs">
              <span className="shrink-0 text-muted-foreground">{effortControlLabel}:</span>
              <span
                data-testid="model-speed-effort-label"
                aria-live="polite"
                className={cn(
                  'truncate text-[15px] font-medium text-foreground',
                  proEnabled && 'model-speed-pro-label'
                )}>
                {effortLabel}
              </span>
            </div>
          ) : (
            <span className="text-muted-foreground">{headerFallbackLabel}</span>
          )}
          {showHeaderActions ? (
            <div className="ml-auto flex shrink-0 items-center gap-0.5">
              {showEffortSlider && defaultAction ? (
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  disabled={disabled}
                  className="h-6 rounded-md bg-muted/60 px-2 text-[11px] text-muted-foreground transition-colors hover:text-foreground"
                  aria-pressed={false}
                  onClick={defaultAction.onClick}>
                  {defaultAction.label}
                </Button>
              ) : null}
              {disableAction ? (
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  disabled={disabled}
                  className="h-6 rounded-md bg-muted/60 px-2 text-[11px] text-muted-foreground transition-colors hover:text-foreground"
                  aria-pressed={false}
                  onClick={disableAction.onClick}>
                  {disableAction.label}
                </Button>
              ) : null}
              {headerExtra}
            </div>
          ) : null}
        </div>
      ) : null}
      {supportsReasoning && showEffortSlider ? (
        <div className="mt-2.5">
          {showTierNames ? (
            <div
              className="model-speed-effort-labels relative h-5 text-[15px] leading-5 text-muted-foreground"
              aria-hidden="true">
              {sliderOptions.map((option, index) => (
                <span
                  key={option.value}
                  className={cn(
                    'absolute -translate-x-1/2',
                    option.label === effortLabel && 'font-semibold text-foreground',
                    option.value === 'pro' && 'model-speed-pro-label'
                  )}
                  style={{ left: `${(index / (sliderOptions.length - 1)) * 100}%` }}>
                  {option.label}
                </span>
              ))}
            </div>
          ) : (
            <div className="flex items-center justify-between text-[11px] leading-none font-medium" aria-hidden="true">
              <span className="text-muted-foreground">{t('agent.speed.faster')}</span>
              <span className="text-primary">{t('agent.speed.smarter')}</span>
            </div>
          )}
          <WheelStepControl
            disabled={disabled}
            value={currentIndex}
            min={0}
            max={sliderOptions.length - 1}
            className="model-speed-effort-control relative mt-1.5 h-7"
            onValueChange={onSliderValueChange}>
            <Slider
              value={[currentIndex]}
              min={0}
              max={sliderOptions.length - 1}
              step={1}
              snapOnRelease
              disabled={disabled || undefined}
              size="lg"
              getThumbAriaLabel={() => effortControlLabel}
              getThumbAriaValueText={() => effortLabel}
              className={cn(
                'model-speed-effort-slider h-7',
                isPeakEffort && 'model-speed-effort-slider-peak',
                proEnabled && 'model-speed-effort-slider-pro',
                'cursor-pointer [&_[data-slot=slider-thumb]]:z-20',
                '[&_[data-slot=slider-range]]:bg-primary',
                !isMac && [
                  '[&_[data-slot=slider-track]]:h-4 [&_[data-slot=slider-track]]:bg-muted',
                  '[&_[data-slot=slider-thumb]]:size-[18px] [&_[data-slot=slider-thumb]]:rounded-full',
                  '[&_[data-slot=slider-thumb]]:border-0 [&_[data-slot=slider-thumb]]:bg-popover! [&_[data-slot=slider-thumb]]:shadow-xs',
                  '[&_[data-slot=slider-thumb]:hover]:ring-0'
                ]
              )}
              onValueChange={([index]) => onSliderValueChange(index)}
            />
            {proEnabled && peakBurst > 0 ? (
              <span key={`sheen-${peakBurst}`} aria-hidden="true" className="model-speed-pro-sheen" />
            ) : null}
            {isPeakEffort && peakBurst > 0 ? (
              <span
                key={peakBurst}
                aria-hidden="true"
                className={cn('model-speed-effort-splash', proEnabled && 'model-speed-pro-sparks')}>
                <span />
                <span />
                <span />
                <span />
                <span />
              </span>
            ) : null}
            <div className="model-speed-effort-marks pointer-events-none absolute top-1/2 z-10 h-0">
              {sliderOptions.map((option, index) => (
                <span
                  key={option.value}
                  data-slot="model-speed-effort-step"
                  data-index={index}
                  data-filled={index < currentIndex || undefined}
                  className={cn(
                    'absolute size-0.5 -translate-x-1/2 -translate-y-1/2 rounded-full bg-background transition-opacity duration-100 motion-reduce:transition-none',
                    index === currentIndex && 'opacity-0'
                  )}
                  style={{ left: `${(index / (sliderOptions.length - 1)) * 100}%` }}
                />
              ))}
            </div>
          </WheelStepControl>
        </div>
      ) : supportsReasoning && radioOptions.length > 0 ? (
        <ModelSpeedChoices
          kind="effort"
          value={radioValue}
          label={effortControlLabel}
          className="mt-2"
          options={disabled ? radioOptions.map((option) => ({ ...option, disabled })) : radioOptions}
          onValueChange={(value) => {
            if (!disabled) onRadioValueChange(value)
          }}
        />
      ) : null}
    </>
  )
}

export function ModelSpeedControl({
  model,
  reasoningEffort,
  reasoningSummary,
  serviceTier = 'standard',
  fastMode = false,
  proMode,
  side = 'top',
  onReasoningEffortChange,
  onReasoningSummaryChange,
  onServiceTierChange,
  onFastModeChange
}: ModelSpeedControlProps) {
  const { t } = useTranslation()
  const [peakBurst, setPeakBurst] = useState(0)
  const standardModel = proMode?.standardModel ?? model
  const reasoningOptions = useMemo(() => {
    const declaredEfforts = new Set(deriveThinkingOptions(standardModel) ?? [])
    return SLIDER_EFFORT_ORDER.filter((effort) => declaredEfforts.has(effort))
  }, [standardModel])
  const supportsReasoning = reasoningOptions.length > 1 || !!proMode
  const supportsFast = onFastModeChange !== undefined && model.supportsFastMode === true
  const serviceTierOptions = onServiceTierChange ? (model.requestControls?.serviceTier?.options ?? []) : []
  const supportsServiceTier = serviceTierOptions.length > 0
  // The saved tier stays visible (disabled) when the active model does not declare it.
  const storedServiceTier = serviceTier
  const displayedServiceTiers = serviceTierOptions.includes(storedServiceTier)
    ? serviceTierOptions
    : ServiceTierSelectionSchema.options.filter(
        (tier) => serviceTierOptions.includes(tier) || tier === storedServiceTier
      )
  // Only endpoints whose wire carries a summary knob project these; the wire's own default is 'auto'.
  const summaryOptions = onReasoningSummaryChange ? (model.reasoning?.summaryOptions ?? []) : []
  const selectedSummary: ReasoningSummary = reasoningSummary ?? 'auto'

  if (!supportsReasoning && !supportsServiceTier && !supportsFast) return null

  const baseEfforts = reasoningOptions.filter((effort) => effort !== 'default')
  const sliderEfforts: (ThinkingOption | 'pro')[] = proMode?.onChange
    ? [...(baseEfforts.length ? baseEfforts : (['default'] as const)), 'pro']
    : baseEfforts
  const fixedPro = proMode?.enabled && !proMode.onChange
  const supportsDisableThinking = !fixedPro && baseEfforts.includes('none')
  const showEffortSlider =
    !fixedPro && (!!proMode?.onChange || baseEfforts.filter((e) => e !== 'none' && e !== 'auto').length > 1)

  // A model swap reconciles in an effect owned by the caller. During that one render, preserve
  // provider Default rather than displaying an explicit value the new model rejects.
  const effectiveReasoningEffort = resolveSupportedReasoningEffort(standardModel, reasoningEffort)
  const defaultSliderEffort = standardModel.reasoning?.defaultEffort
  const sliderSelection =
    effectiveReasoningEffort === 'default' &&
    defaultSliderEffort !== undefined &&
    sliderEfforts.includes(defaultSliderEffort)
      ? defaultSliderEffort
      : effectiveReasoningEffort
  const currentIndex = Math.max(0, sliderEfforts.indexOf(proMode?.enabled ? 'pro' : sliderSelection))
  const isPeakEffort =
    (proMode?.enabled || effectiveReasoningEffort !== 'default') && currentIndex === sliderEfforts.length - 1
  const displayedEffort = proMode?.enabled ? 'pro' : effectiveReasoningEffort
  const defaultLabel = t('assistants.settings.reasoning_effort.default')
  const labelFor = (effort: ThinkingOption | 'pro') =>
    effort === 'pro' ? 'Pro' : effort === 'default' ? defaultLabel : effort
  const effortLabel = labelFor(displayedEffort)
  const effortControlLabel = t('agent.speed.effort')
  const serviceTierControlLabel = t('agent.speed.service_tier.label')
  const effectiveServiceTier = resolveSupportedServiceTier(model, serviceTier)
  const serviceTierDiffers = storedServiceTier !== effectiveServiceTier
  const serviceTierLabel = serviceTierDiffers
    ? `${t(SERVICE_TIER_LABEL_KEYS[storedServiceTier])} → ${t(SERVICE_TIER_LABEL_KEYS[effectiveServiceTier])}`
    : t(SERVICE_TIER_LABEL_KEYS[effectiveServiceTier])
  const triggerLabel = fastMode ? t('agent.speed.fast') : t('agent.speed.label')
  const selectStandard = (effort: ThinkingOption) => {
    if (proMode?.enabled) proMode.onChange?.(false, effort)
    else onReasoningEffortChange(effort)
  }
  const handleSliderValueChange = (index: number) => {
    const effort = sliderEfforts[index]
    if (effort) {
      if (index === sliderEfforts.length - 1 && !isPeakEffort) setPeakBurst((burst) => burst + 1)
      if (effort === 'pro') proMode?.onChange?.(true)
      else selectStandard(effort)
    }
  }

  return (
    <Popover onOpenChange={() => setPeakBurst(0)}>
      <PopoverTrigger asChild>
        <Button
          type="button"
          variant="ghost"
          size="sm"
          className="model-speed-trigger h-7 gap-1 rounded-md px-1.5 text-xs text-muted-foreground hover:text-foreground focus-visible:text-foreground dark:text-foreground dark:hover:text-foreground dark:focus-visible:text-foreground"
          aria-label={t('agent.speed.title')}>
          {supportsReasoning ? (
            <EffortGauge position={proMode?.enabled ? 1 : currentIndex / Math.max(1, sliderEfforts.length - 1)} />
          ) : (
            <Gauge size={14} className="shrink-0" />
          )}
          <span
            className={cn(
              supportsReasoning && 'text-[17px] leading-none font-normal',
              proMode?.enabled && 'model-speed-pro-label'
            )}>
            {supportsReasoning ? effortLabel : supportsServiceTier ? serviceTierLabel : triggerLabel}
          </span>
          {supportsReasoning && fastMode && supportsFast ? <span>· {t('agent.speed.fast')}</span> : null}
          <ChevronDown size={13} className="shrink-0 text-muted-foreground dark:text-current" />
        </Button>
      </PopoverTrigger>
      <PopoverContent
        side={side}
        align="end"
        sideOffset={8}
        className="model-speed-popover border-frame-border w-72 rounded-lg p-3 text-xs shadow-xl"
        style={
          showEffortSlider
            ? { minWidth: `calc(${sliderEfforts.length * 3}rem + 2 * (var(--effort-stop-inset) - 9px))` }
            : undefined
        }>
        {supportsReasoning || supportsFast ? (
          <ReasoningEffortSection
            supportsReasoning={supportsReasoning}
            showEffortSlider={showEffortSlider}
            showTierNames
            proEnabled={proMode?.enabled}
            effortControlLabel={effortControlLabel}
            effortLabel={effortLabel}
            headerFallbackLabel={t('agent.speed.label')}
            defaultAction={
              displayedEffort !== 'default'
                ? { label: defaultLabel, onClick: () => selectStandard('default') }
                : undefined
            }
            disableAction={
              supportsDisableThinking && displayedEffort !== 'none'
                ? {
                    label: t('assistants.settings.reasoning_effort.off'),
                    onClick: () => selectStandard('none')
                  }
                : undefined
            }
            headerExtra={
              supportsFast && (
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-sm"
                  className={cn('rounded-full', fastMode && 'text-primary hover:text-primary')}
                  aria-label={t('agent.speed.fast')}
                  aria-pressed={fastMode}
                  onClick={() => onFastModeChange?.(!fastMode)}>
                  <Zap size={14} fill={fastMode ? 'currentColor' : 'none'} />
                </Button>
              )
            }
            sliderOptions={sliderEfforts.map((effort) => ({ value: effort, label: labelFor(effort) }))}
            currentIndex={currentIndex}
            isPeakEffort={isPeakEffort}
            peakBurst={peakBurst}
            onSliderValueChange={handleSliderValueChange}
            radioValue={displayedEffort}
            radioOptions={
              fixedPro
                ? []
                : reasoningOptions.map((effort) => ({
                    value: effort,
                    label: effort === 'default' ? defaultLabel : effort
                  }))
            }
            onRadioValueChange={(effort) => selectStandard(effort as ThinkingOption)}
          />
        ) : null}
        {summaryOptions.length > 0 ? (
          <div className="border-frame-border mt-3 border-t pt-3">
            <span className="mb-2 block text-[11px] leading-none font-medium text-muted-foreground">
              {t('agent.speed.summary.label')}
            </span>
            <GlassSelection
              orientation="horizontal"
              value={selectedSummary}
              role="group"
              aria-label={t('agent.speed.summary.label')}
              className="grid grid-cols-3 gap-1 rounded-lg bg-muted/70 p-1">
              {summaryOptions.map((summary) => (
                <Button
                  key={summary}
                  type="button"
                  variant="ghost"
                  size="sm"
                  className={cn(
                    'h-8 min-w-0 rounded-md px-2 text-xs text-muted-foreground transition-colors',
                    selectedSummary === summary
                      ? 'bg-background text-foreground shadow-sm hover:bg-background hover:text-foreground'
                      : 'hover:bg-background/60 hover:text-foreground'
                  )}
                  aria-pressed={selectedSummary === summary}
                  data-glass-choice={summary}
                  onClick={() => onReasoningSummaryChange?.(summary)}>
                  {t(SUMMARY_LABEL_KEYS[summary])}
                </Button>
              ))}
            </GlassSelection>
          </div>
        ) : null}
        {supportsServiceTier ? (
          <ModelSpeedChoices
            kind="service-tier"
            value={storedServiceTier}
            label={serviceTierControlLabel}
            className={cn((supportsReasoning || summaryOptions.length > 0) && 'border-frame-border mt-3 border-t pt-3')}
            options={displayedServiceTiers.map((tier) => {
              const disabled = tier === storedServiceTier && serviceTierDiffers
              return {
                value: tier,
                label: t(SERVICE_TIER_LABEL_KEYS[tier]),
                disabled,
                title: disabled
                  ? t('agent.speed.service_tier.unsupported', {
                      effective: t(SERVICE_TIER_LABEL_KEYS[effectiveServiceTier])
                    })
                  : undefined
              }
            })}
            onValueChange={(tier) => onServiceTierChange?.(tier as ServiceTierSelection)}
          />
        ) : null}
      </PopoverContent>
    </Popover>
  )
}

export function ReasoningEffortControl({
  options,
  currentValue,
  disabled = false,
  readOnlyNotice,
  side = 'top',
  onChange
}: ReasoningEffortControlProps) {
  const { t } = useTranslation()
  const [peakBurst, setPeakBurst] = useState(0)
  const orderedOptions = useMemo(() => sortEffortOptions(options), [options])

  if (orderedOptions.length <= 1) return null

  const defaultOption = orderedOptions.find((option) => option.normalizedTier === 'default')
  const disableOption = orderedOptions.find((option) => option.normalizedTier === 'none')
  const sliderOptions = orderedOptions.filter((option) => option.normalizedTier !== 'default')
  const showEffortSlider =
    sliderOptions.filter((option) => option.normalizedTier !== 'none' && option.normalizedTier !== 'auto').length > 1
  const currentOption = orderedOptions.find((option) => option.value === currentValue)
  const effortLabel = currentOption?.label ?? currentValue
  const effortControlLabel = t('agent.speed.effort')
  const selectedIndex =
    currentOption?.normalizedTier === 'default'
      ? -1
      : sliderOptions.findIndex((option) => option.value === currentValue)
  const currentIndex = selectedIndex >= 0 ? selectedIndex : 0
  const isPeakEffort =
    currentOption?.normalizedTier !== 'default' && sliderOptions.length > 0 && currentIndex === sliderOptions.length - 1

  const selectValue = (nextValue: string) => {
    if (disabled || nextValue === currentValue) return
    onChange(nextValue)
  }

  const handleSliderValueChange = (index: number) => {
    if (disabled) return
    const nextOption = sliderOptions[index]
    if (!nextOption || nextOption.value === currentValue) return
    if (index === sliderOptions.length - 1 && !isPeakEffort) setPeakBurst((burst) => burst + 1)
    onChange(nextOption.value)
  }

  return (
    <Popover onOpenChange={() => setPeakBurst(0)}>
      <PopoverTrigger asChild>
        <Button
          type="button"
          variant="ghost"
          size="sm"
          className="model-speed-trigger h-7 gap-1 rounded-md px-1.5 text-xs text-muted-foreground hover:text-foreground focus-visible:text-foreground dark:text-foreground dark:hover:text-foreground dark:focus-visible:text-foreground"
          aria-label={t('agent.speed.title')}>
          <EffortGauge position={currentIndex / Math.max(1, sliderOptions.length - 1)} />
          <span className="text-[17px] leading-none font-normal">{effortLabel}</span>
          <ChevronDown size={13} className="shrink-0 text-muted-foreground dark:text-current" />
        </Button>
      </PopoverTrigger>
      <PopoverContent
        side={side}
        align="end"
        sideOffset={8}
        className="model-speed-popover border-frame-border w-72 rounded-lg p-3 text-xs shadow-xl">
        <ReasoningEffortSection
          supportsReasoning
          showEffortSlider={showEffortSlider}
          effortControlLabel={effortControlLabel}
          effortLabel={effortLabel}
          defaultAction={
            defaultOption && currentValue !== defaultOption.value
              ? { label: defaultOption.label, onClick: () => selectValue(defaultOption.value) }
              : undefined
          }
          disableAction={
            disableOption && currentValue !== disableOption.value
              ? { label: disableOption.label, onClick: () => selectValue(disableOption.value) }
              : undefined
          }
          sliderOptions={sliderOptions}
          currentIndex={currentIndex}
          isPeakEffort={isPeakEffort}
          peakBurst={peakBurst}
          onSliderValueChange={handleSliderValueChange}
          radioValue={currentValue}
          radioOptions={orderedOptions}
          onRadioValueChange={selectValue}
          disabled={disabled}
          readOnlyNotice={disabled ? readOnlyNotice : undefined}
        />
      </PopoverContent>
    </Popover>
  )
}
