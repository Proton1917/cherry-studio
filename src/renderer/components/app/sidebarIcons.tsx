import type { LucideProps } from 'lucide-react'
import { FileSearch, Folder, Icon, Languages, MessageSquare, Palette } from 'lucide-react'
import type { ReactNode } from 'react'

import { GatewayIcon } from '@renderer/components/icons/GatewayIcon'

type SidebarIconComponent = (props: LucideProps) => ReactNode

export const SIDEBAR_ICON_COMPONENTS = {
  assistants: MessageSquare,
  paintings: Palette,
  translate: Languages,
  knowledge: FileSearch,
  files: Folder,
  api_gateway: ({ size, ...props }: LucideProps) => (
    <GatewayIcon {...props} width={size} height={size} viewBox="0 0 640 640" />
  )
} satisfies Record<string, SidebarIconComponent>

type SidebarGlyph = keyof typeof SIDEBAR_ICON_COMPONENTS

// Interior details are transparent cutouts so filled glyphs work on translucent sidebars too.
const FILLED_PATHS: Partial<Record<SidebarGlyph, string>> = {
  // Original Languages strokes expanded to 2.4-unit round fills; nonzero preserves their intersections.
  translate:
    'M4.151 8.849 10.151 14.849A1.2 1.2 0 0 0 11.849 13.151L5.849 7.151A1.2 1.2 0 0 0 4.151 8.849Z M4.849 14.849 10.849 8.849A1.2 1.2 0 0 0 9.151 7.151L3.151 13.151A1.2 1.2 0 0 0 4.849 14.849Z M10.998 8.666 12.998 5.666A1.2 1.2 0 0 0 11.002 4.334L9.002 7.334A1.2 1.2 0 0 0 10.998 8.666Z M2 6.2 14 6.2A1.2 1.2 0 0 0 14 3.8L2 3.8A1.2 1.2 0 0 0 2 6.2Z M7 3.2 8 3.2A1.2 1.2 0 0 0 8 0.8L7 0.8A1.2 1.2 0 0 0 7 3.2Z M23.073 21.463 18.073 11.463A1.2 1.2 0 0 0 15.927 12.537L20.927 22.537A1.2 1.2 0 0 0 23.073 21.463Z M15.927 11.463 10.927 21.463A1.2 1.2 0 0 0 13.073 22.537L18.073 12.537A1.2 1.2 0 0 0 15.927 11.463Z M14 19.2 20 19.2A1.2 1.2 0 0 0 20 16.8L14 16.8A1.2 1.2 0 0 0 14 19.2Z',
  paintings:
    'M12 22a1 1 0 0 1 0-20 10 9 0 0 1 10 9 5 5 0 0 1-5 5h-2.25a1.75 1.75 0 0 0-1.4 2.8l.3.4a1.75 1.75 0 0 1-1.4 2.8Z M12 6.5a1.5 1.5 0 1 0 3 0 1.5 1.5 0 1 0-3 0 M16 10.5a1.5 1.5 0 1 0 3 0 1.5 1.5 0 1 0-3 0 M5 12.5a1.5 1.5 0 1 0 3 0 1.5 1.5 0 1 0-3 0 M7 7.5a1.5 1.5 0 1 0 3 0 1.5 1.5 0 1 0-3 0',
  knowledge:
    'M6 2h7v5a2 2 0 0 0 2 2h5v11a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2v-.897a5.2 5.2 0 0 0 2.776-.216l.668.669a2.2 2.2 0 0 0 3.112-3.112l-.669-.668A5.2 5.2 0 0 0 4 8.897V4a2 2 0 0 1 2-2Z M15 2l5 5h-5Z M8.192 16.061l1.374 1.373a.8.8 0 0 1-1.132 1.132l-1.373-1.374a3.8 3.8 0 1 1 1.131-1.131Z'
}

export function SidebarIcon({
  icon,
  active = false,
  ...props
}: LucideProps & { icon: SidebarGlyph; active?: boolean }) {
  const Outline = SIDEBAR_ICON_COMPONENTS[icon]
  if (!active) return <Outline {...props} />
  const filledPath = FILLED_PATHS[icon]
  if (filledPath) {
    return (
      <Icon
        {...props}
        viewBox="-1 -1 26 26"
        iconNode={[['path', { d: filledPath, key: 'fill' }]]}
        fill="currentColor"
        fillRule={icon === 'translate' ? 'nonzero' : 'evenodd'}
        stroke="none"
      />
    )
  }
  return <Outline {...props} viewBox="-1 -1 26 26" fill="currentColor" />
}
