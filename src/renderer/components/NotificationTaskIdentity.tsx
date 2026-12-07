import { useTranslation } from 'react-i18next'

import { Tooltip } from '@cherrystudio/ui'
import { useQuery } from '@data/hooks/useDataApi'
import type { NotificationRecord } from '@shared/data/types/notification'

import { notificationPreview } from './notificationPresentation'

function NotificationIdentity({ name }: { name: string }) {
  return (
    <Tooltip content={name} asChild>
      <span tabIndex={0} className="min-w-0 flex-1 truncate rounded-sm focus-visible:bg-accent">
        {name}
      </span>
    </Tooltip>
  )
}

function AssistantNotificationLabel({ topicId, snapshot }: { topicId: string; snapshot?: { name: string } }) {
  const { t } = useTranslation()
  const { data: topic, error: topicError } = useQuery('/topics/:id', {
    params: { id: topicId },
    swrOptions: { shouldRetryOnError: false }
  })
  const { data: assistant, error: assistantError } = useQuery('/assistants/:id', {
    params: { id: topic?.assistantId ?? '' },
    enabled: !!topic?.assistantId && !topicError,
    swrOptions: { shouldRetryOnError: false }
  })
  const current = !topicError && !assistantError ? assistant : undefined
  return <NotificationIdentity name={current?.name?.trim() || snapshot?.name || t('chat.topics.display.assistant')} />
}

export function NotificationTaskIdentity({ record }: { record: NotificationRecord }) {
  const target = record.target
  if (target?.kind !== 'conversation' || target.conversationType !== 'assistant')
    return notificationPreview(record.title, true)
  return <AssistantNotificationLabel topicId={target.conversationId} snapshot={target.result?.actor} />
}
