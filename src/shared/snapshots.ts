import type { FileScanResult } from './progress'
import type { RecycleBinContents } from './recycle-bin'
import type { StorageSummary } from './storage'

export type SavedView<T> = { data: T; savedAt: number }

export type SavedFiles = {
  temp?: SavedView<FileScanResult>
  large?: SavedView<FileScanResult>
}

export type SavedReadings = {
  storage: StorageSummary
  temp: FileScanResult
  large: FileScanResult
  recycleBin: RecycleBinContents
}
