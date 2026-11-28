export type RecycleBinItem = {
  name: string
  originalLocation: string | null
  deletedAt: string | null
  isFolder: boolean
  size: number | null
}

export type RecycleBinContents = {
  total: number
  items: RecycleBinItem[]
}

export type RecycleBinProgress = {
  total: number
  items: RecycleBinItem[]
}
