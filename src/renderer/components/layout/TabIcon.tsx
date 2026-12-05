import { Globe } from 'lucide-react'
import { type FC, useState } from 'react'

import { Avatar, AvatarFallback, AvatarImage, EmojiIcon } from '@cherrystudio/ui'
import { AssistantAvatarGlyph, isDefaultAssistantAvatar } from '@renderer/components/Avatar/AssistantAvatarGlyph'
import { cn } from '@renderer/utils/style'
import { TAB_ICON_EMOJI_PREFIX } from '@renderer/utils/tabIcons'

import type { Tab } from '../../hooks/tab'
import { getTabIcon } from './tabIcons'

/** 独立窗口的标题图标。 */
export const TabIcon: FC<{ tab: Tab; size: number; className?: string }> = ({ tab, size, className }) => {
  const [failedIcon, setFailedIcon] = useState<string>()
  // A broken uploaded avatar falls back to the saved emoji, like the chat header.
  const icon = tab.icon && tab.icon === failedIcon ? tab.iconFallback : tab.icon
  if (tab.url === '/app/browser' || tab.url.startsWith('/app/browser?')) {
    return (
      <Avatar className={cn('rounded-[3px]', className)} style={{ width: size, height: size }}>
        <AvatarImage src={tab.icon} alt="" referrerPolicy="no-referrer" />
        <AvatarFallback className="rounded-none bg-transparent">
          <Globe size={size} strokeWidth={1.6} />
        </AvatarFallback>
      </Avatar>
    )
  }
  if (icon && !icon.startsWith('cli:')) {
    // Per-entity emoji (chat assistant / agent avatar), stored as `emoji:<glyph>`.
    if (icon.startsWith(TAB_ICON_EMOJI_PREFIX)) {
      const emoji = icon.slice(TAB_ICON_EMOJI_PREFIX.length)
      return isDefaultAssistantAvatar(emoji) ? (
        <AssistantAvatarGlyph emoji={emoji} size={size} className={className} />
      ) : (
        <EmojiIcon emoji={emoji} size={size} className={className} />
      )
    }
    return (
      <img
        src={icon}
        alt=""
        draggable={false}
        className={cn('rounded-[3px] object-cover select-none', className)}
        style={{ width: size, height: size }}
        onError={() => setFailedIcon(icon)}
      />
    )
  }
  const Icon = getTabIcon(tab)
  return <Icon size={size} strokeWidth={1.6} className={className} />
}
