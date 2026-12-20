import Database from 'better-sqlite3'
import { afterEach, describe, expect, it } from 'vitest'
import { collectActionPreview } from '../../services/ActionPreview'

describe('ActionPreview', () => {
  let db: Database.Database | undefined

  afterEach(() => {
    db?.close()
    db = undefined
  })

  it('previews queued moves, excludes sensitive messages, and leaves local data unchanged', () => {
    db = new Database(':memory:')
    db.exec(`
      CREATE TABLE sync_state (updated_at TEXT NOT NULL);
      CREATE TABLE sender_groups (
        root_domain TEXT PRIMARY KEY,
        exact_addresses TEXT NOT NULL,
        total_messages INTEGER NOT NULL,
        display_name TEXT NOT NULL,
        disposition TEXT NOT NULL,
        disposition_status TEXT NOT NULL
      );
      CREATE TABLE messages (
        folder TEXT NOT NULL,
        uid INTEGER NOT NULL,
        sender_address TEXT NOT NULL,
        unread INTEGER NOT NULL DEFAULT 0,
        sensitive_terms TEXT NOT NULL DEFAULT '',
        list_unsubscribe TEXT,
        PRIMARY KEY (folder, uid)
      );
      INSERT INTO sync_state VALUES ('2026-12-20T12:00:00.000Z');
      INSERT INTO sender_groups VALUES
        ('archive.example', '["archive@archive.example"]', 2, 'Archive News', 'ARCHIVE', 'QUEUED'),
        ('block.example', '["hello@block.example"]', 2, 'Blocked Newsletter', 'BLOCK', 'QUEUED'),
        ('unsub.example', '["news@unsub.example"]', 1, 'News Digest', 'UNSUBSCRIBE', 'QUEUED'),
        ('empty.example', '["empty@empty.example"]', 0, 'Empty Group', 'TRASH', 'QUEUED'),
        ('pending.example', '["pending@pending.example"]', 1, 'Pending Group', 'PENDING', 'NONE'),
        ('keep.example', '["friend@keep.example"]', 1, 'Known Friend', 'KEEP', 'NONE');
      INSERT INTO messages VALUES
        ('INBOX', 1, 'archive@archive.example', 1, '', '<mailto:leave@archive.example>'),
        ('INBOX', 2, 'archive@archive.example', 0, 'legal', '<mailto:leave@archive.example>'),
        ('INBOX', 3, 'hello@block.example', 1, '', NULL),
        ('INBOX', 4, 'hello@block.example', 0, 'password', NULL),
        ('INBOX', 5, 'news@unsub.example', 1, 'tax', '<https://unsub.example>'),
        ('INBOX', 6, 'pending@pending.example', 0, '', NULL),
        ('INBOX', 7, 'friend@keep.example', 0, '', NULL);
    `)

    const preview = collectActionPreview(db)

    expect(preview).toMatchObject({
      lastIndexedAt: '2026-12-20T12:00:00.000Z',
      totalSenderGroupCount: 6,
      totalIndexedMessageCount: 7,
      queuedSenderGroupCount: 4,
      pendingSenderGroupCount: 1,
      keptSenderGroupCount: 1,
      partiallyAppliedSenderGroupCount: 0,
      appliedSenderGroupCount: 0,
      archiveMessageCount: 1,
      trashMessageCount: 1,
      protectedMessageCount: 2,
      manualBlockSenderGroupCount: 1,
      manualUnsubscribeSenderGroupCount: 1,
      senderGroupsWithoutIndexedMessages: 1
    })
    expect(preview.groups).toEqual([
      {
        rootDomain: 'archive.example',
        displayName: 'Archive News',
        exactAddresses: ['archive@archive.example'],
        disposition: 'ARCHIVE',
        dispositionStatus: 'QUEUED',
        indexedMessageCount: 2,
        unreadMessageCount: 1,
        messagesToArchive: 1,
        messagesToTrash: 0,
        protectedMessageCount: 1,
        protectedTerms: ['legal'],
        hasListUnsubscribe: true
      },
      {
        rootDomain: 'block.example',
        displayName: 'Blocked Newsletter',
        exactAddresses: ['hello@block.example'],
        disposition: 'BLOCK',
        dispositionStatus: 'QUEUED',
        indexedMessageCount: 2,
        unreadMessageCount: 1,
        messagesToArchive: 0,
        messagesToTrash: 1,
        protectedMessageCount: 1,
        protectedTerms: ['password'],
        hasListUnsubscribe: false
      },
      {
        rootDomain: 'unsub.example',
        displayName: 'News Digest',
        exactAddresses: ['news@unsub.example'],
        disposition: 'UNSUBSCRIBE',
        dispositionStatus: 'QUEUED',
        indexedMessageCount: 1,
        unreadMessageCount: 1,
        messagesToArchive: 0,
        messagesToTrash: 0,
        protectedMessageCount: 0,
        protectedTerms: ['tax'],
        hasListUnsubscribe: true
      },
      {
        rootDomain: 'empty.example',
        displayName: 'Empty Group',
        exactAddresses: ['empty@empty.example'],
        disposition: 'TRASH',
        dispositionStatus: 'QUEUED',
        indexedMessageCount: 0,
        unreadMessageCount: 0,
        messagesToArchive: 0,
        messagesToTrash: 0,
        protectedMessageCount: 0,
        protectedTerms: [],
        hasListUnsubscribe: false
      }
    ])
    expect(db.prepare('SELECT COUNT(*) AS count FROM messages').get()).toEqual({ count: 7 })
    expect(db.prepare(`
      SELECT root_domain, disposition FROM sender_groups ORDER BY root_domain
    `).all()).toEqual([
      { root_domain: 'archive.example', disposition: 'ARCHIVE' },
      { root_domain: 'block.example', disposition: 'BLOCK' },
      { root_domain: 'empty.example', disposition: 'TRASH' },
      { root_domain: 'keep.example', disposition: 'KEEP' },
      { root_domain: 'pending.example', disposition: 'PENDING' },
      { root_domain: 'unsub.example', disposition: 'UNSUBSCRIBE' }
    ])
  })

  it('does not requeue applied groups but keeps BLOCK visible as a manual provider action', () => {
    db = new Database(':memory:')
    db.exec(`
      CREATE TABLE sync_state (updated_at TEXT NOT NULL);
      CREATE TABLE sender_groups (
        root_domain TEXT PRIMARY KEY,
        exact_addresses TEXT NOT NULL,
        total_messages INTEGER NOT NULL,
        display_name TEXT NOT NULL,
        disposition TEXT NOT NULL,
        disposition_status TEXT NOT NULL
      );
      CREATE TABLE messages (
        folder TEXT NOT NULL,
        uid INTEGER NOT NULL,
        sender_address TEXT NOT NULL,
        unread INTEGER NOT NULL DEFAULT 0,
        sensitive_terms TEXT NOT NULL DEFAULT '',
        list_unsubscribe TEXT,
        PRIMARY KEY (folder, uid)
      );
      INSERT INTO sender_groups VALUES
        ('blocked.example', '["blocked@blocked.example"]', 0, 'Blocked', 'BLOCK', 'APPLIED'),
        ('partial.example', '["partial@partial.example"]', 1, 'Partial', 'TRASH', 'PARTIAL');
      INSERT INTO messages VALUES ('INBOX', 1, 'partial@partial.example', 0, '', NULL);
    `)

    const preview = collectActionPreview(db)
    expect(preview).toMatchObject({
      queuedSenderGroupCount: 1,
      appliedSenderGroupCount: 1,
      partiallyAppliedSenderGroupCount: 1,
      manualBlockSenderGroupCount: 1,
      trashMessageCount: 1
    })
    expect(preview.groups.map((group) => group.rootDomain)).toEqual(['partial.example'])
  })
})
