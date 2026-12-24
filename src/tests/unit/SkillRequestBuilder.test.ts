import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { AccountStore } from '../../services/AccountStore'
import {
  buildEmailTriageRequest,
  parseMessageUids
} from '../../services/SkillRequestBuilder'

const temporaryDirectories: string[] = []

afterEach(() => {
  for (const directory of temporaryDirectories.splice(0)) {
    rmSync(directory, { recursive: true, force: true })
  }
})

function createIndexedAccount() {
  const root = mkdtempSync(join(tmpdir(), 'mail-stop-skill-request-'))
  temporaryDirectories.push(root)
  const store = new AccountStore(root)
  store.add({
    name: 'lydia',
    email: 'lydia@example.test',
    provider: 'imap',
    host: 'imap.example.test',
    port: 993,
    secure: true,
    authType: 'password'
  })
  store.initializeDatabase('lydia')
  return store.openDatabase('lydia')
}

describe('parseMessageUids', () => {
  it('parses comma-separated positive UIDs and preserves their order', () => {
    expect(parseMessageUids('42, 7,19')).toEqual([42, 7, 19])
  })

  it.each(['', '1,,2', '0', '-1', '1.5', '9007199254740992'])(
    'rejects invalid UID input %j',
    (value) => {
      expect(() => parseMessageUids(value)).toThrow()
    }
  )

  it('rejects duplicate UIDs', () => {
    expect(() => parseMessageUids('7,7')).toThrow('duplicate UIDs')
  })
})

describe('buildEmailTriageRequest', () => {
  it('maps selected indexed messages into schema-shaped JSON in requested order', () => {
    const db = createIndexedAccount()
    const body = {
      schemaVersion: 1,
      visibleContent: {
        text: 'Your order shipped. Unsubscribe here.',
        mode: 'verbatim',
        truncated: false
      },
      links: [{
        url: 'https://shop.example.test/order/42',
        label: 'Track order',
        tracking: false
      }],
      images: [],
      nonVisibleContent: [],
      quotedHistoryRemoved: false
    }
    db.prepare(`
      INSERT INTO messages (
        folder, uid, sender_address, display_name, subject, received_at,
        list_id, list_unsubscribe, precedence, body_distillation
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      'INBOX',
      42,
      'orders@example.test',
      'Example Store',
      'Shipping update',
      '2026-12-01T10:00:00.000Z',
      'orders.example.test',
      null,
      'bulk',
      JSON.stringify(body)
    )
    db.prepare(`
      INSERT INTO messages (folder, uid, sender_address, subject, received_at)
      VALUES (?, ?, ?, ?, ?)
    `).run('INBOX', 7, 'alerts@example.test', 'Security notice', null)

    try {
      const request = buildEmailTriageRequest(db, {
        accountName: 'lydia',
        folder: 'INBOX',
        uids: [42, 7],
        enabledTags: ['intent.transactional'],
        requestId: 'test-request'
      })

      expect(request).toEqual({
        schema_version: '1.0',
        request_id: 'test-request',
        messages: [
          {
            id: 'mail-stop/lydia/INBOX/42',
            sender: { address: 'orders@example.test', display_name: 'Example Store' },
            subject: 'Shipping update',
            received_at: '2026-12-01T10:00:00.000Z',
            body: {
              text: 'Your order shipped. Unsubscribe here.',
              body_truncated: false
            },
            metadata: {
              has_links: true,
              has_images: false,
              has_unsubscribe: true,
              links: ['https://shop.example.test/order/42'],
              headers: {
                'List-ID': 'orders.example.test',
                'List-Unsubscribe': null,
                Precedence: 'bulk'
              }
            }
          },
          {
            id: 'mail-stop/lydia/INBOX/7',
            sender: { address: 'alerts@example.test', display_name: null },
            subject: 'Security notice',
            received_at: null,
            body: null,
            metadata: {
              has_links: null,
              has_images: null,
              has_unsubscribe: false,
              headers: {
                'List-ID': null,
                'List-Unsubscribe': null,
                Precedence: null
              }
            }
          }
        ],
        policy: {
          enabled_tags: ['intent.transactional'],
          allowed_action_types: ['TAG', 'NO_ACTION', 'REQUEST_REVIEW'],
          allowed_custom_tags: [],
          allowed_destinations: [],
          require_review_for: ['DELETE_PERMANENTLY', 'TRASH', 'CREATE_FOLDER', 'FORWARD', 'SEND'],
          default_action: 'NO_ACTION'
        }
      })
      expect(JSON.parse(JSON.stringify(request))).toEqual(request)
    } finally {
      db.close()
    }
  })

  it('rejects missing indexed messages and malformed stored distillations', () => {
    const db = createIndexedAccount()
    db.prepare(`
      INSERT INTO messages (folder, uid, sender_address, body_distillation)
      VALUES (?, ?, ?, ?)
    `).run('INBOX', 42, 'orders@example.test', '{"schemaVersion":2}')

    try {
      expect(() => buildEmailTriageRequest(db, {
        accountName: 'lydia',
        folder: 'INBOX',
        uids: [99],
        enabledTags: []
      })).toThrow('Message UID(s) not found')
      expect(() => buildEmailTriageRequest(db, {
        accountName: 'lydia',
        folder: 'INBOX',
        uids: [42],
        enabledTags: []
      })).toThrow('unsupported or invalid format')
    } finally {
      db.close()
    }
  })
})
