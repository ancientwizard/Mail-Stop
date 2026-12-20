import type { Disposition } from './types'

export class SenderGroup {
  readonly rootDomain: string
  readonly exactAddresses: string[]
  totalMessages: number
  unreadMessages: number
  firstSeen: Date | null
  lastSeen: Date | null
  disposition: Disposition

  constructor(rootDomain: string, exactAddresses: string[] = []) {
    this.rootDomain = rootDomain
    this.exactAddresses = [...new Set(exactAddresses)]
    this.totalMessages = 0
    this.unreadMessages = 0
    this.firstSeen = null
    this.lastSeen = null
    this.disposition = 'PENDING'
  }

  addMessage(receivedAt: Date, unread: boolean): void {
    this.totalMessages += 1
    if (unread) this.unreadMessages += 1

    if (!this.firstSeen || receivedAt < this.firstSeen) this.firstSeen = receivedAt
    if (!this.lastSeen || receivedAt > this.lastSeen) this.lastSeen = receivedAt
  }

  get unreadRatio(): number {
    return this.totalMessages === 0 ? 0 : this.unreadMessages / this.totalMessages
  }

  setDisposition(disposition: Disposition): void {
    this.disposition = disposition
  }

  addAddress(address: string): void {
    if (!this.exactAddresses.includes(address)) this.exactAddresses.push(address)
  }
}
