import remarkParse from 'remark-parse'
import { parseMarkdownIntoBlocks } from 'streamdown'
import { unified } from 'unified'
import { visit } from 'unist-util-visit'

import { remarkLatexMath } from '@renderer/utils/remarkLatexMath'

const parser = unified().use(remarkParse).use(remarkLatexMath).freeze()

function isStandaloneBlockStart(tail: string): boolean {
  if (!tail) return false
  const first = tail.charCodeAt(0)
  // Exclude indented blocks, blockquotes (>), and list markers (-, *, +, digits) that could attach to prior blocks.
  if (first === 32 || first === 9 || first === 62 || first === 45 || first === 42 || first === 43) return false
  if (first >= 48 && first <= 57 && /^\d+[.)]/.test(tail)) return false
  return true
}

export function createLatexMarkdownBlockParser(): (source: string) => string[] {
  let sealedPrefix = ''
  let sealedBlocks: string[] = []
  let cachedMathSource = ''
  let ranges: Array<{ start: number; end: number }> = []

  return (source) => {
    let blocks: string[]
    const hasFootnote = source.includes('[^')
    if (
      !hasFootnote &&
      sealedPrefix &&
      source.startsWith(sealedPrefix) &&
      isStandaloneBlockStart(source.slice(sealedPrefix.length))
    ) {
      blocks = sealedBlocks.concat(parseMarkdownIntoBlocks(source.slice(sealedPrefix.length)))
    } else {
      sealedPrefix = ''
      sealedBlocks = []
      blocks = parseMarkdownIntoBlocks(source)
    }

    // Advance sealed prefix up to blocks[0..-4] when separated by a blank line before a standalone block.
    if (!hasFootnote && blocks.length > 4) {
      let candidateLen = 0
      let cutIndex = 0
      for (let i = 0; i < blocks.length - 3; i++) {
        candidateLen += blocks[i].length
        if (blocks[i].endsWith('\n\n') && isStandaloneBlockStart(source.slice(candidateLen))) {
          cutIndex = i + 1
        }
      }
      if (cutIndex > sealedBlocks.length) {
        let len = 0
        for (let i = 0; i < cutIndex; i++) len += blocks[i].length
        if (source.slice(0, len) === blocks.slice(0, cutIndex).join('')) {
          sealedBlocks = blocks.slice(0, cutIndex)
          sealedPrefix = source.slice(0, len)
        }
      }
    }

    if (!source.includes('\\[')) return blocks

    const normalized = blocks.join('')
    const closing = normalized.lastIndexOf('\\]')
    if (closing < 0) return blocks
    const lineEnd = normalized.indexOf('\n', closing)
    const mathSource = normalized.slice(0, lineEnd < 0 ? undefined : lineEnd + 1)

    // Later prose cannot change a closed formula; retain one result per message.
    if (mathSource !== cachedMathSource) {
      cachedMathSource = mathSource
      ranges = []
      visit(parser.parse(mathSource), 'math', (node) => {
        const start = node.position?.start.offset
        const end = node.position?.end.offset
        if (start !== undefined && end !== undefined) ranges.push({ start, end })
      })
    }

    const result: string[] = []
    let offset = 0
    let rangeIndex = 0
    let pending = ''
    for (const block of blocks) {
      pending += block
      offset += block.length
      while (ranges[rangeIndex] && ranges[rangeIndex].end <= offset) rangeIndex += 1
      if (ranges[rangeIndex] && ranges[rangeIndex].start < offset) continue
      result.push(pending)
      pending = ''
    }
    if (pending) result.push(pending)
    return result
  }
}
