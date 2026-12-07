import { readFileSync } from 'node:fs'
import path from 'node:path'

import { describe, expect, it } from 'vitest'
import { parse } from 'yaml'

const projectRoot = path.resolve(import.meta.dirname, '../..')

describe('macOS signing policy', () => {
  it('allows microphone capture in hardened Electron processes', () => {
    const builder = parse(readFileSync(path.join(projectRoot, 'config/electron-builder.yml'), 'utf8'))
    const entitlements = readFileSync(path.join(projectRoot, builder.mac.entitlementsInherit), 'utf8')

    expect(entitlements).toMatch(/<key>com\.apple\.security\.device\.audio-input<\/key>\s*<true\s*\/>/)
    expect(builder.mac.extendInfo.NSMicrophoneUsageDescription).toEqual(expect.any(String))
    expect(builder.mac.extendInfo.NSMicrophoneUsageDescription.trim()).not.toBe('')
  })

  it('declares macOS privacy access required by local MCP servers', () => {
    const builder = parse(readFileSync(path.join(projectRoot, 'config/electron-builder.yml'), 'utf8'))
    const mainEntitlements = readFileSync(
      path.join(projectRoot, builder.mac.entitlements ?? 'build/entitlements.mac.plist'),
      'utf8'
    )
    const inheritedEntitlements = readFileSync(path.join(projectRoot, builder.mac.entitlementsInherit), 'utf8')

    for (const key of [
      'NSCalendarsUsageDescription',
      'NSCalendarsFullAccessUsageDescription',
      'NSCalendarsWriteOnlyAccessUsageDescription',
      'NSRemindersUsageDescription',
      'NSRemindersFullAccessUsageDescription',
      'NSAppleEventsUsageDescription'
    ]) {
      expect(builder.mac.extendInfo[key]).toEqual(expect.any(String))
      expect(builder.mac.extendInfo[key].trim()).not.toBe('')
    }

    for (const entitlements of [mainEntitlements, inheritedEntitlements]) {
      expect(entitlements).toMatch(/<key>com\.apple\.security\.personal-information\.calendars<\/key>\s*<true\s*\/>/)
      expect(entitlements).toMatch(/<key>com\.apple\.security\.automation\.apple-events<\/key>\s*<true\s*\/>/)
    }
  })
})
