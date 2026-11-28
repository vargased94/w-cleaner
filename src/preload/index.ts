import { contextBridge, ipcRenderer } from 'electron'
import type { IpcRendererEvent } from 'electron'
import { progressChannel, type FileScanProgress, type FileScanResult } from '../shared/progress'
import type { StorageProgress, StorageSummary } from '../shared/storage'
import type { RecycleBinContents, RecycleBinProgress } from '../shared/recycle-bin'

let requestId = 0

async function invokeWithProgress<Result, Progress>(
  channel: string, report?: (progress: Progress) => void, ...args: unknown[]
): Promise<Result> {
  const id = ++requestId
  const listener = (_event: IpcRendererEvent, responseId: number, progress: Progress) => {
    if (responseId === id) report?.(progress)
  }
  if (report) ipcRenderer.on(progressChannel, listener)
  try {
    return await ipcRenderer.invoke(channel, id, ...args)
  } finally {
    if (report) ipcRenderer.removeListener(progressChannel, listener)
  }
}

const api = {
  scanTemp: (report?: (progress: FileScanProgress) => void) =>
    invokeWithProgress<FileScanResult, FileScanProgress>('cleanup:scan-temp', report),
  scanLargeFiles: (report?: (progress: FileScanProgress) => void) =>
    invokeWithProgress<FileScanResult, FileScanProgress>('cleanup:scan-large', report),
  readStorageCapacity: () => ipcRenderer.invoke('storage:capacity'),
  readSavedStorage: () => ipcRenderer.invoke('storage:saved'),
  readSavedFiles: () => ipcRenderer.invoke('cleanup:saved-files'),
  readSavedRecycleBin: () => ipcRenderer.invoke('recycle-bin:saved'),
  readWindowsAllocation: () => ipcRenderer.invoke('storage:windows-allocation'),
  readStorage: (refresh: boolean, report?: (progress: StorageProgress) => void) =>
    invokeWithProgress<StorageSummary, StorageProgress>('storage:read', report, refresh),
  listRecycleBinItems: (report?: (progress: RecycleBinProgress) => void) =>
    invokeWithProgress<RecycleBinContents, RecycleBinProgress>('recycle-bin:list', report),
  emptyRecycleBin: () => ipcRenderer.invoke('recycle-bin:empty'),
  trashLargeFiles: (ids: string[]) => ipcRenderer.invoke('cleanup:trash-large', ids),
  deleteTempFiles: (ids: string[]) => ipcRenderer.invoke('cleanup:delete-temp', ids)
}

contextBridge.exposeInMainWorld('cleaner', api)
