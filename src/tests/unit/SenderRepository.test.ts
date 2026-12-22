import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { AccountStore } from '../../services/AccountStore'
import {
  SenderRepository,
  type SenderGroupSuggestion,
  type SenderTagSelections
} from '../../services/SenderRepository'

const temporaryDirectories: string[] = []

afterEach(() => {
  for (const directory of temporaryDirectories.splice(0)) {
    rmSync(directory, { recursive: true, force: true })
  }
})

describe('SenderRepository', () => {
  it('preserves independent manual facet overrides across analysis and resets to suggestions', () => {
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
      const suggestion: SenderGroupSuggestion = {
        rootDomain: 'example.com',
        exactAddresses: ['news@example.com'],
        totalMessages: 12,
        unreadMessages: 9,
        firstSeen: '2025-01-01T00:00:00.000Z',
        lastSeen: '2025-02-01T00:00:00.000Z',
        suggestedDisplayName: 'Example News',
        suggestedIdentityLabels: ['ORGANIZATION'],
        suggestedSectorLabels: [],
        suggestedRelationshipLabels: [],
        suggestedBehaviorLabels: ['NEWSLETTER']
      }
      repository.refreshSuggestions([suggestion])
      expect(repository.list()).toEqual([{
        rootDomain: 'example.com',
        exactAddresses: ['news@example.com'],
        totalMessages: 12,
        unreadMessages: 9,
        unreadRatio: 0.75,
        firstSeen: '2025-01-01T00:00:00.000Z',
        lastSeen: '2025-02-01T00:00:00.000Z',
        displayName: 'Example News',
        suggestedDisplayName: 'Example News',
        displayNameManual: false,
        identityLabels: ['ORGANIZATION'],
        suggestedIdentityLabels: ['ORGANIZATION'],
        identityLabelsManual: false,
        sectorLabels: [],
        suggestedSectorLabels: [],
        sectorLabelsManual: false,
        relationshipLabels: [],
        suggestedRelationshipLabels: [],
        relationshipLabelsManual: false,
        behaviorLabels: ['NEWSLETTER'],
        suggestedBehaviorLabels: ['NEWSLETTER'],
        behaviorLabelsManual: false,
        disposition: 'PENDING',
        dispositionStatus: 'NONE',
        trashRetentionWeeks: 0
      }])

      expect(repository.setDisposition('example.com', 'ARCHIVE')).toBe(true)
      expect(repository.list()[0]).toMatchObject({
        disposition: 'ARCHIVE',
        dispositionStatus: 'QUEUED'
      })
      expect(repository.setDisposition('missing.example', 'KEEP')).toBe(false)

      const manualSelections: SenderTagSelections = {
        identityLabels: ['PERSON', 'ORGANIZATION'],
        sectorLabels: null,
        relationshipLabels: ['KNOWN_CONTACT'],
        behaviorLabels: ['SPAM_SUSPICIOUS']
      }
      expect(repository.setTags('example.com', manualSelections, 'My News')).toBe(true)
      expect(repository.setTags('example.com', manualSelections, undefined)).toBe(true)

      const refreshed: SenderGroupSuggestion = {
        ...suggestion,
        totalMessages: 13,
        unreadMessages: 10,
        lastSeen: '2025-03-01T00:00:00.000Z',
        suggestedDisplayName: 'Example Digest',
        suggestedIdentityLabels: ['ORGANIZATION'],
        suggestedSectorLabels: ['FINANCIAL'],
        suggestedRelationshipLabels: ['PERSONAL_CORRESPONDENCE'],
        suggestedBehaviorLabels: ['BULK', 'NEWSLETTER']
      }
      repository.refreshSuggestions([refreshed])
      expect(repository.list()[0]).toMatchObject({
        identityLabels: ['PERSON', 'ORGANIZATION'],
        suggestedIdentityLabels: ['ORGANIZATION'],
        identityLabelsManual: true,
        sectorLabels: ['FINANCIAL'],
        suggestedSectorLabels: ['FINANCIAL'],
        sectorLabelsManual: false,
        relationshipLabels: ['KNOWN_CONTACT'],
        suggestedRelationshipLabels: ['PERSONAL_CORRESPONDENCE'],
        relationshipLabelsManual: true,
        behaviorLabels: ['SPAM_SUSPICIOUS'],
        suggestedBehaviorLabels: ['BULK', 'NEWSLETTER'],
        behaviorLabelsManual: true,
        displayName: 'My News',
        suggestedDisplayName: 'Example Digest',
        displayNameManual: true,
        totalMessages: 13,
        disposition: 'ARCHIVE',
        dispositionStatus: 'QUEUED'
      })

      expect(repository.setTags('example.com', {
        identityLabels: null,
        sectorLabels: null,
        relationshipLabels: null,
        behaviorLabels: null
      }, null)).toBe(true)
      expect(repository.list()[0]).toMatchObject({
        identityLabels: ['ORGANIZATION'],
        sectorLabels: ['FINANCIAL'],
        relationshipLabels: ['PERSONAL_CORRESPONDENCE'],
        behaviorLabels: ['BULK', 'NEWSLETTER'],
        identityLabelsManual: false,
        sectorLabelsManual: false,
        relationshipLabelsManual: false,
        behaviorLabelsManual: false,
        displayName: 'Example Digest',
        displayNameManual: false
      })

      expect(repository.setTags('example.com', {
        identityLabels: [],
        sectorLabels: null,
        relationshipLabels: null,
        behaviorLabels: null
      }, undefined)).toBe(true)
      repository.refreshSuggestions([{
        ...refreshed,
        suggestedIdentityLabels: ['PERSON', 'ORGANIZATION'],
        suggestedSectorLabels: ['LEGAL']
      }])
      expect(repository.list()[0]).toMatchObject({
        identityLabels: [],
        suggestedIdentityLabels: ['PERSON', 'ORGANIZATION'],
        identityLabelsManual: true,
        sectorLabels: ['LEGAL'],
        sectorLabelsManual: false
      })

      expect(repository.setTags('missing.example', {
        identityLabels: null,
        sectorLabels: null,
        relationshipLabels: null,
        behaviorLabels: null
      }, null)).toBe(false)
      expect(repository.listRecentMessages('example.com')).toEqual([{
        folder: 'INBOX',
        uid: 42,
        messageId: null,
        senderAddress: 'news@example.com',
        subject: 'Your monthly statement',
        receivedAt: '2025-02-01T00:00:00.000Z',
        unread: true,
        sensitiveTerms: ['statement'],
        listId: null,
        listUnsubscribe: null,
        precedence: null
      }])
      db.prepare(`
        INSERT INTO sync_state (folder, uidvalidity, last_uid, updated_at)
        VALUES (?, ?, ?, ?)
      `).run('INBOX', 42, 42, '2025-02-01T00:00:00.000Z')
      expect(repository.getMessageReference('INBOX', 42)).toEqual({
        folder: 'INBOX',
        uid: 42,
        uidvalidity: 42,
        senderAddress: 'news@example.com',
        messageId: null
      })
      expect(repository.setDisposition('example.com', 'TRASH', 2)).toBe(true)
      repository.refreshSuggestions([refreshed])
      expect(repository.list()[0].trashRetentionWeeks).toBe(2)
      expect(repository.listRecentMessages('missing.example')).toBeNull()
    } finally {
      db.close()
    }
  })
})
