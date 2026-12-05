import type { KnowledgeItemType } from '@shared/data/types/knowledge'

import type { KnowledgeUrlEntry } from '../../utils/parseKnowledgeUrls'
import NoteCreateContent from './sources/NoteCreateContent'
import UrlSourceContent from './sources/UrlSourceContent'
import type { NoteDraft } from './types'

interface AddKnowledgeItemDialogSourceTabsProps {
  activeSource: KnowledgeItemType
  noteDraft: NoteDraft
  urlValid: KnowledgeUrlEntry[]
  urlErrors: KnowledgeUrlEntry[]
  disabled: boolean
  urlValue: string
  onNoteDraftTitleChange: (title: string) => void
  onNoteDraftContentChange: (content: string) => void
  onUrlValueChange: (value: string) => void
}

const AddKnowledgeItemDialogSourceTabs = ({
  activeSource,
  noteDraft,
  urlValue,
  urlValid,
  urlErrors,
  disabled,
  onNoteDraftTitleChange,
  onNoteDraftContentChange,
  onUrlValueChange
}: AddKnowledgeItemDialogSourceTabsProps) => {
  // `file` / `directory` use the OS picker directly and never reach this panel.
  const renderSourceContent = (source: KnowledgeItemType) => {
    switch (source) {
      case 'note':
        return (
          <NoteCreateContent
            draft={noteDraft}
            onTitleChange={onNoteDraftTitleChange}
            onContentChange={onNoteDraftContentChange}
          />
        )
      case 'url':
        return (
          <UrlSourceContent
            value={urlValue}
            onValueChange={onUrlValueChange}
            urlValid={urlValid}
            urlErrors={urlErrors}
            disabled={disabled}
          />
        )
      default:
        return null
    }
  }

  return (
    <div className="flex h-full min-h-0 min-w-0 flex-1 flex-col">
      <div className="flex h-full min-h-0 min-w-0 flex-1 flex-col">{renderSourceContent(activeSource)}</div>
    </div>
  )
}

export default AddKnowledgeItemDialogSourceTabs
