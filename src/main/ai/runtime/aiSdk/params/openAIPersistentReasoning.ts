export type ResponseItem = Readonly<{ type: string; [key: string]: unknown }>
type ReasoningSummary = 'auto' | 'concise' | 'detailed'

interface PersistentReasoningSettings {
  experimental: { persistent: { deadline: '24h' } }
  summary?: ReasoningSummary
}

export interface PersistentResponsesRequest {
  model: 'gpt-6.3-astra'
  store: false
  input: readonly ResponseItem[]
  tools: readonly ResponseItem[]
  include: readonly string[]
  reasoning: PersistentReasoningSettings
}

function persistentSettings(): PersistentReasoningSettings {
  return { experimental: { persistent: { deadline: '24h' } } }
}

export function createPersistentResponsesRequest({
  input,
  tools = [],
  include = [],
  summary
}: {
  input: readonly ResponseItem[]
  tools?: readonly ResponseItem[]
  include?: readonly string[]
  summary?: ReasoningSummary
}): PersistentResponsesRequest {
  return {
    model: 'gpt-6.3-astra',
    store: false,
    input: [...input],
    tools: tools.some((tool) => tool.type === 'clock') ? [...tools] : [...tools, { type: 'clock' }],
    include: [...new Set([...include, 'reasoning.encrypted_content'])],
    reasoning: { ...persistentSettings(), ...(summary !== undefined && { summary }) }
  }
}

export function continuePersistentResponsesRequest(
  request: PersistentResponsesRequest,
  output: readonly ResponseItem[],
  nextInput: readonly ResponseItem[],
  renewDeadline = false
): PersistentResponsesRequest {
  return {
    ...request,
    input: [
      ...request.input,
      ...output,
      ...nextInput,
      ...(renewDeadline ? [{ type: 'configuration_update', reasoning: persistentSettings() }] : [])
    ]
  }
}

export function readPersistentDeadline(output: readonly ResponseItem[], previous?: string): string | undefined {
  let deadline = previous
  for (const item of output) {
    if (item.type === 'reasoning_deadline' && typeof item.deadline === 'string') deadline = item.deadline
  }
  return deadline
}

// SDK 会将历史消息重新序列化。只取尚未回传的工具结果，已完成步骤以服务端原始输出为准。
export function pendingToolOutputs(history: readonly ResponseItem[], next: readonly ResponseItem[]): ResponseItem[] {
  const pending = new Set<unknown>()
  for (const item of history) {
    if (item.type === 'function_call' || item.type === 'custom_tool_call') pending.add(item.call_id)
    if (item.type === 'function_call_output' || item.type === 'custom_tool_call_output') pending.delete(item.call_id)
  }
  const results = next.filter(
    (item) =>
      (item.type === 'function_call_output' || item.type === 'custom_tool_call_output') && pending.delete(item.call_id)
  )
  if (pending.size) throw new Error('Persistent reasoning requires all pending tool results.')
  return results
}
