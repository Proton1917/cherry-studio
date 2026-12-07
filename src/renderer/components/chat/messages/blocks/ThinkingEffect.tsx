import { ChevronRight, Wrench } from 'lucide-react'
import { animate, useReducedMotion } from 'motion/react'
import { memo, useEffect, useMemo, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'

import { getReasoningLines } from '@renderer/utils/message/reasoningLines'
import type { CherryMessagePart, CherryUIMessageMetadata } from '@shared/data/types/message'
import { readCherryMeta } from '@shared/data/types/uiParts'

import './ThinkingEffect.css'

interface ThinkingHeaderProps {
  label: string
  streaming: boolean
  durationMs?: number
  startedAt?: number
  thinkingTokens?: CherryUIMessageMetadata['thinkingTokens']
  animateThinkingTokens: boolean
}

function formatThinkingTokens(count: number, formatter: Intl.NumberFormat): string {
  return count < 1000 ? formatter.format(count) : `${formatter.format(count / 1000)}k`
}

const MovingTokenCount = memo(function MovingTokenCount({
  target,
  formatter
}: {
  target: number
  formatter: Intl.NumberFormat
}) {
  const reducedMotion = useReducedMotion()
  const [shown, setShown] = useState(() => formatThinkingTokens(target, formatter))
  const lastValue = useRef(target)

  useEffect(() => {
    if (reducedMotion || lastValue.current === target) return
    const controls = animate(lastValue.current, target, {
      duration: 0.25,
      ease: 'linear',
      onUpdate(value) {
        lastValue.current = value
        const next = formatThinkingTokens(Math.floor(value), formatter)
        setShown((prev) => (prev === next ? prev : next))
      }
    })
    return () => controls.stop()
  }, [formatter, reducedMotion, target])

  return <>{reducedMotion ? formatThinkingTokens(target, formatter) : shown}</>
})

function ThinkingHeader({
  label,
  streaming,
  durationMs,
  startedAt,
  thinkingTokens,
  animateThinkingTokens
}: ThinkingHeaderProps) {
  const { t, i18n } = useTranslation()
  const locale = i18n.resolvedLanguage
  const formatter = useMemo(
    () => new Intl.NumberFormat(locale, { maximumFractionDigits: 1, useGrouping: false }),
    [locale]
  )
  const [elapsed, setElapsed] = useState(0)
  useEffect(() => {
    if (!streaming) return
    const atMount = startedAt === undefined ? 0 : Math.max(0, Date.now() - startedAt)
    const start = performance.now() - atMount
    const timer = window.setInterval(() => setElapsed(performance.now() - start), 100)
    return () => window.clearInterval(timer)
  }, [startedAt, streaming])
  const milliseconds = streaming ? (durationMs ?? 0) + elapsed : durationMs
  const time =
    milliseconds === undefined
      ? undefined
      : t('message.tools.placeholder.elapsed.seconds', { seconds: (milliseconds / 1000).toFixed(1) })
  const estimated = thinkingTokens?.estimated ? '≈' : ''
  const fullCount = thinkingTokens && `${estimated}${thinkingTokens.count.toLocaleString(locale)} tokens`
  const tokens = thinkingTokens && (
    <>
      {estimated}
      {animateThinkingTokens ? (
        <MovingTokenCount key={locale} target={thinkingTokens.count} formatter={formatter} />
      ) : (
        formatThinkingTokens(thinkingTokens.count, formatter)
      )}
      {' tokens'}
    </>
  )
  return (
    <>
      {label}
      {(time !== undefined || tokens !== undefined) && (
        <span className="font-normal tabular-nums" title={fullCount}>
          {' ('}
          {time}
          {time !== undefined && tokens !== undefined ? ' · ' : null}
          {tokens})
        </span>
      )}
    </>
  )
}

function NeutronReasoningGlyph() {
  return (
    <svg width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <g transform="translate(8,8)">
        <ellipse rx="6.2" ry="2.6" transform="rotate(-32)" stroke="currentColor" strokeWidth="1.2" opacity="0.88" />
        <ellipse rx="6.2" ry="2.6" transform="rotate(58)" stroke="currentColor" strokeWidth="1.1" opacity="0.58" />
        <circle r="1.85" fill="currentColor" />
      </g>
    </svg>
  )
}

export default memo(function ThinkingEffect({
  preview,
  part,
  expanded,
  streaming,
  previewActive,
  durationMs,
  proMode,
  hasReasoning,
  status,
  thinkingTokens,
  animateThinkingTokens,
  toolCount = 0
}: {
  preview: string
  part?: Extract<CherryMessagePart, { type: 'reasoning' }>
  expanded: boolean
  previewActive: boolean
  hasReasoning: boolean
  proMode?: boolean
  status?: CherryUIMessageMetadata['status']
  toolCount?: number
} & Omit<ThinkingHeaderProps, 'startedAt' | 'label'>) {
  const { t } = useTranslation()
  const lines = useMemo(
    () => (previewActive && !expanded ? getReasoningLines(preview) : []),
    [preview, expanded, previewActive]
  )
  const stopped = status === 'paused' || status === 'error'
  const reasoningActive = streaming && part !== undefined && !stopped
  let label = 'Process'
  if (status === 'paused') label = 'Paused'
  else if (status === 'error') label = 'Failed'
  else if (hasReasoning) {
    label = reasoningActive ? (proMode ? 'Reasoning' : 'Thinking') : proMode ? 'Reasoned' : 'Thought'
  } else if (toolCount > 0) label = streaming ? 'Using tools' : 'Tools'
  return (
    <span
      className="thinking-effect"
      data-expanded={expanded}
      style={{ height: lines.length ? Math.min(75, (lines.length + 1) * 14 + 25) : 38 }}>
      <span className="thinking-bulb" data-streaming={hasReasoning ? reasoningActive : streaming && !stopped}>
        {hasReasoning ? <NeutronReasoningGlyph /> : <Wrench size={13.5} />}
      </span>
      <span className="thinking-lines">
        <span className="thinking-title">
          <ThinkingHeader
            label={label}
            streaming={reasoningActive}
            durationMs={hasReasoning ? durationMs : undefined}
            startedAt={part && readCherryMeta(part)?.startedAt}
            thinkingTokens={hasReasoning ? thinkingTokens : undefined}
            animateThinkingTokens={animateThinkingTokens && !stopped}
          />
        </span>
        {lines.length > 0 && (
          <span className="thinking-preview" aria-hidden="true">
            {lines.map((line, index) => (
              <span key={index}>{line}</span>
            ))}
          </span>
        )}
      </span>
      {toolCount > 0 && (
        <span className="mr-2 shrink-0 text-xs text-muted-foreground">
          {t('agent.right_pane.status.tool_uses', { count: toolCount })}
        </span>
      )}
      <ChevronRight className="thinking-arrow" size={18} strokeWidth={1.5} />
    </span>
  )
})
