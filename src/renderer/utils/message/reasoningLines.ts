const PREVIEW_LINE_LIMIT = 5
const PREVIEW_LOOKBACK = 4096

export function getReasoningLines(content: string): string[] {
  const tail = content.slice(-PREVIEW_LOOKBACK)
  const lines: string[] = []
  let end = tail.length
  while (end > 0 && lines.length < PREVIEW_LINE_LIMIT) {
    const start = tail.lastIndexOf('\n', end - 1) + 1
    const line = tail.slice(start, end)
    if (line.trim()) lines.unshift(line)
    end = start - 1
  }
  return lines
}
