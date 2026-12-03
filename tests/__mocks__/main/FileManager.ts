import { vi } from 'vitest'

import type { ContentHash, FileEntryId } from '@shared/data/types/file'
import type { FileUrlString } from '@shared/types/file'

export interface MockFileSweepStats {
  entriesInDb: number
  direntsScanned: number
  filesOnDisk: number
  bytesOnDisk: number
  plannedDeleteCount: number
  plannedDeleteBytes: number
  actualDeleteCount: number
  actualDeleteBytes: number
  statFailedCount: number
  scanDurationMs: number
}

export type MockFileSweepReport = MockFileSweepStats &
  (
    | { outcome: 'completed' }
    | { outcome: 'partial'; failedDeleteCount: number; failedSamples: readonly string[] }
    | { outcome: 'aborted'; abortReason: 'count-fraction' | 'byte-fraction' | 'pending-restore' }
    | { outcome: 'failed'; errorMessage: string }
  )

function emptyOrphanFileReport(): MockFileSweepReport {
  return {
    outcome: 'completed',
    entriesInDb: 0,
    direntsScanned: 0,
    filesOnDisk: 0,
    bytesOnDisk: 0,
    plannedDeleteCount: 0,
    plannedDeleteBytes: 0,
    actualDeleteCount: 0,
    actualDeleteBytes: 0,
    statFailedCount: 0,
    scanDurationMs: 0
  }
}

/**
 * The provider read model resolves the logo file reference to a URL with FileManager.getUrl.
 * Deterministic path so assertions can predict it.
 */
const mockFileManager = {
  publishIntake: vi.fn(),
  retainTemporaryEntry: vi.fn((_id: FileEntryId) => ({ dispose: vi.fn() })),
  getById: vi.fn(),
  getUrl: vi.fn((id: FileEntryId): FileUrlString => `file:///mock/files/${id}.webp` as FileUrlString),
  findInternalByContentHash: vi.fn((_contentHash: ContentHash) => []),
  inspectOrphanFiles: vi.fn(async (_options?: { readonly bypassSafetyThreshold?: boolean }) => emptyOrphanFileReport()),
  cleanupOrphanFiles: vi.fn(async (_options?: { readonly bypassSafetyThreshold?: boolean }) => emptyOrphanFileReport())
}

export const MockMainFileManagerExport = {
  fileManager: mockFileManager
}
