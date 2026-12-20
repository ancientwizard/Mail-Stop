import type Database from 'better-sqlite3'
import type { Disposition } from '../domain/types'

export interface SenderSummary {
  rootDomain: string
  exactAddresses: string[]
  totalMessages: number
  unreadMessages: number
  unreadRatio: number
  firstSeen: string | null
  lastSeen: string | null
  category: string
  disposition: Disposition
}

export interface SenderMessagePreview {
  uid: number
  senderAddress: string
  subject: string
  receivedAt: string | null
  unread: boolean
  sensitiveTerms: string[]
}

export class SenderRepository {
  constructor(private readonly db: Database.Database) {}

  list(): SenderSummary[] {
    const rows = this.db.prepare(`
      SELECT root_domain, exact_addresses, total_messages, unread_messages,
        first_seen, last_seen, category, disposition
      FROM sender_groups
      ORDER BY total_messages DESC, root_domain COLLATE NOCASE
    `).all() as Array<{
      root_domain: string
      exact_addresses: string
      total_messages: number
      unread_messages: number
      first_seen: string | null
      last_seen: string | null
      category: string
      disposition: Disposition
    }>

    return rows.map((row) => ({
      rootDomain: row.root_domain,
      exactAddresses: JSON.parse(row.exact_addresses) as string[],
      totalMessages: row.total_messages,
      unreadMessages: row.unread_messages,
      unreadRatio: row.total_messages === 0 ? 0 : row.unread_messages / row.total_messages,
      firstSeen: row.first_seen,
      lastSeen: row.last_seen,
      category: row.category,
      disposition: row.disposition
    }))
  }

  setDisposition(rootDomain: string, disposition: Disposition): boolean {
    const result = this.db.prepare(`
      UPDATE sender_groups
      SET disposition = ?, updated_at = ?
      WHERE root_domain = ?
    `).run(disposition, new Date().toISOString(), rootDomain)
    return result.changes > 0
  }

  listRecentMessages(rootDomain: string, limit = 8): SenderMessagePreview[] | null {
    const sender = this.list().find((item) => item.rootDomain === rootDomain)
    if (!sender) return null

    const placeholders = sender.exactAddresses.map(() => '?').join(', ')
    const rows = this.db.prepare(`
      SELECT uid, sender_address, subject, received_at, unread, sensitive_terms
      FROM messages
      WHERE sender_address IN (${placeholders})
      ORDER BY received_at DESC, uid DESC
      LIMIT ?
    `).all(...sender.exactAddresses, limit) as Array<{
      uid: number
      sender_address: string
      subject: string
      received_at: string | null
      unread: number
      sensitive_terms: string
    }>

    return rows.map((row) => ({
      uid: row.uid,
      senderAddress: row.sender_address,
      subject: row.subject,
      receivedAt: row.received_at,
      unread: row.unread === 1,
      sensitiveTerms: row.sensitive_terms
        ? row.sensitive_terms.split(',').filter(Boolean)
        : []
    }))
  }
}
