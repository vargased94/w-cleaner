import { app, BrowserWindow, dialog, ipcMain, nativeTheme, shell } from 'electron'
import { randomUUID } from 'node:crypto'
import { lstat, readdir, realpath, rm } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { invalidateStorage, readSavedStorage, readStorage, readStorageCapacity, recordWindowsAllocation } from './storage'
import { registerRecycleBinHandlers } from './recycle-bin'
import { readWindowsAllocation } from './windows-allocation'
import { progressReporter } from './progress'
import { openDirectoryReader, type DirectoryEntry } from './directory-metadata'
import { readSnapshot, saveSnapshot } from './snapshot-store'
import type { FileScanProgress, FileScanResult, ScanEntry } from '../shared/progress'
import type { StorageProgress } from '../shared/storage'
import type { SavedView } from '../shared/snapshots'
import { APP_NAME } from '../shared/branding'
import appIcon from '../renderer/src/assets/w-cleaner.ico?asset'

const currentDir = path.dirname(fileURLToPath(import.meta.url))
const SCAN_MAX_ITEMS = 5000
const OLD_FILE_AGE_MS = 24 * 60 * 60 * 1000
const scanCache = new Map<string, {
  filePath: string
  root: string
  kind: 'temp' | 'large'
  size: number
  modifiedAt: number
  createdAt: number
  ino: number
  dev: number
}>()
let trashInProgress = false
let allocationInProgress = false
const fileReadings: Partial<Record<ScanEntry['kind'], SavedView<FileScanResult>>> = {}

async function forgetRemovedFiles(kind: ScanEntry['kind'], ids: string[]) {
  const reading = fileReadings[kind]
  if (!reading || !ids.length) return
  const removed = new Set(ids)
  const data = { ...reading.data, files: reading.data.files.filter(({ id }) => !removed.has(id)) }
  fileReadings[kind] = { ...reading, data }
  await saveSnapshot(kind, data, reading.savedAt)
}

function createWindow(): void {
  const window = new BrowserWindow({
    width: 1180,
    height: 780,
    minWidth: 900,
    minHeight: 640,
    backgroundColor: '#10111a',
    title: APP_NAME,
    icon: appIcon,
    webPreferences: {
      preload: path.join(currentDir, '../preload/index.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true
    }
  })
  window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  window.webContents.on('will-navigate', (event) => event.preventDefault())

  if (process.env.ELECTRON_RENDERER_URL) {
    void window.loadURL(process.env.ELECTRON_RENDERER_URL)
  } else {
    void window.loadFile(path.join(currentDir, '../renderer/index.html'))
  }
}

async function getSafeTempRoot(): Promise<string> {
  const tempRoot = process.env.TEMP
  if (!tempRoot) throw new Error('Windows no indicó una carpeta temporal de usuario.')
  const resolved = path.resolve(tempRoot)
  const userProfile = path.resolve(app.getPath('home'))
  if (!resolved.toLowerCase().startsWith(userProfile.toLowerCase() + path.sep)) {
    throw new Error('La carpeta temporal no pertenece al perfil del usuario.')
  }
  return resolved
}

async function walkFiles(
  root: string,
  kind: ScanEntry['kind'],
  remaining: number,
  candidateCache: typeof scanCache,
  reader: ReturnType<typeof openDirectoryReader>,
  onInspected: (entry?: ScanEntry) => void
): Promise<boolean> {
  try {
    const rootInfo = await lstat(root)
    if (!rootInfo.isDirectory() || rootInfo.isSymbolicLink()) return false
  } catch {
    return false
  }
  const cutoff = Date.now() - OLD_FILE_AGE_MS
  const queue = [root]
  const minimumSize = 250 * 1024 * 1024
  let visited = 0

  while (queue.length && remaining > 0 && visited < 100_000) {
    const directory = queue.pop()!
    let children: { name: string; directory: boolean; metadata?: DirectoryEntry }[]
    try {
      const info = await lstat(directory)
      if (!info.isDirectory() || info.isSymbolicLink()) continue
      const native = await reader.read(directory)
      children = native
        ? native.map((metadata) => ({ name: metadata.name, directory: metadata.directory, metadata }))
        : (await readdir(directory, { withFileTypes: true }))
          .map((child) => ({ name: child.name, directory: child.isDirectory() }))
    } catch {
      continue
    }
    for (const child of children) {
      if (remaining === 0 || visited >= 100_000) break
      visited += 1
      const fullPath = path.join(directory, child.name)
      let entry: ScanEntry | undefined
      try {
        if (child.metadata) {
          if (child.directory) {
            queue.push(fullPath)
            continue
          }
          if (!child.metadata.reparse) {
            if (kind === 'temp' && child.metadata.modifiedAt > cutoff) continue
            if (kind === 'large' && child.metadata.size < minimumSize) continue
          }
        }
        // Match candidates against a fresh stat before they become actionable.
        const info = await lstat(fullPath)
        if (info.isSymbolicLink()) continue
        if (child.directory && info.isDirectory()) {
          queue.push(fullPath)
          continue
        }
        if (!info.isFile()) continue
        if (kind === 'temp' && info.mtimeMs > cutoff) continue
        if (kind === 'large' && info.size < minimumSize) continue
        const id = randomUUID()
        candidateCache.set(id, {
          filePath: fullPath,
          root,
          kind,
          size: info.size,
          modifiedAt: info.mtimeMs,
          createdAt: info.birthtimeMs,
          ino: info.ino,
          dev: info.dev
        })
        entry = {
          id,
          name: child.name,
          location: kind === 'large' ? path.relative(path.dirname(root), fullPath) : path.relative(root, fullPath),
          size: info.size,
          modifiedAt: info.mtime.toISOString(),
          kind
        }
        remaining--
      } catch {
        // Los elementos que Windows no permite leer se omiten.
      } finally {
        onInspected(entry)
      }
    }
  }
  return remaining === 0 || visited >= 100_000
}

async function isSafeRegularFile(root: string, candidate: string): Promise<boolean> {
  const relative = path.relative(root, candidate)
  if (!relative || relative === '..' || relative.startsWith('..' + path.sep) || path.isAbsolute(relative)) return false
  let current = candidate
  while (current !== root) {
    const info = await lstat(current)
    if (info.isSymbolicLink()) return false
    current = path.dirname(current)
    if (!current.toLowerCase().startsWith(root.toLowerCase()) && current !== root) return false
  }
  const rootInfo = await lstat(root)
  return rootInfo.isDirectory() && !rootInfo.isSymbolicLink()
}

async function scanFiles(kind: ScanEntry['kind'], roots: string[], report: (progress: FileScanProgress) => void): Promise<FileScanResult> {
  const reader = openDirectoryReader()
  try {
    return await collectFiles(kind, roots, report, reader)
  } finally {
    reader.close()
  }
}

async function collectFiles(
  kind: ScanEntry['kind'],
  roots: string[],
  report: (progress: FileScanProgress) => void,
  reader: ReturnType<typeof openDirectoryReader>
): Promise<FileScanResult> {
  const candidateCache: typeof scanCache = new Map()
  const files: ScanEntry[] = []
  let inspected = 0
  let truncated = false

  for (const root of roots) {
    const folder = kind === 'temp' ? '%TEMP%' : path.basename(root)
    let nextUpdate = 0
    let batch: ScanEntry[] = []
    report({ files: [], inspected, folder })
    const limited = await walkFiles(root, kind, SCAN_MAX_ITEMS - files.length, candidateCache, reader, (entry) => {
      inspected++
      if (entry) {
        files.push(entry)
        batch.push(entry)
      }
      if (Date.now() >= nextUpdate) {
        report({ files: batch, inspected, folder })
        nextUpdate = Date.now() + 150
        batch = []
      }
    })
    report({ files: batch, inspected, folder })
    truncated ||= limited
    if (files.length >= SCAN_MAX_ITEMS) break
  }
  if (kind === 'large') files.sort((a, b) => b.size - a.size)
  for (const [id, item] of scanCache) if (item.kind === kind) scanCache.delete(id)
  for (const [id, item] of candidateCache) scanCache.set(id, item)
  const data = { files, truncated }
  const savedAt = Date.now()
  fileReadings[kind] = { data, savedAt }
  await saveSnapshot(kind, data, savedAt)
  return data
}

ipcMain.handle('cleanup:scan-temp', async (event, id: unknown) =>
  scanFiles('temp', [await getSafeTempRoot()], progressReporter(event, id)))

ipcMain.handle('cleanup:scan-large', async (event, id: unknown) => {
  const uniqueRoots = [...new Set((['desktop', 'downloads', 'documents', 'videos'] as const).map((name) => app.getPath(name)))]
  return scanFiles('large', uniqueRoots, progressReporter(event, id))
})

ipcMain.handle('storage:capacity', () => readStorageCapacity())
ipcMain.handle('storage:saved', () => readSavedStorage())
ipcMain.handle('cleanup:saved-files', async () => {
  const [temp, large] = await Promise.all([readSnapshot('temp'), readSnapshot('large')])
  return { temp, large }
})
ipcMain.handle('storage:read', (event, id: unknown, refresh: unknown) =>
  readStorage(refresh === true, progressReporter<StorageProgress>(event, id)))

ipcMain.handle('storage:windows-allocation', async (event) => {
  if (allocationInProgress || event.senderFrame !== event.sender.mainFrame) return null
  allocationInProgress = true
  try {
    const { drive } = await readStorageCapacity()
    const allocation = await readWindowsAllocation(drive)
    if (!allocation) return null
    if (allocation.ntfsMetadata === null && allocation.shadowCopies === null) {
      throw new Error('Windows no devolvió cifras utilizables para NTFS ni copias de sombra.')
    }
    return await recordWindowsAllocation(allocation) ?? await readStorage(false, () => {})
  } finally {
    allocationInProgress = false
  }
})

ipcMain.handle('cleanup:trash-large', async (event, ids: unknown) => {
  const window = BrowserWindow.fromWebContents(event.sender)
  if (!window || event.senderFrame !== event.sender.mainFrame || trashInProgress ||
      !Array.isArray(ids) || ids.length > SCAN_MAX_ITEMS || !ids.every((id) => typeof id === 'string')) {
    throw new Error('La selección no es válida.')
  }
  const selected = [...new Set<string>(ids)]
  const movedIds: string[] = []
  if (!selected.length) return { movedIds, skipped: 0 }
  trashInProgress = true

  try {
    const { response } = await dialog.showMessageBox(window, {
      type: 'warning',
      title: 'Enviar a la Papelera',
      message: `¿Enviar ${selected.length} archivos a la Papelera?`,
      detail: 'Podrás restaurarlos desde la Papelera. Para recuperar espacio, tendrás que vaciarla.',
      buttons: ['Cancelar', 'Enviar a la Papelera'],
      defaultId: 0,
      cancelId: 0
    })
    if (response !== 1) return { movedIds, skipped: 0 }

    for (const id of selected) {
      const entry = scanCache.get(id)
      if (!entry || entry.kind !== 'large') continue
      const { filePath, root } = entry

      try {
        if (!await isSafeRegularFile(root, filePath)) continue
        const canonical = await realpath(filePath)
        if (canonical.toLowerCase() !== filePath.toLowerCase()) continue
        const info = await lstat(filePath)
        if (!info.isFile() || info.isSymbolicLink() || info.size !== entry.size || info.mtimeMs !== entry.modifiedAt ||
            info.birthtimeMs !== entry.createdAt || info.ino !== entry.ino || info.dev !== entry.dev) continue

        await shell.trashItem(filePath)
        movedIds.push(id)
        scanCache.delete(id)
      } catch {
        // Windows puede rechazar archivos bloqueados o en unidades sin Papelera.
      }
    }
    if (movedIds.length) {
      invalidateStorage()
      await forgetRemovedFiles('large', movedIds)
    }
    return { movedIds, skipped: selected.length - movedIds.length }
  } finally {
    trashInProgress = false
  }
})

ipcMain.handle('cleanup:delete-temp', async (_event, ids: unknown) => {
  if (!Array.isArray(ids) || ids.length > SCAN_MAX_ITEMS) throw new Error('Selección no válida.')
  const root = await getSafeTempRoot()
  const deletedIds: string[] = []
  let bytesFreed = 0
  let skipped = 0
  for (const id of ids) {
    if (typeof id !== 'string') { skipped += 1; continue }
    const record = scanCache.get(id)
    if (!record || record.kind !== 'temp') { skipped += 1; continue }
    const resolved = path.resolve(record.filePath)
    if (!resolved.toLowerCase().startsWith(root.toLowerCase() + path.sep)) { skipped += 1; continue }
    try {
      if (!await isSafeRegularFile(root, resolved)) { skipped += 1; continue }
      const info = await lstat(resolved)
      if (!info.isFile() || info.isSymbolicLink() || info.mtimeMs > Date.now() - OLD_FILE_AGE_MS || info.size !== record.size || info.mtimeMs !== record.modifiedAt) { skipped += 1; continue }
      await rm(resolved)
      deletedIds.push(id)
      bytesFreed += info.size
      scanCache.delete(id)
    } catch {
      skipped += 1
    }
  }
  if (deletedIds.length) {
    invalidateStorage()
    await forgetRemovedFiles('temp', deletedIds)
  }
  return { deletedIds, bytesFreed, skipped }
})

// Keep the existing profile location when changing the display name.
const profileDirectory = app.getPath('userData')
app.setName(APP_NAME)
app.setPath('userData', profileDirectory)

app.whenReady().then(() => {
  nativeTheme.themeSource = 'dark'
  registerRecycleBinHandlers(invalidateStorage)
  createWindow()
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow()
  })
})

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit()
})
