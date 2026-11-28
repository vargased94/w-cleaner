import type { IpcMainInvokeEvent } from 'electron'
import { progressChannel } from '../shared/progress'

export function progressReporter<T>(event: IpcMainInvokeEvent, id: unknown): (progress: T) => void {
  return (progress) => {
    if (typeof id === 'number' && !event.sender.isDestroyed()) {
      event.sender.send(progressChannel, id, progress)
    }
  }
}
