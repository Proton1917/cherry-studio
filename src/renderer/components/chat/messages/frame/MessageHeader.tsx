import dayjs from 'dayjs'
import { ArrowUpRight, MousePointerClick, Sparkle, Target } from 'lucide-react'
import type { FC, ReactNode } from 'react'
import { memo, useCallback, useMemo } from 'react'
import { useTranslation } from 'react-i18next'

import { Checkbox, Tooltip } from '@cherrystudio/ui'
import { ProModeTag } from '@renderer/components/tags/Model'
import type { Model } from '@renderer/types/model'
import { removeLeadingEmoji } from '@renderer/utils/naming'
import { isOpenAIProModelId } from '@shared/utils/openAIProMode'

import {
  useMessageListActions,
  useMessageListMeta,
  useMessageListSelection,
  useMessageRenderConfig,
  useOptionalMessageListActions
} from '../MessageListProvider'
import { defaultMessageRenderConfig, type MessageListItem } from '../types'
import { getMessageListItemModel } from '../utils/messageListItem'
import MessageTokens from './MessageTokens'

interface Props {
  message: MessageListItem
  model?: Model
  isGroupContextMessage?: boolean
  showModelIdentity?: boolean
  showHeader?: boolean
  actionsSlot?: ReactNode
  contentSlot?: ReactNode
  footerSlot?: ReactNode
}

const GoalRoundBadge: FC<{ round: number }> = ({ round }) => {
  const { t } = useTranslation()
  const label = t('agent.session_turn_origin.goal_round', { round })
  return (
    <Tooltip content={label}>
      <span className="flex h-5 max-w-[min(18rem,45vw)] min-w-0 items-center gap-1 text-xs text-foreground-tertiary">
        <Target aria-hidden="true" className="size-3.5 shrink-0" />
        <span className="min-w-0 truncate">{label}</span>
      </span>
    </Tooltip>
  )
}

export const AgentSessionDeliveryBadge: FC<{
  delivery: NonNullable<MessageListItem['delivery']>
}> = ({ delivery }) => {
  const { t } = useTranslation()
  const actions = useOptionalMessageListActions()
  const senderSessionLabel = delivery.senderSnapshot?.sessionName.trim() || delivery.sender.sessionId
  const senderAgentLabel = delivery.senderSnapshot?.agentName.trim() || delivery.sender.agentId
  const senderLabel = t('agent.session_delivery.from', {
    agent: senderAgentLabel,
    session: senderSessionLabel
  })
  const content = (
    <>
      <MousePointerClick aria-hidden="true" className="size-3.5 shrink-0" />
      <span className="min-w-0 truncate">{senderLabel}</span>
      {actions?.navigateToRoute ? <ArrowUpRight aria-hidden="true" className="size-3.5 shrink-0" /> : null}
    </>
  )

  const openSenderSession = () => {
    if (!actions?.navigateToRoute) return
    void actions.navigateToRoute({ path: '/app/agents', query: { sessionId: delivery.sender.sessionId } })
  }

  return (
    <Tooltip content={senderLabel}>
      {actions?.navigateToRoute ? (
        <button
          type="button"
          aria-label={senderLabel}
          className="flex h-5 max-w-[min(18rem,45vw)] cursor-pointer items-center gap-1 text-xs text-foreground-tertiary hover:text-link hover:underline focus-visible:text-link focus-visible:underline focus-visible:outline-none"
          onClick={openSenderSession}>
          {content}
        </button>
      ) : (
        <span className="flex h-5 max-w-[min(18rem,45vw)] items-center gap-1 text-xs text-foreground-tertiary">
          {content}
        </span>
      )}
    </Tooltip>
  )
}

const MessageHeader: FC<Props> = memo(
  ({
    model,
    message,
    isGroupContextMessage,
    showModelIdentity = false,
    showHeader = true,
    actionsSlot,
    contentSlot,
    footerSlot
  }) => {
    const actions = useMessageListActions()
    const meta = useMessageListMeta()
    const renderConfig = useMessageRenderConfig() ?? defaultMessageRenderConfig
    const selection = useMessageListSelection()
    const userName = renderConfig.userName
    const assistantProfile = meta.assistantProfile
    const { t } = useTranslation()
    const messageStyle = renderConfig.messageStyle
    const isBubbleStyle = messageStyle === 'bubble'

    const isMultiSelectMode = selection?.isMultiSelectMode ?? false
    const selectedMessageIds = selection?.selectedMessageIds

    const isSelected = selectedMessageIds?.includes(message.id)

    const messageModel = useMemo(() => getMessageListItemModel(message), [message])
    const displayModel = messageModel ?? model
    const displayModelName = displayModel?.name || displayModel?.id
    const modelDisplayLabel =
      message.proMode && messageModel && isOpenAIProModelId(messageModel.id)
        ? displayModelName?.replace(/[\s_-]+Pro$/i, '')
        : displayModelName

    // Names remain historical: a message keeps the author name it was sent under.
    const authorName = message.messageSnapshot ? message.messageSnapshot.name : assistantProfile?.name
    const getUserName = useCallback(() => {
      if (message.role === 'system') return t('chat.message.system')
      if (message.role === 'assistant') {
        return authorName || displayModel?.name || displayModel?.id || ''
      }

      return userName || t('common.you')
    }, [authorName, displayModel, message.role, t, userName])

    const isAssistantMessage = message.role === 'assistant'
    const delivery = message.delivery
    const hiddenContentHoverClass = isAssistantMessage
      ? 'group-hover/header:opacity-100'
      : 'group-hover/message:opacity-100'
    const hiddenActionsHoverClass = isAssistantMessage
      ? 'group-hover/header:pointer-events-auto group-hover/header:opacity-100'
      : 'group-hover/message:pointer-events-auto group-hover/message:opacity-100'

    const username = useMemo(() => removeLeadingEmoji(getUserName()), [getUserName])
    const hasBodySlot = !!contentSlot || !!footerSlot
    const openProfile = isAssistantMessage ? actions.toggleAuthorProfile : undefined

    return (
      <div
        className={`${showHeader ? 'message-header' : 'message-continuation'} group/header relative flex ${hasBodySlot ? 'mb-0 items-start' : 'mb-2 items-center'}`}>
        <div
          className={hasBodySlot ? 'message-body-column flex min-h-0 min-w-0 flex-1 flex-col' : 'flex min-w-0 flex-1'}>
          {showHeader && (
            <div key="identity" className="flex w-full min-w-0 items-center gap-1.5">
              {isAssistantMessage ? (
                <span className="message-assistant-pill inline-flex max-w-full min-w-0 items-center gap-1.5 rounded-full px-2.5 py-0.5">
                  {openProfile ? (
                    <button
                      type="button"
                      aria-label={t('chat.profile_pane.open', { name: username })}
                      onClick={openProfile}
                      className="cursor-pointer truncate rounded-sm text-[13px] leading-5 font-medium text-foreground outline-none hover:underline focus-visible:underline">
                      {username}
                    </button>
                  ) : (
                    <span className="truncate text-[13px] leading-5 font-medium text-foreground">{username}</span>
                  )}
                  {showModelIdentity && displayModelName && (
                    <span className="flex min-w-0 shrink items-center gap-1 text-xs leading-5 text-foreground-tertiary">
                      <span
                        className="truncate"
                        title={modelDisplayLabel !== displayModelName ? displayModelName : undefined}>
                        {modelDisplayLabel}
                      </span>
                      {message.proMode && (
                        <span data-message-pro-badge className="inline-flex shrink-0">
                          <ProModeTag size={9} />
                        </span>
                      )}
                    </span>
                  )}
                </span>
              ) : openProfile ? (
                <button
                  type="button"
                  aria-label={t('chat.profile_pane.open', { name: username })}
                  onClick={openProfile}
                  className="cursor-pointer truncate rounded-sm text-[13px] leading-5 font-medium text-foreground outline-none hover:underline focus-visible:underline">
                  {username}
                </button>
              ) : (
                <span className="truncate text-[13px] leading-5 font-medium text-foreground">{username}</span>
              )}
              {!isAssistantMessage && delivery && <AgentSessionDeliveryBadge delivery={delivery} />}
              {isAssistantMessage && message.turnOrigin?.kind === 'goal-round' && (
                <GoalRoundBadge round={message.turnOrigin.round} />
              )}
              {isGroupContextMessage && (
                <Tooltip content={t('chat.message.useful.tip')}>
                  <Sparkle className="shrink-0" fill="var(--primary)" strokeWidth={0} size={16} />
                </Tooltip>
              )}
              <div
                className={`message-header-info-wrap flex shrink-0 items-center gap-1 text-[10px] leading-none text-foreground-tertiary opacity-0 transition-opacity duration-150 focus-within:opacity-100 no-hover:opacity-100 ${hiddenContentHoverClass}`}>
                <span>{dayjs(message?.updatedAt ?? message.createdAt).format('MM/DD HH:mm')}</span>
                {renderConfig.showEstimatedTokens &&
                  isBubbleStyle &&
                  !isAssistantMessage &&
                  message.stats !== undefined && (
                    <>
                      |
                      <MessageTokens message={message} />
                    </>
                  )}
              </div>
              {actionsSlot && (
                <div
                  className={`message-header-actions pointer-events-none ml-auto flex shrink-0 items-center gap-1 opacity-0 transition-opacity duration-150 focus-within:pointer-events-auto focus-within:opacity-100 no-hover:pointer-events-auto no-hover:opacity-100 ${hiddenActionsHoverClass}`}>
                  {actionsSlot}
                </div>
              )}
            </div>
          )}
          {contentSlot && (
            <div
              key="body"
              className={`message-body-content min-h-0 max-w-full min-w-0 flex-1 ${showHeader ? 'mt-2' : ''}`}>
              {contentSlot}
            </div>
          )}
          {footerSlot && (
            <div key="footer" className="message-footer-slot mt-auto min-w-0 shrink-0">
              {footerSlot}
            </div>
          )}
        </div>
        {isMultiSelectMode && (
          <Checkbox
            data-message-select-checkbox
            checked={isSelected}
            onCheckedChange={(checked) => actions.selectMessage?.(message.id, checked === true)}
            className="absolute top-0 right-0"
          />
        )}
      </div>
    )
  }
)

MessageHeader.displayName = 'MessageHeader'

export default MessageHeader
