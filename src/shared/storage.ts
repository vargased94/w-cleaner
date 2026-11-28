export type StorageCategory =
  | 'documents'
  | 'pictures'
  | 'media'
  | 'downloads'
  | 'desktop'
  | 'windows'
  | 'recycleBin'
  | 'applications'
  | 'appData'
  | 'temporary'
  | 'profile'
  | 'driveFiles'
  | 'other'

export type StorageCapacity = {
  drive: string
  total: number
  used: number
  free: number
}

export type StorageSummary = StorageCapacity & {
  categories: { id: StorageCategory; bytes: number }[]
  partial: boolean
  sources: { location: string; bytes: number }[]
  gaps: { location: string; reason: 'protected' | 'unreadable' | 'limit' }[]
  windowsDetails: { label: string; bytes: number }[]
  allocation?: WindowsAllocation & { applied: boolean }
}

export type WindowsAllocation = {
  ntfsMetadata: number | null
  shadowCopies: number | null
}

export type StorageProgress = {
  summary: StorageSummary
  location: string
  inspected: number
}
