import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { AccountStore } from '../../services/AccountStore'
import { SenderRepository } from '../../services/SenderRepository'

const temporaryDirectories: string[] = []

afterEach(() => {
  for (const directory of temporaryDirectories.splice(0)) {
    rmSync(directory, { recursive: true, force: true })
  }
})

describe('SenderRepository', () => {
  it('returns indexed sender summaries and persists review choices', () => {
    const root = mkdtempSync(join(tmpdir(), 'mail-stop-senders-'))
    temporaryDirectories.push(root)
    const store = new AccountStore(root)
    store.add({
      name: 'test',
      email: 'test@example.com',
      provider: 'imap',
      host: 'imap.example.com',
      port: 993,
      secure: true,
      authType: 'password'
    })
    store.initializeDatabase('test')

    const db = store.openDatabase('test')
    try {
      db.prepare(`
        INSERT INTO sender_groups (
          root_domain, exact_addresses, total_messages, unread_messages,
          first_seen, last_seen, category, disposition, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        'example.com',
        JSON.stringify(['news@example.com']),
        12,
        9,
        '2025-01-01T00:00:00.000Z',
        '2025-02-01T00:00:00.000Z',
        'Unknown',
        'PENDING',
        '2025-02-02T00:00:00.000Z'
      )
      db.prepare(`
        INSERT INTO messages (
          folder, uid, sender_address, subject, received_at, unread, sensitive_terms
        ) VALUES (?, ?, ?, ?, ?, ?, ?)
      `).run(
        'INBOX',
        42,
        'news@example.com',
        'Your monthly statement',
        '2025-02-01T00:00:00.000Z',
        1,
        'statement'
      )

      const repository = new SenderRepository(db)
      expect(repository.list()).toEqual([{
        rootDomain: 'example.com',
        exactAddresses: ['news@example.com'],
        totalMessages: 12,
        unreadMessages: 9,
        unreadRatio: 0.75,
        firstSeen: '2025-01-01T00:00:00.000Z',
        lastSeen: '2025-02-01T00:00:00.000Z',
        category: 'Unknown',
        disposition: 'PENDING'
      }])
      expect(repository.setDisposition('example.com', 'ARCHIVE')).toBe(true)
      expect(repository.list()[0].disposition).toBe('ARCHIVE')
      expect(repository.setDisposition('missing.example', 'KEEP')).toBe(false)
      expect(repository.listRecentMessages('example.com')).toEqual([{
        uid: 42,
        senderAddress: 'news@example.com',
        subject: 'Your monthly statement',
        receivedAt: '2025-02-01T00:00:00.000Z',
        unread: true,
        sensitiveTerms: ['statement']
      }])
      expect(repository.listRecentMessages('missing.example')).toBeNull()
    } finally {
      db.close()
    }
  })
})
