import { loadNativeTokensAddon } from './nativeBinding'

/**
 * Pluggable text token counter. `tokenx` is the dialect-agnostic heuristic; the openai
 * dialect uses a real BPE tokenizer. `profiles.ts` holds the per-dialect dispatch, so
 * swapping a tokenizer never touches consumers.
 */
export interface TextTokenizer {
  readonly id: string
  count(text: string): number
  countMany?(texts: string[]): number
}

/** Heuristic tokenizer — Rust port of `tokenx` character approximation. Used where no exact BPE fits. */
export const tokenxTokenizer: TextTokenizer = {
  id: 'tokenx',
  count: (text) => (text ? loadNativeTokensAddon().countTokenx(text) : 0),
  countMany: (texts) => (texts.length > 0 ? loadNativeTokensAddon().countTokenxBatch(texts) : 0)
}

let o200k: TextTokenizer | undefined

/** Pre-initializes the Rust o200k_base automaton on a background thread without blocking main. */
export function warmupGptO200kTokenizer(): void {
  loadNativeTokensAddon().warmupO200K()
}

/**
 * Real BPE tokenizer for the openai dialect — `o200k_base` backed by the native Rust addon
 * (`bpe-openai`). Counts special-token literals as ordinary text rather than rejecting them.
 */
export async function loadGptO200kTokenizer(): Promise<TextTokenizer> {
  if (!o200k) {
    const addon = loadNativeTokensAddon()
    o200k = {
      id: 'rust-bpe-openai/o200k',
      count: (text) => (text ? addon.countO200K(text) : 0),
      countMany: (texts) => (texts.length > 0 ? addon.countO200KBatch(texts) : 0)
    }
  }
  return o200k
}
