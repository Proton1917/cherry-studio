import { Globe } from 'lucide-react'
import type { FC } from 'react'

import { Avatar, AvatarFallback, AvatarImage } from '@cherrystudio/ui'
import { cn } from '@renderer/utils/style'

import type { Tab } from '../../hooks/tab'
import { getTabIcon } from './tabIcons'

/** 独立窗口的标题图标：网页显示站点图标，其余显示所在功能的图标。 */
export const TabIcon: FC<{ tab: Tab; size: number; className?: string }> = ({ tab, size, className }) => {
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
  const Icon = getTabIcon(tab)
  return <Icon size={size} strokeWidth={1.6} className={className} />
}
