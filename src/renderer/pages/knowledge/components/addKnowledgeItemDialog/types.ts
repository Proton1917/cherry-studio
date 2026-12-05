import type { KnowledgeItemType } from '@shared/data/types/knowledge'

export interface NoteDraft {
  /** Becomes the knowledge item's `source`, which the schema requires to be non-empty. */
  title: string
  /** Markdown body indexed as the note's content. */
  content: string
}

export interface SourceTabDefinition {
  labelKey: string
  value: KnowledgeItemType
}
