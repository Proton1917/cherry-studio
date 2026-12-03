import { UnsupportedFunctionalityError } from '@ai-sdk/provider'
import type { MessageCreateParams } from '@anthropic-ai/sdk/resources/messages'

import { loggerService } from '@logger'
import { resolveMediaCapabilities } from '@main/ai/messages/messageCapabilities'
import { resolveAiSdkProviderId, resolveEndpointProviderOptionsKey } from '@main/ai/provider/endpoint'
import type { CallOverrides } from '@main/ai/types'
import { ENDPOINT_TYPE } from '@shared/data/types/model'

import { MessageConverterFactory, type StreamAdapterOptions } from './adapters'
import { type MessageConfig, readGatewayRequest, resolveGatewayRequest } from './gatewayRequest'
import { googleReasoningCache, openRouterReasoningCache } from './reasoningCache'
import { GATEWAY_STREAM_IDLE_TIMEOUT_MS } from './streamLifecycle'
import { stripAnthropicBillingHeader } from './utils/anthropicBillingHeader'
import { positionInlineSystemMessages } from './utils/inlineSystemMessages'

const logger = loggerService.withContext('GatewayMessage')

export async function prepareGatewayMessage(config: MessageConfig) {
  const incoming = readGatewayRequest(config)
  const { params, inputFormat, outputFormat } = incoming
  let effectiveParams = params
  const request = await resolveGatewayRequest(config, incoming)
  const { provider, model, endpoint, reasoning, modelId, logContext } = request
  const internal = request.isInternalRequest
  if (inputFormat === 'anthropic' && endpoint.endpointType !== ENDPOINT_TYPE.ANTHROPIC_MESSAGES) {
    effectiveParams = stripAnthropicBillingHeader(effectiveParams as MessageCreateParams)
  }
  logger.info('Converting gateway protocol request', {
    ...logContext,
    mode: 'sdk',
    inputFormat,
    target: endpoint.endpointType,
    outputFormat
  })

  // 2. Build converter and extract messages / tools / sampling / provider options.
  const converter = MessageConverterFactory.create(inputFormat, { googleReasoningCache, openRouterReasoningCache })

  const adapter = resolveAiSdkProviderId(provider, endpoint.endpointType)
  // These adapters derive instructions from messages and ignore the provider option.
  const instructionsInMessages = adapter === 'open-responses' || adapter === 'xai-responses'
  const responsesInstructions =
    inputFormat === 'openai-responses' &&
    !instructionsInMessages &&
    endpoint.endpointType === ENDPOINT_TYPE.OPENAI_RESPONSES &&
    'instructions' in effectiveParams &&
    typeof effectiveParams.instructions === 'string'
      ? effectiveParams.instructions
      : undefined
  const convertedMessages = converter.toUIMessages(
    responsesInstructions !== undefined ? { ...effectiveParams, instructions: undefined } : effectiveParams
  )
  const messages = positionInlineSystemMessages(
    convertedMessages,
    endpoint.endpointType,
    config.requestHeaders,
    false,
    adapter
  )
  const tools = converter.toAiSdkTools?.(effectiveParams, endpoint.endpointType)
  const streamOptions = converter.extractStreamOptions(effectiveParams)
  if (endpoint.endpointType === ENDPOINT_TYPE.OPENAI_RESPONSES && streamOptions.stopSequences?.length) {
    throw new UnsupportedFunctionalityError({ functionality: 'Stop sequences on a Responses upstream' })
  }
  if (
    streamOptions.output?.name === 'json' &&
    resolveAiSdkProviderId(provider, endpoint.endpointType) === 'open-responses'
  ) {
    throw new UnsupportedFunctionalityError({
      functionality: 'JSON object mode on a generic Responses upstream; supply a JSON schema'
    })
  }
  if (
    inputFormat === 'openai' &&
    !resolveMediaCapabilities(model).audio &&
    convertedMessages.some(({ parts }) =>
      parts.some((part) => part.type === 'file' && part.mediaType.startsWith('audio/'))
    )
  ) {
    throw new UnsupportedFunctionalityError({ functionality: 'Audio input for the selected model' })
  }
  if (streamOptions.maxOutputTokens !== undefined && model.maxOutputTokens !== undefined) {
    streamOptions.maxOutputTokens = Math.min(streamOptions.maxOutputTokens, model.maxOutputTokens)
  }

  // Provider options (reasoning/thinking) use the same enabled provider resolved above.
  const extractedProviderOptions =
    converter.extractProviderOptions(
      provider,
      model,
      effectiveParams,
      streamOptions.maxOutputTokens,
      reasoning.success
    ) ?? {}
  if (responsesInstructions !== undefined) {
    const key = resolveEndpointProviderOptionsKey(provider, endpoint)
    extractedProviderOptions[key] = { ...extractedProviderOptions[key], instructions: responsesInstructions }
  }
  const providerOptions = extractedProviderOptions

  // 3. Assemble first-class per-request overrides (sampling / tools / provider options).
  const callOverrides: CallOverrides = {
    ...streamOptions,
    ...(tools ? { tools } : {}),
    ...(Object.keys(providerOptions).length > 0 ? { providerOptions } : {})
  }

  const adapterOptions: StreamAdapterOptions = {
    model: `${provider.id}:${modelId}`,
    includeUsage:
      inputFormat === 'openai' &&
      'stream_options' in params &&
      !!params.stream_options &&
      typeof params.stream_options === 'object' &&
      'include_usage' in params.stream_options &&
      params.stream_options.include_usage === true,
    ...(converter.toClientToolName ? { toClientToolName: converter.toClientToolName.bind(converter) } : {}),
    ...(converter.resolveClientToolCall
      ? { resolveClientToolCall: converter.resolveClientToolCall.bind(converter) }
      : {})
  }
  return {
    ...request,
    messages,
    convertedMessages,
    callOverrides,
    adapterOptions,
    internal,
    modelString: request.modelString
  }
}

export function gatewayPromptOptions(
  request: Awaited<ReturnType<typeof prepareGatewayMessage>>,
  idleTimeoutMs = GATEWAY_STREAM_IDLE_TIMEOUT_MS
) {
  return {
    ...request.turnOptions,
    uniqueModelId: request.uniqueModelId,
    resolvedModel: request.resolvedModel,
    messages: request.messages,
    callOverrides: request.callOverrides,
    contextOwner: 'caller' as const,
    idleTimeoutMs,
    maxRetries: 0 as const
  }
}
