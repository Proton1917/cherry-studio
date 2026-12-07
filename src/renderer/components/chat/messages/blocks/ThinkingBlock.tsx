import { Copy } from 'lucide-react'
import { type CSSProperties, memo, use, useCallback, useEffect, useId, useMemo, useRef } from 'react'
import { useTranslation } from 'react-i18next'

import { type MarkdownSource } from '@cherrystudio/ui'
import { useProjectionPart, useProjectionPartValue } from '@renderer/hooks/agent/useProjectionPart'
import { toast } from '@renderer/services/toast'
import { getReasoningDisplayText } from '@renderer/utils/message/reasoningSummary'
import type { CherryMessagePart } from '@shared/data/types/message'

import { useMessageDisclosureState } from '../hooks/useMessageDisclosureState'
import ChatMarkdown from '../markdown/ChatMarkdown'
import { useMessageRenderConfig } from '../MessageListProvider'
import { HistoricalReasoning } from './HistoricalReasoning'
import { ReasoningHeaderContext } from './MessagePartsContext'
import ThinkingEffect from './ThinkingEffect'
import { useScrollAnchor } from './useScrollAnchor'

const panelClass =
  'neutron-disclosure-panel relative rounded-b-[12px] border-x-[0.5px] border-b-[0.5px] border-border bg-background-subtle/50 p-4 text-muted-foreground'
const reasoningText = (part: CherryMessagePart | undefined): string | undefined =>
  part?.type === 'reasoning' ? part.text : undefined

interface Props {
  children?: React.ReactNode
  livePartId?: string
  previewPartId?: string
  previewPart?: CherryMessagePart
  previewActive?: boolean
  animateThinkingTokens?: boolean
  toolCount?: number
  /** Stable ID for heading prefix and block identity tracking */
  id: string
  /** Markdown content to render */
  content: string
  livePart?: CherryMessagePart
  /** Whether this block is currently streaming */
  isStreaming: boolean
  durationMs?: number
}

interface ThinkingBlockContentProps {
  historical?: boolean
  id: string
  content: string
  livePart?: CherryMessagePart
  isStreaming: boolean
}

export const ThinkingBlockContent = memo(
  ({
    id,
    content: initialContent,
    livePart,
    isStreaming: initiallyStreaming,
    historical
  }: ThinkingBlockContentProps) => {
    const part = useProjectionPart(id, livePart)
    const isStreaming = initiallyStreaming && (part?.type !== 'reasoning' || part.state === 'streaming')
    const content = useMemo(
      () => (part?.type === 'reasoning' ? getReasoningDisplayText(part) : initialContent),
      [part, initialContent]
    )
    const block = useMemo<MarkdownSource>(
      () => ({
        id,
        content,
        status: isStreaming ? 'streaming' : 'success'
      }),
      [id, content, isStreaming]
    )
    const { messageFont, fontSize } = useMessageRenderConfig()

    if (!content) return null

    return (
      <div
        className="relative text-muted-foreground [&_.markdown>p:only-child]:mb-0!"
        style={
          {
            '--markdown-foreground': 'var(--muted-foreground)',
            fontFamily: messageFont === 'serif' ? 'var(--font-family-serif)' : 'var(--font-family)',
            fontSize
          } as CSSProperties
        }>
        {historical ? <HistoricalReasoning id={id} source={content} /> : <ChatMarkdown block={block} />}
      </div>
    )
  }
)
ThinkingBlockContent.displayName = 'ThinkingBlockContent'

const ThinkingBlock: React.FC<Props> = ({
  id,
  livePartId = id,
  previewPartId,
  previewPart,
  previewActive,
  animateThinkingTokens,
  toolCount = 0,
  children,
  content: initialContent,
  livePart,
  isStreaming: initiallyStreaming,
  durationMs
}) => {
  const part = useProjectionPart(livePartId, livePart)
  const isStreaming = initiallyStreaming && (part?.type !== 'reasoning' || part.state === 'streaming')
  const isPreviewActive = previewActive ?? isStreaming
  const content = useMemo(
    () => (part?.type === 'reasoning' ? getReasoningDisplayText(part) : initialContent),
    [part, initialContent]
  )
  const { t } = useTranslation()
  const { proMode, status, thinkingTokens, legacyDurationMs } = use(ReasoningHeaderContext)
  const { thoughtAutoCollapse } = useMessageRenderConfig()
  const [isExpanded, setIsExpanded] = useMessageDisclosureState(`reasoning:${id}`, !thoughtAutoCollapse)
  const previewText = useProjectionPartValue(
    isPreviewActive && !isExpanded && previewPartId !== livePartId ? previewPartId : undefined,
    previewPartId === livePartId ? part : previewPart,
    reasoningText
  )
  const contentId = useId()
  const lastState = useRef({ isPreviewActive, thoughtAutoCollapse })

  const toggleExpanded = useCallback(() => {
    setIsExpanded((expanded) => !expanded)
  }, [setIsExpanded])

  const { anchorRef, withScrollAnchor } = useScrollAnchor<HTMLDivElement>()
  useEffect(() => {
    const previous = lastState.current
    if (previous.isPreviewActive !== isPreviewActive || previous.thoughtAutoCollapse !== thoughtAutoCollapse) {
      setIsExpanded(!thoughtAutoCollapse)
    }
    lastState.current = { isPreviewActive, thoughtAutoCollapse }
  }, [isPreviewActive, thoughtAutoCollapse, setIsExpanded])

  if (!content && !children && !(proMode && isStreaming)) {
    return null
  }

  return (
    <div ref={anchorRef} data-ui="part:message-reasoning" className="message-thought-container mb-3.5 max-w-full">
      <button
        type="button"
        aria-expanded={isExpanded}
        aria-controls={contentId}
        className="block w-full rounded-[10px] text-muted-foreground"
        onClick={() => withScrollAnchor(toggleExpanded, { enterReadingMode: !isExpanded })}>
        <ThinkingEffect
          preview={previewText ?? content}
          part={part?.type === 'reasoning' ? part : undefined}
          expanded={isExpanded}
          previewActive={isPreviewActive}
          toolCount={toolCount}
          streaming={isStreaming}
          hasReasoning={part?.type === 'reasoning' || Boolean(content || previewText)}
          status={status}
          durationMs={durationMs ?? legacyDurationMs}
          proMode={proMode}
          thinkingTokens={thinkingTokens}
          animateThinkingTokens={animateThinkingTokens ?? isPreviewActive}
        />
      </button>
      {isExpanded && (
        <div id={contentId} className={panelClass}>
          {!isStreaming && content && !toolCount && (
            <button
              type="button"
              aria-label={t('common.copy')}
              title={t('common.copy')}
              className="absolute top-1 right-1 z-10 rounded p-1 text-muted-foreground hover:bg-accent"
              onClick={() =>
                void navigator.clipboard.writeText(content).then(
                  () => toast.success(t('message.copied')),
                  () => toast.error(t('message.copy.failed'))
                )
              }>
              <Copy size={14} />
            </button>
          )}
          {children ?? <ThinkingBlockContent id={id} content={content} isStreaming={isStreaming} />}
        </div>
      )}
    </div>
  )
}

export default memo(ThinkingBlock)
