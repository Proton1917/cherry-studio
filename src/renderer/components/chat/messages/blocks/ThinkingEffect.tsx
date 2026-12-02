import { ChevronRight, Lightbulb } from 'lucide-react'
import { memo, useEffect, useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'

import { getReasoningLines } from '@renderer/utils/message/reasoningLines'
import type { CherryMessagePart } from '@shared/data/types/message'

import './ThinkingEffect.css'

function ThinkingTime({ streaming, durationMs }: { streaming: boolean; durationMs?: number }) {
  const { t } = useTranslation()
  const [elapsed, setElapsed] = useState(0)
  useEffect(() => {
    if (!streaming) return
    const start = performance.now()
    const timer = window.setInterval(() => setElapsed(performance.now() - start), 100)
    return () => window.clearInterval(timer)
  }, [streaming])
  const milliseconds = streaming ? elapsed : durationMs
  return (
    <>
      {t(streaming ? 'message.tools.placeholder.thinking' : 'common.reasoning_content')}
      {milliseconds != null && (
        <span className="font-normal">
          {' '}
          ({t('message.tools.placeholder.elapsed.seconds', { seconds: (milliseconds / 1000).toFixed(1) })})
        </span>
      )}
    </>
  )
}

export default memo(function ThinkingEffect({
  content,
  part,
  expanded,
  streaming,
  durationMs,
  toolCount = 0
}: {
  content: string
  part?: Extract<CherryMessagePart, { type: 'reasoning' }>
  expanded: boolean
  streaming: boolean
  durationMs?: number
  toolCount?: number
}) {
  const { t } = useTranslation()
  const lines = useMemo(
    () => (streaming && !expanded ? getReasoningLines(content, part) : []),
    [content, part, expanded, streaming]
  )
  return (
    <span
      className="thinking-effect"
      data-expanded={expanded}
      style={{ height: lines.length ? Math.min(75, (lines.length + 1) * 14 + 25) : 38 }}>
      <span className="thinking-bulb" data-streaming={streaming}>
        <Lightbulb size={14} />
      </span>
      <span className="thinking-lines">
        <span className="thinking-title">
          <ThinkingTime streaming={streaming} durationMs={durationMs} />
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
