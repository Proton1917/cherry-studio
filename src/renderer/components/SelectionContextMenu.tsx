import { useCallback, useSyncExternalStore } from 'react'
import { useTranslation } from 'react-i18next'

import { usePreference } from '@data/hooks/usePreference'
import { loggerService } from '@logger'
import { CommandContextMenu, type CommandContextMenuExtraItem } from '@renderer/components/command'
import { createQuoteToken } from '@renderer/components/composer/variants/shared/composerQuote'
import { useCurrentTabId } from '@renderer/hooks/tab'
import { ipcApi } from '@renderer/ipc'
import { composerReplyDraftService } from '@renderer/services/ComposerReplyDraftService'
import { EVENT_NAMES, EventEmitter } from '@renderer/services/EventService'
import { openRoute } from '@renderer/services/mainWindowNavigation'
import { toast } from '@renderer/services/toast'
import { isMac } from '@renderer/utils/platform'
import { isHttpUrl } from '@shared/utils/url'

import { MessageSelectionScope, TextSelectionToolbar } from './TextSelectionToolbar'

const logger = loggerService.withContext('SelectionContextMenu')

const TEXT_BLOCK_TAGS = new Set(['BLOCKQUOTE', 'DIV', 'H1', 'H2', 'H3', 'H4', 'H5', 'H6', 'LI', 'P', 'PRE', 'TR'])
const EDITABLE_SELECTOR = 'input, textarea, select, [contenteditable]:not([contenteditable="false"]), [role="textbox"]'
const NATIVE_SELECTION_EXCLUDED_SELECTOR = `a[href], img, audio, video, button, [role="button"], ${EDITABLE_SELECTOR}`

interface SelectionContextMenuProps {
  children: React.ReactNode
  openBrowserUrl?: (url: string) => void
  quoteTopicId?: string
  messageBody?: boolean
}

function getSourceMessageId(range: Range): string | undefined {
  const node = range.startContainer
  const element = node instanceof Element ? node : node.parentElement
  return element?.closest<HTMLElement>('[data-message-id]')?.dataset.messageId
}

/**
 * Extract text content from a Selection, restoring KaTeX formulas to their TeX source and
 * filtering out line numbers in code viewers.
 */
function extractSelectedText(selection: Selection, mathOptions?: { singleDollar: boolean }): string {
  if (selection.rangeCount === 0 || selection.isCollapsed) {
    return ''
  }

  const range = selection.getRangeAt(0).cloneRange()
  const startElement =
    range.startContainer instanceof Element ? range.startContainer : range.startContainer.parentElement
  const endElement = range.endContainer instanceof Element ? range.endContainer : range.endContainer.parentElement
  const startKatex = startElement?.closest('.katex')
  const endKatex = endElement?.closest('.katex')

  if (startKatex) range.setStartBefore(startKatex)
  if (endKatex) range.setEndAfter(endKatex)

  const fragment = range.cloneContents()
  const hasLineNumbers = fragment.querySelectorAll('.line-number').length > 0
  const katexMathMlElements = fragment.querySelectorAll('.katex-mathml')
  const hasKatex = katexMathMlElements.length > 0

  if (!hasLineNumbers && !hasKatex) {
    return selection.toString()
  }

  fragment.querySelectorAll('.line-number').forEach((el) => el.remove())
  fragment.querySelectorAll('.katex-mathml + .katex-html').forEach((el) => el.remove())
  // Literal dollars anywhere in the selection can pair with generated math fences.
  const allowDollarFences = mathOptions?.singleDollar && !fragment.textContent?.includes('$')
  const inlineMathSources = new Map<Node, string>()
  katexMathMlElements.forEach((element) => {
    const texSource = element.querySelector('annotation')?.textContent
    if (texSource !== null && texSource !== undefined) {
      const textNode = document.createTextNode(texSource)
      if (mathOptions) {
        // MathML retains display mode even when the selection excludes the outer KaTeX wrapper.
        if (element.querySelector('math[display="block"]')) {
          textNode.textContent = `\n$$\n${texSource}\n$$\n`
        } else {
          inlineMathSources.set(textNode, texSource)
        }
      }
      element.replaceWith(textNode)
    }
  })

  const walker = document.createTreeWalker(fragment, NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT, null)

  let result = ''
  let node = walker.nextNode()

  while (node) {
    if (node.nodeType === Node.TEXT_NODE) {
      const texSource = inlineMathSources.get(node)
      if (texSource !== undefined) {
        // Adjacent dollar fences would merge separate formulas.
        const useDollars = allowDollarFences && !result.endsWith('$')
        result += useDollars ? `$${texSource}$` : `\\(${texSource}\\)`
      } else {
        result += node.textContent
      }
    } else if (node.nodeType === Node.ELEMENT_NODE) {
      const element = node as Element
      if (element.tagName === 'BR') {
        result += '\n'
      } else if (
        result.length > 0 &&
        !result.endsWith('\n') &&
        (TEXT_BLOCK_TAGS.has(element.tagName) || element.classList.contains('line'))
      ) {
        result += '\n'
      }
    }

    node = walker.nextNode()
  }

  return result
}

/**
 * Context menu and automatic toolbar actions for selected conversation content.
 */
const SelectionContextMenu: React.FC<SelectionContextMenuProps> = ({
  children,
  openBrowserUrl,
  quoteTopicId,
  messageBody = false
}) => {
  const { t } = useTranslation()
  const tabId = useCurrentTabId()
  const getReplyDestination = useCallback(
    () => composerReplyDraftService.getDestination(tabId, quoteTopicId),
    [quoteTopicId, tabId]
  )
  const replyDestination = useSyncExternalStore(composerReplyDraftService.subscribe, getReplyDestination)
  const [mathEnableSingleDollar] = usePreference('chat.message.math.single_dollar')
  const handleCopy = useCallback(
    (text: string) => {
      navigator.clipboard
        .writeText(text)
        .then(() => toast.success(t('message.copied')))
        .catch((error) => {
          logger.error('clipboard write failed', error as Error)
          toast.error(t('message.copy.failed'))
        })
    },
    [t]
  )

  const handleQuote = useCallback(
    (text: string, sourceMessageId?: string) => {
      if (quoteTopicId && sourceMessageId) {
        void EventEmitter.emit(EVENT_NAMES.INSERT_COMPOSER_QUOTE, { topicId: quoteTopicId, text, sourceMessageId })
      } else {
        void window.api.quoteToMainWindow(text)
      }
    },
    [quoteTopicId]
  )

  const getMenuItems = useCallback(
    (text: string, quoteText: string, sourceMessageId?: string): CommandContextMenuExtraItem[] => {
      if (text.length === 0) return []

      return [
        {
          type: 'item',
          id: 'selection.copy',
          label: t('common.copy'),
          onSelect: () => handleCopy(text)
        },
        {
          type: 'item',
          id: 'selection.quote',
          label: t('chat.message.quote'),
          onSelect: () => handleQuote(quoteText, sourceMessageId)
        }
      ]
    },
    [handleCopy, handleQuote, t]
  )

  const getExtraItems = useCallback(
    (event: React.MouseEvent): CommandContextMenuExtraItem[] => {
      const selection = window.getSelection()
      const range = selection?.rangeCount ? selection.getRangeAt(0) : null
      const inScope =
        !!range &&
        [range.startContainer, range.endContainer].every((node) => {
          const element = node instanceof Element ? node : node.parentElement
          return element && event.currentTarget.contains(element) && !element.closest(EDITABLE_SELECTOR)
        })
      const target = event.target instanceof Element ? event.target : null
      const anchor = target?.closest('a[href]')
      const href = anchor?.getAttribute('href')
      const link = href && isHttpUrl(href) ? href : undefined
      const selectionItems =
        selection && range && (!messageBody || inScope) && (!link || (anchor && range.intersectsNode(anchor)))
          ? getMenuItems(
              extractSelectedText(selection),
              extractSelectedText(selection, { singleDollar: mathEnableSingleDollar }),
              inScope ? getSourceMessageId(range) : undefined
            )
          : []
      if (messageBody && selectionItems.length) return selectionItems
      const latex = target
        ?.closest('.katex')
        ?.querySelector('.katex-mathml annotation[encoding="application/x-tex"]')?.textContent
      const formulaItems: CommandContextMenuExtraItem[] = latex?.trim()
        ? [
            {
              type: 'item',
              id: 'math.copy-latex',
              label: t('chat.message.copy_latex'),
              onSelect: () => handleCopy(latex)
            }
          ]
        : []
      const contentItems = [...selectionItems, ...formulaItems]
      if (link) {
        const linkItems: CommandContextMenuExtraItem[] = [
          {
            type: 'item',
            id: 'link.openBrowser',
            label: t('common.link.open_browser'),
            onSelect: () => {
              if (openBrowserUrl) openBrowserUrl(link)
              else openRoute('/app/browser', { url: link })
            }
          },
          {
            type: 'item',
            id: 'link.openExternal',
            label: t('webview.navigation.open_external'),
            onSelect: () => {
              void ipcApi.request('system.shell.open_external_website', link).catch((error) => {
                logger.error('Failed to open external website', error as Error)
                toast.error(t('chat.artifacts.preview.openExternal.error.content'))
              })
            }
          },
          { type: 'separator' },
          {
            type: 'item',
            id: 'link.copy',
            label: t('common.link.copy'),
            onSelect: () => handleCopy(link)
          }
        ]
        return contentItems.length > 0 ? [...contentItems, { type: 'separator' }, ...linkItems] : linkItems
      }

      return contentItems
    },
    [getMenuItems, handleCopy, mathEnableSingleDollar, messageBody, openBrowserUrl, t]
  )

  const getNativeItems = (event: React.MouseEvent) => {
    const target = event.target
    if (!(target instanceof Element) || target.closest(NATIVE_SELECTION_EXCLUDED_SELECTOR)) return

    const selection = window.getSelection()
    if (!selection?.rangeCount || selection.isCollapsed || !selection.getRangeAt(0).intersectsNode(target)) return

    const items = getExtraItems(event)
    if (
      items.length === 2 &&
      items.every((item) => item.type === 'item' && (item.id === 'selection.copy' || item.id === 'selection.quote'))
    ) {
      return items
    }
    return undefined
  }

  const getQuoteText = (selection: Selection) =>
    extractSelectedText(selection, { singleDollar: mathEnableSingleDollar })

  const quoteSelection = (selection: Selection) =>
    handleQuote(getQuoteText(selection), getSourceMessageId(selection.getRangeAt(0)))
  const menu = (
    <CommandContextMenu
      location="chat.message.context"
      getExtraItems={getExtraItems}
      getNativeItems={isMac && messageBody ? getNativeItems : undefined}>
      {children}
    </CommandContextMenu>
  )
  if (messageBody) return <MessageSelectionScope onQuote={quoteSelection}>{menu}</MessageSelectionScope>

  return (
    <TextSelectionToolbar
      onCopy={(selection) => handleCopy(extractSelectedText(selection))}
      onQuote={quoteSelection}
      onStartReply={(selection) => {
        const quote = getQuoteText(selection)
        const sourceMessageId = getSourceMessageId(selection.getRangeAt(0))
        return quote.trim() ? createQuoteToken(quote, t('selection.action.builtin.quote'), sourceMessageId) : null
      }}
      onSaveReply={
        replyDestination
          ? (text, token) =>
              getReplyDestination()?.({
                selectedText: token.description,
                sourceMessageId: token.sourceMessageId,
                text
              }) ?? false
          : undefined
      }>
      {menu}
    </TextSelectionToolbar>
  )
}

export default SelectionContextMenu
