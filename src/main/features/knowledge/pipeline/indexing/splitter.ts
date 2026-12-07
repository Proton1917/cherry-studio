import { loadNativeTokensAddon } from '@main/ai/tokens/nativeBinding'
import type { KnowledgeChunkStrategy } from '@shared/data/types/knowledge'

/**
 * A chunk of source text together with its code-unit offsets into that source.
 * The defining invariant is `source.slice(start, end) === text` — the chunk is a
 * verbatim slice, never a transformed copy. This is what lets the per-base index
 * store keep one canonical `content.text` row and derive every unit's body by
 * slicing it (knowledge-technical-design.md §5.3), instead of storing the body
 * text twice.
 */
export interface TextChunk {
  text: string
  /** Inclusive start offset (UTF-16 code units) into the source string. */
  start: number
  /** Exclusive end offset (UTF-16 code units) into the source string. */
  end: number
}

export interface SplitOptions {
  /** Target maximum tokens per chunk. */
  chunkSize: number
  /** Tokens of trailing context repeated at the start of the next chunk. */
  chunkOverlap: number
  /**
   * Primary break delimiter in escaped form (e.g. `"\\n\\n"`, `"。"`). Unescaped
   * before use. When set, cuts are preferred at its boundaries. Defaults to none.
   */
  separator?: string
  /**
   * Chunking strategy. `'structured'` (default) snaps cuts to markdown
   * heading / code-fence / rule / paragraph breaks, never splits a code fence,
   * and treats `separator` as a paragraph-level break. `'delimiter'` splits the
   * text purely by `separator` then a fallback delimiter chain, ignoring
   * markdown structure.
   */
  strategy?: KnowledgeChunkStrategy
}

/**
 * Split `text` into overlapping, structure-aware chunks sized by token count,
 * returning each chunk's exact UTF-16 code-unit offsets into `text`.
 * Backed by the native Rust `tokens` addon; JS slices `text` directly so the
 * `source.slice(start, end) === text` invariant holds with zero string copies.
 */
export function splitTextWithOffsets(text: string, options: SplitOptions): TextChunk[] {
  if (!text) return []

  const strategy = options.strategy ?? 'structured'
  const offsets = loadNativeTokensAddon().splitTextOffsets(
    text,
    options.chunkSize,
    options.chunkOverlap,
    options.separator,
    strategy === 'structured'
  )

  const chunks: TextChunk[] = new Array(offsets.length / 2)
  for (let i = 0; i < offsets.length; i += 2) {
    const start = offsets[i]
    const end = offsets[i + 1]
    chunks[i / 2] = { text: text.slice(start, end), start, end }
  }
  return chunks
}
