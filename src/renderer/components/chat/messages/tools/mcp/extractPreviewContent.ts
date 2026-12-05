import { CallToolResultSchema } from '@modelcontextprotocol/core'

import { getToolResultLinks, type ToolResultLinkData } from '../shared/toolResultLinks'

type ExtractedContent = {
  text: string
  images: Array<{ src: string }>
  links: ToolResultLinkData[]
}

export const extractPreviewContent = (response: unknown): ExtractedContent => {
  if (!response) return { text: '', images: [], links: [] }

  // 消息适配器可将 MCP 响应解包为内容数组。
  const isUnwrapped = Array.isArray(response)
  const candidate = isUnwrapped ? { content: response } : response
  const hasMcpContent =
    typeof candidate === 'object' && candidate !== null && Object.prototype.hasOwnProperty.call(candidate, 'content')
  const result = hasMcpContent ? CallToolResultSchema.safeParse(candidate) : null
  // 图像预览能完整展示由图像和文本组成的数组，其余解包结果使用 JSON 展示。
  if (
    result?.success &&
    (!isUnwrapped ||
      (result.data.content.some((item) => item.type === 'image') &&
        result.data.content.every((item) => item.type === 'image' || item.type === 'text')))
  ) {
    const contents = result.data.content
    if (contents.length === 0) return { text: '', images: [], links: [] }

    const textParts: string[] = []
    const images: Array<{ src: string }> = []
    const links: ToolResultLinkData[] = []
    for (const content of contents) {
      switch (content.type) {
        case 'text':
          if (content.text) {
            const textLinks = getToolResultLinks(content)
            if (textLinks) {
              for (const link of textLinks) links.push(link)
              break
            }
            try {
              const parsed = JSON.parse(content.text)
              textParts.push(JSON.stringify(parsed, null, 2))
            } catch {
              textParts.push(content.text)
            }
          }
          break
        case 'image':
          if (content.data) {
            images.push({ src: `data:${content.mimeType ?? 'image/png'};base64,${content.data}` })
          }
          break
        case 'resource':
          textParts.push(`[Resource: ${content.resource?.uri ?? 'unknown'}]`)
          break
        case 'resource_link': {
          if (content.mimeType?.startsWith('image/') && content.uri.startsWith('cherry-media://tool-result/')) {
            images.push({ src: content.uri })
            break
          }
          const resourceLinks = getToolResultLinks(content)
          if (resourceLinks) links.push(...resourceLinks)
          else textParts.push(content.uri)
          break
        }
      }
    }
    return { text: textParts.join('\n\n'), images, links }
  }

  const text = JSON.stringify(response, null, 2)
  const links = getToolResultLinks({ type: 'text', text: typeof response === 'string' ? response : text })
  return { text: links ? '' : text, images: [], links: links ?? [] }
}
