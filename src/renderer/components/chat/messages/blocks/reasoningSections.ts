import MarkdownIt from 'markdown-it'
import type Token from 'markdown-it/lib/token.mjs'

const markdown = new MarkdownIt({ html: true })
const SECTION_LENGTH = 1536

/** 按完整的 Markdown 块分段。依赖全文上下文的语法保留为一个文档。 */
export function reasoningSectionEnds(source: string): number[] {
  if (source.length <= SECTION_LENGTH || /\r|\[\^|\$\$|\\\[|\\begin\{/.test(source) || source.includes('</'))
    return [source.length]
  const tokens: Token[] = []
  const env: { references?: unknown } = {}
  markdown.block.parse(source, markdown, env, tokens)
  if (env.references || tokens.some((token) => token.type === 'heading_open' || token.type === 'html_block'))
    return [source.length]

  const lines = [0]
  for (let offset = source.indexOf('\n'); offset >= 0; offset = source.indexOf('\n', offset + 1)) lines.push(offset + 1)
  const ends: number[] = []
  let start = 0
  for (const token of tokens) {
    if (token.level || !token.map || token.nesting === -1) continue
    const boundary = lines[token.map[0]]
    if (boundary - start >= SECTION_LENGTH) {
      ends.push(boundary)
      start = boundary
    }
  }
  ends.push(source.length)
  return ends
}
