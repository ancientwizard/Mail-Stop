import type {
  CopyResponseObject,
  FetchMessageObject,
  FetchQueryObject,
  MailboxLockObject
} from 'imapflow'
import { describe, expect, it } from 'vitest'
import {
  ImapFolderManager,
  type FolderImapClient
} from '../../services/ImapFolderManager'
import type { AccountConfig, AccountCredentials } from '../../types/Account'

describe('ImapFolderManager', () => {
  it('lists the folders currently reported by the IMAP server', async () => {
    const client = new MockFolderClient()
    const manager = new ImapFolderManager(() => client)

    await expect(manager.listFolders(account, credentials)).resolves.toEqual([
      { path: 'INBOX', delimiter: '/' },
      { path: 'Trash', delimiter: '/', specialUse: '\\Trash' },
      { path: 'Projects/Family', delimiter: '/' }
    ])
  })

  it('reports exact live folder status and optional sender counts', async () => {
    const client = new MockFolderClient()
    client.addMessage('Projects/Family', 1, 'friend@gmail.com')
    client.addMessage('Projects/Family', 2, 'friend@gmail.com')
    client.addMessage('Projects/Family', 3, 'friend@verizon.net')
    const manager = new ImapFolderManager(() => client)

    await expect(manager.status(account, credentials, 'Projects/Family', true)).resolves.toEqual({
      found: true,
      path: 'Projects/Family',
      selectable: true,
      messageCount: 3,
      senders: [
        { sender: 'friend@gmail.com', messageCount: 2 },
        { sender: 'friend@verizon.net', messageCount: 1 }
      ]
    })
    await expect(manager.status(account, credentials, 'projects/family')).resolves.toEqual({
      found: false,
      path: 'projects/family'
    })
  })

  it('refuses non-empty removal unless moving contents to Trash was explicitly requested', async () => {
    const client = new MockFolderClient()
    client.addMessage('Projects/Family', 1, 'friend@gmail.com')
    const manager = new ImapFolderManager(() => client)
    let confirmed = false

    await expect(manager.remove(account, credentials, 'Projects/Family', {
      confirm: async () => {
        confirmed = true
        return true
      }
    })).rejects.toThrow('contains 1 message(s)')

    expect(confirmed).toBe(false)
    expect(client.folders.has('Projects/Family')).toBe(true)
    expect(client.moves).toEqual([])
  })

  it('creates a folder and reports when the server says it already exists', async () => {
    const client = new MockFolderClient()
    const manager = new ImapFolderManager(() => client)

    await expect(manager.create(account, credentials, 'Projects/Receipts')).resolves.toEqual({
      path: 'Projects/Receipts',
      created: true
    })
    await expect(manager.create(account, credentials, 'Projects/Receipts')).resolves.toEqual({
      path: 'Projects/Receipts',
      created: false
    })
    expect(client.createCalls).toEqual([
      'Projects',
      'Projects/Receipts',
      'Projects',
      'Projects/Receipts'
    ])
  })

  it('creates nested Gmail parents explicitly without creating the Gmail namespace root', async () => {
    const client = new MockFolderClient()
    client.folders.set('[Gmail]', new Map())
    const manager = new ImapFolderManager(() => client)

    await expect(manager.create(
      { ...account, provider: 'gmail' },
      credentials,
      '[Gmail]/BOB/2026'
    )).resolves.toEqual({ path: '[Gmail]/BOB/2026', created: true })

    expect(client.createCalls).toEqual(['[Gmail]/BOB', '[Gmail]/BOB/2026'])
    expect(client.folders.has('[Gmail]')).toBe(true)
    expect(client.folders.has('[Gmail]/BOB')).toBe(true)
  })

  it('reports a non-selectable hierarchy node without attempting to open it', async () => {
    const client = new MockFolderClient()
    client.folderFlags.set('Projects/Family', new Set(['\\Noselect']))
    const manager = new ImapFolderManager(() => client)

    await expect(manager.status(account, credentials, 'Projects/Family')).resolves.toEqual({
      found: true,
      path: 'Projects/Family',
      selectable: false
    })
    expect(client.lockCalls).toBe(0)
  })

  it('does not create a nested folder when the server keeps its parent non-selectable', async () => {
    const client = new MockFolderClient()
    client.folders.set('Projects', new Map())
    client.folderFlags.set('Projects', new Set(['\\Noselect']))
    const manager = new ImapFolderManager(() => client)

    await expect(manager.create(account, credentials, 'Projects/2026'))
      .rejects.toThrow('non-selectable hierarchy node')
    expect(client.createCalls).toEqual(['Projects'])
    expect(client.folders.has('Projects/2026')).toBe(false)
  })

  it('moves messages to the server Trash and removes the folder only after confirmation', async () => {
    const client = new MockFolderClient()
    client.addMessage('Projects/Family', 1, 'friend@gmail.com')
    client.addMessage('Projects/Family', 2, 'friend@verizon.net')
    const manager = new ImapFolderManager(() => client)
    let confirmationDetails: unknown

    const result = await manager.remove(account, credentials, 'Projects/Family', {
      moveContentsToTrash: true,
      confirm: async (details) => {
        confirmationDetails = details
        return true
      }
    })

    expect(confirmationDetails).toEqual({
      path: 'Projects/Family',
      messageCount: 2,
      trashFolder: 'Trash'
    })
    expect(result).toEqual({
      path: 'Projects/Family',
      removed: true,
      movedMessageCount: 2,
      cancelled: false
    })
    expect(client.moves).toEqual([{ uids: [1, 2], destination: 'Trash' }])
    expect(client.folders.has('Projects/Family')).toBe(false)
    expect(client.folders.get('Trash')?.size).toBe(2)
  })

  it('leaves a folder unchanged when removal confirmation is declined', async () => {
    const client = new MockFolderClient()
    const manager = new ImapFolderManager(() => client)

    const result = await manager.remove(account, credentials, 'Projects/Family', {
      confirm: async () => false
    })

    expect(result.cancelled).toBe(true)
    expect(client.folders.has('Projects/Family')).toBe(true)
    expect(client.deletions).toEqual([])
  })

  it('refuses to remove folders that still have child folders', async () => {
    const client = new MockFolderClient()
    client.folders.set('Projects/Family/Receipts', new Map())
    const manager = new ImapFolderManager(() => client)

    await expect(manager.remove(account, credentials, 'Projects/Family', {
      confirm: async () => true
    })).rejects.toThrow('has child folders')
    expect(client.deletions).toEqual([])
  })

  it('does not use a sender-provided Trash path unless moving contents was requested', async () => {
    const client = new MockFolderClient()
    const manager = new ImapFolderManager(() => client)

    await expect(manager.remove(account, credentials, 'Projects/Family', {
      trashFolder: 'Trash',
      confirm: async () => true
    })).rejects.toThrow('--trash-folder requires --move-contents-to-trash')
    expect(client.deletions).toEqual([])
  })
})

const account: AccountConfig = {
  name: 'Test',
  email: 'test@example.com',
  provider: 'imap',
  host: 'imap.example.com',
  port: 993,
  secure: true,
  authType: 'password',
  createdAt: '',
  updatedAt: ''
}

const credentials: AccountCredentials = {
  username: 'test@example.com',
  password: 'test-password',
  authType: 'password'
}

class MockFolderClient implements FolderImapClient {
  mailbox: { exists: number } | false = false
  readonly folders = new Map<string, Map<number, FetchMessageObject>>([
    ['INBOX', new Map()],
    ['Trash', new Map()],
    ['Projects/Family', new Map()]
  ])
  readonly moves: Array<{ uids: number[]; destination: string }> = []
  readonly deletions: string[] = []
  readonly createCalls: string[] = []
  readonly folderFlags = new Map<string, Set<string>>()
  lockCalls = 0
  private currentPath = ''

  async connect(): Promise<void> {}

  async list(): Promise<Array<{ path: string; delimiter?: string; specialUse?: string }>> {
    return [...this.folders.keys()].map((path) => ({
      path,
      delimiter: '/',
      ...(path === 'Trash' ? { specialUse: '\\Trash' } : {}),
      ...(this.folderFlags.has(path) ? { flags: this.folderFlags.get(path) } : {})
    }))
  }

  async mailboxCreate(path: string): Promise<{ path: string; created: boolean }> {
    this.createCalls.push(path)
    const created = !this.folders.has(path)
    if (created) this.folders.set(path, new Map())
    return { path, created }
  }

  async mailboxDelete(path: string): Promise<{ path: string }> {
    this.deletions.push(path)
    this.folders.delete(path)
    return { path }
  }

  async mailboxClose(): Promise<boolean> {
    this.mailbox = false
    this.currentPath = ''
    return true
  }

  async getMailboxLock(path: string): Promise<MailboxLockObject> {
    this.lockCalls += 1
    this.currentPath = path
    this.mailbox = { exists: this.folders.get(path)?.size ?? 0 }
    return { path, release: () => undefined }
  }

  async search(): Promise<number[]> {
    return [...(this.folders.get(this.currentPath)?.keys() ?? [])]
  }

  async *fetch(
    _range: string | number[],
    _query: FetchQueryObject
  ): AsyncIterableIterator<FetchMessageObject> {
    for (const message of this.folders.get(this.currentPath)?.values() ?? []) {
      yield message
    }
  }

  async messageMove(
    uids: number[],
    destination: string
  ): Promise<CopyResponseObject | false> {
    const sourceFolder = this.folders.get(this.currentPath)
    const destinationFolder = this.folders.get(destination)
    if (!sourceFolder || !destinationFolder) return false
    this.moves.push({ uids: [...uids], destination })
    for (const uid of uids) {
      const message = sourceFolder.get(uid)
      if (!message) continue
      sourceFolder.delete(uid)
      destinationFolder.set(uid, message)
    }
    this.mailbox = { exists: sourceFolder.size }
    return { path: this.currentPath, destination }
  }

  async logout(): Promise<void> {}

  addMessage(path: string, uid: number, sender: string): void {
    const folder = this.folders.get(path)
    if (!folder) throw new Error(`Unknown test folder "${path}"`)
    folder.set(uid, {
      seq: uid,
      uid,
      envelope: { from: [{ address: sender }] }
    })
  }
}
