import { readFileSync } from 'node:fs'
import { join } from 'node:path'

import { describe, expect, it } from 'vitest'

import { SystemProviderIds } from '../../src/shared/utils/systemProviderId'
import { extractSystemProviderIds } from '../build/generate-system-provider-ids'

const providersJson = readFileSync(
  join(__dirname, '..', '..', 'packages', 'provider-registry', 'data', 'providers.json'),
  'utf8'
)

describe('generate-system-provider-ids', () => {
  it('excludes the CLI-only backends and matches the committed SystemProviderIds', () => {
    const ids = extractSystemProviderIds(providersJson)

    const shipped = JSON.parse(providersJson).providers.map((provider: { id: string }) => provider.id)
    for (const retired of ['claude-code', 'openai-codex', 'grok-cli', 'copilot']) expect(shipped).not.toContain(retired)
    // Drift sentinel: the generated set must equal the committed enum (else run
    // `pnpm gen:system-provider-ids`). CI also enforces this via generate-and-diff.
    expect(ids).toEqual(Object.keys(SystemProviderIds).sort((a, b) => a.localeCompare(b)))
  })
})
