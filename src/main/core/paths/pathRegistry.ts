/**
 * Path registry — single source of truth for all main-process paths.
 * See `./README.md` for naming conventions and namespace taxonomy.
 *
 * Default to `feature.*` for active data; `v1.*` is cleanup-only.
 *
 * **File constraint**: No object literals besides the registry itself — the
 * ESLint rule `data-schema-key/valid-key` validates every string-keyed property.
 * Helper constants must be primitives; put helper objects in a separate file.
 */

import { createHash } from 'node:crypto'
import { createRequire } from 'node:module'
import os from 'node:os'
import path from 'node:path'

import { app } from 'electron'

import { loggerService } from '@logger'
import { isMac, isWin } from '@main/core/platform'

import { CHERRY_HOME, LOGS_DIR } from './constants'

const logger = loggerService.withContext('PathRegistry')

type UserSystemPathName = 'desktop' | 'documents' | 'downloads'

function getUserSystemPath(name: UserSystemPathName, fallback: string): string {
  try {
    return app.getPath(name)
  } catch (error) {
    logger.warn(`Failed to resolve system path '${name}', using fallback '${fallback}'`, error as Error)
    return fallback
  }
}

/**
 * Build the frozen path registry. Called once during preboot (after
 * `app.setPath('userData', ...)`, before `app.whenReady()`).
 *
 * Every value must be resolvable in preboot — only sync Electron APIs,
 * `process.resourcesPath`, and Node built-ins. No service dependencies.
 *
 * Access via `application.getPath(key, filename?)` only; do not import
 * this function directly (reserved for Application.ts and tests).
 */
export function buildPathRegistry() {
  // Intermediate vars (primitives only — no object literals in this file).
  const sysHome = os.homedir()
  const appUserData = app.getPath('userData')
  const appUserDataData = path.join(appUserData, 'Data')
  const appUserDataRuntime = path.join(appUserData, 'Runtime')
  const appUserDataProviderRegistryOverride = path.join(appUserDataRuntime, 'provider-registry-override')
  const appUserDataToolchain = path.join(appUserData, 'Toolchain')
  const appUserDataToolchainMise = path.join(appUserDataToolchain, 'mise')
  const appSession = app.getPath('sessionData')
  const sysTemp = app.getPath('temp')
  const appTemp = path.join(sysTemp, 'CherryStudio')
  // electron-builder `extraResources` output — distinct from appRootResources
  const appExtraResources = process.resourcesPath
  // `resources/` inside asar (bundled assets) — distinct from appExtraResources
  const appRootResources = path.join(app.getAppPath(), 'resources')

  return Object.freeze({
    // -- A. cherry.* — CHERRY_HOME infrastructure --
    'cherry.home': CHERRY_HOME,
    'cherry.bin': path.join(CHERRY_HOME, 'bin'),
    'cherry.config': path.join(CHERRY_HOME, 'config'),

    // -- B. sys.* — OS directories (prefer app.* or cherry.* for Cherry-owned paths) --
    'sys.home': sysHome,
    'sys.temp': sysTemp, // OS-wide; prefer app.temp for Cherry-specific temp
    'sys.downloads': getUserSystemPath('downloads', path.join(sysHome, 'Downloads')),
    'sys.documents': getUserSystemPath('documents', path.join(sysHome, 'Documents')),
    'sys.desktop': getUserSystemPath('desktop', path.join(sysHome, 'Desktop')),
    'sys.appdata': app.getPath('appData'), // OS root; use app.userdata for Cherry-owned
    'sys.appdata.autostart': path.join(app.getPath('appData'), 'autostart'), // Linux only

    // -- C. app.* — the Electron application itself --
    'app.root': app.getAppPath(), // app code; asar in packaged mode
    // ⚠ app.root.resources (asar-bundled) vs app.extra_resources (electron-builder extraResources) are DIFFERENT locations.
    'app.root.resources': appRootResources,
    'app.root.resources.scripts': path.join(appRootResources, 'scripts'),
    'app.root.resources.binaries': path.join(appRootResources, 'binaries'),
    'app.utility_process': path.join(app.getAppPath(), 'out', 'utility-process'), // utility-process entry bundles
    'app.exe_file': app.getPath('exe'),
    'app.portable_executable': process.env.PORTABLE_EXECUTABLE_FILE || '',
    'app.install': path.dirname(app.getPath('exe')), // directory containing the executable
    'app.logs': LOGS_DIR,
    'app.crash_dumps': app.getPath('crashDumps'),
    'app.session': appSession,
    'app.session.partitions': path.join(appSession, 'Partitions'),
    'app.session.cache': path.join(appSession, 'Cache'), // Chromium cache Directory
    'app.session.webview': path.join(appSession, 'Partitions', 'webview'), // 供应商网页窗口的 Chromium 分区。
    'app.extra_resources': appExtraResources, // electron-builder extraResources output root
    'app.temp': appTemp, // Cherry-specific temp under sys.temp
    'app.userdata': appUserData, // Electron per-app data dir (Cherry-owned)
    'app.userdata.data': appUserDataData,
    'app.database.file': path.join(appUserDataData, 'cherrystudio.sqlite'),
    // Dev: relative to __dirname; packaged: shipped via extraResources
    'app.database.migrations': app.isPackaged
      ? path.join(appExtraResources, 'migrations/sqlite-drizzle')
      : path.join(__dirname, '../../migrations/sqlite-drizzle'),

    // -- D. feature.* — grouped by feature, physical location is irrelevant --
    'feature.external_app.native_file': path.join(
      appRootResources,
      'binaries',
      `${process.platform}-${process.arch}`,
      'external-app.node'
    ),
    'feature.pro_mode.native_file': path.join(
      appRootResources,
      'binaries',
      `${process.platform}-${process.arch}`,
      'pro-mode.node'
    ),
    'feature.tokens.native_file': path.join(
      appRootResources,
      'binaries',
      `${process.platform}-${process.arch}`,
      'tokens.node'
    ),
    'feature.sse_stream.native_file': path.join(
      appRootResources,
      'binaries',
      `${process.platform}-${process.arch}`,
      'sse-stream.node'
    ),
    'feature.knowledge_core.native_file': path.join(
      appRootResources,
      'binaries',
      `${process.platform}-${process.arch}`,
      'knowledge-core.node'
    ),
    'feature.storage_ops.native_file': path.join(
      appRootResources,
      'binaries',
      `${process.platform}-${process.arch}`,
      'storage-ops.node'
    ),

    'feature.remote_access.identity_file': path.join(
      appUserDataRuntime,
      isMac && (app.name === 'Neutron Studio' || app.name === 'CherryStudio Personal')
        ? 'remote-identity-personal.enc'
        : 'remote-identity.enc'
    ),
    // Plaintext fallback (0600) used only when no OS key store is available
    'feature.remote_access.plain_identity_file': path.join(appUserDataRuntime, 'remote-identity.key'),

    get 'feature.computer_use.runtime'() {
      const name =
        process.platform === 'darwin'
          ? 'Cherry Computer Use.app'
          : process.platform === 'win32'
            ? 'open-computer-use.exe'
            : 'open-computer-use'
      if (app.isPackaged) return path.join(appExtraResources, 'computer-use', name)
      // Resolve on demand so an absent optional native package cannot prevent application startup.
      const sdkEntry = createRequire(path.join(app.getAppPath(), 'package.json')).resolve('@cherrystudio/computer-use')
      const nativeManifest = createRequire(sdkEntry).resolve(
        `@cherrystudio/computer-use-${process.platform}-${process.arch}/package.json`
      )
      return path.join(path.dirname(nativeManifest), 'runtime', name)
    },

    // Provider registry data (models.json, providers.json, etc.)
    'feature.provider_registry.data': app.isPackaged
      ? path.join(appExtraResources, 'provider-registry')
      : path.join(__dirname, '../../packages/provider-registry/data'),

    // Remote-updated override copy of the registry JSON, preferred over the
    // bundled data when present (see ProviderRegistryUpdaterService). Writable.
    'feature.provider_registry.override': appUserDataProviderRegistryOverride,

    'feature.webview.preload_file': path.join(app.getAppPath(), 'out/preload/webview.js'),
    'feature.mcp.app_preload_file': path.join(app.getAppPath(), 'out/preload/mcpAppGuest.js'),

    // Local embedding model cache (transformers.js HF cache root, downloaded on first use)
    'feature.embedding.models': path.join(appUserDataRuntime, 'models', 'qwen3-embedding'),

    // onnxruntime-node native binary (napi addon + shared lib), downloaded on first
    // use of local embedding or local OCR — see ai/localModel's shared artifacts.
    'feature.onnxruntime.binary': path.join(appUserDataToolchain, 'onnxruntime'),

    // sherpa-onnx native binding and its private onnxruntime, downloaded on demand.
    'feature.sherpa_onnx.binary': path.join(appUserDataToolchain, 'sherpa-onnx'),

    // ASR model files, downloaded on demand.
    'feature.asr.qwen3': path.join(appUserDataRuntime, 'models', 'qwen3-asr-1.7b-8bit'),
    'feature.asr.funasr': path.join(appUserDataRuntime, 'models', 'funasr-nano'),
    'feature.mlx.binary': path.join(appUserDataToolchain, 'mlx-node'),
    'feature.tts.qwen3': path.join(appUserDataRuntime, 'models', 'qwen3-tts-0.6b-customvoice-8bit'),
    'feature.tts.kokoro': path.join(appUserDataRuntime, 'models', 'kokoro-multi-lang-v1.1'),

    // BabelDOC runtime cache (layout model, fonts, CMap/tiktoken assets)
    'feature.pdf_translation.babeldoc': path.join(appUserDataRuntime, 'models', 'babeldoc'),

    'feature.pdfjs.cmaps': app.isPackaged
      ? path.join(appExtraResources, 'pdfjs', 'cmaps')
      : path.join(app.getAppPath(), 'node_modules', 'pdfjs-dist', 'cmaps'),
    'feature.pdfjs.standard_fonts': app.isPackaged
      ? path.join(appExtraResources, 'pdfjs', 'standard_fonts')
      : path.join(app.getAppPath(), 'node_modules', 'pdfjs-dist', 'standard_fonts'),

    // BinaryManager (tool manager)
    'feature.binary.data': appUserDataToolchainMise,
    'feature.binary.data.cache': path.join(appUserDataToolchainMise, 'cache'),
    'feature.binary.data.npm_cache': isWin
      ? path.join(appUserDataToolchainMise, 'localappdata', 'npm-cache', '_cacache')
      : path.join(appUserDataToolchainMise, 'home', '.npm', '_cacache'),
    'feature.binary.data.aube_metadata_cache': path.join(
      appUserDataToolchainMise,
      'xdg',
      'cache',
      'aube',
      'packuments-full-v1'
    ),
    // Cherry-provisioned CPython for pipx tools. mise is never told about it —
    // naming a Python runtime there is what makes mise fetch its own from
    // GitHub releases (see binaryManager/pythonRuntime.ts).
    'feature.binary.data.uv_python': path.join(appUserDataToolchainMise, 'uv-python'),
    // Outside feature.binary.data: install XDG_CACHE_HOME inherits macOS userData's space, as do uv's sdist build dirs.
    'feature.binary.data.uv_cache': path.join(
      CHERRY_HOME,
      'cache',
      'uv',
      createHash('sha256').update(path.resolve(appUserData)).digest('hex')
    ),
    // Windows-only: %LOCALAPPDATA%/%APPDATA% relocated into the isolated install
    // home so mise's aqua signature verification resolves its cache/config dirs
    // without reading the user's real values (see getBinaryIsolatedHomeEnv).
    'feature.binary.data.isolated.localappdata': path.join(appUserDataToolchainMise, 'localappdata'),
    'feature.binary.data.isolated.appdata': path.join(appUserDataToolchainMise, 'appdata'),
    // mise's rust recipe drives rustup, which keeps its toolchains outside the
    // mise install dir. Pinning both homes keeps install and execution pointed at
    // the same copy — the user's real ~/.rustup is never read or written.
    'feature.binary.data.isolated.rustup': path.join(appUserDataToolchainMise, 'rustup'),
    'feature.binary.data.isolated.cargo': path.join(appUserDataToolchainMise, 'cargo'),

    // MCP
    'feature.mcp': path.join(CHERRY_HOME, 'mcp'),
    'feature.mcp.oauth': path.join(CHERRY_HOME, 'config', 'mcp', 'oauth'),
    'feature.mcp.workspace': path.join(appUserDataData, 'Workspace'),
    // MCP memory server's knowledge-graph JSON for the built-in MCP server
    'feature.mcp.memory_file': path.join(CHERRY_HOME, 'config', 'memory.json'),
    // `@cherry/mcp-auto-install` owns both: its Registry API cache, and the config file it
    // writes to instead of probing the user's other MCP clients
    'feature.mcp.registry_file': path.join(CHERRY_HOME, 'config', 'mcp-registry.json'),
    'feature.mcp.auto_install_settings_file': path.join(CHERRY_HOME, 'config', 'mcp-auto-install-settings.json'),

    // Cherry Cloud account credentials (device identity is retained when the session is cleared)
    'feature.cherry_account.credentials_file': path.join(appUserData, 'Credentials', 'cherry-account.json'),

    // Trace
    'feature.trace': path.join(appUserDataRuntime, 'trace'),

    // OVMS (OpenVINO Model Server)
    'feature.ovms': path.join(CHERRY_HOME, 'ovms'),
    'feature.ovms.ovms': path.join(CHERRY_HOME, 'ovms', 'ovms'),
    'feature.ovms.patch': path.join(CHERRY_HOME, 'ovms', 'patch'),
    'feature.ovms.ovocr': path.join(CHERRY_HOME, 'ovms', 'ovocr'),

    // 旧版备份内的 Claude 数据恢复到应用资料目录。
    'feature.agents.claude.root': path.join(appUserDataData, 'Agents', '.claude'),

    // Files / Knowledgebase
    'feature.files.data': path.join(appUserDataData, 'Files'),
    'feature.knowledgebase.data': path.join(appUserDataData, 'KnowledgeBase'),

    // OCR
    'feature.ocr.tesseract': path.join(appUserData, 'tesseract'),
    // Local OCR model files (PaddleOCR / ppu-paddle-ocr, downloaded on demand)
    'feature.ocr.paddleocr': path.join(appUserDataRuntime, 'models', 'pp-ocrv6'),

    // Version log
    'feature.legacy_upgrade.cache': path.join(CHERRY_HOME, 'cache', 'legacy-upgrade'),
    'feature.version_log.file': path.join(appUserData, 'version.log'),

    // Backup restore promotion — the journal sidecar is owned by
    // src/main/data/db/restore/ (see its README.md); the staging tree's
    // content is owned by BackupService.
    // INVARIANT: the journal file must stay in the SAME directory as
    // 'app.database.file' — every journal write fsyncs their shared parent,
    // which is what makes a commit-step marker imply the DB rename is
    // durable (see restoreJournal.ts). Never relocate the two independently.
    'feature.backup.restore.file': path.join(appUserDataData, 'restore-journal.json'),
    'feature.backup.restore.staging': path.join(appUserData, 'restore-staging'),
    'feature.backup.restore.session': path.join(appUserData, 'restore-session'),

    // Stored in the profile it authorizes for reset.
    'feature.data_reset.marker_file': path.join(appUserData, 'data-reset.pending.json'),

    // Protocol deep-link (Linux .desktop entry for cherrystudio:// scheme)
    'feature.protocol.desktop_entries': path.join(os.homedir(), '.local', 'share', 'applications'),

    // Feature-owned temp dirs (all under app.temp)
    'feature.browser.import.temp': path.join(appTemp, 'browser-import'),
    'feature.backup.temp': path.join(appTemp, 'backup'),
    'feature.dxt.uploads.temp': path.join(appTemp, 'dxt_uploads'),
    'feature.file_processing.temp': path.join(appTemp, 'file-processing'),
    'feature.mcp.resource_results.temp': path.join(appTemp, 'mcp-resource-results'),
    'feature.preprocess.temp': path.join(appTemp, 'preprocess'),
    'feature.pdf_translation.temp': path.join(appTemp, 'pdf-translation'),
    'feature.files.intakes': path.join(appUserDataData, 'FileIntakes'),
    'feature.voice.temp': path.join(
      appTemp,
      'voice',
      createHash('sha256').update(path.resolve(appUserData)).digest('hex')
    ),
    // FileManager's `withTempCopy` escape hatch parent dir; each call mkdtemps a
    // unique sub-directory under here.
    'feature.files.tempcopy.temp': path.join(appTemp, 'files-tempcopy'),

    // -- E. v1.* — old-version data, cleanup-only and never auto-created --
    'v1.trace': path.join(CHERRY_HOME, 'trace'),
    'v1.cli.install': path.join(CHERRY_HOME, 'install'),
    'v1.database.file': path.join(appUserData, 'cherrystudio.sqlite'),
    'v1.home_config_file': path.join(CHERRY_HOME, 'config', 'config.json'),
    'v1.agents.claude': path.join(appUserData, '.claude'),

    // -- F. external.* — third-party tool paths (Cherry reads/writes, does NOT own) --
    'external.uv.user_config_file': path.join(
      isWin ? app.getPath('appData') : path.join(sysHome, '.config'),
      'uv',
      'uv.toml'
    ),
    'external.uv.system_config_file': path.join(
      isWin ? process.env.PROGRAMDATA || 'C:\\ProgramData' : '/etc',
      'uv',
      'uv.toml'
    ),
    'external.antigravity.cli.file': isWin
      ? path.join(process.env.LOCALAPPDATA || path.join(sysHome, 'AppData', 'Local'), 'agy', 'bin', 'agy.exe')
      : path.join(sysHome, '.local', 'bin', 'agy'),
    'external.xdg.config': path.join(sysHome, '.config'),
    'external.windows.roaming': path.join(sysHome, 'AppData', 'Roaming'),
    'external.browser.chrome': isMac
      ? path.join(sysHome, 'Library/Application Support/Google/Chrome')
      : isWin
        ? path.join(process.env.LOCALAPPDATA || path.join(sysHome, 'AppData/Local'), 'Google/Chrome/User Data')
        : path.join(process.env.XDG_CONFIG_HOME || path.join(sysHome, '.config'), 'google-chrome'),
    'external.browser.edge': isMac
      ? path.join(sysHome, 'Library/Application Support/Microsoft Edge')
      : isWin
        ? path.join(process.env.LOCALAPPDATA || path.join(sysHome, 'AppData/Local'), 'Microsoft/Edge/User Data')
        : path.join(process.env.XDG_CONFIG_HOME || path.join(sysHome, '.config'), 'microsoft-edge'),
    'external.browser.brave': isMac
      ? path.join(sysHome, 'Library/Application Support/BraveSoftware/Brave-Browser')
      : isWin
        ? path.join(
            process.env.LOCALAPPDATA || path.join(sysHome, 'AppData/Local'),
            'BraveSoftware/Brave-Browser/User Data'
          )
        : path.join(process.env.XDG_CONFIG_HOME || path.join(sysHome, '.config'), 'BraveSoftware/Brave-Browser'),
    'external.browser.vivaldi': isMac
      ? path.join(sysHome, 'Library/Application Support/Vivaldi')
      : isWin
        ? path.join(process.env.LOCALAPPDATA || path.join(sysHome, 'AppData/Local'), 'Vivaldi/User Data')
        : path.join(process.env.XDG_CONFIG_HOME || path.join(sysHome, '.config'), 'vivaldi'),
    'external.browser.opera': isMac
      ? path.join(sysHome, 'Library/Application Support/com.operasoftware.Opera')
      : isWin
        ? path.join(process.env.APPDATA || path.join(sysHome, 'AppData/Roaming'), 'Opera Software/Opera Stable')
        : path.join(process.env.XDG_CONFIG_HOME || path.join(sysHome, '.config'), 'opera'),
    'external.browser.chromium': isMac
      ? path.join(sysHome, 'Library/Application Support/Chromium')
      : isWin
        ? path.join(process.env.LOCALAPPDATA || path.join(sysHome, 'AppData/Local'), 'Chromium/User Data')
        : path.join(process.env.XDG_CONFIG_HOME || path.join(sysHome, '.config'), 'chromium'),
    'external.browser.dia': path.join(sysHome, 'Library/Application Support/Dia/User Data'),
    'external.browser.comet': isWin
      ? path.join(process.env.LOCALAPPDATA || path.join(sysHome, 'AppData/Local'), 'Perplexity/Comet/User Data')
      : path.join(sysHome, 'Library/Application Support/Comet'),
    'external.browser.firefox': isMac
      ? path.join(sysHome, 'Library/Application Support/Firefox/Profiles')
      : isWin
        ? path.join(process.env.APPDATA || path.join(sysHome, 'AppData/Roaming'), 'Mozilla/Firefox/Profiles')
        : path.join(sysHome, '.mozilla/firefox'),
    // Nested ternary (not object literal) to satisfy file-level ESLint constraint
    'external.obsidian.config_file': isWin
      ? path.join(app.getPath('appData'), 'obsidian', 'obsidian.json')
      : isMac
        ? path.join(sysHome, 'Library', 'Application Support', 'obsidian', 'obsidian.json')
        : path.join(sysHome, '.config', 'obsidian', 'obsidian.json')
  } as const)
}

/** Compile-time type derived from the builder's return type. */
export type PathMap = ReturnType<typeof buildPathRegistry>

/** String-literal union of all registered path keys. */
export type PathKey = keyof PathMap

// -- Auto-ensure configuration --
// Application.getPath() auto-creates directories on first access.
// Keys ending with 'file' → ensure parent dir; others → ensure dir itself.
// Directory keys MUST NOT end with 'file' (see README).

/** Auto-derived top-level namespace union. */
type TopNamespace = PathKey extends `${infer Head}.${string}` ? Head : never

/** NO_ENSURE entry: exact PathKey or namespace prefix like `'sys.'`. */
type NoEnsureEntry = PathKey | `${TopNamespace}.`

/**
 * Keys that opt out of auto-ensure: OS dirs (`sys.*`), third-party
 * paths (`external.*`), read-only build artifacts, and paths whose owning
 * runtime must control materialization separately from database writes.
 * Type-checked — typos or stale keys fail at compile time.
 */
const NO_ENSURE = [
  'app.session.partitions',
  // Namespace prefixes
  'sys.',
  'external.',
  'v1.',
  // Individual read-only keys (build artifacts)
  'app.root',
  'app.install',
  'app.exe_file',
  'app.extra_resources',
  'feature.external_app.native_file',
  'feature.pro_mode.native_file',
  'feature.tokens.native_file',
  'feature.sse_stream.native_file',
  'feature.knowledge_core.native_file',
  'feature.storage_ops.native_file',
  'app.root.resources',
  'app.root.resources.scripts',
  'app.root.resources.binaries',
  'app.utility_process',
  'app.session.webview',
  'feature.backup.restore.session',
  'app.database.migrations',
  'feature.provider_registry.data',
  'feature.computer_use.runtime',
  'feature.pdfjs.cmaps',
  'feature.pdfjs.standard_fonts',
  'feature.webview.preload_file',
  'feature.mcp.app_preload_file',
  'feature.binary.data.cache',
  'feature.binary.data.npm_cache',
  'feature.binary.data.aube_metadata_cache',
  'feature.binary.data.uv_cache',
  // 还原流程在备份包含 Claude 数据时创建目录。
  'feature.agents.claude.root'
] as const satisfies readonly NoEnsureEntry[]

/** Whether Application.getPath() should auto-create the directory for this key. */
export function shouldAutoEnsure(key: PathKey): boolean {
  return !NO_ENSURE.some((entry) => (entry.endsWith('.') ? key.startsWith(entry) : key === entry))
}
