import { isLinux, isMac, isWin } from '@main/core/platform'
import { type WindowOptions, WindowType, type WindowTypeMetadata } from '@main/core/window/types'
import { MIN_WINDOW_HEIGHT, MIN_WINDOW_WIDTH } from '@shared/utils/window'

// Matches the renderer's sub-window title bar (TITLE_BAR_HEIGHT_PX = 37.5px), rounded down to whole DIPs.
const SUB_WINDOW_TITLE_BAR_HEIGHT = 37

/**
 * Default window configuration.
 * Base configuration applied to all windows unless overridden by the type-specific config.
 */
export const DEFAULT_WINDOW_CONFIG: WindowOptions = {
  width: 1100,
  height: 720,
  autoHideMenuBar: true,
  webPreferences: {
    nodeIntegration: false,
    contextIsolation: true
  }
}

/**
 * Window type registry.
 * Maps each window type to its metadata and default configuration.
 *
 * Uses `Partial<Record<...>>` to support incremental migration: window types
 * are added here one-by-one as they are migrated to the WindowManager.
 *
 * @example Adding a new window type during migration:
 * ```typescript
 * WINDOW_TYPE_REGISTRY[WindowType.Main] = {
 *   type: WindowType.Main,
 *   lifecycle: 'singleton',
 *   htmlPath: 'index.html',
 *   windowOptions: { ...DEFAULT_WINDOW_CONFIG, minWidth: 350, minHeight: 400 },
 * }
 * ```
 */
export const WINDOW_TYPE_REGISTRY: Partial<Record<WindowType, WindowTypeMetadata>> = {
  // Main application window — singleton primary surface.
  // Managed by MainWindowService: dynamic options (theme-driven backgroundColor /
  // backgroundMaterial / frame / icon / zoomFactor) are injected via wm.open({ options }).
  // 主窗口在 ready-to-show 时显示，关闭行为由 MainWindowService 按平台处理。
  [WindowType.Main]: {
    type: WindowType.Main,
    lifecycle: 'singleton',
    htmlPath: 'windows/main/index.html',
    // preload omitted → defaults to 'preload.js' (full API preload).
    showMode: 'manual',
    // Persist & restore position/size across launches (maximize re-applied by the service).
    rememberBounds: true,
    // Defer secondary eager pool/singleton warmups until Main finishes its initial ready-to-show.
    gatesEagerWarmup: true,
    windowOptions: {
      width: 1440,
      height: 900,
      minWidth: MIN_WINDOW_WIDTH,
      minHeight: MIN_WINDOW_HEIGHT,
      autoHideMenuBar: true,
      transparent: false,
      vibrancy: 'sidebar',
      visualEffectState: 'active',
      platformOverrides: {
        mac: {
          titleBarStyle: 'hidden',
          trafficLightPosition: { x: 13, y: 16 },
          // WCO height; consumed by renderer's env(titlebar-area-height)
          titleBarOverlay: { height: 42 }
        },
        win: {
          titleBarStyle: 'hidden',
          titleBarOverlay: { height: 44 }
        }
        // linux: WCO vs system frame honors `app.use_system_title_bar`, icon is nativeImage
        //        → both injected via args.options
      },
      webPreferences: {
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: false,
        webSecurity: false,
        webviewTag: true,
        allowRunningInsecureContent: true,
        backgroundThrottling: false
        // zoomFactor depends on PreferenceService → injected via args.options
      }
    },
    behavior: {
      // Main window is the primary surface — always reflected in the macOS Dock.
      // WindowManager.updateDockVisibility uses this to drive Dock show/hide on
      // every show/hide/minimize/restore, replacing the manual app.dock?.show()
      // / app.dock?.hide() calls that used to live in the close handler.
      macShowInDock: true
    }
  },

  // Hidden one-shot print surface. PrintService owns loading generated paper HTML
  // and closes the window after print / PDF export.
  [WindowType.Print]: {
    type: WindowType.Print,
    lifecycle: 'default',
    htmlPath: '',
    preload: '',
    showMode: 'manual',
    windowOptions: {
      skipTaskbar: true,
      autoHideMenuBar: true,
      frame: false,
      resizable: false,
      minimizable: false,
      maximizable: false,
      fullscreenable: false,
      webPreferences: {
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
        webSecurity: false
      }
    },
    behavior: {
      // Hidden helper window: do not bring the macOS Dock icon back in tray mode.
      macShowInDock: false
    }
  },

  // Hidden CDP browser surface for the built-in @cherry/browser MCP server.
  // CdpBrowserController owns content (tab BrowserViews + tab bar), show timing,
  // and close; the per-mode session partition (persist:default / private) is
  // injected per open via wm.open({ options: { webPreferences } }).
  [WindowType.McpBrowser]: {
    type: WindowType.McpBrowser,
    lifecycle: 'default',
    htmlPath: '',
    preload: '',
    showMode: 'manual',
    windowOptions: {
      width: 1200,
      height: 800,
      webPreferences: {
        contextIsolation: true,
        sandbox: true,
        nodeIntegration: false,
        devTools: true
      },
      platformOverrides: {
        // macOS and Linux get system window controls via the window-controls overlay;
        // Windows is frameless (the in-window tab bar renders its own controls).
        mac: {
          titleBarStyle: 'hidden',
          titleBarOverlay: { height: 42 }, // WCO height (macOS)
          trafficLightPosition: { x: 13, y: 13 }
        },
        win: { frame: false },
        linux: {
          titleBarStyle: 'hidden',
          // Matches the tab bar's #tab-row; colors follow the theme via CdpBrowserController.
          titleBarOverlay: { height: 42 }
        }
      }
    },
    behavior: {
      // Hidden-by-default helper window: do not bring the macOS Dock icon back in tray mode.
      macShowInDock: false
    }
  },

  // One window per detached tab. SubWindowService supplies init data, positions it, then shows it.
  // Manual showing also works for pooled standbys whose ready-to-show event has already fired.
  [WindowType.SubWindow]: {
    type: WindowType.SubWindow,
    lifecycle: 'pooled',
    poolConfig: {
      // INVARIANT: this pool is destroy-on-close (standbySize:1 + warmup:'eager', and NO
      // recycleMaxSize). That is the *only* reason the SubWindow renderer is allowed to be
      // single-init: SubWindowAppShell opens its tab once (an `initialized` ref guard) and
      // ignores later WindowManager_Reused events. With no recycleMaxSize, close() always
      // destroys, so a window is never handed back carrying a *different* tab — every open()
      // either pops a pristine never-navigated standby or creates fresh. The renderer is NOT
      // reuse-safe. Do NOT add recycleMaxSize (or otherwise enable recycle) here without first
      // making the renderer re-initialize on window.reused; otherwise a recycled window would
      // keep displaying its previous tab.
      standbySize: 1,
      warmup: 'eager'
    },
    htmlPath: 'windows/subWindow/index.html',
    // preload omitted → defaults to 'preload.js' (full API preload).
    showMode: 'manual',
    windowOptions: {
      width: 800,
      height: 600,
      minWidth: 400,
      minHeight: 300,
      useContentSize: true,
      autoHideMenuBar: true,
      transparent: false,
      // Load-bearing for SubWindowService.createWindow's show path: that path shows the window
      // unconditionally + immediately (no ready-to-show wait), relying on the hidden window having
      // already painted its renderer. This is Electron's default (true) — pinned explicitly so it
      // is never silently flipped to false (which would re-introduce the empty-shell first-paint
      // flash on reuse and the never-fires ready-to-show stuck-hidden failure mode).
      paintWhenInitiallyHidden: true,
      vibrancy: 'sidebar',
      visualEffectState: 'active',
      platformOverrides: {
        mac: {
          titleBarStyle: 'hidden',
          trafficLightPosition: { x: 8, y: 13 },
          // WCO height; consumed by renderer's env(titlebar-area-height)
          titleBarOverlay: { height: 42 }
        },
        win: {
          titleBarStyle: 'hidden',
          titleBarOverlay: { height: SUB_WINDOW_TITLE_BAR_HEIGHT }
          // backgroundColor is theme-dependent → injected via args.options (non-mac only)
        },
        linux: {
          // WCO regardless of `app.use_system_title_bar`: pooled standbys are created from
          // these static options only. Overlay colors follow the theme via SubWindowService.
          titleBarStyle: 'hidden',
          titleBarOverlay: { height: SUB_WINDOW_TITLE_BAR_HEIGHT }
          // icon is a nativeImage (required for Wayland task switcher) → injected via args.options
        }
      },
      webPreferences: {
        sandbox: false,
        webSecurity: false,
        webviewTag: true,
        // REQUIRED: SubWindow hosts streaming LLM responses and WebSocket heartbeats;
        // Chromium's background-tab throttling would freeze the UI for seconds after
        // focus switches. Mirrors the Main window's choice above; do not remove.
        backgroundThrottling: false
      }
    },
    behavior: {
      // SubWindow must NOT contribute to the macOS Dock — a warm-created standby
      // instance (standbySize:1 + warmup:'eager') is always resident and hidden.
      // Without this flag, windowContributesToDock() returns true for it, so
      // updateDockVisibility()'s some() never resolves to hide, and the Dock icon
      // stays visible on close-to-tray / tray-on-launch (see issue #18186).
      macShowInDock: false
    }
    // NOTE: Fields intentionally NOT set here, injected per-call via wm.open({ options }):
    //   - title (per-tab dynamic)
    //   - backgroundColor / darkTheme (theme snapshot at create time)
    //   - icon (Linux-only nativeImage; see SubWindowService.linuxIcon — mac/Windows omit)
    //   - x / y (only when Tab_Detach payload carries a drop position)
    //   - zoomFactor (PreferenceService snapshot at open; pre-warmed standbys are
    //     re-applied at pop — see SubWindowService.createWindow)
    // NOTE: setWindowOpenHandler + will-navigate are registered by WindowManager for
    // every BrowserWindow (see WindowManager.ts:1186-1201). SubWindow inherits both
    // automatically; do NOT attach another setWindowOpenHandler here or in the
    // service — Electron's API is single-slot and would overwrite WM's version.
  },

  // Quick Assistant window — singleton floating panel.
  // Managed by QuickAssistantService: visibility is driven by showQuickAssistant()
  // (cursor-follow, Windows opacity dance, macOS app.hide). Window position/size are
  // restored by WindowManager via `rememberBounds`.
  [WindowType.QuickAssistant]: {
    type: WindowType.QuickAssistant,
    lifecycle: 'singleton',
    htmlPath: 'windows/quickAssistant/index.html',
    // preload omitted → defaults to 'preload.js' (full API preload).
    // QuickAssistantService.showQuickAssistant controls visibility; showMode: 'manual' also keeps
    // singleton reopen (wm.open) from accidentally re-showing the window before reposition runs.
    showMode: 'manual',
    // Persist & restore position/size across launches (never maximized — maximizable:false).
    rememberBounds: true,
    windowOptions: {
      width: 550,
      height: 400,
      minWidth: 350,
      minHeight: 380,
      maxWidth: 1024,
      maxHeight: 768,
      frame: false,
      alwaysOnTop: true,
      useContentSize: true,
      skipTaskbar: true,
      autoHideMenuBar: true,
      resizable: true,
      minimizable: false,
      maximizable: false,
      fullscreenable: false,
      platformOverrides: {
        mac: {
          type: 'panel',
          transparent: true,
          vibrancy: 'under-window',
          visualEffectState: 'followWindow'
        }
      },
      webPreferences: {
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: false,
        webSecurity: false,
        webviewTag: true
      }
    },
    behavior: {
      // NOTE: QuickAssistant intentionally does NOT declare `hideOnBlur` here.
      // Its blur handler calls `hideQuickAssistant()`, which is platform-specific
      // business policy (Windows uses minimize + setOpacity(0) to avoid flicker;
      // macOS <26 additionally calls `app.hide()` to return focus to the previous
      // app). `behavior.hideOnBlur` would only invoke `window.hide()` — losing
      // both behaviors on those platforms. QuickAssistantService keeps its
      // blur handler and its internal `isPinnedQuickAssistant` flag.
      // `new BrowserWindow({ alwaysOnTop: true })` cannot accept a level — the
      // floating level is applied by applyWindowBehavior on create, and kept
      // across show cycles by the reapplyAlwaysOnTop quirk below.
      alwaysOnTop: { level: 'floating' },
      // Quick window is visible across all workspaces and over fullscreen apps.
      // `skipTransformProcessType: true` prevents TransformProcessType(UIElement)
      // during window creation on macOS (app deactivation + Dock icon loss).
      visibleOnAllWorkspaces: { enabled: true, visibleOnFullScreen: true, skipTransformProcessType: true },
      // Quick window is a floating helper, not a primary surface — never touch the Dock.
      macShowInDock: false
    },
    quirks: {
      // Re-assert topmost after every show/showInactive — macOS silently demotes the
      // level across cycles, Windows lets later topmost windows stack above.
      // The actual level is read from `behavior.alwaysOnTop`.
      reapplyAlwaysOnTop: true
    }
  },

  // Pooled because a session creates N windows at once and users re-trigger it repeatedly.
  [WindowType.Screenshot]: {
    type: WindowType.Screenshot,
    lifecycle: 'pooled',
    htmlPath: 'windows/screenshot/index.html',
    // preload omitted → defaults to 'preload.js'. OCR runs in the main process,
    // so this window needs no nodeIntegration and keeps contextIsolation on.

    // ScreenshotOverlayService owns visibility: overlays are shown at opacity 0 and revealed only
    // once content has painted, so the OS window-open animation never shows over the frozen image.
    showMode: 'manual',
    windowOptions: {
      frame: false,
      transparent: true,
      alwaysOnTop: true,
      skipTaskbar: true,
      resizable: false,
      movable: false,
      // frame:false hides the buttons, but OS shortcuts (e.g. Cmd+M) can still fire.
      minimizable: false,
      maximizable: false,
      // Must be false on every platform: on Linux `true` keeps the overlay off the
      // top layer; on macOS it conflicts with the panel window type.
      fullscreen: false,
      // macOS crashes when a transparent overlay window is fullscreenable.
      fullscreenable: false,
      hasShadow: false,
      // Removes WS_THICKFRAME on Windows, killing the frameless show/hide animation.
      // No effect elsewhere; safe because shadow and resizing are already off.
      thickFrame: false,
      backgroundColor: '#00000000',
      focusable: true,
      // Make the content area match the display exactly, excluding any frame.
      useContentSize: true,
      autoHideMenuBar: true,
      // macOS: let the first click start a selection instead of only focusing.
      acceptFirstMouse: true,
      enableLargerThanScreen: true,
      platformOverrides: {
        mac: {
          // Floating panel that does not steal app activation.
          type: 'panel',
          // OS corner rounding would reveal the desktop at the overlay's corners.
          roundedCorners: false
        },
        win: {
          // Toolbar windows stay above normal windows.
          type: 'toolbar'
        }
        // Linux: no `type` at all — any value breaks focus events on some desktop
        // environments (KDE, i3).
      },
      webPreferences: {
        contextIsolation: true,
        nodeIntegration: false,
        // Keep the trusted shared-preload environment consistent with the other application windows.
        sandbox: false,
        devTools: true,
        // Declared on WebPreferences, NOT at the constructor-options root. Off because a red
        // squiggle under the text-annotation input would be drawn into the annotation layer.
        spellcheck: false
      }
    },
    behavior: {
      // screen-saver level puts the overlay above the Dock and menu bar.
      alwaysOnTop: { level: 'screen-saver' },
      // Keep the overlay on the Space where capture started while still allowing it
      // above fullscreen apps. skipTransformProcessType avoids Dock/focus churn.
      visibleOnAllWorkspaces: { enabled: false, visibleOnFullScreen: true, skipTransformProcessType: true },
      macShowInDock: false
    },
    quirks: {
      // ScreenshotOverlayService hides and re-shows every overlay so the macOS save panel can sit
      // above them; macOS then drops the level and Windows loses topmost, returning it below the Dock.
      reapplyAlwaysOnTop: true
    },
    poolConfig: {
      // No standby: capture sessions are user-initiated and bursty, and a permanently
      // warm overlay would hold a transparent window per display for nothing.
      standbySize: 0,
      // A capture session opens one window per display; 4 covers realistic setups.
      recycleMaxSize: 4,
      // No decay: a display count does not drift, so shedding one window a minute only
      // guarantees that the next capture is cold again. The buffer is kept whole and
      // released whole, 10 minutes after the last capture.
      decayInterval: 0,
      inactivityTimeout: 600,
      warmup: 'lazy'
    }
  }
}

/**
 * Get window type metadata.
 * @param type - The window type to look up
 * @returns The metadata for the specified window type
 * @throws Error if the window type is not registered
 */
export function getWindowTypeMetadata(type: WindowType): WindowTypeMetadata {
  const metadata = WINDOW_TYPE_REGISTRY[type]
  if (!metadata) {
    throw new Error(
      `WindowType '${type}' is not registered in WINDOW_TYPE_REGISTRY. ` +
        `Register it before calling open() or create().`
    )
  }
  return metadata
}

/**
 * Pick the `platformOverrides` branch matching the current runtime.
 * Returns `undefined` when no override is configured for the current platform.
 */
function pickPlatformOverride(
  overrides: WindowOptions['platformOverrides']
): Partial<Omit<WindowOptions, 'platformOverrides'>> | undefined {
  if (!overrides) return undefined
  if (isMac) return overrides.mac
  if (isWin) return overrides.win
  if (isLinux) return overrides.linux
  return undefined
}

/**
 * Merge window configuration.
 *
 * Order of precedence (later wins):
 *   1. baseOptions (from registry `windowOptions`)
 *   2. baseOptions.platformOverrides[currentPlatform]
 *   3. caller-provided `overrides`
 *   4. caller-provided `overrides.platformOverrides[currentPlatform]`
 *
 * `webPreferences` is deep-merged in the same order.
 * The `platformOverrides` field is stripped from the returned config so it never
 * leaks into `new BrowserWindow(...)` (Electron would silently ignore it, but keeping
 * the return type clean avoids confusion for consumers and future refactors).
 *
 * @param type - The window type
 * @param overrides - Optional configuration overrides from the caller
 * @returns Merged window configuration, guaranteed to omit `platformOverrides`.
 */
export function mergeWindowOptions(
  type: WindowType,
  overrides?: Partial<WindowOptions>
): Omit<WindowOptions, 'platformOverrides'> {
  const metadata = getWindowTypeMetadata(type)
  const baseOptions = metadata.windowOptions

  const basePlatform = pickPlatformOverride(baseOptions.platformOverrides)
  const overridePlatform = pickPlatformOverride(overrides?.platformOverrides)

  const webPreferences = {
    ...baseOptions.webPreferences,
    ...basePlatform?.webPreferences,
    ...overrides?.webPreferences,
    ...overridePlatform?.webPreferences
  }

  const merged: WindowOptions = {
    ...baseOptions,
    ...basePlatform,
    ...overrides,
    ...overridePlatform,
    webPreferences
  }

  // Strip platformOverrides from the returned object so it never leaks to `new BrowserWindow(...)`.
  const rest: Record<string, unknown> = { ...merged }
  delete rest.platformOverrides
  return rest
}
