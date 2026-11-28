export const progressChannel = 'cleaner:progress'

export type ScanEntry = {
  id: string
  name: string
  location: string
  size: number
  modifiedAt: string
  kind: 'temp' | 'large'
}

export type FileScanProgress = {
  files: ScanEntry[]
  inspected: number
  folder: string
}

export type FileScanResult = { files: ScanEntry[]; truncated: boolean }
