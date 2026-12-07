import { useQuery } from '@data/hooks/useDataApi'
import type { NotificationRecord } from '@shared/data/types/notification'

import { notificationPreview } from './notificationPresentation'

function NotificationIdentity({ name }: { name: string }) {
  return (
    <span className="max-w-[40%] min-w-0 shrink-0 truncate text-xs font-normal text-muted-foreground" title={name}>
      {name}
    </span>
  )
}

function AssistantNotificationLabel({ topicId }: { topicId: string }) {
  const { data: topic, error: topicError } = useQuery('/topics/:id', {
    params: { id: topicId },
    swrOptions: { shouldRetryOnError: false }
  })
  const { data: assistant, error: assistantError } = useQuery('/assistants/:id', {
    params: { id: topic?.assistantId ?? '' },
    enabled: !!topic?.assistantId && !topicError,
    swrOptions: { shouldRetryOnError: false }
  })
  if (topicError || assistantError || !assistant?.name) return null

  return <NotificationIdentity name={assistant.name} />
}

export function NotificationTitle({ record }: { record: NotificationRecord }) {
  const result = record.target?.result
  const target =
    (record.kind === 'task-completion' || record.kind === 'queue-completion' || result) &&
    record.target?.kind === 'conversation'
      ? record.target
      : undefined
  if (!target && !result?.actor) return notificationPreview(record.title, true)

  return (
    <span className="flex min-w-0 items-center gap-2">
      <span className="min-w-0 truncate">{notificationPreview(record.title, true)}</span>
      {result?.actor ? (
        <NotificationIdentity name={result.actor.name} />
      ) : target?.conversationType === 'assistant' ? (
        <AssistantNotificationLabel topicId={target.conversationId} />
      ) : null}
    </span>
  )
}
