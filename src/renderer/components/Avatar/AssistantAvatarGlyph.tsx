import { EmojiIcon } from '@cherrystudio/ui'
import { cn } from '@cherrystudio/ui/lib/utils'
import { DEFAULT_ASSISTANT_EMOJI } from '@shared/data/presets/defaultAssistant'

export function isDefaultAssistantAvatar(emoji?: string | null) {
  return emoji === DEFAULT_ASSISTANT_EMOJI || emoji === `${DEFAULT_ASSISTANT_EMOJI}\uFE0F`
}

export function AssistantAvatarGlyph({
  emoji,
  size = 20,
  className
}: {
  emoji?: string | null
  size?: number
  className?: string
}) {
  if (emoji && !isDefaultAssistantAvatar(emoji)) return <EmojiIcon emoji={emoji} size={size} className={className} />

  return (
    <span
      aria-hidden="true"
      data-ui="assistant.avatar.dot"
      className={cn('inline-grid shrink-0 place-items-center', className)}
      style={{ width: size, height: size }}>
      <span className="size-[56%] rounded-full bg-foreground" />
    </span>
  )
}

export function assistantAvatarContent(emoji: string, size: number) {
  return isDefaultAssistantAvatar(emoji) ? <AssistantAvatarGlyph size={size} /> : emoji
}
