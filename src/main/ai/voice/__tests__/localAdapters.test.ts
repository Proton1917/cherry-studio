import { describe, expect, it } from 'vitest'

import {
  FUNASR_MODEL_ID,
  KOKORO_TTS_MODEL_ID,
  TranscriptionLanguageSource,
  VoiceModelSupport,
  QWEN3_TTS_MODEL_ID
} from '@shared/ai/localVoice'
import { SpeechInputKind, SpeechOutputKind, TranscriptionInputKind, TranscriptionOutputKind } from '@shared/ai/voice'
import { voiceRequestSchemas } from '@shared/ipc/schemas/voice'

import { describeVoiceModel, listVoiceModels, resolveTranscriptionRequest } from '../localAdapters'

describe('device-scoped voice catalog and request policy', () => {
  it('advertises implemented audio and PCM operations through the IPC contract', () => {
    const catalog = listVoiceModels({ platform: 'darwin', arch: 'arm64', majorVersion: 26, minorVersion: 3 })
    expect(voiceRequestSchemas['ai.voice.models.list'].output.safeParse(catalog).success).toBe(true)
    expect(catalog.models.find((model) => model.id === QWEN3_TTS_MODEL_ID)?.voiceCapabilities).toEqual({
      speech: [
        { input: SpeechInputKind.Text, output: SpeechOutputKind.Audio },
        { input: SpeechInputKind.Text, output: SpeechOutputKind.PcmStream },
        { input: SpeechInputKind.TextStream, output: SpeechOutputKind.PcmStream }
      ]
    })
    expect(catalog.models.find((model) => model.id === FUNASR_MODEL_ID)?.voiceCapabilities).toEqual({
      transcription: [{ input: TranscriptionInputKind.Audio, output: TranscriptionOutputKind.Final }]
    })
    expect(
      voiceRequestSchemas['ai.voice.models.list'].output.safeParse({
        ...catalog,
        models: [{ ...catalog.models[0], voiceCapabilities: { speech: [{ input: 'text', output: 'pcm_stream' }] } }]
      }).success
    ).toBe(false)
  })
  it.each([
    [{ platform: 'darwin', arch: 'arm64', majorVersion: 26 }, [FUNASR_MODEL_ID, KOKORO_TTS_MODEL_ID]],
    [{ platform: 'win32', arch: 'x64' }, [FUNASR_MODEL_ID, KOKORO_TTS_MODEL_ID]],
    [{ platform: 'linux', arch: 'x64' }, [FUNASR_MODEL_ID, KOKORO_TTS_MODEL_ID]],
    [{ platform: 'win32', arch: 'arm64' }, [FUNASR_MODEL_ID, KOKORO_TTS_MODEL_ID]],
    [{ platform: 'darwin', arch: 'arm64', majorVersion: 12 }, [FUNASR_MODEL_ID, KOKORO_TTS_MODEL_ID]]
  ])('offers only runnable models on %j', (environment, expected) => {
    const catalog = listVoiceModels(environment)
    expect(catalog.models.map((model) => model.id).sort()).toEqual([...expected].sort())
    if (catalog.defaultAsrModelId) expect(expected).toContain(catalog.defaultAsrModelId)
    if (catalog.defaultSpeechModelId) expect(expected).toContain(catalog.defaultSpeechModelId)
  })

  it('preserves the identity and support reason of saved unavailable models', () => {
    expect(describeVoiceModel('removed-model')).toEqual({ support: VoiceModelSupport.UnknownModel, model: null })
  })

  it('drops interface locale intent for automatic detection but rejects an explicit locale', () => {
    const environment = { platform: 'linux', arch: 'x64' }
    expect(
      resolveTranscriptionRequest(
        { language: { source: TranscriptionLanguageSource.Interface, locale: 'ja-JP' } },
        environment
      )
    ).toMatchObject({ modelId: FUNASR_MODEL_ID, options: { language: undefined } })
    expect(() =>
      resolveTranscriptionRequest(
        { modelId: FUNASR_MODEL_ID, language: { source: TranscriptionLanguageSource.Explicit, locale: 'ja-JP' } },
        environment
      )
    ).toThrow('invalid_request')
  })
})
