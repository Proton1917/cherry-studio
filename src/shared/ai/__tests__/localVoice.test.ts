import { describe, expect, it } from 'vitest'

import {
  QWEN3_ASR_MODEL_ID,
  KOKORO_TTS_MODEL_ID,
  FUNASR_MODEL_ID,
  isSpeechModelId,
  isTranscriptionModelId
} from '../localVoice'

describe('voice model identity validation', () => {
  it('rejects unknown and wrong-capability identifiers', () => {
    expect(isTranscriptionModelId(QWEN3_ASR_MODEL_ID)).toBe(true)
    expect(isTranscriptionModelId(FUNASR_MODEL_ID)).toBe(true)
    expect(isTranscriptionModelId(KOKORO_TTS_MODEL_ID)).toBe(false)
    expect(isSpeechModelId(KOKORO_TTS_MODEL_ID)).toBe(true)
    expect(isSpeechModelId(QWEN3_ASR_MODEL_ID)).toBe(false)
    expect(isSpeechModelId('local-voice::apple-system-tts')).toBe(false)
    expect(isTranscriptionModelId('local-voice::windows-system-asr')).toBe(false)
    expect(isSpeechModelId('unknown')).toBe(false)
    expect(isTranscriptionModelId('')).toBe(false)
  })
})
