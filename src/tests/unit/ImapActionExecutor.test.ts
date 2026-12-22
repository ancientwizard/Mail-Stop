import Database from 'better-sqlite3'
import type {
  CopyResponseObject,
  FetchMessageObject,
  FetchQueryObject
} from 'imapflow'
import { afterEach, describe, expect, it } from 'vitest'
import {
  ImapActionExecutor,
  type ActionImapClient,
  type ActionPreflight
} from '../../services/ImapActionExecutor'
import type { AccountConfig, AccountCredentials } from '../../types/Account'

const account: AccountConfig = {
  name: 'test',
  email: 'me@example.com',
  provider: 'imap',
  host: 'imap.example.com',
  port: 993,
  secure: true,
  authType: 'password',
  createdAt: '',
  updatedAt: ''
}
const credentials: AccountCredentials = {
  username: 'me@example.com',
  password: 'not-used-by-mock',
  authType: 'password'
}

describe('ImapActionExecutor', () => {
  let db: Database.Database | undefined

  afterEach(() => {
    db?.close()
    db = undefined
  })

  it('rechecks indexed messages, protects sensitive mail, moves eligible UIDs, and records outcomes', async () => {
    db = createDatabase([
      { root: 'trash.example', address: 'news@trash.example', disposition: 'TRASH' },
      { root: 'block.example', address: 'hello@block.example', disposition: 'BLOCK' }
    ], [
      { uid: 101, address: 'news@trash.example', root: 'trash.example', terms: '' },
      { uid: 102, address: 'news@trash.example', root: 'trash.example', terms: 'tax' },
      { uid: 103, address: 'news@trash.example', root: 'trash.example', terms: '' },
      { uid: 201, address: 'hello@block.example', root: 'block.example', terms: '' }
    ])
    const client = new MockImapClient([
      makeMessage(101, 'news@trash.example'),
      makeMessage(102, 'news@trash.example'),
      makeMessage(103, 'news@trash.example', 'An invoice is attached.'),
      makeMessage(201, 'hello@block.example')
    ])
    let preflight: ActionPreflight | undefined

    const result = await new ImapActionExecutor(() => client).execute(
      account,
      credentials,
      db,
      async (summary) => {
        preflight = summary
        return true
      }
    )

    expect(preflight).toMatchObject({
      readyMessageCount: 2,
      protectedMessageCount: 2,
      trashFolder: 'Trash'
    })
    expect(result).toMatchObject({
      movedMessageCount: 2,
      protectedMessageCount: 2,
      trashFolder: 'Trash'
    })
    expect(client.moves).toEqual([{ folder: 'INBOX', uids: [201, 101], destination: 'Trash' }])
    expect(db.prepare('SELECT uid FROM messages ORDER BY uid').all()).toEqual([
      { uid: 102 },
      { uid: 103 }
    ])
    expect(db.prepare(
      'SELECT root_domain, total_messages, disposition_status FROM sender_groups ORDER BY root_domain'
    ).all()).toEqual([
      { root_domain: 'block.example', total_messages: 0, disposition_status: 'APPLIED' },
      { root_domain: 'trash.example', total_messages: 2, disposition_status: 'PARTIAL' }
    ])
    expect(db.prepare('SELECT action, result FROM audit_log ORDER BY id').all()).toEqual([
      { action: 'TRASH', result: 'Skipped because protected content was detected' },
      { action: 'TRASH', result: 'Skipped because protected content was detected' },
      { action: 'BLOCK_TO_TRASH', result: 'Moved to Trash' },
      { action: 'TRASH', result: 'Moved to Trash' }
    ])
  })

  it('leaves the queue and mailbox unchanged when typed confirmation is declined', async () => {
    db = createDatabase(
      [{ root: 'news.example', address: 'news@news.example', disposition: 'TRASH' }],
      [{ uid: 101, address: 'news@news.example', root: 'news.example', terms: '' }]
    )
    const client = new MockImapClient([makeMessage(101, 'news@news.example')])

    const result = await new ImapActionExecutor(() => client).execute(
      account,
      credentials,
      db,
      async () => false
    )

    expect(result.cancelled).toBe(true)
    expect(client.moves).toEqual([])
    expect(db.prepare('SELECT COUNT(*) AS count FROM messages').get()).toEqual({ count: 1 })
    expect(db.prepare('SELECT COUNT(*) AS count FROM audit_log').get()).toEqual({ count: 0 })
    expect(db.prepare(
      'SELECT disposition_status FROM sender_groups WHERE root_domain = ?'
    ).get('news.example')).toEqual({ disposition_status: 'QUEUED' })
  })

  it('fails closed on changed UIDVALIDITY before confirmation or moving messages', async () => {
    db = createDatabase(
      [{ root: 'news.example', address: 'news@news.example', disposition: 'TRASH' }],
      [{ uid: 101, address: 'news@news.example', root: 'news.example', terms: '' }]
    )
    const client = new MockImapClient([makeMessage(101, 'news@news.example')], 99n)
    let prompted = false

    await expect(new ImapActionExecutor(() => client).execute(
      account,
      credentials,
      db,
      async () => {
        prompted = true
        return true
      }
    )).rejects.toThrow('UIDVALIDITY changed')

    expect(prompted).toBe(false)
    expect(client.moves).toEqual([])
    expect(db.prepare('SELECT COUNT(*) AS count FROM messages').get()).toEqual({ count: 1 })
  })

  it('fails closed when the live sender does not match the indexed address', async () => {
    db = createDatabase(
      [{ root: 'news.example', address: 'news@news.example', disposition: 'TRASH' }],
      [{ uid: 101, address: 'news@news.example', root: 'news.example', terms: '' }]
    )
    const client = new MockImapClient([makeMessage(101, 'different@example.com')])

    await expect(new ImapActionExecutor(() => client).execute(
      account,
      credentials,
      db,
      async () => true
    )).rejects.toThrow('Sender verification failed')

    expect(client.moves).toEqual([])
    expect(db.prepare('SELECT COUNT(*) AS count FROM messages').get()).toEqual({ count: 1 })
  })

  it('removes stale local records without moving messages that are no longer in the indexed folder', async () => {
    db = createDatabase(
      [{ root: 'news.example', address: 'news@news.example', disposition: 'TRASH' }],
      [{ uid: 101, address: 'news@news.example', root: 'news.example', terms: '' }]
    )
    const client = new MockImapClient([])

    const result = await new ImapActionExecutor(() => client).execute(
      account,
      credentials,
      db,
      async (summary) => summary.readyMessageCount === 0
    )

    expect(result).toMatchObject({ movedMessageCount: 0, missingMessageCount: 1 })
    expect(client.moves).toEqual([])
    expect(db.prepare('SELECT COUNT(*) AS count FROM messages').get()).toEqual({ count: 0 })
    expect(db.prepare(
      'SELECT disposition_status FROM sender_groups WHERE root_domain = ?'
    ).get('news.example')).toEqual({ disposition_status: 'APPLIED' })
  })

  it('keeps local records and marks the action partial when IMAP refuses a move', async () => {
    db = createDatabase(
      [{ root: 'news.example', address: 'news@news.example', disposition: 'TRASH' }],
      [{ uid: 101, address: 'news@news.example', root: 'news.example', terms: '' }]
    )
    const client = new MockImapClient([makeMessage(101, 'news@news.example')], 42n, true)

    await expect(new ImapActionExecutor(() => client).execute(
      account,
      credentials,
      db,
      async () => true
    )).rejects.toThrow('refused to move')

    expect(db.prepare('SELECT COUNT(*) AS count FROM messages').get()).toEqual({ count: 1 })
    expect(db.prepare(
      'SELECT disposition_status FROM sender_groups WHERE root_domain = ?'
    ).get('news.example')).toEqual({ disposition_status: 'PARTIAL' })
  })

  it('rechecks the sender disposition before moving after confirmation', async () => {
    db = createDatabase(
      [{ root: 'news.example', address: 'news@news.example', disposition: 'TRASH' }],
      [{ uid: 101, address: 'news@news.example', root: 'news.example', terms: '' }]
    )
    const client = new MockImapClient([makeMessage(101, 'news@news.example')])

    const result = await new ImapActionExecutor(() => client).execute(
      account,
      credentials,
      db,
      async () => {
        db?.prepare(`
          UPDATE sender_groups SET disposition = 'KEEP', disposition_status = 'NONE'
          WHERE root_domain = 'news.example'
        `).run()
        return true
      }
    )

    expect(result.movedMessageCount).toBe(0)
    expect(client.moves).toEqual([])
    expect(db.prepare('SELECT COUNT(*) AS count FROM messages').get()).toEqual({ count: 1 })
  })

  it('keeps recent TRASH mail queued until it ages past the retention cutoff', async () => {
    const week = 7 * 24 * 60 * 60 * 1000
    const oldDate = new Date(Date.now() - 3 * week).toISOString()
    const recentDate = new Date(Date.now() - week).toISOString()
    db = createDatabase(
      [{
        root: 'urgent.example',
        address: 'urgent@urgent.example',
        disposition: 'TRASH',
        retentionWeeks: 2
      }],
      [
        { uid: 101, address: 'urgent@urgent.example', root: 'urgent.example', terms: '', receivedAt: oldDate },
        { uid: 102, address: 'urgent@urgent.example', root: 'urgent.example', terms: '', receivedAt: recentDate },
        { uid: 103, address: 'urgent@urgent.example', root: 'urgent.example', terms: '', receivedAt: null }
      ]
    )
    const client = new MockImapClient([
      makeMessage(101, 'urgent@urgent.example'),
      makeMessage(102, 'urgent@urgent.example'),
      makeMessage(103, 'urgent@urgent.example')
    ])
    const executor = new ImapActionExecutor(() => client)

    const firstRun = await executor.execute(account, credentials, db, async (summary) => {
      expect(summary.readyMessageCount).toBe(1)
      return true
    })
    expect(firstRun.movedMessageCount).toBe(1)
    expect(client.moves).toEqual([{ folder: 'INBOX', uids: [101], destination: 'Trash' }])
    expect(db.prepare('SELECT uid FROM messages ORDER BY uid').all()).toEqual([
      { uid: 102 },
      { uid: 103 }
    ])
    expect(db.prepare(
      'SELECT disposition_status FROM sender_groups WHERE root_domain = ?'
    ).get('urgent.example')).toEqual({ disposition_status: 'QUEUED' })

    db.prepare('UPDATE messages SET received_at = ? WHERE uid = 102')
      .run(new Date(Date.now() - 3 * week).toISOString())
    const secondRun = await executor.execute(account, credentials, db, async (summary) => {
      expect(summary.readyMessageCount).toBe(1)
      return true
    })
    expect(secondRun.movedMessageCount).toBe(1)
    expect(client.moves[1]).toEqual({ folder: 'INBOX', uids: [102], destination: 'Trash' })
    expect(db.prepare('SELECT uid FROM messages').all()).toEqual([{ uid: 103 }])
    expect(db.prepare(
      'SELECT disposition_status FROM sender_groups WHERE root_domain = ?'
    ).get('urgent.example')).toEqual({ disposition_status: 'QUEUED' })
  })

  it('recovers an applied status after a crash between local audit and status update', async () => {
    db = createDatabase(
      [{ root: 'news.example', address: 'news@news.example', disposition: 'TRASH' }],
      []
    )
    db.prepare(`
      INSERT INTO audit_log (action, sender_address, result, created_at)
      VALUES ('TRASH', 'news@news.example', 'Moved to Trash', '2025-01-01T00:00:00.000Z')
    `).run()
    const client = new MockImapClient([])

    const result = await new ImapActionExecutor(() => client).execute(
      account,
      credentials,
      db,
      async () => true
    )

    expect(result.trashFolder).toBeNull()
    expect(client.connectCount).toBe(0)
    expect(db.prepare(
      'SELECT disposition_status FROM sender_groups WHERE root_domain = ?'
    ).get('news.example')).toEqual({ disposition_status: 'APPLIED' })
  })
})

function createDatabase(
  groups: Array<{
    root: string
    address: string
    disposition: 'TRASH' | 'BLOCK'
    retentionWeeks?: number
  }>,
  messages: Array<{
    uid: number
    address: string
    root: string
    terms: string
    receivedAt?: string | null
  }>
): Database.Database {
  const database = new Database(':memory:')
  database.exec(`
    CREATE TABLE sync_state (folder TEXT PRIMARY KEY, uidvalidity INTEGER);
    CREATE TABLE sender_groups (
      root_domain TEXT PRIMARY KEY,
      exact_addresses TEXT NOT NULL,
      total_messages INTEGER NOT NULL,
      unread_messages INTEGER NOT NULL DEFAULT 0,
      first_seen TEXT,
      last_seen TEXT,
      disposition TEXT NOT NULL,
      disposition_status TEXT NOT NULL,
      trash_retention_weeks INTEGER NOT NULL DEFAULT 0,
      updated_at TEXT NOT NULL DEFAULT ''
    );
    CREATE TABLE messages (
      folder TEXT NOT NULL,
      uid INTEGER NOT NULL,
      message_id TEXT,
      sender_address TEXT NOT NULL,
      unread INTEGER NOT NULL DEFAULT 0,
      sensitive_terms TEXT NOT NULL DEFAULT '',
      received_at TEXT,
      PRIMARY KEY (folder, uid)
    );
    CREATE TABLE audit_log (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      action TEXT NOT NULL,
      message_id TEXT,
      sender_address TEXT,
      previous_state TEXT,
      result TEXT NOT NULL,
      created_at TEXT NOT NULL
    );
    INSERT INTO sync_state VALUES ('INBOX', 42);
  `)
  const insertGroup = database.prepare(`
    INSERT INTO sender_groups (
      root_domain, exact_addresses, total_messages, disposition, disposition_status,
      trash_retention_weeks
    ) VALUES (?, ?, ?, ?, 'QUEUED', ?)
  `)
  for (const group of groups) {
    insertGroup.run(
      group.root,
      JSON.stringify([group.address]),
      0,
      group.disposition,
      group.retentionWeeks ?? 0
    )
  }
  const insertMessage = database.prepare(`
    INSERT INTO messages (
      folder, uid, message_id, sender_address, sensitive_terms, received_at
    ) VALUES ('INBOX', ?, ?, ?, ?, ?)
  `)
  for (const message of messages) {
    insertMessage.run(
      message.uid,
      `message-${message.uid}`,
      message.address,
      message.terms,
      message.receivedAt === undefined ? '2000-01-01T00:00:00.000Z' : message.receivedAt
    )
    database.prepare('UPDATE sender_groups SET total_messages = total_messages + 1 WHERE root_domain = ?')
      .run(message.root)
  }
  return database
}

function makeMessage(
  uid: number,
  address: string,
  body = 'A simple note for you.'
): FetchMessageObject {
  return {
    seq: uid,
    uid,
    envelope: {
      from: [{ address }],
      subject: 'Ordinary update'
    },
    source: Buffer.from(
      `From: ${address}\r\nSubject: Ordinary update\r\n\r\n${body}\r\n`
    )
  }
}

class MockImapClient implements ActionImapClient {
  mailbox: { uidValidity: bigint } | false = false
  readonly moves: Array<{ folder: string; uids: number[]; destination: string }> = []
  connectCount = 0
  private currentFolder = ''
  private readonly folders = new Map<string, Map<number, FetchMessageObject>>()

  constructor(
    messages: FetchMessageObject[],
    private readonly uidValidity = 42n,
    private readonly refuseMoves = false
  ) {
    this.folders.set('INBOX', new Map(messages.map((message) => [message.uid, message])))
    this.folders.set('Trash', new Map())
  }

  async connect(): Promise<void> {
    this.connectCount += 1
  }

  async list(): Promise<Array<{ path: string; specialUse?: string }>> {
    return [{ path: 'INBOX' }, { path: 'Trash', specialUse: '\\Trash' }]
  }

  async getMailboxLock(path: string): Promise<{ release(): void }> {
    this.currentFolder = path
    this.mailbox = { uidValidity: this.uidValidity }
    return { release: () => undefined }
  }

  async *fetch(
    range: number[],
    _query: FetchQueryObject,
    _options?: { uid?: boolean }
  ): AsyncIterableIterator<FetchMessageObject> {
    const messages = this.folders.get(this.currentFolder)
    if (!messages) return
    for (const uid of range) {
      const message = messages.get(uid)
      if (message) yield message
    }
  }

  async messageMove(
    range: number[],
    destination: string,
    _options?: { uid?: boolean }
  ): Promise<CopyResponseObject | false> {
    if (this.refuseMoves) return false
    const source = this.folders.get(this.currentFolder)
    const target = this.folders.get(destination)
    if (!source || !target) return false
    this.moves.push({ folder: this.currentFolder, uids: [...range], destination })
    for (const uid of range) {
      const message = source.get(uid)
      if (!message) continue
      source.delete(uid)
      target.set(uid, message)
    }
    return { path: this.currentFolder, destination }
  }

  async logout(): Promise<void> {}
}
