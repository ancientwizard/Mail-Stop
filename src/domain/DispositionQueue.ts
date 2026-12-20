import type { Disposition } from './types'

export interface QueuedDisposition {
  senderKey: string
  disposition: Disposition
  queuedAt: Date
}

export class DispositionQueue {
  private readonly entries = new Map<string, QueuedDisposition>()

  set(senderKey: string, disposition: Disposition): void {
    this.entries.set(senderKey, { senderKey, disposition, queuedAt: new Date() })
  }

  get(senderKey: string): QueuedDisposition | undefined {
    return this.entries.get(senderKey)
  }

  remove(senderKey: string): boolean {
    return this.entries.delete(senderKey)
  }

  list(): QueuedDisposition[] {
    return [...this.entries.values()]
  }

  get count(): number {
    return this.entries.size
  }
}
