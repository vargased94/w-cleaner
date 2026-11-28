import type { StorageCapacity, StorageProgress, StorageSummary } from '../../shared/storage'
import type { RecycleBinContents, RecycleBinProgress } from '../../shared/recycle-bin'
import type { FileScanProgress, FileScanResult } from '../../shared/progress'
import type { SavedFiles, SavedView } from '../../shared/snapshots'

declare global {
  interface Window {
    cleaner: {
      scanTemp: (report?: (progress: FileScanProgress) => void) => Promise<FileScanResult>
      scanLargeFiles: (report?: (progress: FileScanProgress) => void) => Promise<FileScanResult>
      readStorageCapacity: () => Promise<StorageCapacity>
      readSavedStorage: () => Promise<SavedView<StorageSummary> | undefined>
      readSavedFiles: () => Promise<SavedFiles>
      readSavedRecycleBin: () => Promise<SavedView<RecycleBinContents> | undefined>
      readWindowsAllocation: () => Promise<StorageSummary | null>
      readStorage: (refresh: boolean, report?: (progress: StorageProgress) => void) => Promise<StorageSummary>
      listRecycleBinItems: (report?: (progress: RecycleBinProgress) => void) => Promise<RecycleBinContents>
      emptyRecycleBin: () => Promise<number | null>
      trashLargeFiles: (ids: string[]) => Promise<{ movedIds: string[]; skipped: number }>
      deleteTempFiles: (ids: string[]) => Promise<{ deletedIds: string[]; bytesFreed: number; skipped: number }>
    }
  }
}
