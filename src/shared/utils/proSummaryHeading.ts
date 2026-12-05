/** 快速模型有时把小节标题和第一句写在同一行。 */
export function separateProSummaryHeading(line: string, hasSeparateBody = false): string {
  const first = line.trim().replace(/^#{1,6}[ \t]+/, '')
  const inline = /^\*\*([^*\n]+?)\*\*[ \t]*[：:]?[ \t]*(\S.*)$/u.exec(first)
  if (inline) {
    const title = inline[1].replace(/[：:]$/, '').trim()
    return `**${title}**\n\n${inline[2]}`
  }

  const wrapped = first.startsWith('**') && first.endsWith('**')
  const content = wrapped ? first.slice(2, -2) : first
  const labeled = /^([^：:\n。！？.!?*]{1,16})(?:：[ \t]*|:[ \t]+)(\S.*)$/u.exec(content)
  if (!labeled || (wrapped && (hasSeparateBody || [...content].length <= 16))) return line
  return `**${labeled[1].trim()}**\n\n${labeled[2]}`
}
