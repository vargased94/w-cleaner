import { app } from 'electron'
import { randomUUID } from 'node:crypto'
import { mkdir, readFile, rename, stat, unlink, writeFile } from 'node:fs/promises'
import path from 'node:path'
import type { SavedReadings, SavedView } from '../shared/snapshots'

type Key = keyof SavedReadings
type RecordValue = Record<string, unknown>
const version = 1
const maxBytes = 16 * 1024 * 1024
const writes = new Map<Key, Promise<void>>()

function directory(): string {
  const local = process.env.LOCALAPPDATA
  return local && path.isAbsolute(local)
    ? path.join(local, 'Limpia PC', 'readings')
    : path.join(app.getPath('userData'), 'readings')
}

function record(value: unknown): value is RecordValue {
  return !!value && typeof value === 'object' && !Array.isArray(value)
}

function text(value: unknown): value is string {
  return typeof value === 'string'
}

function amount(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
}

function date(value: unknown): value is string {
  return text(value) && Number.isFinite(Date.parse(value))
}

function list(value: unknown, limit: number, check: (item: unknown) => boolean): boolean {
  return Array.isArray(value) && value.length <= limit && value.every(check)
}

const categories = new Set([
  'documents', 'pictures', 'media', 'downloads', 'desktop', 'windows', 'recycleBin',
  'applications', 'appData', 'temporary', 'profile', 'driveFiles', 'other'
])

function valid(key: Key, data: unknown): boolean {
  if (!record(data)) return false
  if (key === 'temp' || key === 'large') {
    return typeof data.truncated === 'boolean' && list(data.files, 5000, (item) =>
      record(item) && text(item.id) && text(item.name) && text(item.location) &&
      amount(item.size) && date(item.modifiedAt) && item.kind === key)
  }
  if (key === 'recycleBin') {
    return amount(data.total) && Array.isArray(data.items) && data.items.length <= data.total &&
      list(data.items, 2000, (item) =>
        record(item) && text(item.name) && (item.originalLocation === null || text(item.originalLocation)) &&
        (item.deletedAt === null || date(item.deletedAt)) && typeof item.isFolder === 'boolean' &&
        (item.size === null || amount(item.size)))
  }
  const allocation = data.allocation
  return text(data.drive) && amount(data.total) && data.total > 0 &&
    amount(data.used) && amount(data.free) && data.used + data.free === data.total &&
    typeof data.partial === 'boolean' &&
    list(data.categories, categories.size, (item) =>
      record(item) && text(item.id) && categories.has(item.id) && amount(item.bytes)) &&
    list(data.sources, 8, (item) => record(item) && text(item.location) && amount(item.bytes)) &&
    list(data.gaps, 12, (item) => record(item) && text(item.location) &&
      (item.reason === 'protected' || item.reason === 'unreadable' || item.reason === 'limit')) &&
    list(data.windowsDetails, 4, (item) => record(item) && text(item.label) && amount(item.bytes)) &&
    (allocation === undefined || (record(allocation) && typeof allocation.applied === 'boolean' &&
      (allocation.ntfsMetadata === null || amount(allocation.ntfsMetadata)) &&
      (allocation.shadowCopies === null || amount(allocation.shadowCopies))))
}

export async function readSnapshot<K extends Key>(key: K): Promise<SavedView<SavedReadings[K]> | undefined> {
  try {
    const file = path.join(directory(), `${key}.json`)
    if ((await stat(file)).size > maxBytes) return
    const snapshot: unknown = JSON.parse(await readFile(file, 'utf8'))
    if (record(snapshot) && snapshot.version === version && amount(snapshot.savedAt) &&
        snapshot.savedAt <= 8_640_000_000_000_000 && valid(key, snapshot.data)) {
      return { savedAt: snapshot.savedAt, data: snapshot.data as SavedReadings[K] }
    }
  } catch {
    // The current scan still works when the cache is missing or unreadable.
  }
}

export function saveSnapshot<K extends Key>(key: K, data: SavedReadings[K], savedAt = Date.now()): Promise<void> {
  const write = async () => {
    const folder = directory()
    const temporary = path.join(folder, `${key}-${randomUUID()}.tmp`)
    try {
      await mkdir(folder, { recursive: true })
      const content = JSON.stringify({ version, savedAt, data })
      if (Buffer.byteLength(content) > maxBytes) return
      await writeFile(temporary, content, { flag: 'wx' })
      await rename(temporary, path.join(folder, `${key}.json`))
    } catch {
      await unlink(temporary).catch(() => {})
    }
  }
  const task = (writes.get(key) ?? Promise.resolve()).then(write)
  writes.set(key, task)
  void task.finally(() => { if (writes.get(key) === task) writes.delete(key) })
  return task
}
