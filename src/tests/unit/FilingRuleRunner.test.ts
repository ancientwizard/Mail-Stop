import Database from 'better-sqlite3'
import type {
  CopyResponseObject,
  FetchMessageObject,
  FetchQueryObject,
  MailboxLockObject
} from 'imapflow'
import { afterEach, describe, expect, it } from 'vitest'
import type { FilingRule } from '../../domain/FilingRule'
import { collectFilingRuleMatches } from '../../services/FilingRulePreview'
import {
  FilingRuleRunner
} from '../../services/FilingRuleRunner'
import type { FolderImapClient } from '../../services/ImapFolderManager'
import type { AccountConfig, AccountCredentials } from '../../types/Account'

let sharedDb: Database.Database | undefined

describe('FilingRuleRunner', () => {
  afterEach(() => {
    sharedDb?.close()
    sharedDb = undefined
  })

  it('previews all indexed matches and reports missing folders without creating them', async () => {
    const db = createDatabase()
    insertIndexedMessage(1, 'friend@gmail.com', 'Family', '2025-03-14T12:00:00.000Z')
    insertIndexedMessage(2, 'friend@verizon.net', 'Family', '2024-07-01T12:00:00.000Z')
    const client = new MockRuleClient()
    addLiveMessage(client, 1, 'friend@gmail.com', 'Family', '2025-03-14T12:00:00.000Z')
    addLiveMessage(client, 2, 'friend@verizon.net', 'Family', '2024-07-01T12:00:00.000Z')

    const result = await new FilingRuleRunner(() => client).run(
      account,
      credentials,
      db,
      rule
    )

    expect(result).toMatchObject({
      mode: 'preview',
      indexedMatchCount: 2,
      matchedCount: 2,
      readyToMoveCount: 2,
      destinations: [
        {
          folder: 'Friends/2025',
          messageCount: 1,
          exists: false,
          foldersToCreate: ['Friends', 'Friends/2025']
        },
        {
          folder: 'Friends/2024',
          messageCount: 1,
          exists: false,
          foldersToCreate: ['Friends', 'Friends/2024']
        }
      ],
      foldersToCreate: ['Friends', 'Friends/2025', 'Friends/2024']
    })
    expect(client.createCalls).toEqual([])
    expect(client.moves).toEqual([])
  })

  it('uses saved body distillations for previews and live body content for execution checks', async () => {
    const db = createDatabase()
    insertIndexedMessage(
      1,
      'shop@example.test',
      'Order update',
      '2025-03-14T12:00:00.000Z',
      'Your order is ready for pickup.'
    )
    const bodyRule: FilingRule = {
      ...rule,
      filters: [{ field: 'body', operator: 'contains', value: 'pickup' }]
    }
    const client = new MockRuleClient()
    addLiveMessage(
      client,
      1,
      'shop@example.test',
      'Order update',
      '2025-03-14T12:00:00.000Z',
      'Your order is ready for pickup.'
    )

    const result = await new FilingRuleRunner(() => client).run(
      account,
      credentials,
      db,
      bodyRule,
      { execute: true, confirm: async () => true }
    )

    expect(result).toMatchObject({
      indexedMatchCount: 1,
      matchedCount: 1,
      movedMessageCount: 1
    })
    expect(client.moves).toHaveLength(1)
  })

  it('moves live-verified messages and creates destination parents only after confirmation', async () => {
    const db = createDatabase()
    insertIndexedMessage(1, 'friend@gmail.com', 'Family', '2025-03-14T12:00:00.000Z')
    const client = new MockRuleClient()
    addLiveMessage(client, 1, 'friend@gmail.com', 'Family', '2025-03-14T12:00:00.000Z')
    let confirmation: unknown

    const result = await new FilingRuleRunner(() => client).run(
      account,
      credentials,
      db,
      rule,
      {
        execute: true,
        confirm: async (summary) => {
          confirmation = summary
          return true
        }
      }
    )

    expect(confirmation).toMatchObject({
      indexedMatchCount: 1,
      matchedCount: 1,
      readyToMoveCount: 1,
      foldersToCreate: ['Friends', 'Friends/2025']
    })
    expect(result).toMatchObject({
      mode: 'executed',
      movedMessageCount: 1,
      cancelled: false
    })
    expect(client.createCalls).toEqual(['Friends', 'Friends/2025'])
    expect(client.moves).toEqual([{ source: 'INBOX', uids: [1], destination: 'Friends/2025' }])
    expect(client.folders.get('INBOX')?.size).toBe(0)
    expect(client.folders.get('Friends/2025')?.size).toBe(1)
    expect(collectFilingRuleMatches(db, rule.filters, rule.destinationTemplate)).toEqual([])
  })

  it('records UIDs that were moved before a partial batch failure', async () => {
    const db = createDatabase()
    insertIndexedMessage(1, 'friend@gmail.com', 'Family', '2025-03-14T12:00:00.000Z')
    insertIndexedMessage(2, 'friend@verizon.net', 'Family', '2025-03-14T12:00:00.000Z')
    const client = new MockRuleClient(42n, true)
    addLiveMessage(client, 1, 'friend@gmail.com', 'Family', '2025-03-14T12:00:00.000Z')
    addLiveMessage(client, 2, 'friend@verizon.net', 'Family', '2025-03-14T12:00:00.000Z')

    await expect(new FilingRuleRunner(() => client).run(
      account,
      credentials,
      db,
      rule,
      { execute: true, confirm: async () => true }
    )).rejects.toThrow('stopped after moving 1 message')

    expect(db.prepare('SELECT source_uid FROM filing_rule_moves').all()).toEqual([{ source_uid: 2 }])
    expect(collectFilingRuleMatches(db, rule.filters, rule.destinationTemplate))
      .toHaveLength(1)
  })

  it('does not create destination folders or move messages if confirmation is declined', async () => {
    const db = createDatabase()
    insertIndexedMessage(1, 'friend@gmail.com', 'Family', '2025-03-14T12:00:00.000Z')
    const client = new MockRuleClient()
    addLiveMessage(client, 1, 'friend@gmail.com', 'Family', '2025-03-14T12:00:00.000Z')

    const result = await new FilingRuleRunner(() => client).run(
      account,
      credentials,
      db,
      rule,
      { execute: true, confirm: async () => false }
    )

    expect(result.cancelled).toBe(true)
    expect(client.createCalls).toEqual([])
    expect(client.moves).toEqual([])
  })

  it('fails closed when source UIDVALIDITY differs from the local index', async () => {
    const db = createDatabase()
    insertIndexedMessage(1, 'friend@gmail.com', 'Family', '2025-03-14T12:00:00.000Z')
    const client = new MockRuleClient(99n)
    addLiveMessage(client, 1, 'friend@gmail.com', 'Family', '2025-03-14T12:00:00.000Z')
    let confirmed = false

    await expect(new FilingRuleRunner(() => client).run(
      account,
      credentials,
      db,
      rule,
      {
        execute: true,
        confirm: async () => {
          confirmed = true
          return true
        }
      }
    )).rejects.toThrow('UIDVALIDITY changed')

    expect(confirmed).toBe(false)
    expect(client.createCalls).toEqual([])
    expect(client.moves).toEqual([])
  })

  it('skips messages that no longer match their saved criteria', async () => {
    const db = createDatabase()
    insertIndexedMessage(1, 'friend@gmail.com', 'Family', '2025-03-14T12:00:00.000Z')
    const client = new MockRuleClient()
    addLiveMessage(client, 1, 'friend@gmail.com', 'Unrelated', '2025-03-14T12:00:00.000Z')

    const result = await new FilingRuleRunner(() => client).run(
      account,
      credentials,
      db,
      rule,
      { execute: true, confirm: async () => true }
    )

    expect(result).toMatchObject({
      matchedCount: 0,
      noLongerMatchingCount: 1,
      readyToMoveCount: 0,
      movedMessageCount: 0
    })
    expect(client.createCalls).toEqual([])
    expect(client.moves).toEqual([])
  })

  it('does not create empty destination folders when candidates change after confirmation', async () => {
    const db = createDatabase()
    insertIndexedMessage(1, 'friend@gmail.com', 'Family', '2025-03-14T12:00:00.000Z')
    const client = new MockRuleClient()
    addLiveMessage(client, 1, 'friend@gmail.com', 'Family', '2025-03-14T12:00:00.000Z')

    const result = await new FilingRuleRunner(() => client).run(
      account,
      credentials,
      db,
      rule,
      {
        execute: true,
        confirm: async () => {
          const message = client.folders.get('INBOX')?.get(1)
          if (message?.envelope) message.envelope.subject = 'Unrelated'
          return true
        }
      }
    )

    expect(result).toMatchObject({
      movedMessageCount: 0,
      skippedAfterConfirmationCount: 1
    })
    expect(client.createCalls).toEqual([])
    expect(client.moves).toEqual([])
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

const rule: FilingRule = {
  id: 8,
  name: 'Friends',
  filters: [
    { field: 'sender', operator: 'contains', value: '@gmail.com' },
    { field: 'sender', operator: 'contains', value: '@verizon.net' },
    { field: 'subject', operator: 'contains', value: 'family' }
  ],
  destinationTemplate: 'Friends/{YYYY}',
  createdAt: '',
  updatedAt: ''
}

function createDatabase(): Database.Database {
  const database = new Database(':memory:')
  database.exec(`
    CREATE TABLE messages (
      folder TEXT NOT NULL,
      uid INTEGER NOT NULL,
      sender_address TEXT NOT NULL,
      subject TEXT NOT NULL,
      received_at TEXT,
      unread INTEGER NOT NULL DEFAULT 0,
      body_distillation TEXT,
      PRIMARY KEY (folder, uid)
    );
    CREATE TABLE sync_state (
      folder TEXT PRIMARY KEY,
      uidvalidity INTEGER
    );
    INSERT INTO sync_state (folder, uidvalidity) VALUES ('INBOX', 42);
    CREATE TABLE filing_rule_moves (
      source_folder TEXT NOT NULL,
      source_uid INTEGER NOT NULL,
      source_uidvalidity INTEGER NOT NULL,
      destination_folder TEXT NOT NULL,
      rule_id INTEGER NOT NULL,
      moved_at TEXT NOT NULL,
      PRIMARY KEY (source_folder, source_uid, source_uidvalidity)
    );
  `)
  sharedDb = database
  return database
}

function insertIndexedMessage(
  uid: number,
  sender: string,
  subject: string,
  receivedAt: string,
  bodyText?: string
): void {
  sharedDb?.prepare(`
    INSERT INTO messages (
      folder, uid, sender_address, subject, received_at, body_distillation
    ) VALUES ('INBOX', ?, ?, ?, ?, ?)
  `).run(
    uid,
    sender,
    subject,
    receivedAt,
    bodyText === undefined
      ? null
      : JSON.stringify({
          schemaVersion: 1,
          visibleContent: { text: bodyText, mode: 'verbatim', truncated: false }
        })
  )
}

function addLiveMessage(
  client: MockRuleClient,
  uid: number,
  sender: string,
  subject: string,
  receivedAt: string,
  bodyText?: string
): void {
  const source = bodyText === undefined
    ? undefined
    : Buffer.from(
          `From: ${sender}\r\n`
          + `Subject: ${subject}\r\n`
        + 'Content-Type: text/plain; charset=utf-8\r\n\r\n'
        + bodyText
      )
  client.folders.get('INBOX')?.set(uid, {
    seq: uid,
    uid,
    envelope: { from: [{ address: sender }], subject, date: new Date(receivedAt) },
    internalDate: receivedAt,
    ...(source ? { source } : {})
  })
}

class MockRuleClient implements FolderImapClient {
  mailbox: { exists: number; uidValidity: bigint } | false = false
  readonly folders = new Map<string, Map<number, FetchMessageObject>>([
    ['INBOX', new Map()],
    ['Trash', new Map()]
  ])
  readonly createCalls: string[] = []
  readonly moves: Array<{ source: string; uids: number[]; destination: string }> = []
  private currentPath = ''

  constructor(
    private readonly uidValidity = 42n,
    private readonly moveOnlyFirstUid = false
  ) {}

  async connect(): Promise<void> {}

  async list() {
    return [...this.folders.keys()].map((path) => ({
      path,
      delimiter: '/',
      ...(path === 'Trash' ? { specialUse: '\\Trash' } : {})
    }))
  }

  async mailboxCreate(path: string): Promise<{ path: string; created: boolean }> {
    this.createCalls.push(path)
    const created = !this.folders.has(path)
    if (created) this.folders.set(path, new Map())
    return { path, created }
  }

  async mailboxDelete(path: string): Promise<{ path: string }> {
    this.folders.delete(path)
    return { path }
  }

  async mailboxClose(): Promise<boolean> {
    this.mailbox = false
    this.currentPath = ''
    return true
  }

  async getMailboxLock(path: string): Promise<MailboxLockObject> {
    this.currentPath = path
    this.mailbox = {
      exists: this.folders.get(path)?.size ?? 0,
      uidValidity: this.uidValidity
    }
    return { path, release: () => undefined }
  }

  async search(): Promise<number[]> {
    return [...(this.folders.get(this.currentPath)?.keys() ?? [])]
  }

  async *fetch(
    range: string | number[],
    _query: FetchQueryObject
  ): AsyncIterableIterator<FetchMessageObject> {
    const messages = this.folders.get(this.currentPath)
    if (!messages) return
    const uids = typeof range === 'string' ? [...messages.keys()] : range
    for (const uid of uids) {
      const message = messages.get(uid)
      if (message) yield message
    }
  }

  async messageMove(
    uids: number[],
    destination: string
  ): Promise<CopyResponseObject | false> {
    const source = this.folders.get(this.currentPath)
    const target = this.folders.get(destination)
    if (!source || !target) return false
    this.moves.push({ source: this.currentPath, uids: [...uids], destination })
    const movedUids = this.moveOnlyFirstUid ? uids.slice(0, 1) : uids
    for (const uid of movedUids) {
      const message = source.get(uid)
      if (!message) continue
      source.delete(uid)
      target.set(uid, message)
    }
    this.mailbox = { exists: source.size, uidValidity: this.uidValidity }
    return { path: this.currentPath, destination }
  }

  async logout(): Promise<void> {}
}
