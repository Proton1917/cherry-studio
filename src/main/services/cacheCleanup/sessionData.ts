import path from 'node:path'

import { type Session, session } from 'electron'

import { application } from '@application'
import { loggerService } from '@logger'
import type { CacheCleanupGroupResult, CacheCleanupSizeSnapshot } from '@shared/types/cacheCleanupIpc'
import { HTML_ARTIFACT_PREVIEW_PARTITION } from '@shared/utils/htmlArtifact'
import {
  getWebviewPartition,
  PROVIDER_WEB_SESSION_PARTITION,
  WebviewSecurityProfile
} from '@shared/utils/webviewSecurity'

import {
  captureStep,
  type CleanupStepResult,
  inspectTarget,
  issue,
  measurePaths,
  mergeMeasurements,
  removeCleanupTarget,
  resultFromSteps,
  type SizeMeasurement,
  toSizeSnapshot
} from './shared'
import { clearToolchainDownloadCaches, measureToolchainDownloadCaches } from './toolchainDownloads'

const logger = loggerService.withContext('CacheCleanup')

const NORMAL_CACHE_RELATIVE_PATHS = [
  'Code Cache',
  'GPUCache',
  'ShaderCache',
  'GrShaderCache',
  'GraphiteDawnCache',
  'DawnGraphiteCache',
  'DawnWebGPUCache',
  path.join('Service Worker', 'CacheStorage'),
  'Shared Dictionary'
] as const

const COOKIE_RELATIVE_PATHS = [
  'Cookies',
  'Cookies-journal',
  path.join('Network', 'Cookies'),
  path.join('Network', 'Cookies-journal')
] as const

function getCleanupPaths() {
  return {
    defaultSession: application.getPath('app.session'),
    webviewSession: application.getPath('app.session.webview'),
    trace: application.getPath('feature.trace'),
    legacyTrace: application.getPath('v1.trace')
  }
}

async function inspectLegacyDefaultPartition() {
  const item = 'persist:default'
  const root = application.getPath('app.session.partitions', 'default')
  const status = await inspectTarget(root, item, 'directory')
  return {
    partition: status === 'valid' ? { item, root, value: session.fromPartition(item) } : null,
    issues: status === 'invalid' ? [issue(item, 'unsafe_target')] : []
  }
}

async function measureSessionCache(ses: Session, item: string): Promise<SizeMeasurement> {
  try {
    const bytes = await ses.getCacheSize()
    return { bytes, issues: [] }
  } catch (error) {
    logger.warn('Failed to query Electron session cache size', { item, error })
    return { bytes: 0, issues: [issue(item, 'inspection_failed')] }
  }
}

function clearSessionNormalCache(ses: Session, item: string): Promise<CleanupStepResult[]> {
  return Promise.all([
    captureStep(`${item}_http_cache`, () => ses.clearData({ dataTypes: ['cache'], avoidClosingConnections: true })),
    captureStep(`${item}_code_cache`, () => ses.clearCodeCaches({})),
    captureStep(`${item}_shared_cache`, () => ses.clearStorageData({ storages: ['shadercache', 'cachestorage'] }))
  ])
}

export async function inspectNormalCache(): Promise<CacheCleanupSizeSnapshot> {
  const paths = getCleanupPaths()
  const agentBrowser = session.fromPartition(getWebviewPartition(WebviewSecurityProfile.AgentBrowser))
  const { partition, issues } = await inspectLegacyDefaultPartition()
  const sessions = [
    { item: 'default_session', root: paths.defaultSession, value: session.defaultSession },
    {
      item: 'webview_session',
      root: paths.webviewSession,
      value: session.fromPartition(PROVIDER_WEB_SESSION_PARTITION)
    },
    { item: 'agent_browser_session', root: agentBrowser.getStoragePath(), value: agentBrowser },
    {
      item: 'html_artifact_preview_session',
      root: null,
      value: session.fromPartition(HTML_ARTIFACT_PREVIEW_PARTITION)
    }
  ]
  if (partition) sessions.push(partition)

  const diskTargets = sessions.flatMap(({ item, root }) =>
    root ? NORMAL_CACHE_RELATIVE_PATHS.map((relativePath) => ({ item, path: path.join(root, relativePath) })) : []
  )
  diskTargets.push({ item: 'trace', path: paths.trace }, { item: 'legacy_trace', path: paths.legacyTrace })

  const measurements = await Promise.all([
    ...sessions.map(({ item, value }) => measureSessionCache(value, item)),
    measurePaths(diskTargets),
    measureToolchainDownloadCaches()
  ])
  return toSizeSnapshot(mergeMeasurements([...measurements, { bytes: 0, issues }]), 'estimated')
}

export async function inspectSiteData(): Promise<CacheCleanupSizeSnapshot> {
  const paths = getCleanupPaths()
  const targets: Array<{ item: string; path: string; excludedPaths?: ReadonlySet<string> }> = COOKIE_RELATIVE_PATHS.map(
    (relativePath) => ({
      item: 'default_session_cookies',
      path: path.join(paths.defaultSession, relativePath)
    })
  )

  const root = paths.webviewSession
  targets.push(
    ...COOKIE_RELATIVE_PATHS.map((relativePath) => ({ item: 'site_cookies', path: path.join(root, relativePath) })),
    { item: 'site_local_storage', path: path.join(root, 'Local Storage') },
    { item: 'site_indexeddb', path: path.join(root, 'IndexedDB') },
    { item: 'site_file_system', path: path.join(root, 'File System') },
    {
      item: 'site_service_workers',
      path: path.join(root, 'Service Worker'),
      excludedPaths: new Set([path.resolve(root, 'Service Worker', 'CacheStorage')])
    },
    { item: 'site_websql', path: path.join(root, 'databases') }
  )
  return toSizeSnapshot(await measurePaths(targets), 'estimated')
}

export async function clearNormalCache(): Promise<CacheCleanupGroupResult> {
  const paths = getCleanupPaths()
  const { partition, issues } = await inspectLegacyDefaultPartition()
  const [
    defaultSessionSteps,
    webviewSessionSteps,
    previewSessionSteps,
    agentBrowserStep,
    traceStep,
    legacyTraceStep,
    toolchainSteps,
    legacyPartitionSteps
  ] = await Promise.all([
    clearSessionNormalCache(session.defaultSession, 'default_session'),
    clearSessionNormalCache(session.fromPartition(PROVIDER_WEB_SESSION_PARTITION), 'webview_session'),
    clearSessionNormalCache(session.fromPartition(HTML_ARTIFACT_PREVIEW_PARTITION), 'html_artifact_preview_session'),
    captureStep('agent_browser_session', () => application.get('BrowserSessionService').clearData('cache')),
    captureStep('trace', () => application.get('TraceStorageService').cleanLocalData()),
    removeCleanupTarget({ item: 'legacy_trace', path: paths.legacyTrace, kind: 'directory' }),
    clearToolchainDownloadCaches(),
    partition ? clearSessionNormalCache(partition.value, partition.item) : []
  ])
  return resultFromSteps('normal_cache', [
    ...defaultSessionSteps,
    ...webviewSessionSteps,
    ...previewSessionSteps,
    agentBrowserStep,
    traceStep,
    legacyTraceStep,
    ...toolchainSteps,
    ...legacyPartitionSteps,
    ...issues.map((): CleanupStepResult => ({ state: 'skipped' }))
  ])
}

export async function clearSiteData(): Promise<CacheCleanupGroupResult> {
  const sitePartitions = [PROVIDER_WEB_SESSION_PARTITION, HTML_ARTIFACT_PREVIEW_PARTITION]
  const steps = await Promise.all([
    captureStep('default_session_cookies', () =>
      session.defaultSession.clearData({ dataTypes: ['cookies'], avoidClosingConnections: true })
    ),
    ...sitePartitions.map((name) =>
      captureStep(name, () =>
        session.fromPartition(name).clearData({
          dataTypes: ['cookies', 'fileSystems', 'indexedDB', 'localStorage', 'serviceWorkers', 'webSQL']
        })
      )
    )
  ])
  return resultFromSteps('site_data', steps)
}
