import { useTranslation } from 'react-i18next'

import { Tooltip } from '@cherrystudio/ui'
import { useQuery } from '@data/hooks/useDataApi'
import { AssistantAvatarGlyph } from '@renderer/components/Avatar/AssistantAvatarGlyph'
import { AssistantAvatarImage } from '@renderer/components/Avatar/AssistantAvatarImage'
import { DEFAULT_ASSISTANT_EMOJI } from '@shared/data/presets/defaultAssistant'
import type { NotificationRecord } from '@shared/data/types/notification'

import { notificationPreview } from './notificationPresentation'

function NotificationIdentity({ name, emoji, avatarSrc }: { name: string; emoji: string; avatarSrc?: string }) {
  return (
    <span className="flex min-w-0 flex-1 items-center gap-2">
      <Tooltip content={name} asChild>
        <span tabIndex={0} className="min-w-0 truncate rounded-sm focus-visible:bg-accent">
          {name}
        </span>
      </Tooltip>
      <span className="flex size-5 shrink-0 items-center justify-center">
        <AssistantAvatarImage
          src={avatarSrc}
          alt=""
          size={18}
          className="rounded-full object-cover"
          fallback={<AssistantAvatarGlyph emoji={emoji} size={18} />}
        />
      </span>
    </span>
  )
}

function AssistantNotificationLabel({
  topicId,
  snapshot
}: {
  topicId: string
  snapshot?: { name: string; emoji: string }
}) {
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
  return (
    <NotificationIdentity
      name={current?.name?.trim() || snapshot?.name || t('chat.topics.display.assistant')}
      emoji={current?.emoji?.trim() || snapshot?.emoji || DEFAULT_ASSISTANT_EMOJI}
      avatarSrc={current?.avatarSrc}
    />
  )
}

export function NotificationTaskIdentity({ record }: { record: NotificationRecord }) {
  const target = record.target
  if (target?.kind !== 'conversation' || target.conversationType !== 'assistant')
    return notificationPreview(record.title, true)
  return <AssistantNotificationLabel topicId={target.conversationId} snapshot={target.result?.actor} />
}
