import type Database from 'better-sqlite3'
import type { Disposition, DispositionStatus } from '../domain/types'

export interface ActionPreviewGroup {
  rootDomain: string
  displayName: string
  exactAddresses: string[]
  disposition: 'ARCHIVE' | 'TRASH' | 'UNSUBSCRIBE' | 'BLOCK'
  dispositionStatus: 'QUEUED' | 'PARTIAL'
  trashRetentionWeeks: number
  indexedMessageCount: number
  unreadMessageCount: number
  messagesToArchive: number
  messagesToTrash: number
  retainedMessageCount: number
  protectedMessageCount: number
  protectedTerms: string[]
  hasListUnsubscribe: boolean
}

export interface ActionPreview {
  generatedAt: string
  lastIndexedAt: string | null
  totalSenderGroupCount: number
  totalIndexedMessageCount: number
  queuedSenderGroupCount: number
  pendingSenderGroupCount: number
  keptSenderGroupCount: number
  partiallyAppliedSenderGroupCount: number
  appliedSenderGroupCount: number
  unsupportedSenderGroupCount: number
  archiveMessageCount: number
  trashMessageCount: number
  protectedMessageCount: number
  manualBlockSenderGroupCount: number
  manualUnsubscribeSenderGroupCount: number
  senderGroupsWithoutIndexedMessages: number
  groups: ActionPreviewGroup[]
}

interface SenderPreviewRow {
  root_domain: string
  display_name: string
  exact_addresses: string
  disposition: Disposition
  disposition_status: DispositionStatus
  trash_retention_weeks: number
  indexed_message_count: number
  unread_message_count: number
  eligible_message_count: number
  retained_message_count: number
  sensitive_message_count: number
  sensitive_terms: string | null
  has_list_unsubscribe: number
}

export function collectActionPreview(db: Database.Database): ActionPreview {
  const now = new Date().toISOString()
  const rows = db.prepare(`
    SELECT sg.root_domain, sg.display_name, sg.exact_addresses, sg.disposition,
      sg.disposition_status, sg.trash_retention_weeks,
      COUNT(m.uid) AS indexed_message_count,
      COALESCE(SUM(m.unread), 0) AS unread_message_count,
      COUNT(CASE WHEN m.uid IS NOT NULL AND COALESCE(m.sensitive_terms, '') = ''
        AND (sg.disposition != 'TRASH' OR (
          m.received_at IS NOT NULL
          AND julianday(m.received_at) IS NOT NULL
          AND julianday(m.received_at) <= julianday(?) - sg.trash_retention_weeks * 7
        ))
        THEN 1 END) AS eligible_message_count,
      COUNT(CASE WHEN m.uid IS NOT NULL AND sg.disposition = 'TRASH'
        AND COALESCE(m.sensitive_terms, '') = ''
        AND (
          m.received_at IS NULL
          OR julianday(m.received_at) IS NULL
          OR julianday(m.received_at) > julianday(?) - sg.trash_retention_weeks * 7
        )
        THEN 1 END) AS retained_message_count,
      COUNT(CASE WHEN m.uid IS NOT NULL AND COALESCE(m.sensitive_terms, '') != ''
        THEN 1 END) AS sensitive_message_count,
      GROUP_CONCAT(DISTINCT NULLIF(m.sensitive_terms, '')) AS sensitive_terms,
      MAX(CASE WHEN COALESCE(m.list_unsubscribe, '') != '' THEN 1 ELSE 0 END)
        AS has_list_unsubscribe
    FROM sender_groups AS sg
    LEFT JOIN json_each(sg.exact_addresses) AS address
    LEFT JOIN messages AS m ON m.sender_address = address.value
    GROUP BY sg.root_domain
    ORDER BY sg.total_messages DESC, sg.root_domain COLLATE NOCASE
  `).all(now, now) as SenderPreviewRow[]
  const totalIndexedMessageCount = (db.prepare(
    'SELECT COUNT(*) AS count FROM messages'
  ).get() as { count: number }).count
  const lastIndexedAt = (db.prepare(
    'SELECT MAX(updated_at) AS last_indexed_at FROM sync_state'
  ).get() as { last_indexed_at: string | null }).last_indexed_at

  let pendingSenderGroupCount = 0
  let keptSenderGroupCount = 0
  let partiallyAppliedSenderGroupCount = 0
  let appliedSenderGroupCount = 0
  let unsupportedSenderGroupCount = 0
  let archiveMessageCount = 0
  let trashMessageCount = 0
  let protectedMessageCount = 0
  let manualBlockSenderGroupCount = 0
  let manualUnsubscribeSenderGroupCount = 0
  let senderGroupsWithoutIndexedMessages = 0
  const groups: ActionPreviewGroup[] = []

  for (const row of rows) {
    if (row.disposition === 'BLOCK') manualBlockSenderGroupCount += 1
    if (row.disposition === 'UNSUBSCRIBE') manualUnsubscribeSenderGroupCount += 1
    if (row.disposition_status === 'APPLIED') {
      appliedSenderGroupCount += 1
      continue
    }
    if (row.disposition === 'KEEP') {
      keptSenderGroupCount += 1
      continue
    }
    if (row.disposition === 'PENDING' || row.disposition_status === 'NONE') {
      pendingSenderGroupCount += 1
      continue
    }
    if (row.disposition_status !== 'QUEUED' && row.disposition_status !== 'PARTIAL') {
      unsupportedSenderGroupCount += 1
      continue
    }
    if (!isPreviewDisposition(row.disposition)) {
      unsupportedSenderGroupCount += 1
      continue
    }

    if (row.indexed_message_count === 0) senderGroupsWithoutIndexedMessages += 1
    const hasMessageMove = row.disposition !== 'UNSUBSCRIBE'
    const protectedCount = hasMessageMove ? row.sensitive_message_count : 0
    const eligibleCount = hasMessageMove ? row.eligible_message_count : 0
    const messagesToArchive = row.disposition === 'ARCHIVE' ? eligibleCount : 0
    const messagesToTrash = row.disposition === 'TRASH' || row.disposition === 'BLOCK'
      ? eligibleCount
      : 0

    archiveMessageCount += messagesToArchive
    trashMessageCount += messagesToTrash
    protectedMessageCount += protectedCount
    if (row.disposition_status === 'PARTIAL') partiallyAppliedSenderGroupCount += 1

    groups.push({
      rootDomain: row.root_domain,
      displayName: row.display_name,
      exactAddresses: parseAddresses(row.exact_addresses),
      disposition: row.disposition,
      dispositionStatus: row.disposition_status,
      trashRetentionWeeks: row.trash_retention_weeks,
      indexedMessageCount: row.indexed_message_count,
      unreadMessageCount: row.unread_message_count,
      messagesToArchive,
      messagesToTrash,
      retainedMessageCount: row.retained_message_count,
      protectedMessageCount: protectedCount,
      protectedTerms: parseTerms(row.sensitive_terms),
      hasListUnsubscribe: row.has_list_unsubscribe === 1
    })
  }

  return {
    generatedAt: new Date().toISOString(),
    lastIndexedAt,
    totalSenderGroupCount: rows.length,
    totalIndexedMessageCount,
    queuedSenderGroupCount: groups.length,
    pendingSenderGroupCount,
    keptSenderGroupCount,
    partiallyAppliedSenderGroupCount,
    appliedSenderGroupCount,
    unsupportedSenderGroupCount,
    archiveMessageCount,
    trashMessageCount,
    protectedMessageCount,
    manualBlockSenderGroupCount,
    manualUnsubscribeSenderGroupCount,
    senderGroupsWithoutIndexedMessages,
    groups
  }
}

function isPreviewDisposition(
  disposition: Disposition
): disposition is ActionPreviewGroup['disposition'] {
  return disposition === 'ARCHIVE'
    || disposition === 'TRASH'
    || disposition === 'UNSUBSCRIBE'
    || disposition === 'BLOCK'
}

function parseAddresses(value: string): string[] {
  const addresses: unknown = JSON.parse(value)
  if (!Array.isArray(addresses) || addresses.some((address) => typeof address !== 'string')) {
    throw new Error('Invalid exact_addresses data in sender_groups')
  }
  return addresses
}

function parseTerms(value: string | null): string[] {
  return [...new Set((value ?? '').split(',').map((term) => term.trim()).filter(Boolean))]
}
