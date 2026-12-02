import type { CherryMessagePart } from '@shared/data/types/message'

type ReasoningPart = Extract<CherryMessagePart, { type: 'reasoning' }>
type Preview = { lineStart: number; lines: string[] }

const previews = new WeakMap<ReasoningPart, Preview>()

function completedLines(content: string, end: number, previous?: Preview): Preview {
  const lineStart = end + 1
  const start = previous?.lineStart ?? 0
  const lines: string[] = []
  while (end > start && lines.length < 5) {
    const next = content.lastIndexOf('\n', end - 1) + 1
    const line = content.slice(next, end)
    if (line.trim()) lines.unshift(line)
    end = next - 1
  }
  return { lineStart, lines: previous ? [...previous.lines, ...lines].slice(-5) : lines }
}

export function getReasoningLines(content: string, part?: ReasoningPart): string[] {
  const previous = part && previews.get(part)
  if (previous) return previous.lines
  const preview = completedLines(content, content.lastIndexOf('\n'))
  if (part) previews.set(part, preview)
  return preview.lines
}

export function appendReasoningLines(before: ReasoningPart, after: ReasoningPart, delta: string): void {
  const previous = previews.get(before)
  if (!previous) return
  const end = delta.lastIndexOf('\n')
  previews.set(after, end < 0 ? previous : completedLines(after.text, before.text.length + end, previous))
}
