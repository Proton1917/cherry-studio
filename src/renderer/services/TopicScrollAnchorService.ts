import { cacheService } from '@data/CacheService'
import type { ChatScrollAnchor } from '@shared/data/cache/cacheValueTypes'

const cacheKeyFor = (topicId: string) => `chat.scroll_anchor.${topicId}` as const

class TopicScrollAnchorService {
  private readonly writers = new Set<(topicIds: readonly string[]) => void>()

  read(topicId: string) {
    return cacheService.get(cacheKeyFor(topicId))
  }

  save(topicId: string, anchor: ChatScrollAnchor | null) {
    cacheService.set(cacheKeyFor(topicId), anchor)
  }

  onPurge(stopWriting: (topicIds: readonly string[]) => void) {
    this.writers.add(stopWriting)
    return () => {
      this.writers.delete(stopWriting)
    }
  }

  forgetPurged = ({ topicIds }: { topicIds: readonly string[] }) => {
    // 已挂载的列表仍可能收到滚动事件，先停写再删除对应的话题缓存。
    for (const stopWriting of this.writers) stopWriting(topicIds)
    for (const topicId of topicIds) cacheService.delete(cacheKeyFor(topicId))
  }
}

export const topicScrollAnchorService = new TopicScrollAnchorService()
