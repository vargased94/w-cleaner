import { app } from 'electron'
import type { BigIntStats } from 'node:fs'
import { lstat, opendir, readdir, realpath, statfs } from 'node:fs/promises'
import path from 'node:path'
import type { StorageCapacity, StorageCategory, StorageProgress, StorageSummary, WindowsAllocation } from '../shared/storage'
import { readWindowsStorageExtras } from './recycle-bin'
import { openDirectoryReader, type DirectoryEntry } from './directory-metadata'
import { readSnapshot, saveSnapshot } from './snapshot-store'

const personalFolders = [
  ['downloads', 'downloads'],
  ['documents', 'documents'],
  ['pictures', 'pictures'],
  ['videos', 'media'],
  ['music', 'media'],
  ['desktop', 'desktop']
] as const
const defaultEntryLimit = 75_000
const metadataBatchSize = 32
const directoryBatchSize = 24
const cacheLifetime = 2 * 60 * 1000
const windowsFolders = ['Windows.old', '$WINDOWS.~BT', '$WINDOWS.~WS', '$WinREAgent', 'Recovery']
const windowsComponents = [
  ['Installer', 30_000],
  ['SoftwareDistribution', 30_000],
  ['System32', 220_000],
  ['WinSxS', 420_000]
] as const

let cached: { summary: StorageSummary; savedAt: number; expiresAt: number } | undefined
let inFlight: Promise<StorageSummary> | undefined
let storageGeneration = 0
let verifiedAllocation: { report: WindowsAllocation; expiresAt: number } | undefined
let reportLatest: StorageProgress | undefined
const subscribers = new Set<(progress: StorageProgress) => void>()

function systemDrive(): string {
  return path.parse(process.env.SystemRoot || app.getPath('home')).root
}

export async function readStorageCapacity(): Promise<StorageCapacity> {
  const drive = systemDrive()
  const stats = await statfs(drive)
  const total = stats.blocks * stats.bsize
  if (total <= 0) throw new Error('No se pudo leer la capacidad de la unidad.')
  const free = Math.min(total, stats.bavail * stats.bsize)
  return { drive: drive.replace(/\\$/, ''), total, used: total - free, free }
}

export function invalidateStorage(): void {
  storageGeneration++
  if (cached) cached.expiresAt = 0
  verifiedAllocation = undefined
}

function withVerifiedAllocation(summary: StorageSummary): StorageSummary {
  return verifiedAllocation && verifiedAllocation.expiresAt > Date.now()
    ? applyWindowsAllocation(summary, verifiedAllocation.report)
    : summary
}

export async function readSavedStorage() {
  const saved = await readSnapshot('storage')
  if (!saved || saved.data.drive.toLowerCase() !== systemDrive().replace(/\\$/, '').toLowerCase()) return
  if (!cached && !inFlight) {
    cached = { summary: withoutWindowsAllocation(saved.data), savedAt: saved.savedAt, expiresAt: 0 }
  }
  return saved
}

export async function recordWindowsAllocation(report: WindowsAllocation): Promise<StorageSummary | undefined> {
  verifiedAllocation = { report, expiresAt: Date.now() + cacheLifetime * 5 }
  if (!cached) return
  const enriched = withVerifiedAllocation(cached.summary)
  await saveSnapshot('storage', enriched, cached.savedAt)
  return enriched
}

export async function readStorage(refresh: boolean, report: (progress: StorageProgress) => void): Promise<StorageSummary> {
  if (inFlight) {
    const listeners = subscribers
    listeners.add(report)
    if (reportLatest) report(reportLatest)
    try {
      return withVerifiedAllocation(await inFlight)
    } finally {
      listeners.delete(report)
    }
  }
  if (!refresh && cached && cached.expiresAt > Date.now()) return withVerifiedAllocation(cached.summary)

  const generation = storageGeneration
  const listeners = subscribers
  listeners.add(report)
  const task = scanStorage((progress) => {
    reportLatest = progress
    for (const listener of listeners) listener(progress)
  }).then(async (summary) => {
    const savedAt = Date.now()
    cached = { summary, savedAt, expiresAt: generation === storageGeneration ? savedAt + cacheLifetime : 0 }
    await saveSnapshot('storage', withVerifiedAllocation(summary), savedAt)
    return summary
  }).finally(() => {
    if (inFlight === task) {
      inFlight = undefined
      reportLatest = undefined
    }
    listeners.delete(report)
  })
  inFlight = task
  return withVerifiedAllocation(await task)
}

function withoutWindowsAllocation(summary: StorageSummary): StorageSummary {
  const { allocation, ...base } = summary
  if (!allocation?.applied) return base
  const measured = (allocation.ntfsMetadata ?? 0) + (allocation.shadowCopies ?? 0)
  return {
    ...base,
    windowsDetails: base.windowsDetails.slice(0, 2),
    categories: base.categories.map(({ id, bytes }) => ({
      id, bytes: id === 'windows' ? Math.max(0, bytes - measured) : id === 'other' ? bytes + measured : bytes
    }))
  }
}

type StorageLocation = {
  directory: string | undefined
  category: StorageCategory
  limit?: number
}

function storageLocations(): StorageLocation[] {
  const env = process.env
  return [
    ...personalFolders.map(([folder, category]) => ({ directory: app.getPath(folder), category })),
    { directory: env.TEMP, category: 'temporary' },
    { directory: env.LOCALAPPDATA && path.join(env.LOCALAPPDATA, 'Programs'), category: 'applications' },
    { directory: env.ProgramW6432 ?? env.ProgramFiles, category: 'applications', limit: 300_000 },
    { directory: env['ProgramFiles(x86)'], category: 'applications', limit: 300_000 },
    { directory: env.APPDATA, category: 'appData' },
    { directory: env.LOCALAPPDATA, category: 'appData', limit: 260_000 },
    { directory: env.ProgramData, category: 'appData' },
    ...windowsComponents.map(([folder, limit]) => ({
      directory: env.SystemRoot && path.join(env.SystemRoot, folder),
      category: 'windows' as const,
      limit
    })),
    { directory: env.SystemRoot, category: 'windows', limit: 180_000 }
  ]
}

async function scanStorage(report: (progress: StorageProgress) => void): Promise<StorageSummary> {
  const reader = openDirectoryReader()
  try {
    return await collectStorage(report, reader)
  } finally {
    reader.close()
  }
}

async function collectStorage(
  report: (progress: StorageProgress) => void,
  reader: ReturnType<typeof openDirectoryReader>
): Promise<StorageSummary> {
  const drive = systemDrive()
  const [volume, initialCapacity] = await Promise.all([lstat(drive, { bigint: true }), readStorageCapacity()])
  const totals = new Map<StorageCategory, number>()
  const sources = new Map<string, number>()
  const gaps = new Map<string, StorageSummary['gaps'][number]['reason']>()
  const visited = new Set<string>()
  let systemFiles = 0
  let partial = false
  let inspected = 0
  let locationLabel = drive
  let nextUpdate = 0
  const windowsExtras = readWindowsStorageExtras().then((extras) => {
    systemFiles = extras.systemFiles
    if (extras.recycleBin !== null) totals.set('recycleBin', extras.recycleBin)
    partial ||= extras.partial
    publish(true)
  }).catch(() => { partial = true })

  function summarize(capacity: StorageCapacity): StorageSummary {
    const { used } = capacity
    const amounts = new Map(totals)
    const windowsFiles = (amounts.get('windows') ?? 0)
    amounts.set('windows', windowsFiles + systemFiles)
    const classified = [...amounts.values()].reduce((sum, bytes) => sum + bytes, 0)
    const scale = classified > used ? used / classified : 1
    const categories = [...amounts].map(([id, bytes]) => ({ id, bytes: Math.floor(bytes * scale) }))
    categories.push({ id: 'other', bytes: used - categories.reduce((sum, category) => sum + category.bytes, 0) })
    const largest = [...sources].sort((a, b) => b[1] - a[1]).slice(0, 8)
    return {
      ...capacity, categories, partial: partial || scale < 1,
      windowsDetails: [
        { label: 'Archivos de Windows', bytes: Math.floor(windowsFiles * scale) },
        { label: 'Memoria virtual e hibernación', bytes: Math.floor(systemFiles * scale) }
      ],
      sources: largest.map(([location, bytes]) => ({ location, bytes: Math.floor(bytes * scale) })),
      gaps: [...gaps].sort(([a], [b]) => a.length - b.length).slice(0, 12)
        .map(([location, reason]) => ({ location, reason }))
    }
  }

  function publish(force = false) {
    if (!force && Date.now() < nextUpdate) return
    nextUpdate = Date.now() + 250
    report({ summary: summarize(initialCapacity), location: locationLabel, inspected })
  }

  function account(category: StorageCategory, file: BigIntStats, source?: string) {
    if (!file.isFile() || file.dev !== volume.dev) return
    const id = file.nlink > 1n && file.ino ? file.ino.toString(16) : undefined
    accountBytes(category, Number(file.size), Number(file.blocks * 512n), source, id)
  }

  function accountBytes(category: StorageCategory, size: number, allocated: number, source?: string, fileId?: string) {
    if (fileId) {
      const key = `file:${fileId}`
      if (visited.has(key)) return
      visited.add(key)
    }
    // Some providers return invalid allocation sizes.
    const maxAllocation = Math.ceil(size / 65_536) * 65_536
    const bytes = Number.isSafeInteger(allocated) && allocated >= 0 && allocated <= maxAllocation
      ? allocated
      : size
    totals.set(category, (totals.get(category) ?? 0) + bytes)
    if (source && bytes) sources.set(source, (sources.get(source) ?? 0) + bytes)
  }

  async function accountBatch(category: StorageCategory, files: string[], source?: string) {
    const metadata = await Promise.allSettled(files.map((file) => lstat(file, { bigint: true })))
    for (const result of metadata) {
      if (result.status === 'fulfilled') account(category, result.value, source)
      else if ((result.reason as NodeJS.ErrnoException).code !== 'ENOENT') partial = true
    }
    publish()
  }

  async function scanLocation({ directory: location, category, limit = defaultEntryLimit }: StorageLocation) {
    if (!location || !path.isAbsolute(location)) return
    const directory = await realpath(location).catch(() => null)
    if (!directory || directory.toLowerCase() === drive.toLowerCase() ||
        path.parse(directory).root.toLowerCase() !== drive.toLowerCase() || visited.has(directory.toLowerCase())) return
    const source = category === 'profile' || category === 'driveFiles' || category === 'windows' ? directory : undefined
    locationLabel = directory
    publish(true)
    const pending = [directory]
    let entries = 0

    async function collectDirectory(current: string, native: DirectoryEntry[] | undefined) {
      if (native) {
        const specialFiles: string[] = []
        for (const child of native) {
          if (entries === limit) break
          entries++
          inspected++
          if (child.directory) pending.push(path.join(current, child.name))
          else if (child.reparse) specialFiles.push(path.join(current, child.name))
          else accountBytes(category, child.size, child.allocated, source, child.fileId)
        }
        for (let index = 0; index < specialFiles.length; index += metadataBatchSize) {
          await accountBatch(category, specialFiles.slice(index, index + metadataBatchSize), source)
        }
      } else {
        const children = await opendir(current)
        const batch: string[] = []
        for await (const child of children) {
          if (entries === limit) break
          entries++
          inspected++
          const candidate = path.join(current, child.name)
          if (child.isDirectory()) {
            pending.push(candidate)
          } else if (child.isFile()) {
            batch.push(candidate)
            if (batch.length === metadataBatchSize) {
              await accountBatch(category, batch, source)
              batch.length = 0
            }
          }
        }
        if (batch.length) await accountBatch(category, batch, source)
      }
      publish()
    }

    while (pending.length && entries < limit) {
      const directories = pending.splice(-directoryBatchSize).reverse()
        .filter((current) => !visited.has(current.toLowerCase()))
      const listings = await Promise.allSettled(directories.map(async (current) => {
        const info = await lstat(current, { bigint: true })
        if (!info.isDirectory() || info.isSymbolicLink() || info.dev !== volume.dev) return
        return { native: await reader.read(current) }
      }))
      for (const [index, listing] of listings.entries()) {
        const current = directories[index]
        try {
          if (entries === limit) break
          visited.add(current.toLowerCase())
          if (listing.status === 'rejected') throw listing.reason
          if (listing.value) await collectDirectory(current, listing.value.native)
        } catch (error) {
          partial = true
          const code = (error as NodeJS.ErrnoException).code
          if (gaps.size < 40 && code !== 'ENOENT') {
            gaps.set(current, code === 'EPERM' || code === 'EACCES' ? 'protected' : 'unreadable')
          }
        }
      }
    }
    if (entries === limit) {
      partial = true
      gaps.set(directory, 'limit')
    }
    publish(true)
  }

  async function scanRemaining(parent: string, category: 'profile' | 'driveFiles', excluded: Set<string>) {
    const root = await realpath(parent).catch(() => null)
    if (!root || path.parse(root).root.toLowerCase() !== drive.toLowerCase()) return
    const children = await readdir(root, { withFileTypes: true }).catch((error: NodeJS.ErrnoException) => {
      partial = true
      gaps.set(root, error.code === 'EPERM' || error.code === 'EACCES' ? 'protected' : 'unreadable')
      return []
    })
    for (const child of children) {
      if (excluded.has(child.name.toLowerCase()) || child.isSymbolicLink()) continue
      const location = path.join(root, child.name)
      if (child.isDirectory()) {
        await scanLocation({ directory: location, category, limit: 100_000 })
      } else if (child.isFile()) {
        inspected++
        await accountBatch(category, [location], location)
      }
    }
  }

  for (const location of storageLocations()) await scanLocation(location)
  for (const folder of windowsFolders) {
    await scanLocation({ directory: path.join(drive, folder), category: 'windows', limit: 80_000 })
  }
  const home = app.getPath('home')
  if (path.relative(drive, home)) await scanRemaining(home, 'profile', new Set(['appdata']))
  const users = path.join(drive, 'Users')
  const ownProfile = path.relative(users, home).split(path.sep)[0].toLowerCase()
  await scanRemaining(users, 'driveFiles', new Set([ownProfile]))
  const profileContainer = path.relative(drive, home).split(path.sep)[0].toLowerCase()
  const systemInformation = path.join(drive, 'System Volume Information')
  if (await lstat(systemInformation).then((info) => info.isDirectory()).catch(() => false)) {
    partial = true
    gaps.set(systemInformation, 'protected')
  }
  await scanRemaining(drive, 'driveFiles', new Set([
    '$recycle.bin', 'system volume information', 'users', profileContainer,
    'pagefile.sys', 'swapfile.sys', 'hiberfil.sys', ...windowsFolders.map((folder) => folder.toLowerCase())
  ]))

  await windowsExtras
  return summarize(await readStorageCapacity())
}

function applyWindowsAllocation(summary: StorageSummary, allocation: WindowsAllocation): StorageSummary {
  const additional = [
    { label: 'Metadatos de NTFS', bytes: allocation.ntfsMetadata ?? 0 },
    { label: 'Espacio asignado a copias de sombra', bytes: allocation.shadowCopies ?? 0 }
  ].filter(({ bytes }) => bytes > 0)
  const measured = additional.reduce((total, { bytes }) => total + bytes, 0)
  const remaining = summary.categories.find(({ id }) => id === 'other')?.bytes ?? 0
  if (measured > remaining) return { ...summary, allocation: { ...allocation, applied: false } }
  return {
    ...summary,
    allocation: { ...allocation, applied: true },
    windowsDetails: [...summary.windowsDetails, ...additional],
    categories: summary.categories.map(({ id, bytes }) => ({
      id, bytes: id === 'windows' ? bytes + measured : id === 'other' ? bytes - measured : bytes
    }))
  }
}
