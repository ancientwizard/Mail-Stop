import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { AccountStore } from '../../services/AccountStore'
import { defaultImapHost, inferProvider } from '../../services/ImapProviderDefaults'

const temporaryDirectories: string[] = []

afterEach(() => {
  for (const directory of temporaryDirectories.splice(0)) {
    rmSync(directory, { recursive: true, force: true })
  }
})

function createStore(): { store: AccountStore; root: string } {
  const root = mkdtempSync(join(tmpdir(), 'mail-stop-'))
  temporaryDirectories.push(root)
  return { store: new AccountStore(root), root }
}

describe('AccountStore', () => {
  it('creates isolated account configuration and database projects', () => {
    const { store } = createStore()
    const account = store.add({
      name: 'sample',
      email: 'demo@example.test',
      provider: 'gmail',
      host: 'imap.gmail.com',
      port: 993,
      secure: true,
      authType: 'password'
    })

    expect(account.name).toBe('sample')
    expect(store.list().map((item) => item.name)).toEqual(['sample'])

    store.initializeDatabase('sample')
    const db = store.openDatabase('sample')
    expect(db.prepare('SELECT COUNT(*) AS count FROM messages').get()).toEqual({ count: 0 })
    expect(db.prepare(`
      SELECT COUNT(*) AS count FROM sqlite_master
      WHERE type = 'table' AND name = 'filing_rules'
    `).get()).toEqual({ count: 1 })
    db.close()
  })

  it('resets local analysis data while preserving account configuration and audit history', () => {
    const { store } = createStore()
    store.add({
      name: 'resettable',
      email: 'demo@example.test',
      provider: 'gmail',
      host: 'imap.gmail.com',
      port: 993,
      secure: true,
      authType: 'password'
    })
    store.setCredentials('resettable', {
      username: 'demo@example.test',
      password: 'app-password',
      authType: 'password'
    })

    store.initializeDatabase('resettable')
    const db = store.openDatabase('resettable')
    db.prepare('INSERT INTO messages (folder, uid, sender_address) VALUES (?, ?, ?)')
      .run('INBOX', 1, 'sender@example.test')
    db.prepare(`
      INSERT INTO sender_groups (root_domain, exact_addresses, updated_at)
      VALUES (?, ?, ?)
    `).run('example.test', '["sender@example.test"]', '2025-01-01T00:00:00.000Z')
    db.prepare('INSERT INTO sync_state (folder, last_uid, updated_at) VALUES (?, ?, ?)')
      .run('INBOX', 1, '2025-01-01T00:00:00.000Z')
    db.prepare('INSERT INTO sent_correspondents (folder, uid, correspondent) VALUES (?, ?, ?)')
      .run('Sent', 1, 'sender@example.test')
    db.prepare('INSERT INTO audit_log (action, result, created_at) VALUES (?, ?, ?)')
      .run('TRASH', 'Moved to Trash', '2025-01-01T00:00:00.000Z')
    db.prepare(`
      INSERT INTO filing_rules (name, filters_json, destination_template, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?)
    `).run(
      'Tax receipts',
      JSON.stringify([{ field: 'subject', operator: 'contains', value: 'receipt' }]),
      'Taxes/{YYYY}',
      '2025-01-01T00:00:00.000Z',
      '2025-01-01T00:00:00.000Z'
    )
    db.close()

    store.resetEmailIndex('resettable')

    const reset = store.openDatabase('resettable')
    for (const table of [
      'messages',
      'sender_groups',
      'sync_state',
      'sent_correspondents',
      'filing_rule_moves'
    ]) {
      expect(reset.prepare(`SELECT COUNT(*) AS count FROM ${table}`).get())
        .toEqual({ count: 0 })
    }
    expect(reset.prepare('SELECT COUNT(*) AS count FROM audit_log').get())
      .toEqual({ count: 1 })
    expect(reset.prepare('SELECT COUNT(*) AS count FROM filing_rules').get())
      .toEqual({ count: 1 })
    reset.close()
    expect(store.get('resettable').email).toBe('demo@example.test')
    expect(store.getCredentials('resettable').username).toBe('demo@example.test')
  })

  it('adds sender-tag columns to existing account databases', () => {
    const { store } = createStore()
    store.add({
      name: 'legacy',
      email: 'legacy@example.com',
      provider: 'imap',
      host: 'imap.example.com',
      port: 993,
      secure: true,
      authType: 'password'
    })
    store.initializeDatabase('legacy')

    const db = store.openDatabase('legacy')
    db.exec(`
      ALTER TABLE sender_groups DROP COLUMN display_name;
      ALTER TABLE sender_groups DROP COLUMN suggested_display_name;
      ALTER TABLE sender_groups DROP COLUMN display_name_manual;
      ALTER TABLE sender_groups DROP COLUMN suggested_category;
      ALTER TABLE sender_groups DROP COLUMN sender_type;
      ALTER TABLE sender_groups DROP COLUMN suggested_sender_type;
      ALTER TABLE sender_groups DROP COLUMN category_manual;
      ALTER TABLE sender_groups DROP COLUMN sender_type_manual;
      ALTER TABLE sender_groups DROP COLUMN disposition_status;
      ALTER TABLE messages DROP COLUMN body_signals;
      ALTER TABLE messages DROP COLUMN body_distillation;
    `)
    db.close()

    store.initializeDatabase('legacy')
    const migrated = store.openDatabase('legacy')
    const columns = migrated.prepare('PRAGMA table_info(sender_groups)').all() as Array<{ name: string }>
    expect(columns.map((column) => column.name)).toEqual(expect.arrayContaining([
      'display_name',
      'suggested_display_name',
      'display_name_manual',
      'suggested_category',
      'sender_type',
      'suggested_sender_type',
      'category_manual',
      'sender_type_manual',
      'identity_labels',
      'suggested_identity_labels',
      'identity_labels_manual',
      'sector_labels',
      'suggested_sector_labels',
      'sector_labels_manual',
      'relationship_labels',
      'suggested_relationship_labels',
      'relationship_labels_manual',
      'behavior_labels',
      'suggested_behavior_labels',
      'behavior_labels_manual',
      'disposition_status'
    ]))
    const messageColumns = migrated.prepare('PRAGMA table_info(messages)').all() as Array<{ name: string }>
    expect(messageColumns.map((column) => column.name)).toEqual(expect.arrayContaining([
      'body_signals',
      'body_distillation'
    ]))
    migrated.close()
  })

  it('migrates legacy manual choices into their corresponding facets', () => {
    const { store } = createStore()
    store.add({
      name: 'legacy-tags',
      email: 'legacy@example.com',
      provider: 'imap',
      host: 'imap.example.com',
      port: 993,
      secure: true,
      authType: 'password'
    })
    store.initializeDatabase('legacy-tags')

    const db = store.openDatabase('legacy-tags')
    db.prepare(`
      INSERT INTO sender_groups (
        root_domain, exact_addresses, total_messages, unread_messages,
        sender_type, suggested_sender_type, category, suggested_category,
        category_manual, sender_type_manual, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      'newsletter.example',
      '["person@newsletter.example"]',
      4,
      2,
      'PERSON',
      'ORGANIZATION',
      'Newsletter or Promotion',
      'Unknown',
      1,
      0,
      '2025-01-01T00:00:00.000Z'
    )
    db.prepare(`
      INSERT INTO sender_groups (
        root_domain, exact_addresses, total_messages, unread_messages,
        sender_type, suggested_sender_type, category, suggested_category,
        category_manual, sender_type_manual, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      'known.example',
      '["friend@known.example"]',
      2,
      0,
      'UNKNOWN',
      'UNKNOWN',
      'Individual / Safe',
      'Unknown',
      1,
      0,
      '2025-01-01T00:00:00.000Z'
    )
    db.close()

    store.initializeDatabase('legacy-tags')
    const migrated = store.openDatabase('legacy-tags')
    const rows = migrated.prepare(`
      SELECT root_domain, identity_labels, identity_labels_manual,
        relationship_labels, relationship_labels_manual,
        behavior_labels, behavior_labels_manual
      FROM sender_groups
      ORDER BY root_domain
    `).all() as Array<{
      root_domain: string
      identity_labels: string
      identity_labels_manual: number
      relationship_labels: string
      relationship_labels_manual: number
      behavior_labels: string
      behavior_labels_manual: number
    }>
    expect(rows).toEqual([
      {
        root_domain: 'known.example',
        identity_labels: '["PERSON"]',
        identity_labels_manual: 1,
        relationship_labels: '["KNOWN_CONTACT"]',
        relationship_labels_manual: 1,
        behavior_labels: '[]',
        behavior_labels_manual: 0
      },
      {
        root_domain: 'newsletter.example',
        identity_labels: '["PERSON"]',
        identity_labels_manual: 0,
        relationship_labels: '[]',
        relationship_labels_manual: 0,
        behavior_labels: '["NEWSLETTER"]',
        behavior_labels_manual: 1
      }
    ])
    migrated.close()
  })

  it('stores credentials separately and rejects unsafe account names', () => {
    const { store } = createStore()
    store.add({
      name: 'personal',
      email: 'user@verizon.net',
      provider: 'aol',
      host: 'imap.aol.com',
      port: 993,
      secure: true,
      authType: 'password'
    })

    store.setCredentials('personal', {
      username: 'user@verizon.net',
      password: 'test-app-password',
      authType: 'password'
    })

    const credentialPath = join(store.projectPath('personal'), 'credentials.json')
    expect(JSON.parse(readFileSync(credentialPath, 'utf8'))).toMatchObject({
      username: 'user@verizon.net'
    })
    expect(store.getCredentials('personal').password).toBe('test-app-password')
    expect(() => store.get('../bad')).toThrow('Account names')
  })
})

describe('IMAP provider defaults', () => {
  it('infers Gmail and AOL-hosted Verizon accounts from their email domains', () => {
    expect(inferProvider('demo@gmail.com')).toBe('gmail')
    expect(inferProvider('user@verizon.net')).toBe('aol')
    expect(defaultImapHost(inferProvider('user@gmail.com'))).toBe('imap.gmail.com')
    expect(defaultImapHost(inferProvider('user@verizon.net'))).toBe('imap.aol.com')
  })

  it('requires an explicit host for unknown providers', () => {
    expect(inferProvider('user@example.org')).toBe('imap')
    expect(defaultImapHost('imap')).toBeUndefined()
  })
})
