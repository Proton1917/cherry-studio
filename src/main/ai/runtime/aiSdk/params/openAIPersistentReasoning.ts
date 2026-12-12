type ResponseItem = Readonly<{ type: string; [key: string]: unknown }>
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
