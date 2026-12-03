import { describe, expect, it } from 'vitest'

import { FUNASR_MODEL_ID, KOKORO_TTS_MODEL_ID } from '@shared/ai/localVoice'

import { resolveDefaultAsrModel, resolveDefaultSpeechModel } from '../voicePlatform'

describe('local voice model facts and default resolution', () => {
  it('recommends a native system engine before requiring a model download', () => {
    expect(resolveDefaultAsrModel({ platform: 'darwin', arch: 'arm64', majorVersion: 12 })).toBe(FUNASR_MODEL_ID)
    expect(resolveDefaultAsrModel({ platform: 'darwin', arch: 'x64', majorVersion: 12 })).toBe(FUNASR_MODEL_ID)
    expect(resolveDefaultAsrModel({ platform: 'linux', arch: 'x64' })).toBe(FUNASR_MODEL_ID)
    expect(resolveDefaultAsrModel({ platform: 'linux', arch: 'arm64' })).toBe(FUNASR_MODEL_ID)
    expect(resolveDefaultAsrModel({ platform: 'win32', arch: 'x64' })).toBe(FUNASR_MODEL_ID)
    expect(resolveDefaultAsrModel({ platform: 'win32', arch: 'arm64' })).toBe(FUNASR_MODEL_ID)
  })

  it('preserves explicit selection regardless of platform availability', () => {
    expect(resolveDefaultAsrModel({ platform: 'darwin', majorVersion: 26 }, FUNASR_MODEL_ID)).toBe(FUNASR_MODEL_ID)
  })

  it('uses FunASR when Apple support is unknown but the native platform is supported', () => {
    expect(resolveDefaultAsrModel({ platform: 'darwin' })).toBeUndefined()
    expect(resolveDefaultAsrModel({ platform: 'darwin', arch: 'arm64', majorVersion: Number.NaN })).toBe(
      FUNASR_MODEL_ID
    )
    expect(resolveDefaultAsrModel({ platform: 'darwin', arch: 'arm64', majorVersion: 0 })).toBe(FUNASR_MODEL_ID)
    expect(resolveDefaultAsrModel({ platform: 'linux' })).toBeUndefined()
    expect(resolveDefaultAsrModel({ platform: 'freebsd', arch: 'x64' })).toBeUndefined()
  })
})

describe('default local speech model', () => {
  it('selects Kokoro on platforms with the Sherpa runtime', () => {
    expect(resolveDefaultSpeechModel({ platform: 'win32', arch: 'x64' })).toBe(KOKORO_TTS_MODEL_ID)
    expect(resolveDefaultSpeechModel({ platform: 'win32', arch: 'arm64' })).toBe(KOKORO_TTS_MODEL_ID)
    expect(resolveDefaultSpeechModel({ platform: 'darwin', arch: 'arm64', majorVersion: 13 })).toBe(KOKORO_TTS_MODEL_ID)
    expect(resolveDefaultSpeechModel({ platform: 'darwin', arch: 'x64', majorVersion: 12 })).toBe(KOKORO_TTS_MODEL_ID)
    expect(resolveDefaultSpeechModel({ platform: 'linux', arch: 'x64' })).toBe(KOKORO_TTS_MODEL_ID)
    expect(resolveDefaultSpeechModel({ platform: 'linux', arch: 'arm64' })).toBe(KOKORO_TTS_MODEL_ID)
  })
})
