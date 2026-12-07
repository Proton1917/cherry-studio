import { Check, ChevronRight, Copy, TerminalSquare } from 'lucide-react'
import { memo, useEffect, useId, useMemo, useRef } from 'react'
import { useTranslation } from 'react-i18next'

import { ipcApi } from '@renderer/ipc'
import { toolResultService } from '@renderer/services/aiTransport'
import { toast } from '@renderer/services/toast'
import { ImageCaptureEvent, waitForCaptureAssets } from '@renderer/utils/image'

import { useMessageDisclosureState } from '../hooks/useMessageDisclosureState'
import { extractPreviewContent } from '../tools/mcp/extractPreviewContent'
import { DeferredToolDetails } from '../tools/shared/DeferredToolDetails'
import { getEffectiveStatus, ToolStatusIndicator, TruncatedIndicator } from '../tools/shared/GenericTools'
import { ToolApprovalOutcome } from '../tools/shared/ToolApprovalOutcome'
import { ToolResultLinkList } from '../tools/shared/ToolResultLinkList'
import { truncateOutput } from '../tools/shared/truncateOutput'
import type { ToolResponseLike } from '../tools/toolResponse'
import { useToolOutputReference, useToolResponsePreview } from '../tools/useToolResponsePreview'

export const ToolCallCard = memo(function ToolCallCard({
  tool,
  waiting
}: {
  tool: ToolResponseLike
  waiting: boolean
}) {
  const { t } = useTranslation()
  const [expanded, setExpanded] = useMessageDisclosureState(`tool-call:${tool.id}`)
  const bodyId = useId()
  const deferredOutput = useToolOutputReference(tool.response, tool.toolCallId)
  const server = 'serverName' in tool.tool ? tool.tool.serverName : undefined
  const copy = async () => {
    try {
      const result =
        deferredOutput &&
        (await ipcApi.request('ai.tool.get_result', { ...deferredOutput.$deferredToolResult, purpose: 'full' }))
      if (result && (result.status !== 'ready' || result.purpose !== 'full')) throw new Error(result.status)
      await navigator.clipboard.writeText(
        JSON.stringify({ params: tool.arguments, response: result ? result.output : tool.response }, null, 2)
      )
      toast.success(t('message.copied'))
    } catch {
      toast.error(t('message.copy.failed'))
    }
  }
  return (
    <section
      data-ui="chat.tool-call-card"
      className="group/tool min-w-0 overflow-hidden rounded-[12px] border-[0.5px] border-border bg-background-subtle/60 text-[13px]">
      <header className="flex items-center pr-3 transition-colors duration-150 hover:bg-accent/50">
        <button
          type="button"
          aria-expanded={expanded}
          aria-controls={bodyId}
          onClick={() => setExpanded((value) => !value)}
          className="flex min-h-8 min-w-0 flex-1 items-center gap-2 px-3 py-1 text-left hover:text-foreground">
          <ChevronRight
            size={13}
            aria-hidden
            className={
              expanded
                ? 'shrink-0 rotate-90 transition-transform duration-150 ease-out'
                : 'shrink-0 transition-transform duration-150 ease-out'
            }
          />
          <TerminalSquare size={14} aria-hidden className="shrink-0" />
          <span className="min-w-0 font-medium break-all">
            {server ? `${server} · ` : ''}
            {tool.tool.name}
          </span>
          {tool.status === 'done' && !tool.response?.isError ? (
            <Check size={13} className="shrink-0 text-success" role="img" aria-label={t('message.tools.completed')} />
          ) : (
            <ToolStatusIndicator
              status={getEffectiveStatus(tool.status, waiting)}
              hasError={tool.status === 'error' || tool.response?.isError === true}
            />
          )}
        </button>
        <button
          type="button"
          aria-label={t('common.copy')}
          title={t('common.copy')}
          onClick={() => void copy()}
          className="ml-auto shrink-0 opacity-0 group-hover/tool:opacity-100 focus-visible:opacity-100">
          <Copy size={13} />
        </button>
      </header>
      {expanded && (
        <div id={bodyId} className="neutron-disclosure-panel border-t-[0.5px] border-border">
          <ToolCallBody tool={tool} />
          <ToolApprovalOutcome approval={tool.approval} />
        </div>
      )}
    </section>
  )
})

function ToolCallBody({ tool }: { tool: ToolResponseLike }) {
  const { t } = useTranslation()
  const { toolResponse, deferredOutput } = useToolResponsePreview(tool)
  const body = useRef<HTMLDListElement>(null)
  useEffect(() => {
    const element = body.current
    if (!element || !deferredOutput) return
    const prepare = async () => {
      const ref = deferredOutput.$deferredToolResult
      await Promise.all([
        toolResultService.read(ref),
        toolResultService.read(ref, { purpose: 'text-range', cursor: 0 })
      ])
      await new Promise(requestAnimationFrame)
      await waitForCaptureAssets(element)
      return () => {}
    }
    const onCapture = (event: Event) => {
      if (event instanceof ImageCaptureEvent) event.preparations.push(prepare())
    }
    element.addEventListener(ImageCaptureEvent.type, onCapture)
    return () => element.removeEventListener(ImageCaptureEvent.type, onCapture)
  }, [deferredOutput])
  const args = tool.partialArguments ?? tool.arguments
  const input = useMemo(() => {
    if (typeof args === 'string') return args
    if (args && 'code' in args && typeof args.code === 'string' && Object.keys(args).length === 1) return args.code
    return JSON.stringify(args, null, 2)
  }, [args])
  const output = useMemo(() => {
    const value = toolResponse.response
    if (typeof value === 'string' || value === false || value === 0)
      return { text: String(value), images: [], links: [] }
    return extractPreviewContent(value)
  }, [toolResponse.response])
  const preview = useMemo(() => truncateOutput(output.text), [output.text])
  return (
    <dl
      ref={body}
      data-image-capture-content={deferredOutput ? true : undefined}
      className="m-0 divide-y divide-border px-3">
      <div className="grid grid-cols-[auto_minmax(0,1fr)] items-baseline gap-3 py-2">
        <dt>{t('message.tools.sections.input')}</dt>
        <dd className="m-0 min-w-0">
          <pre className="m-0 max-h-72 overflow-auto font-mono break-words whitespace-pre-wrap">{input}</pre>
        </dd>
      </div>
      {(toolResponse.response !== undefined || deferredOutput) && (
        <div className="grid grid-cols-[auto_minmax(0,1fr)] items-baseline gap-3 py-2">
          <dt>{t('message.tools.sections.output')}</dt>
          <dd className="m-0 min-w-0">
            {output.text && (
              <pre className="m-0 max-h-72 overflow-auto font-mono break-words whitespace-pre-wrap text-success">
                {preview.data}
              </pre>
            )}
            {preview.isTruncated && <TruncatedIndicator originalLength={preview.originalLength} />}
            {output.images.map((img, index) => (
              <img
                key={index}
                src={img.src}
                className="max-h-64 max-w-full object-contain"
                alt={t('message.tools.sections.output')}
              />
            ))}
            <ToolResultLinkList links={output.links} />
            {deferredOutput && <DeferredToolDetails resultRef={deferredOutput.$deferredToolResult} />}
          </dd>
        </div>
      )}
    </dl>
  )
}
