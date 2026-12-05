/**
 * @deprecated LEGACY v1 CODE — being migrated to `FileManager`
 * (`src/main/services/file/FileManager.ts`). This file will be DELETED once
 * the migration is complete.
 *
 * Do NOT add new features or new call sites here — route new file
 * functionality through `FileManager` instead. Existing consumers should be
 * migrated off this module as part of the ongoing migration.
 */
/* eslint-disable filepath-brand/no-as-filepath -- v1 raw-path regime: every
 * public method here takes a bare `string` path straight from legacy IPC or an
 * Electron dialog, with no validation layer of its own. Introducing
 * `AbsoluteFilePathSchema.parse()` would add new throw sites to a module that is
 * already `@deprecated` and slated for deletion, changing v1 behavior instead of
 * migrating it. The casts only feed `getFileType` (extension reads). */
import * as fs from 'fs'
import { writeFileSync } from 'fs'
import { readFile } from 'fs/promises'
import * as path from 'path'

import type { OpenDialogOptions, OpenDialogReturnValue, SaveDialogOptions, SaveDialogReturnValue } from 'electron'
import { BrowserWindow, dialog, shell } from 'electron'
import { v4 as uuidv4 } from 'uuid'

import { application } from '@application'
import { loggerService } from '@logger'
import { t } from '@main/i18n'
import { assertOutsideManagedStorageMutation } from '@main/services/file'
import { getFileType } from '@main/utils/file'
import { extractLegacyDocText } from '@main/utils/legacyDoc'
import { readTextFileWithAutoEncoding } from '@main/utils/legacyFile'
import type { FileMetadata } from '@shared/data/types/legacyFile'
import type { AbsoluteFilePath } from '@shared/types/file'
import { parseDataUrl } from '@shared/utils/dataUrl'
import { documentExts } from '@shared/utils/file'

const logger = loggerService.withContext('FileStorage')

function normalizeTrashPath(filePath: string): string {
  return process.platform === 'win32' ? path.win32.normalize(filePath) : path.posix.normalize(filePath)
}

// Missing or destroyed sender window falls back to the unparented overload.
function resolveSaveDialogParent(event: Electron.IpcMainInvokeEvent): Electron.BrowserWindow | undefined {
  const window = BrowserWindow.fromWebContents(event.sender)
  return window && !window.isDestroyed() ? window : undefined
}

class FileStorage {
  // TODO(v2): Lazy getter is a workaround, not a fix.
  //
  // The real problem is that `FileStorage` is exported as a top-level
  // singleton at the bottom of this file
  // (`export const fileStorage = new FileStorage()`). That singleton is
  // instantiated during the static import graph of `src/main/main.ts`
  // (via both `ipc.ts` and the `ApiGatewayService → ApiGateway → routes
  // → KnowledgeService` chain), BEFORE `application.bootstrap()` runs
  // and builds the path registry. The previous shape used field
  // initializers (`private storageDir = application.getPath(...)`),
  // which threw "PATHS not initialized" at module-load time.
  //
  // Lazy getters defer the path lookup until first *access*, by which
  // point bootstrap has finished — but the class itself is still being
  // constructed too early. We've merely moved the path lookup out of
  // construction; we have NOT solved the architectural issue.
  //
  // The proper v2 fix is to migrate `FileStorage` into the lifecycle
  // system: extend `BaseService`, add `@Injectable`, register in
  // `serviceRegistry.ts`, and have callers resolve it via
  // `application.get('FileStorage')` instead of importing the singleton.
  // Once that's done, the DI container will instantiate it inside
  // `application.bootstrap()` after the path registry is built, and
  // these getters can become plain field initializers (or move into
  // `onInit`). Until then, keep them as getters — do NOT "simplify"
  // them back to fields.
  private get storageDir(): string {
    return application.getPath('feature.files.data')
  }

  /**
   * Resolves an id that arrived from the renderer to a path inside the storage
   * directory. `path.join` would happily normalize `..`, so an unvalidated id
   * could read or delete any file the app can reach.
   */
  private resolveStoredPath(id: string): string {
    const root = path.resolve(this.storageDir)
    const resolved = path.resolve(root, id)
    if (resolved === root || !resolved.startsWith(root + path.sep)) {
      throw new Error(`Invalid stored file id: ${id}`)
    }
    return resolved
  }

  private get tempDir(): string {
    return application.getPath('app.temp')
  }

  private lastSelectedDir: string | undefined

  public selectFile = async (
    _: Electron.IpcMainInvokeEvent,
    options?: OpenDialogOptions
  ): Promise<FileMetadata[] | null> => {
    const defaultOptions: OpenDialogOptions = {
      properties: ['openFile']
    }

    const dialogOptions = { ...defaultOptions, ...options }
    if (!dialogOptions.defaultPath && this.lastSelectedDir) {
      dialogOptions.defaultPath = this.lastSelectedDir
    }

    const result = await dialog.showOpenDialog(dialogOptions)

    if (result.canceled || result.filePaths.length === 0) {
      return null
    }

    this.lastSelectedDir = path.dirname(result.filePaths[0])

    const fileMetadataPromises = result.filePaths.map(async (filePath) => {
      const stats = fs.statSync(filePath)
      const ext = path.extname(filePath)
      const fileType = await getFileType(filePath as AbsoluteFilePath)

      return {
        id: uuidv4(),
        origin_name: path.basename(filePath),
        name: path.basename(filePath),
        path: filePath,
        created_at: stats.birthtime.toISOString(),
        size: stats.size,
        ext: ext,
        type: fileType,
        count: 1
      }
    })

    return Promise.all(fileMetadataPromises)
  }

  public getFile = async (_: Electron.IpcMainInvokeEvent, filePath: string): Promise<FileMetadata | null> => {
    if (!fs.existsSync(filePath)) {
      return null
    }

    const stats = fs.statSync(filePath)
    const fileType = await getFileType(filePath as AbsoluteFilePath)

    return {
      id: uuidv4(),
      origin_name: path.basename(filePath),
      name: path.basename(filePath),
      path: filePath,
      created_at: stats.birthtime.toISOString(),
      size: stats.size,
      ext: path.extname(filePath),
      type: fileType,
      count: 1
    }
  }

  // Trash is unavailable in some environments (e.g. Flatpak); fall back to permanent removal.
  private trashOrRemove = async (nativePath: string): Promise<void> => {
    try {
      await shell.trashItem(nativePath)
    } catch (error) {
      logger.warn(`Failed to move item to trash, deleting permanently: ${nativePath}`, error as Error)
      await fs.promises.rm(nativePath, { recursive: true, force: true })
    }
  }

  public deleteExternalFile = async (_: Electron.IpcMainInvokeEvent, filePath: string): Promise<void> => {
    try {
      if (!filePath) return

      const nativePath = normalizeTrashPath(filePath)
      await assertOutsideManagedStorageMutation(nativePath)
      if (!fs.existsSync(nativePath)) {
        return
      }

      await this.trashOrRemove(nativePath)
      logger.debug(`External file moved to trash successfully: ${nativePath}`)
    } catch (error) {
      logger.error('Failed to delete external file:', error as Error)
      throw error
    }
  }

  public deleteExternalDir = async (_: Electron.IpcMainInvokeEvent, dirPath: string): Promise<void> => {
    try {
      if (!dirPath) return

      const nativePath = normalizeTrashPath(dirPath)
      await assertOutsideManagedStorageMutation(nativePath)
      if (!fs.existsSync(nativePath)) {
        return
      }

      await this.trashOrRemove(nativePath)
      logger.debug(`External directory moved to trash successfully: ${nativePath}`)
    } catch (error) {
      logger.error('Failed to delete external directory:', error as Error)
      throw error
    }
  }

  public moveFile = async (_: Electron.IpcMainInvokeEvent, filePath: string, newPath: string): Promise<void> => {
    try {
      await assertOutsideManagedStorageMutation(filePath, newPath)
      if (!fs.existsSync(filePath)) {
        throw new Error(`Source file does not exist: ${filePath}`)
      }

      // 确保目标目录存在
      const destDir = path.dirname(newPath)
      if (!fs.existsSync(destDir)) {
        await fs.promises.mkdir(destDir, { recursive: true })
      }

      // 移动文件
      await fs.promises.rename(filePath, newPath)
      logger.debug(`File moved successfully: ${filePath} to ${newPath}`)
    } catch (error) {
      logger.error('Move file failed:', error as Error)
      throw error
    }
  }

  public moveDir = async (_: Electron.IpcMainInvokeEvent, dirPath: string, newDirPath: string): Promise<void> => {
    try {
      await assertOutsideManagedStorageMutation(dirPath, newDirPath)
      if (!fs.existsSync(dirPath)) {
        throw new Error(`Source directory does not exist: ${dirPath}`)
      }

      // 确保目标父目录存在
      const parentDir = path.dirname(newDirPath)
      if (!fs.existsSync(parentDir)) {
        await fs.promises.mkdir(parentDir, { recursive: true })
      }

      // 移动目录
      await fs.promises.rename(dirPath, newDirPath)
      logger.debug(`Directory moved successfully: ${dirPath} to ${newDirPath}`)
    } catch (error) {
      logger.error('Move directory failed:', error as Error)
      throw error
    }
  }

  public renameFile = async (_: Electron.IpcMainInvokeEvent, filePath: string, newName: string): Promise<void> => {
    try {
      if (!fs.existsSync(filePath)) {
        throw new Error(`Source file does not exist: ${filePath}`)
      }

      const dirPath = path.dirname(filePath)
      const newFilePath = path.join(dirPath, newName + '.md')
      await assertOutsideManagedStorageMutation(filePath, newFilePath)

      // 如果目标文件已存在，抛出错误
      if (fs.existsSync(newFilePath)) {
        throw new Error(`Target file already exists: ${newFilePath}`)
      }

      // 重命名文件
      await fs.promises.rename(filePath, newFilePath)
      logger.debug(`File renamed successfully: ${filePath} to ${newFilePath}`)
    } catch (error) {
      logger.error('Rename file failed:', error as Error)
      throw error
    }
  }

  public renameDir = async (_: Electron.IpcMainInvokeEvent, dirPath: string, newName: string): Promise<void> => {
    try {
      if (!fs.existsSync(dirPath)) {
        throw new Error(`Source directory does not exist: ${dirPath}`)
      }

      const parentDir = path.dirname(dirPath)
      const newDirPath = path.join(parentDir, newName)
      await assertOutsideManagedStorageMutation(dirPath, newDirPath)

      // 如果目标目录已存在，抛出错误
      if (fs.existsSync(newDirPath)) {
        throw new Error(`Target directory already exists: ${newDirPath}`)
      }

      // 重命名目录
      await fs.promises.rename(dirPath, newDirPath)
      logger.debug(`Directory renamed successfully: ${dirPath} to ${newDirPath}`)
    } catch (error) {
      logger.error('Rename directory failed:', error as Error)
      throw error
    }
  }

  /**
   * Core file reading logic that handles both documents and text files.
   *
   * @private
   * @param filePath - Full path to the file
   * @param detectEncoding - Whether to auto-detect text file encoding
   * @returns Promise resolving to the extracted text content
   * @throws Error if file reading fails
   */
  private async readFileCore(filePath: string, detectEncoding: boolean = false): Promise<string> {
    const fileExtension = path.extname(filePath).toLowerCase()

    if (documentExts.includes(fileExtension)) {
      try {
        if (fileExtension === '.doc') {
          // Awaited, so a failure reaches the catch below like every other
          // document read here; returning the promise would settle it outside.
          return await extractLegacyDocText(filePath)
        }

        // Delayed loading: officeparser (and the pdf stack it drags in) stays out of the boot path.
        const { default: officeParser } = await import('officeparser')
        const data = await officeParser.parseOfficeAsync(filePath)
        return data
      } catch (error) {
        logger.error('Failed to read document file:', error as Error)
        throw error
      }
    }

    try {
      if (detectEncoding) {
        return readTextFileWithAutoEncoding(filePath)
      } else {
        return await fs.promises.readFile(filePath, 'utf-8')
      }
    } catch (error) {
      logger.error('Failed to read text file:', error as Error)
      throw new Error(`Failed to read file: ${filePath}.`)
    }
  }

  /**
   * Reads and extracts content from an external file path.
   *
   * Similar to readFile, but operates on external file paths instead of stored files.
   * Supports the same file formats including complex documents and text files.
   *
   * @param _ - Electron IPC invoke event (unused)
   * @param filePath - Absolute path to the external file
   * @param detectEncoding - Whether to auto-detect text file encoding (default: false)
   * @returns Promise resolving to the extracted text content of the file
   * @throws Error if file does not exist or reading fails
   *
   * @example
   * // Read an external DOCX file
   * const content = await readExternalFile(event, "/path/to/document.docx");
   *
   * @example
   * // Read an external text file with encoding detection
   * const content = await readExternalFile(event, "/path/to/text.txt", true);
   */
  public readExternalFile = async (
    _: Electron.IpcMainInvokeEvent,
    filePath: string,
    detectEncoding: boolean = false
  ): Promise<string> => {
    if (!fs.existsSync(filePath)) {
      throw new Error(`File does not exist: ${filePath}`)
    }

    return this.readFileCore(filePath, detectEncoding)
  }

  public createTempFile = async (_: Electron.IpcMainInvokeEvent, fileName: string): Promise<string> => {
    // `fileName` is renderer-supplied; basename it so a value like `../../evil` can't escape tempDir.
    return path.join(this.tempDir, `temp_file_${uuidv4()}_${path.basename(fileName)}`)
  }

  public writeFile = async (
    _: Electron.IpcMainInvokeEvent,
    filePath: string,
    data: Uint8Array | string
  ): Promise<void> => {
    await assertOutsideManagedStorageMutation(filePath)
    await fs.promises.writeFile(filePath, data)
  }

  public mkdir = async (_: Electron.IpcMainInvokeEvent, dirPath: string): Promise<string> => {
    try {
      await assertOutsideManagedStorageMutation(dirPath)
      logger.debug(`Attempting to create directory: ${dirPath}`)
      await fs.promises.mkdir(dirPath, { recursive: true })
      return dirPath
    } catch (error) {
      logger.error('Failed to create directory:', error as Error)
      throw new Error(`Failed to create directory: ${dirPath}. Error: ${(error as Error).message}`)
    }
  }

  public binaryImage = async (_: Electron.IpcMainInvokeEvent, id: string): Promise<{ data: Buffer; mime: string }> => {
    const filePath = this.resolveStoredPath(id)
    const data = await fs.promises.readFile(filePath)
    const mime = `image/${path.extname(filePath).slice(1)}`
    return { data, mime }
  }

  public open = async (
    _: Electron.IpcMainInvokeEvent,
    options: OpenDialogOptions
  ): Promise<{ fileName: string; filePath: string; content?: Buffer; size: number } | null> => {
    try {
      const result: OpenDialogReturnValue = await dialog.showOpenDialog({
        title: t('dialog.open_file'),
        properties: ['openFile'],
        filters: [{ name: t('dialog.all_files'), extensions: ['*'] }],
        ...options
      })

      if (!result.canceled && result.filePaths.length > 0) {
        const filePath = result.filePaths[0]
        const fileName = filePath.split('/').pop() || ''
        const stats = await fs.promises.stat(filePath)

        // If the file is less than 2GB, read the content
        if (stats.size < 2 * 1024 * 1024 * 1024) {
          const content = await readFile(filePath)
          return { fileName, filePath, content, size: stats.size }
        }

        // For large files, only return file information, do not read content
        return { fileName, filePath, size: stats.size }
      }

      return null
    } catch (err) {
      logger.error('[IPC - Error] An error occurred opening the file:', err as Error)
      return null
    }
  }

  public save = async (
    event: Electron.IpcMainInvokeEvent,
    fileName: string,
    content: string,
    options?: SaveDialogOptions
  ): Promise<string | null> => {
    try {
      const dialogOptions: SaveDialogOptions = {
        title: t('dialog.save_file'),
        defaultPath: fileName,
        ...options
      }
      const parent = resolveSaveDialogParent(event)
      const result: SaveDialogReturnValue = parent
        ? await dialog.showSaveDialog(parent, dialogOptions)
        : await dialog.showSaveDialog(dialogOptions)

      if (result.canceled || !result.filePath) {
        return null
      }

      await assertOutsideManagedStorageMutation(result.filePath)
      writeFileSync(result.filePath, content, { encoding: 'utf-8' })

      return result.filePath
    } catch (err: any) {
      logger.error('[IPC - Error] An error occurred saving the file:', err as Error)
      return Promise.reject('An error occurred saving the file: ' + err?.message)
    }
  }

  public saveImage = async (event: Electron.IpcMainInvokeEvent, name: string, data: string): Promise<boolean> => {
    try {
      const dialogOptions: SaveDialogOptions = {
        defaultPath: `${name}.png`,
        filters: [{ name: t('dialog.png_image'), extensions: ['png'] }]
      }
      const parent = resolveSaveDialogParent(event)
      const result: SaveDialogReturnValue = parent
        ? await dialog.showSaveDialog(parent, dialogOptions)
        : await dialog.showSaveDialog(dialogOptions)

      if (!result.canceled && result.filePath) {
        await assertOutsideManagedStorageMutation(result.filePath)
        const parseResult = parseDataUrl(data)
        await fs.promises.writeFile(result.filePath, parseResult?.data ?? data, 'base64')
        return true
      }
    } catch (error) {
      logger.error('[IPC - Error] An error occurred saving the image:', error as Error)
    }
    return false
  }

  public selectFolder = async (_: Electron.IpcMainInvokeEvent, options: OpenDialogOptions): Promise<string | null> => {
    try {
      const result: OpenDialogReturnValue = await dialog.showOpenDialog({
        title: t('dialog.select_folder'),
        properties: ['openDirectory'],
        ...options
      })

      if (!result.canceled && result.filePaths.length > 0) {
        return result.filePaths[0]
      }

      return null
    } catch (err) {
      logger.error('[IPC - Error] An error occurred selecting the folder:', err as Error)
      return null
    }
  }
}

export const fileStorage = new FileStorage()
