export function formatBytes(bytes: number): string {
  const units = ['B', 'KB', 'MB', 'GB', 'TB']
  const unit = bytes > 0 ? Math.min(units.length - 1, Math.floor(Math.log(bytes) / Math.log(1024))) : 0
  return `${(bytes / 1024 ** unit).toFixed(unit === 0 ? 0 : 1)} ${units[unit]}`
}

export const formatDate = (date: string): string =>
  new Intl.DateTimeFormat('es-MX', { dateStyle: 'medium' }).format(new Date(date))

const readingDate = new Intl.DateTimeFormat('es-MX', { dateStyle: 'medium', timeStyle: 'short' })

export const formatReadingDate = (timestamp: number): string => readingDate.format(timestamp)
