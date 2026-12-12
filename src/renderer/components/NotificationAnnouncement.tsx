import type { NotificationTarget } from '@shared/data/types/notification'

export default function NotificationAnnouncement({
  id,
  announcement,
  expanded
}: {
  id: string
  announcement: Extract<NotificationTarget, { kind: 'announcement' }>
  expanded: boolean
}) {
  return (
    <span
      id={`notification-${id}`}
      className={
        expanded
          ? 'block text-sm wrap-anywhere whitespace-pre-wrap text-muted-foreground'
          : 'block max-h-[2lh] overflow-hidden [mask-image:linear-gradient(to_bottom,black_75%,transparent)] text-sm wrap-anywhere whitespace-pre-wrap text-muted-foreground'
      }>
      {announcement.content}
    </span>
  )
}
