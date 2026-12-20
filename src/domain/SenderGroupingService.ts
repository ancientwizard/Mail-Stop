import { SenderAddress } from './SenderAddress'
import { SenderGroup } from './SenderGroup'

export class SenderGroupingService {
  private readonly groups = new Map<string, SenderGroup>()

  index(address: string, displayName: string, receivedAt: Date, unread: boolean): SenderAddress {
    const sender = new SenderAddress(address, displayName)
    const rootDomain = sender.getRootDomain()
    let group = this.groups.get(rootDomain)

    if (!group) {
      group = new SenderGroup(rootDomain)
      this.groups.set(rootDomain, group)
    }

    group.addAddress(sender.exactKey)
    group.addMessage(receivedAt, unread)
    return sender
  }

  getGroups(): SenderGroup[] {
    return [...this.groups.values()].sort((a, b) => b.totalMessages - a.totalMessages)
  }

  getGroup(rootDomain: string): SenderGroup | undefined {
    return this.groups.get(rootDomain)
  }
}
