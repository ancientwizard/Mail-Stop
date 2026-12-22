import Database from 'better-sqlite3'
import { afterEach, describe, expect, it } from 'vitest'
import { collectFilingPreview } from '../../services/FilingRulePreview'

describe('FilingRulePreview', () => {
  let db: Database.Database | undefined

  afterEach(() => {
    db?.close()
    db = undefined
  })

  it('combines sender, excluded phrase, and date conditions and groups destination years', () => {
    db = createDatabase()
    insertMessage('shop@example.com', 'Tax receipt', '2025-03-14T12:00:00.000Z', 1, 1)
    insertMessage('shop@example.com', 'Receipt', '2024-07-01T12:00:00.000Z', 2, 0)
    insertMessage('shop@example.com', 'Gift receipt', '2024-08-01T12:00:00.000Z', 3, 0)
    insertMessage('customer@example.com', 'Tax receipt', '2025-01-01T12:00:00.000Z', 4, 0)

    const preview = collectFilingPreview(db, [
      { field: 'sender', operator: 'contains', value: '@example.com' },
      { field: 'subject', operator: 'doesNotContain', value: 'gift' },
      { field: 'receivedAt', mode: 'calendar', operator: 'onOrAfter', value: '2024-01-01' }
    ], 'Taxes/{YYYY}')

    expect(preview).toMatchObject({
      matchedCount: 3,
      unreadCount: 1,
      undatedCount: 0,
      destinations: [
        { folder: 'Taxes/2025', messageCount: 2 },
        { folder: 'Taxes/2024', messageCount: 1 }
      ]
    })
    expect(preview.messages.map((message) => message.subject)).toEqual([
      'Tax receipt',
      'Tax receipt',
      'Receipt'
    ])
    expect(preview.messages.every((message) => message.destinationFolder !== null)).toBe(true)
  })

  it('matches any repeated contains value per field and still applies exclusions and other fields', () => {
    db = createDatabase()
    insertMessage('friend@gmail.com', 'Family notes', '2025-05-10T12:00:00.000Z', 1, 0)
    insertMessage('friend@verizon.net', 'Receipt', '2025-05-09T12:00:00.000Z', 2, 1)
    insertMessage('other@example.com', 'Family notes', '2025-05-08T12:00:00.000Z', 3, 0)
    insertMessage('spam@gmail.com', 'Receipt', '2025-05-07T12:00:00.000Z', 4, 0)
    insertMessage('friend@gmail.com', 'Unrelated', '2025-05-06T12:00:00.000Z', 5, 0)
    insertMessage('friend@gmail.com', 'Tax receipt', '2025-05-05T12:00:00.000Z', 6, 0)

    const preview = collectFilingPreview(db, [
      { field: 'sender', operator: 'contains', value: '@gmail.com' },
      { field: 'sender', operator: 'contains', value: '@verizon.net' },
      { field: 'sender', operator: 'doesNotContain', value: 'spam' },
      { field: 'subject', operator: 'contains', value: 'family' },
      { field: 'subject', operator: 'contains', value: 'receipt' }
    ], 'Friends & Family')

    expect(preview.matchedCount).toBe(3)
    expect(preview.unreadCount).toBe(1)
    expect(new Set(preview.messages.map((message) => message.uid))).toEqual(new Set([1, 2, 6]))
  })

  it('reports undated messages that cannot fill a destination date token', () => {
    db = createDatabase()
    insertMessage('shop@example.com', 'Receipt', '2025-05-10T12:00:00.000Z', 1, 0)
    insertMessage('shop@example.com', 'Old receipt', null, 2, 0)

    const preview = collectFilingPreview(db, [
      { field: 'sender', operator: 'contains', value: 'shop' }
    ], 'Receipts/{YYYY-MM}')

    expect(preview.matchedCount).toBe(2)
    expect(preview.undatedCount).toBe(1)
    expect(preview.destinations).toEqual([
      { folder: 'Receipts/2025-05', messageCount: 1 }
    ])
    expect(preview.messages.find((message) => message.receivedAt === null)?.destinationFolder)
      .toBeNull()
  })

  it('matches relative received-date filters using whole-week age boundaries', () => {
    db = createDatabase()
    insertMessage('shop@example.com', 'Older than four weeks', '2025-06-30T12:00:00.000Z', 1, 0)
    insertMessage('shop@example.com', 'Exactly four weeks old', '2025-07-04T12:00:00.000Z', 2, 1)
    insertMessage('shop@example.com', 'Three weeks old', '2025-07-11T12:00:00.000Z', 3, 0)
    insertMessage('shop@example.com', 'Date unknown', null, 4, 0)
    const now = new Date('2025-08-01T12:00:00.000Z').getTime()

    const oldMessages = collectFilingPreview(db, [
      {
        field: 'receivedAt',
        mode: 'relative',
        operator: 'atLeastWeeksOld',
        value: 4
      }
    ], 'Archive', now)
    const recentMessages = collectFilingPreview(db, [
      {
        field: 'receivedAt',
        mode: 'relative',
        operator: 'withinWeeks',
        value: 4
      }
    ], 'Archive', now)

    expect(oldMessages.messages.map((message) => message.uid)).toEqual([2, 1])
    expect(recentMessages.messages.map((message) => message.uid)).toEqual([3, 2])
  })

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
        PRIMARY KEY (folder, uid)
      )
    `)
    db = database
    return database
  }

  function insertMessage(
    sender: string,
    subject: string,
    receivedAt: string | null,
    uid: number,
    unread: number
  ): void {
    db?.prepare(`
      INSERT INTO messages (folder, uid, sender_address, subject, received_at, unread)
      VALUES ('INBOX', ?, ?, ?, ?, ?)
    `).run(uid, sender, subject, receivedAt, unread)
  }
})
