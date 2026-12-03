import { valid } from 'semver'

const RELEASE_NOTE_MARKERS = {
  english: '<!--LANG:en-->',
  chinese: '<!--LANG:zh-CN-->',
  end: '<!--LANG:END-->'
} as const

const STABLE_RELEASE_VERSION_PATTERN = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/

export function isStableReleaseVersion(version: string): boolean {
  return STABLE_RELEASE_VERSION_PATTERN.test(version) && valid(version) !== null
}

export type ReleaseNotesEntry = {
  releaseNotes: string
  version: string
}

function hasCompleteLanguageMarkers(releaseNotes: string): boolean {
  const englishMarker = releaseNotes.indexOf(RELEASE_NOTE_MARKERS.english)
  const chineseMarker = releaseNotes.indexOf(RELEASE_NOTE_MARKERS.chinese, englishMarker + 1)
  const endMarker = releaseNotes.indexOf(RELEASE_NOTE_MARKERS.end, chineseMarker + 1)
  return englishMarker >= 0 && chineseMarker > englishMarker && endMarker > chineseMarker
}

export function parseReleaseHistory(source: string): ReleaseNotesEntry[] {
  let value: unknown
  try {
    value = JSON.parse(source)
  } catch {
    throw new Error('release-history.json must contain valid JSON')
  }

  if (!Array.isArray(value) || value.length === 0) {
    throw new Error('release-history.json must contain a non-empty array')
  }

  const versions = new Set<string>()
  return value.map((entry, index) => {
    if (typeof entry !== 'object' || entry === null || Array.isArray(entry)) {
      throw new Error(`release-history.json entry ${index} must be an object`)
    }

    const keys = Object.keys(entry).sort()
    if (keys.length !== 2 || keys[0] !== 'releaseNotes' || keys[1] !== 'version') {
      throw new Error(`release-history.json entry ${index} must contain only version and releaseNotes`)
    }

    const { releaseNotes, version } = entry as Record<string, unknown>
    if (typeof version !== 'string' || !isStableReleaseVersion(version)) {
      throw new Error(`release-history.json entry ${index} must have a stable semantic version`)
    }
    if (versions.has(version)) {
      throw new Error(`release-history.json contains duplicate version ${version}`)
    }
    if (typeof releaseNotes !== 'string' || !releaseNotes.trim() || !hasCompleteLanguageMarkers(releaseNotes)) {
      throw new Error(`release-history.json entry ${index} must have complete bilingual release notes`)
    }

    versions.add(version)
    return { releaseNotes, version }
  })
}

export function validateCurrentReleaseHistory(current: ReleaseNotesEntry, history: readonly ReleaseNotesEntry[]): void {
  if (!STABLE_RELEASE_VERSION_PATTERN.test(current.version)) return

  if (!history.some(({ version }) => version === current.version)) {
    throw new Error(`release-history.json must contain current stable version ${current.version}`)
  }
}
