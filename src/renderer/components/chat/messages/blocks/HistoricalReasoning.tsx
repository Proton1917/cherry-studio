import { useMemo } from 'react'

import ChatMarkdown from '../markdown/ChatMarkdown'
import { HistoryViewport } from './HistoryViewport'
import { reasoningSectionEnds } from './reasoningSections'

export function HistoricalReasoning({ id, source }: { id: string; source: string }) {
  const ends = useMemo(() => reasoningSectionEnds(source), [source])
  return ends.map((end, index) => {
    const start = ends[index - 1] ?? 0
    const content = source.slice(start, end)
    return (
      <HistoryViewport key={start} estimate={`${Math.max(1, Math.ceil(content.length / 80)) * 1.6}em`} text={content}>
        <ChatMarkdown block={{ id: ends.length === 1 ? id : `${id}-${start}`, content, status: 'success' }} />
      </HistoryViewport>
    )
  })
}
