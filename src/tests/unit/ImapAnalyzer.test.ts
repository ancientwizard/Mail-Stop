import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { AccountStore } from '../../services/AccountStore'
import { EmailBodyDistiller } from '../../domain/EmailBodyDistiller'

const mocks = vi.hoisted(() => {
  const state: { client: unknown } = { client: undefined }
  const ImapFlow = vi.fn(function (this: object) {
    return state.client
  })
  return { state, ImapFlow }
})
vi.mock('imapflow', () => ({ ImapFlow: mocks.ImapFlow }))

import {
  ImapAnalyzer,
  parseFetchedHeaders,
  serializeReceivedAt
} from '../../services/ImapAnalyzer'

const temporaryDirectories: string[] = []

afterEach(() => {
  mocks.ImapFlow.mockClear()
  mocks.state.client = undefined
  for (const directory of temporaryDirectories.splice(0)) {
    rmSync(directory, { recursive: true, force: true })
  }
})

describe('serializeReceivedAt', () => {
  it('serializes Date and string envelope dates', () => {
    expect(serializeReceivedAt(new Date('2025-02-01T00:00:00.000Z'), 1))
      .toBe('2025-02-01T00:00:00.000Z')
    expect(serializeReceivedAt('2025-02-01T00:00:00.000Z', 2))
      .toBe('2025-02-01T00:00:00.000Z')
  })

  it('normalizes CET and CEST timezone abbreviations', () => {
    expect(serializeReceivedAt('Wed, 12 May 2021 19:28:42 CEST', 14879))
      .toBe('2021-05-12T17:28:42.000Z')
    expect(serializeReceivedAt('Mon, 01 Nov 2021 22:31:51 CET', 15902))
      .toBe('2021-11-01T21:31:51.000Z')
  })

  it('interprets the dotted timestamp format as UTC without accepting invalid dates', () => {
    const warning = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    try {
      expect(serializeReceivedAt('2025.02.27-16.07.37', 39807))
        .toBe('2025-02-27T16:07:37.000Z')
      expect(serializeReceivedAt('2025.02.30-16.07.37', 39807)).toBeNull()
      expect(warning).toHaveBeenCalledWith(
        'Warning: Invalid received date for message UID 39807; received value '
        + '"2025.02.30-16.07.37"; indexing it without a date.'
      )
    } finally {
      warning.mockRestore()
    }
  })

  it('preserves missing dates and warns while allowing invalid dates to be indexed', () => {
    expect(serializeReceivedAt(undefined, 1)).toBeNull()
    const warning = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    try {
      expect(serializeReceivedAt('not a date', 42)).toBeNull()
      expect(warning).toHaveBeenCalledWith(
        'Warning: Invalid received date for message UID 42; received value "not a date"; '
        + 'indexing it without a date.'
      )
    } finally {
      warning.mockRestore()
    }
  })

  it('rejects implausibly far-future dates and identifies their received values', () => {
    const warning = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    try {
      expect(serializeReceivedAt('Wed, 04 Jun 9474 01:38:45 GMT', 46242)).toBeNull()
      const localDate = 'Wed Jun 03 9474 20:38:45 GMT-0500 (Central Daylight Time)'
      expect(serializeReceivedAt(localDate, 46242)).toBeNull()
      expect(warning).toHaveBeenCalledWith(
        expect.stringContaining(
          'Warning: Implausibly future received date for message UID 46242; received value '
          + '"Wed Jun 03 9474 20:38:45 GMT-0500 (Central Daylight Time)"'
        )
      )
    } finally {
      warning.mockRestore()
    }
  })

  it('falls back to IMAP INTERNALDATE and warns with both date values', () => {
    const warning = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    const internalDate = new Date('2025-06-04T01:38:45.000Z')
    try {
      expect(serializeReceivedAt(
        'Wed Jun 03 9474 20:38:45 GMT-0500 (Central Daylight Time)',
        46242,
        internalDate
      )).toBe('2025-06-04T01:38:45.000Z')
      expect(warning).toHaveBeenCalledWith(
        'Warning: Implausibly future received date for message UID 46242; received value '
        + '"Wed Jun 03 9474 20:38:45 GMT-0500 (Central Daylight Time)"; '
        + 'using IMAP INTERNALDATE "2025-06-04T01:38:45.000Z" instead.'
      )
    } finally {
      warning.mockRestore()
    }
  })

  it('uses IMAP INTERNALDATE when the envelope provides no date', () => {
    const warning = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    const internalDate = new Date('2022-05-07T06:56:48.000Z')
    try {
      expect(serializeReceivedAt(undefined, 17156, internalDate))
        .toBe('2022-05-07T06:56:48.000Z')
      expect(warning).toHaveBeenCalledWith(
        'Warning: No usable received date for message UID 17156; received value "<missing>"; '
        + 'using IMAP INTERNALDATE "2022-05-07T06:56:48.000Z" instead.'
      )
    } finally {
      warning.mockRestore()
    }
  })
})

describe('ImapAnalyzer UID checkpointing', () => {
  it('reports reprocess progress every 2,500 scanned messages and at completion', async () => {
    const directory = mkdtempSync(join(tmpdir(), 'mail-stop-imap-test-'))
    temporaryDirectories.push(directory)
    const store = new AccountStore(directory)
    const account = store.add({
      name: 'progress',
      email: 'account@example.test',
      provider: 'imap',
      host: 'imap.example.test',
      port: 993,
      secure: true,
      authType: 'password'
    })
    store.initializeDatabase('progress')
    const db = store.openDatabase('progress')
    const total = 2_501
    const progress: Array<{ scanned: number; total: number }> = []
    const client = {
      connect: vi.fn(async () => undefined),
      logout: vi.fn(async () => undefined),
      getMailboxLock: vi.fn(async () => ({ release: vi.fn() })),
      mailbox: { uidValidity: 42n, uidNext: total + 1 },
      search: vi.fn(async () => Array.from({ length: total }, (_, index) => index + 1)),
      fetch: vi.fn(async function* () {
        for (let uid = 1; uid <= total; uid += 1) {
          yield {
            uid,
            envelope: {
              from: [{ address: 'sender@example.test' }],
              subject: `Message ${uid}`,
              date: new Date('2025-01-02T00:00:00.000Z')
            },
            flags: new Set<string>()
          }
        }
      })
    }
    mocks.state.client = client

    try {
      const result = await new ImapAnalyzer().analyze(account, {
        username: 'account@example.test',
        password: 'secret',
        authType: 'password'
      }, db, {
        reprocess: true,
        onProgress: (update) => progress.push(update)
      })

      expect(result.scannedCount).toBe(total)
      expect(result.totalCount).toBe(total)
      expect(progress).toEqual([
        { scanned: 0, total },
        { scanned: 2_500, total },
        { scanned: total, total }
      ])
    } finally {
      db.close()
    }
  })

  it('reprocesses saved message bodies without changing queued dispositions', async () => {
    const directory = mkdtempSync(join(tmpdir(), 'mail-stop-imap-test-'))
    temporaryDirectories.push(directory)
    const store = new AccountStore(directory)
    const account = store.add({
      name: 'reprocess',
      email: 'account@example.test',
      provider: 'imap',
      host: 'imap.example.test',
      port: 993,
      secure: true,
      authType: 'password'
    })
    store.initializeDatabase('reprocess')
    const db = store.openDatabase('reprocess')
    db.prepare(`
      INSERT INTO sync_state (folder, uidvalidity, last_uid, updated_at)
      VALUES (?, ?, ?, ?)
    `).run('INBOX', 42, 1, '2025-01-01T00:00:00.000Z')
    db.prepare(`
      INSERT INTO messages (folder, uid, sender_address, subject, received_at)
      VALUES (?, ?, ?, ?, ?)
    `).run('INBOX', 1, 'sender@example.test', 'Old subject', '2025-01-01T00:00:00.000Z')
    db.prepare(`
      INSERT INTO sender_groups (
        root_domain, exact_addresses, total_messages, disposition,
        disposition_status, trash_retention_weeks, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?)
    `).run(
      'example.test',
      JSON.stringify(['sender@example.test']),
      1,
      'TRASH',
      'QUEUED',
      4,
      '2025-01-01T00:00:00.000Z'
    )

    const client = {
      connect: vi.fn(async () => undefined),
      logout: vi.fn(async () => undefined),
      getMailboxLock: vi.fn(async () => ({ release: vi.fn() })),
      mailbox: { uidValidity: 42n, uidNext: 2 },
      search: vi.fn(async () => [1]),
      fetch: vi.fn(async function* () {
        yield {
          uid: 1,
          envelope: {
            from: [{ address: 'sender@example.test' }],
            subject: 'Updated subject',
            date: new Date('2025-01-02T00:00:00.000Z')
          },
          source: Buffer.from(
            'From: sender@example.test\r\n'
            + 'Subject: Updated subject\r\n'
            + 'Content-Type: text/plain; charset=utf-8\r\n\r\n'
            + 'Your order is ready for pickup.'
          ),
          headers: Buffer.alloc(0),
          flags: new Set<string>()
        }
      })
    }
    mocks.state.client = client

    try {
      await new ImapAnalyzer().analyze(account, {
        username: 'account@example.test',
        password: 'secret',
        authType: 'password'
      }, db, { reprocess: true })

      const message = db.prepare(`
        SELECT subject, body_distillation
        FROM messages WHERE folder = ? AND uid = ?
      `).get('INBOX', 1) as { subject: string; body_distillation: string }
      expect(message.subject).toBe('Updated subject')
      expect(new EmailBodyDistiller().deserialize(message.body_distillation).visibleContent.text)
        .toBe('Your order is ready for pickup.')
      expect(db.prepare(`
        SELECT disposition, disposition_status, trash_retention_weeks
        FROM sender_groups WHERE root_domain = ?
      `).get('example.test')).toEqual({
        disposition: 'TRASH',
        disposition_status: 'QUEUED',
        trash_retention_weeks: 4
      })
    } finally {
      db.close()
    }
  })

  it('fetches by UID and advances past empty UID ranges without skipping future messages', async () => {
    const directory = mkdtempSync(join(tmpdir(), 'mail-stop-imap-test-'))
    temporaryDirectories.push(directory)
    const store = new AccountStore(directory)
    const account = store.add({
      name: 'sample',
      email: 'account@example.test',
      provider: 'imap',
      host: 'imap.example.test',
      port: 993,
      secure: true,
      authType: 'password'
    })
    store.initializeDatabase('sample')
    const db = store.openDatabase('sample')
    db.prepare('INSERT INTO sync_state (folder, uidvalidity, last_uid, updated_at) VALUES (?, ?, ?, ?)')
      .run('INBOX', 42, 5, '2025-01-01T00:00:00.000Z')

    const fetchCalls: Array<{ range: string | number[]; uid: boolean | undefined }> = []
    const client = {
      connect: vi.fn(async () => undefined),
      logout: vi.fn(async () => undefined),
      getMailboxLock: vi.fn(async () => ({ release: vi.fn() })),
      mailbox: { uidValidity: 42n, uidNext: 8 },
      search: vi.fn(async ({ uid }: { uid: string }) => uid === '6:7' ? [] : [8]),
      fetch: vi.fn(async function* (
        range: string | number[],
        _query: unknown,
        options?: { uid?: boolean }
      ) {
        fetchCalls.push({ range, uid: options?.uid })
        if (Array.isArray(range) && range.includes(8)) {
          yield {
            uid: 8,
            envelope: {
              from: [{ address: 'sender@example.test' }],
              subject: 'Hello',
              date: new Date('2025-01-02T00:00:00.000Z')
            },
            headers: Buffer.alloc(0),
            flags: new Set<string>()
          }
        }
      })
    }
    mocks.state.client = client

    try {
      const analyzer = new ImapAnalyzer()
      const credentials = {
        username: 'account@example.test',
        password: 'secret',
        authType: 'password' as const
      }

      const emptyBatch = await analyzer.analyze(account, credentials, db, { limit: 2 })
      expect(emptyBatch.processed).toBe(0)
      expect(emptyBatch.lastUid).toBe(7)
      expect(client.search).toHaveBeenCalledWith({ uid: '6:7' }, { uid: true })
      expect(fetchCalls).toHaveLength(0)

      db.prepare(`
        INSERT INTO messages (folder, uid, sender_address, received_at)
        VALUES (?, ?, ?, ?)
      `).run('INBOX', 8, 'sender@example.test', '9474-06-04T01:38:45.000Z')
      client.mailbox.uidNext = 9
      const nextBatch = await analyzer.analyze(account, credentials, db, { limit: 2 })
      expect(nextBatch.processed).toBe(1)
      expect(nextBatch.lastUid).toBe(8)
      expect(nextBatch.oldestReceivedAt).toBe('2025-01-02T00:00:00.000Z')
      expect(client.search).toHaveBeenLastCalledWith({ uid: '8:8' }, { uid: true })
      expect(fetchCalls).toEqual([{ range: [8], uid: true }])
      expect(db.prepare('SELECT received_at FROM messages WHERE folder = ? AND uid = ?')
        .get('INBOX', 8)).toEqual({ received_at: '2025-01-02T00:00:00.000Z' })
    } finally {
      db.close()
    }
  })

  it('limits by message count across sparse UIDs and checkpoints the last selected UID', async () => {
    const directory = mkdtempSync(join(tmpdir(), 'mail-stop-imap-test-'))
    temporaryDirectories.push(directory)
    const store = new AccountStore(directory)
    const account = store.add({
      name: 'sample',
      email: 'account@example.test',
      provider: 'imap',
      host: 'imap.example.test',
      port: 993,
      secure: true,
      authType: 'password'
    })
    store.initializeDatabase('sample')
    const db = store.openDatabase('sample')
    db.prepare('INSERT INTO sync_state (folder, uidvalidity, last_uid, updated_at) VALUES (?, ?, ?, ?)')
      .run('INBOX', 42, 5, '2025-01-01T00:00:00.000Z')

    const fetchCalls: Array<{ range: string | number[]; uid: boolean | undefined }> = []
    const client = {
      connect: vi.fn(async () => undefined),
      logout: vi.fn(async () => undefined),
      getMailboxLock: vi.fn(async () => ({ release: vi.fn() })),
      mailbox: { uidValidity: 42n, uidNext: 201 },
      search: vi.fn(async () => [200, 8, 100]),
      fetch: vi.fn(async function* (
        range: string | number[],
        _query: unknown,
        options?: { uid?: boolean }
      ) {
        fetchCalls.push({ range, uid: options?.uid })
        if (!Array.isArray(range)) return
        for (const uid of range) {
          yield {
            uid,
            envelope: {
              from: [{ address: 'sender@example.test' }],
              subject: `Message ${uid}`,
              date: new Date('2025-01-02T00:00:00.000Z')
            },
            headers: Buffer.alloc(0),
            flags: new Set<string>()
          }
        }
      })
    }
    mocks.state.client = client

    try {
      const analyzer = new ImapAnalyzer()
      const result = await analyzer.analyze(account, {
        username: 'account@example.test',
        password: 'secret',
        authType: 'password'
      }, db, { limit: 2 })

      expect(result.processed).toBe(2)
      expect(result.lastUid).toBe(100)
      expect(client.search).toHaveBeenCalledWith({ uid: '6:200' }, { uid: true })
      expect(fetchCalls).toEqual([{ range: [8, 100], uid: true }])
    } finally {
      db.close()
    }
  })
})

describe('parseFetchedHeaders', () => {
  it('parses requested headers from the Buffer returned by IMAP and unfolds continuation lines', () => {
    const headers = Buffer.from(
      'List-ID: <news.example>\r\n'
      + 'List-Unsubscribe: <mailto:leave@example.com>,\r\n'
      + ' <https://example.com/unsubscribe>\r\n'
      + 'Precedence: bulk\r\n'
      + 'X-Other: ignored\r\n'
      + '\r\n'
    )

    expect(parseFetchedHeaders(headers)).toEqual({
      'list-id': '<news.example>',
      'list-unsubscribe': '<mailto:leave@example.com>, <https://example.com/unsubscribe>',
      precedence: 'bulk'
    })
  })

  it('continues to accept Map headers and ignores unrelated values', () => {
    expect(parseFetchedHeaders(new Map([
      ['List-ID', '<news.example>'],
      ['x-other', 'ignored']
    ]))).toEqual({
      'list-id': '<news.example>'
    })
  })
})
