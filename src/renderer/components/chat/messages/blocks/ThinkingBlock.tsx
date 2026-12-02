import { Copy } from 'lucide-react'
import { type CSSProperties, memo, useCallback, useEffect, useId, useMemo, useRef } from 'react'
import { useTranslation } from 'react-i18next'

import { type MarkdownSource } from '@cherrystudio/ui'
import { useProjectionPart } from '@renderer/hooks/agent/useProjectionPart'
import { toast } from '@renderer/services/toast'
import { getReasoningDisplayText } from '@renderer/utils/message/reasoningSummary'
import type { CherryMessagePart } from '@shared/data/types/message'

import { useMessageDisclosureState } from '../hooks/useMessageDisclosureState'
import ChatMarkdown from '../markdown/ChatMarkdown'
import { useMessageRenderConfig } from '../MessageListProvider'
import ThinkingEffect from './ThinkingEffect'
import { useScrollAnchor } from './useScrollAnchor'

const panelClass = 'relative rounded-b-xl border-x border-b border-border p-4 text-muted-foreground'

interface Props {
  children?: React.ReactNode
  previewId?: string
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
  id: string
  content: string
  livePart?: CherryMessagePart
  isStreaming: boolean
}

export const ThinkingBlockContent = memo(
  ({ id, content: initialContent, livePart, isStreaming: initiallyStreaming }: ThinkingBlockContentProps) => {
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
        <ChatMarkdown block={block} />
      </div>
    )
  }
)
ThinkingBlockContent.displayName = 'ThinkingBlockContent'

const ThinkingBlock: React.FC<Props> = ({
  id,
  previewId = id,
  toolCount = 0,
  children,
  content: initialContent,
  livePart,
  isStreaming: initiallyStreaming,
  durationMs
}) => {
  const part = useProjectionPart(previewId, livePart)
  const isStreaming = initiallyStreaming && (part?.type !== 'reasoning' || part.state === 'streaming')
  const content = useMemo(
    () => (part?.type === 'reasoning' ? getReasoningDisplayText(part) : initialContent),
    [part, initialContent]
  )
  const { t } = useTranslation()
  const { thoughtAutoCollapse } = useMessageRenderConfig()
  const [isExpanded, setIsExpanded] = useMessageDisclosureState(`reasoning:${id}`, !thoughtAutoCollapse)
  const contentId = useId()
  const lastState = useRef({ isStreaming, thoughtAutoCollapse })

  const toggleExpanded = useCallback(() => {
    setIsExpanded((expanded) => !expanded)
  }, [setIsExpanded])

  const { anchorRef, withScrollAnchor } = useScrollAnchor<HTMLDivElement>()
  useEffect(() => {
    const previous = lastState.current
    if (previous.isStreaming !== isStreaming || previous.thoughtAutoCollapse !== thoughtAutoCollapse) {
      setIsExpanded(!thoughtAutoCollapse)
    }
    lastState.current = { isStreaming, thoughtAutoCollapse }
  }, [isStreaming, thoughtAutoCollapse, setIsExpanded])

  if (!content && !children) {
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
          content={content}
          part={part?.type === 'reasoning' ? part : undefined}
          expanded={isExpanded}
          toolCount={toolCount}
          streaming={isStreaming}
          durationMs={durationMs}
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
