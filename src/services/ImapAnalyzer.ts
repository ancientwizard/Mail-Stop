import { ImapFlow } from 'imapflow'
import type Database from 'better-sqlite3'
import type { AccountConfig, AccountCredentials } from '../types/Account'
import { SensitiveKeywordGuard } from '../domain/SensitiveKeywordGuard'
import { SenderAddress } from '../domain/SenderAddress'

export interface AnalysisOptions {
  folder?: string
  limit?: number
}

export interface AnalysisResult {
  folder: string
  processed: number
  senderGroups: number
  uidvalidity: number | null
  lastUid: number
}

interface FetchedMessage {
  uid: number
  envelope?: {
    from?: Array<{ name?: string; address?: string }>
    subject?: string
    date?: Date
    messageId?: string
  }
  headers?: unknown
  flags?: Set<string>
}

export class ImapAnalyzer {
  constructor(private readonly guard = new SensitiveKeywordGuard()) {}

  async analyze(
    account: AccountConfig,
    credentials: AccountCredentials,
    db: Database.Database,
    options: AnalysisOptions = {}
  ): Promise<AnalysisResult> {
    const folder = options.folder ?? 'INBOX'
    const client = new ImapFlow({
      host: account.host,
      port: account.port,
      secure: account.secure,
      logger: false,
      auth: {
        user: credentials.username,
        pass: credentials.password
      },
      emitLogs: false
    })

    await client.connect()

    try {
      const lock = await client.getMailboxLock(folder)
      try {
        const mailbox = client.mailbox as unknown as { uidValidity?: bigint | number }
        const uidvalidity = mailbox.uidValidity == null ? null : Number(mailbox.uidValidity)
        const state = db.prepare(
          'SELECT uidvalidity, last_uid FROM sync_state WHERE folder = ?'
        ).get(folder) as { uidvalidity: number | null; last_uid: number } | undefined

        const previousLastUid = state?.uidvalidity === uidvalidity ? (state.last_uid ?? 0) : 0
        const startingUid = previousLastUid > 0 ? previousLastUid + 1 : 1
        let range = `${startingUid}:*`

        if (options.limit && options.limit > 0) {
          const end = startingUid + options.limit - 1
          range = `${startingUid}:${end}`
        }

        const insert = db.prepare(`
          INSERT INTO messages (
            folder, uid, message_id, sender_address, display_name, subject,
            received_at, unread, list_id, list_unsubscribe, precedence, sensitive_terms
          ) VALUES (
            @folder, @uid, @messageId, @senderAddress, @displayName, @subject,
            @receivedAt, @unread, @listId, @listUnsubscribe, @precedence, @sensitiveTerms
          )
          ON CONFLICT(folder, uid) DO UPDATE SET
            subject = excluded.subject,
            unread = excluded.unread,
            sensitive_terms = excluded.sensitive_terms
        `)

        let processed = 0
        let lastUid = previousLastUid
        const write = db.transaction((messages: FetchedMessage[]) => {
          for (const message of messages) {
            const envelope = message.envelope
            if (!envelope) continue
            const from = envelope.from?.[0]
            if (!from?.address) continue

            const sender = new SenderAddress(from.address, from.name ?? '')
            const subject = envelope.subject ?? ''
            const receivedAt = envelope.date ?? null
            const headers = this.readHeaders(message.headers)
            const sensitiveTerms = this.guard.findMatches(subject)

            insert.run({
              folder,
              uid: message.uid,
              messageId: envelope.messageId ?? null,
              senderAddress: sender.exactKey,
              displayName: sender.displayName,
              subject,
              receivedAt: receivedAt?.toISOString() ?? null,
              unread: message.flags?.has('\\Seen') ? 0 : 1,
              listId: headers['list-id'] ?? null,
              listUnsubscribe: headers['list-unsubscribe'] ?? null,
              precedence: headers.precedence ?? null,
              sensitiveTerms: sensitiveTerms.join(',')
            })

            processed += 1
            lastUid = Math.max(lastUid, message.uid)
          }
        })

        const batch: FetchedMessage[] = []
        for await (const message of client.fetch(range, {
          uid: true,
          envelope: true,
          headers: ['list-id', 'list-unsubscribe', 'precedence'],
          flags: true
        })) {
          batch.push(message as unknown as FetchedMessage)
          if (batch.length >= 250) {
            write(batch)
            batch.length = 0
          }
        }
        if (batch.length > 0) write(batch)

        db.prepare(`
          INSERT INTO sync_state (folder, uidvalidity, last_uid, updated_at)
          VALUES (?, ?, ?, ?)
          ON CONFLICT(folder) DO UPDATE SET
            uidvalidity = excluded.uidvalidity,
            last_uid = excluded.last_uid,
            updated_at = excluded.updated_at
        `).run(folder, uidvalidity, lastUid, new Date().toISOString())

        this.refreshSenderGroups(db)
        const senderGroups = db.prepare('SELECT COUNT(*) AS count FROM sender_groups').get() as { count: number }

        return {
          folder,
          processed,
          senderGroups: senderGroups.count,
          uidvalidity,
          lastUid
        }
      } finally {
        lock.release()
      }
    } finally {
      await client.logout()
    }
  }

  private refreshSenderGroups(db: Database.Database): void {
    const rows = db.prepare(`
      SELECT sender_address, COUNT(*) AS total,
        SUM(unread) AS unread,
        MIN(received_at) AS first_seen,
        MAX(received_at) AS last_seen
      FROM messages
      GROUP BY sender_address
      ORDER BY total DESC
    `).all() as Array<{
      sender_address: string
      total: number
      unread: number
      first_seen: string | null
      last_seen: string | null
    }>

    const groups = new Map<string, {
      addresses: Set<string>
      total: number
      unread: number
      firstSeen: string | null
      lastSeen: string | null
    }>()

    for (const row of rows) {
      const sender = new SenderAddress(row.sender_address)
      const root = sender.getRootDomain()
      const group = groups.get(root) ?? {
        addresses: new Set<string>(),
        total: 0,
        unread: 0,
        firstSeen: null,
        lastSeen: null
      }
      group.addresses.add(row.sender_address)
      group.total += row.total
      group.unread += row.unread
      group.firstSeen = this.earlier(group.firstSeen, row.first_seen)
      group.lastSeen = this.later(group.lastSeen, row.last_seen)
      groups.set(root, group)
    }

    const upsert = db.prepare(`
      INSERT INTO sender_groups (
        root_domain, exact_addresses, total_messages, unread_messages,
        first_seen, last_seen, category, disposition, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(root_domain) DO UPDATE SET
        exact_addresses = excluded.exact_addresses,
        total_messages = excluded.total_messages,
        unread_messages = excluded.unread_messages,
        first_seen = excluded.first_seen,
        last_seen = excluded.last_seen,
        updated_at = excluded.updated_at
    `)

    const currentRoots = new Set(groups.keys())
    const existingRoots = db.prepare('SELECT root_domain FROM sender_groups').all() as Array<{ root_domain: string }>
    const deleteStale = db.prepare('DELETE FROM sender_groups WHERE root_domain = ?')
    const write = db.transaction(() => {
      for (const { root_domain: root } of existingRoots) {
        if (!currentRoots.has(root)) deleteStale.run(root)
      }

      for (const [root, group] of groups) {
        upsert.run(
          root,
          JSON.stringify([...group.addresses]),
          group.total,
          group.unread,
          group.firstSeen,
          group.lastSeen,
          'Unknown',
          'PENDING',
          new Date().toISOString()
        )
      }
    })
    write()
  }

  private readHeaders(headers: unknown): Record<string, string> {
    if (!headers) return {}
    if (!(headers instanceof Map)) return {}
    const result: Record<string, string> = {}
    for (const [key, value] of headers.entries()) {
      result[String(key).toLowerCase()] = String(value)
    }
    return result
  }

  private earlier(a: string | null, b: string | null): string | null {
    if (!a) return b
    if (!b) return a
    return a < b ? a : b
  }

  private later(a: string | null, b: string | null): string | null {
    if (!a) return b
    if (!b) return a
    return a > b ? a : b
  }
}
