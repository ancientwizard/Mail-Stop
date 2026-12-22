import { describe, expect, it } from 'vitest'
import {
  formatActionPreflight,
  formatActionPreview
} from '../../services/ActionOutputFormatter'
import type { ActionPreview } from '../../services/ActionPreview'
import type { ActionPreflight } from '../../services/ImapActionExecutor'

describe('ActionOutputFormatter', () => {
  it('groups the local preview into summary, sender details, and safety notes', () => {
    const preview: ActionPreview = {
      generatedAt: '2026-12-20T12:00:00.000Z',
      lastIndexedAt: '2026-12-20T11:00:00.000Z',
      totalSenderGroupCount: 2,
      totalIndexedMessageCount: 5,
      queuedSenderGroupCount: 1,
      pendingSenderGroupCount: 0,
      keptSenderGroupCount: 0,
      partiallyAppliedSenderGroupCount: 0,
      appliedSenderGroupCount: 1,
      unsupportedSenderGroupCount: 0,
      archiveMessageCount: 0,
      trashMessageCount: 2,
      protectedMessageCount: 1,
      manualBlockSenderGroupCount: 1,
      manualUnsubscribeSenderGroupCount: 0,
      senderGroupsWithoutIndexedMessages: 0,
      groups: [{
        rootDomain: 'news.example',
        displayName: 'Example News',
        exactAddresses: ['offers@news.example'],
        disposition: 'BLOCK',
        dispositionStatus: 'QUEUED',
        trashRetentionWeeks: 0,
        indexedMessageCount: 3,
        unreadMessageCount: 2,
        messagesToArchive: 0,
        messagesToTrash: 2,
        retainedMessageCount: 0,
        protectedMessageCount: 1,
        protectedTerms: ['tax'],
        hasListUnsubscribe: false
      }]
    }

    const output = formatActionPreview('Example', preview)

    expect(output).toContain('MAIL-STOP / ACTION PREVIEW')
    expect(output).toContain('SUMMARY')
    expect(output).toContain('QUEUED SENDERS')
    expect(output).toContain('Example News (news.example)')
    expect(output).toContain('BLOCK / QUEUED')
    expect(output).toContain('NOTES')
    expect(output).toContain('offers@news.example')
  })

  it('makes the live summary and typed confirmation section easy to distinguish', () => {
    const preflight: ActionPreflight = {
      trashFolder: '[Mail]/Trash',
      indexedMessageCount: 2,
      readyMessageCount: 1,
      protectedMessageCount: 1,
      unreadableMessageCount: 0,
      missingMessageCount: 0,
      alreadyInTrashCount: 0,
      groups: [{
        rootDomain: 'news.example',
        exactAddresses: ['offers@news.example'],
        disposition: 'TRASH',
        indexedMessageCount: 2,
        readyMessageCount: 1,
        protectedMessageCount: 1,
        unreadableMessageCount: 0,
        missingMessageCount: 0,
        alreadyInTrashCount: 0
      }]
    }

    const output = formatActionPreflight(preflight)

    expect(output).toContain('LIVE EXECUTION CHECK')
    expect(output).toContain('Nothing has moved yet.')
    expect(output).toContain('Trash destination: [Mail]/Trash')
    expect(output).toContain('BY SENDER')
    expect(output).toContain('CONFIRMATION REQUIRED')
    expect(output).toContain('Anything else cancels.')
  })
})
