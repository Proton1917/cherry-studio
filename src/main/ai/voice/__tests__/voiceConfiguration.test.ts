import { afterEach, describe, expect, it, vi } from 'vitest'

import {
  QWEN3_ASR_MODEL_ID,
  FUNASR_MODEL_ID,
  QWEN3_TTS_MODEL_ID,
  TranscriptionLanguageSource,
  VoiceModelSupport
} from '@shared/ai/localVoice'

import { resolveSpeechConfiguration, resolveTranscriptionConfiguration } from '../localAdapters'
import { funAsrTranscriptionDefinition } from '../localAdapters/funasr'
import { qwen3AsrTranscriptionDefinition } from '../localAdapters/qwen3Asr'
import { qwen3SpeechDefinition } from '../localAdapters/qwen3Tts'
import { VoiceRuntimeError } from '../VoiceRuntimeError'

const mac = { platform: 'darwin', arch: 'arm64', majorVersion: 26, minorVersion: 2 }
const language = { source: TranscriptionLanguageSource.Interface, locale: 'zh-CN' } as const

afterEach(() => vi.restoreAllMocks())

describe('voice product defaults', () => {
  it('uses an installed recognizer when the other model needs installation', async () => {
    vi.spyOn(qwen3AsrTranscriptionDefinition, 'status').mockResolvedValue({
      status: 'not_installed',
      reason: 'asset_required'
    })
    vi.spyOn(funAsrTranscriptionDefinition, 'support').mockReturnValue(VoiceModelSupport.Supported)
    vi.spyOn(funAsrTranscriptionDefinition, 'status').mockResolvedValue({ status: 'ready' })
    expect(await resolveTranscriptionConfiguration({ language }, undefined, mac)).toEqual({
      capabilities: { transcription: [{ input: 'audio', output: 'final' }] },
      modelId: FUNASR_MODEL_ID,
      language: { source: TranscriptionLanguageSource.ModelDefault },
      status: { status: 'ready' }
    })
  })

  it('keeps an explicit unavailable choice instead of using another installed engine', async () => {
    vi.spyOn(qwen3AsrTranscriptionDefinition, 'status').mockResolvedValue({
      status: 'not_installed',
      reason: 'asset_required'
    })
    vi.spyOn(funAsrTranscriptionDefinition, 'support').mockReturnValue(VoiceModelSupport.Supported)
    vi.spyOn(funAsrTranscriptionDefinition, 'status').mockResolvedValue({ status: 'ready' })
    expect(
      await resolveTranscriptionConfiguration({ modelId: QWEN3_ASR_MODEL_ID, language }, undefined, mac)
    ).toMatchObject({
      modelId: QWEN3_ASR_MODEL_ID,
      status: { status: 'not_installed', reason: 'asset_required' }
    })
  })

  it('keeps an explicit recognizer failed when inspection throws a recoverable error', async () => {
    vi.spyOn(qwen3AsrTranscriptionDefinition, 'status').mockRejectedValue(new VoiceRuntimeError('operation_failed'))
    const savedLanguage = { source: TranscriptionLanguageSource.ModelDefault } as const
    expect(
      await resolveTranscriptionConfiguration({ modelId: QWEN3_ASR_MODEL_ID, language: savedLanguage }, undefined, mac)
    ).toEqual({
      modelId: QWEN3_ASR_MODEL_ID,
      language: savedLanguage,
      status: { status: 'failed', reason: 'operation_failed' }
    })
  })

  it('offers a preparation state when no recognizer is ready', async () => {
    vi.spyOn(qwen3AsrTranscriptionDefinition, 'status').mockResolvedValue({
      status: 'not_installed',
      reason: 'asset_required'
    })
    vi.spyOn(funAsrTranscriptionDefinition, 'status').mockResolvedValue({
      status: 'not_installed',
      reason: 'model_required'
    })
    expect(await resolveTranscriptionConfiguration({ language }, undefined, mac)).toMatchObject({
      modelId: FUNASR_MODEL_ID,
      status: { status: 'not_installed', reason: 'model_required' }
    })
  })
})

describe('multilingual speech voices', () => {
  const mlxMac = { ...mac, minorVersion: 2 }

  it('preserves the same voice and the explicitly selected synthesis language', async () => {
    vi.spyOn(qwen3SpeechDefinition, 'status').mockResolvedValue({ status: 'ready' })
    for (const language of ['zh-CN', 'en-US', 'de-DE']) {
      expect(
        await resolveSpeechConfiguration({ modelId: QWEN3_TTS_MODEL_ID, voice: 'vivian', language }, undefined, mlxMac)
      ).toMatchObject({ modelId: QWEN3_TTS_MODEL_ID, voice: 'vivian', language, status: { status: 'ready' } })
    }
  })

  it('reports an unsupported voice-language combination without replacing the choice', async () => {
    expect(
      await resolveSpeechConfiguration(
        { modelId: QWEN3_TTS_MODEL_ID, voice: 'vivian', language: 'ar-SA' },
        undefined,
        mlxMac
      )
    ).toMatchObject({ voice: 'vivian', language: 'ar-SA', status: { reason: 'voice_unavailable' } })
  })

  it('does not infer selected model readiness from an installed system voice', async () => {
    vi.spyOn(qwen3SpeechDefinition, 'status').mockResolvedValue({ status: 'not_installed', reason: 'model_required' })
    expect(
      await resolveSpeechConfiguration(
        { modelId: QWEN3_TTS_MODEL_ID, voice: 'vivian', language: 'en-US' },
        undefined,
        mlxMac
      )
    ).toMatchObject({
      modelId: QWEN3_TTS_MODEL_ID,
      voice: 'vivian',
      language: 'en-US',
      status: { reason: 'model_required' }
    })
  })
})
