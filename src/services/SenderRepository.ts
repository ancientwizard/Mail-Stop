import type Database from 'better-sqlite3'
import type {
  SenderBehaviorLabel,
  SenderIdentityLabel,
  SenderRelationshipLabel,
  SenderSectorLabel
} from '../domain/SenderClassification'
import type { Disposition, DispositionStatus } from '../domain/types'
import {
  isTrashRetentionWeeks,
  type TrashRetentionWeeks
} from '../domain/TrashRetention'
import type { IndexedMessageReference } from './ImapMessagePreview'

export interface SenderTagSelections {
  identityLabels: SenderIdentityLabel[] | null
  sectorLabels: SenderSectorLabel[] | null
  relationshipLabels: SenderRelationshipLabel[] | null
  behaviorLabels: SenderBehaviorLabel[] | null
}

export interface SenderGroupSuggestion {
  rootDomain: string
  exactAddresses: string[]
  totalMessages: number
  unreadMessages: number
  firstSeen: string | null
  lastSeen: string | null
  suggestedDisplayName: string
  suggestedIdentityLabels: SenderIdentityLabel[]
  suggestedSectorLabels: SenderSectorLabel[]
  suggestedRelationshipLabels: SenderRelationshipLabel[]
  suggestedBehaviorLabels: SenderBehaviorLabel[]
}

export interface SenderSummary extends SenderGroupSuggestion {
  unreadRatio: number
  displayName: string
  displayNameManual: boolean
  identityLabels: SenderIdentityLabel[]
  sectorLabels: SenderSectorLabel[]
  relationshipLabels: SenderRelationshipLabel[]
  behaviorLabels: SenderBehaviorLabel[]
  identityLabelsManual: boolean
  sectorLabelsManual: boolean
  relationshipLabelsManual: boolean
  behaviorLabelsManual: boolean
  disposition: Disposition
  dispositionStatus: DispositionStatus
  trashRetentionWeeks: TrashRetentionWeeks
}

export interface SenderMessagePreview {
  folder: string
  uid: number
  messageId: string | null
  senderAddress: string
  subject: string
  receivedAt: string | null
  unread: boolean
  sensitiveTerms: string[]
  listId: string | null
  listUnsubscribe: string | null
  precedence: string | null
}

export class SenderRepository {
  constructor(private readonly db: Database.Database) {}

  list(): SenderSummary[] {
    const rows = this.db.prepare(`
      SELECT root_domain, exact_addresses, total_messages, unread_messages,
        first_seen, last_seen, display_name, suggested_display_name, display_name_manual,
        identity_labels, suggested_identity_labels, identity_labels_manual,
        sector_labels, suggested_sector_labels, sector_labels_manual,
        relationship_labels, suggested_relationship_labels, relationship_labels_manual,
        behavior_labels, suggested_behavior_labels, behavior_labels_manual,
        disposition, disposition_status, trash_retention_weeks
      FROM sender_groups
      ORDER BY total_messages DESC, root_domain COLLATE NOCASE
    `).all() as Array<{
      root_domain: string
      exact_addresses: string
      total_messages: number
      unread_messages: number
      first_seen: string | null
      last_seen: string | null
      display_name: string
      suggested_display_name: string
      display_name_manual: number
      identity_labels: string
      suggested_identity_labels: string
      identity_labels_manual: number
      sector_labels: string
      suggested_sector_labels: string
      sector_labels_manual: number
      relationship_labels: string
      suggested_relationship_labels: string
      relationship_labels_manual: number
      behavior_labels: string
      suggested_behavior_labels: string
      behavior_labels_manual: number
      disposition: Disposition
      disposition_status: DispositionStatus
      trash_retention_weeks: number
    }>

    return rows.map((row) => ({
      rootDomain: row.root_domain,
      exactAddresses: parseJsonArray<string>(row.exact_addresses),
      totalMessages: row.total_messages,
      unreadMessages: row.unread_messages,
      unreadRatio: row.total_messages === 0 ? 0 : row.unread_messages / row.total_messages,
      firstSeen: row.first_seen,
      lastSeen: row.last_seen,
      displayName: row.display_name,
      suggestedDisplayName: row.suggested_display_name,
      displayNameManual: row.display_name_manual === 1,
      identityLabels: parseJsonArray<SenderIdentityLabel>(row.identity_labels),
      suggestedIdentityLabels: parseJsonArray<SenderIdentityLabel>(row.suggested_identity_labels),
      identityLabelsManual: row.identity_labels_manual === 1,
      sectorLabels: parseJsonArray<SenderSectorLabel>(row.sector_labels),
      suggestedSectorLabels: parseJsonArray<SenderSectorLabel>(row.suggested_sector_labels),
      sectorLabelsManual: row.sector_labels_manual === 1,
      relationshipLabels: parseJsonArray<SenderRelationshipLabel>(row.relationship_labels),
      suggestedRelationshipLabels: parseJsonArray<SenderRelationshipLabel>(
        row.suggested_relationship_labels
      ),
      relationshipLabelsManual: row.relationship_labels_manual === 1,
      behaviorLabels: parseJsonArray<SenderBehaviorLabel>(row.behavior_labels),
      suggestedBehaviorLabels: parseJsonArray<SenderBehaviorLabel>(row.suggested_behavior_labels),
      behaviorLabelsManual: row.behavior_labels_manual === 1,
      disposition: row.disposition,
      dispositionStatus: row.disposition_status,
      trashRetentionWeeks: isTrashRetentionWeeks(row.trash_retention_weeks)
        ? row.trash_retention_weeks
        : 0
    }))
  }

  setTags(
    rootDomain: string,
    selections: SenderTagSelections,
    displayName: string | null | undefined
  ): boolean {
    const result = this.db.prepare(`
      UPDATE sender_groups
      SET display_name = CASE WHEN ? = 1
          THEN COALESCE(?, suggested_display_name) ELSE display_name END,
        display_name_manual = CASE WHEN ? = 1
          THEN ? ELSE display_name_manual END,
        identity_labels = COALESCE(?, suggested_identity_labels),
        identity_labels_manual = ?,
        sector_labels = COALESCE(?, suggested_sector_labels),
        sector_labels_manual = ?,
        relationship_labels = COALESCE(?, suggested_relationship_labels),
        relationship_labels_manual = ?,
        behavior_labels = COALESCE(?, suggested_behavior_labels),
        behavior_labels_manual = ?,
        updated_at = ?
      WHERE root_domain = ?
    `).run(
      displayName === undefined ? 0 : 1,
      displayName,
      displayName === undefined ? 0 : 1,
      displayName !== null && displayName !== undefined ? 1 : 0,
      serializeSelection(selections.identityLabels),
      selections.identityLabels === null ? 0 : 1,
      serializeSelection(selections.sectorLabels),
      selections.sectorLabels === null ? 0 : 1,
      serializeSelection(selections.relationshipLabels),
      selections.relationshipLabels === null ? 0 : 1,
      serializeSelection(selections.behaviorLabels),
      selections.behaviorLabels === null ? 0 : 1,
      new Date().toISOString(),
      rootDomain
    )
    return result.changes > 0
  }

  refreshSuggestions(groups: SenderGroupSuggestion[]): void {
    const currentRoots = new Set(groups.map((group) => group.rootDomain))
    const existing = this.db.prepare('SELECT root_domain FROM sender_groups').all() as Array<{
      root_domain: string
    }>
    const remove = this.db.prepare('DELETE FROM sender_groups WHERE root_domain = ?')
    const upsert = this.db.prepare(`
      INSERT INTO sender_groups (
        root_domain, exact_addresses, total_messages, unread_messages, first_seen, last_seen,
        display_name, suggested_display_name, identity_labels, suggested_identity_labels,
        sector_labels, suggested_sector_labels, relationship_labels,
        suggested_relationship_labels, behavior_labels, suggested_behavior_labels, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(root_domain) DO UPDATE SET
        exact_addresses = excluded.exact_addresses,
        total_messages = excluded.total_messages,
        unread_messages = excluded.unread_messages,
        first_seen = excluded.first_seen,
        last_seen = excluded.last_seen,
        display_name = CASE WHEN sender_groups.display_name_manual = 1
          THEN sender_groups.display_name ELSE excluded.suggested_display_name END,
        suggested_display_name = excluded.suggested_display_name,
        identity_labels = CASE WHEN sender_groups.identity_labels_manual = 1
          THEN sender_groups.identity_labels ELSE excluded.suggested_identity_labels END,
        suggested_identity_labels = excluded.suggested_identity_labels,
        sector_labels = CASE WHEN sender_groups.sector_labels_manual = 1
          THEN sender_groups.sector_labels ELSE excluded.suggested_sector_labels END,
        suggested_sector_labels = excluded.suggested_sector_labels,
        relationship_labels = CASE WHEN sender_groups.relationship_labels_manual = 1
          THEN sender_groups.relationship_labels ELSE excluded.suggested_relationship_labels END,
        suggested_relationship_labels = excluded.suggested_relationship_labels,
        behavior_labels = CASE WHEN sender_groups.behavior_labels_manual = 1
          THEN sender_groups.behavior_labels ELSE excluded.suggested_behavior_labels END,
        suggested_behavior_labels = excluded.suggested_behavior_labels,
        disposition_status = CASE
          WHEN sender_groups.disposition = 'PENDING' THEN 'NONE'
          WHEN sender_groups.disposition_status = 'APPLIED'
            AND excluded.total_messages > sender_groups.total_messages THEN 'QUEUED'
          ELSE sender_groups.disposition_status
        END,
        updated_at = excluded.updated_at
    `)
    const write = this.db.transaction(() => {
      for (const { root_domain: root } of existing) {
        if (!currentRoots.has(root)) remove.run(root)
      }
      const updatedAt = new Date().toISOString()
      for (const group of groups) {
        upsert.run(
          group.rootDomain,
          JSON.stringify(group.exactAddresses),
          group.totalMessages,
          group.unreadMessages,
          group.firstSeen,
          group.lastSeen,
          group.suggestedDisplayName,
          group.suggestedDisplayName,
          JSON.stringify(group.suggestedIdentityLabels),
          JSON.stringify(group.suggestedIdentityLabels),
          JSON.stringify(group.suggestedSectorLabels),
          JSON.stringify(group.suggestedSectorLabels),
          JSON.stringify(group.suggestedRelationshipLabels),
          JSON.stringify(group.suggestedRelationshipLabels),
          JSON.stringify(group.suggestedBehaviorLabels),
          JSON.stringify(group.suggestedBehaviorLabels),
          updatedAt
        )
      }
    })
    write()
  }

  setDisposition(
    rootDomain: string,
    disposition: Disposition,
    trashRetentionWeeks?: TrashRetentionWeeks
  ): boolean {
    if (trashRetentionWeeks !== undefined && !isTrashRetentionWeeks(trashRetentionWeeks)) {
      throw new Error('Unsupported Trash retention period')
    }
    const result = this.db.prepare(`
      UPDATE sender_groups
      SET disposition = ?,
        disposition_status = CASE WHEN ? IN ('PENDING', 'KEEP') THEN 'NONE' ELSE 'QUEUED' END,
        trash_retention_weeks = COALESCE(?, trash_retention_weeks),
        updated_at = ?
      WHERE root_domain = ?
    `).run(
      disposition,
      disposition,
      trashRetentionWeeks ?? null,
      new Date().toISOString(),
      rootDomain
    )
    return result.changes > 0
  }

  listRecentMessages(rootDomain: string, limit = 50): SenderMessagePreview[] | null {
    const sender = this.list().find((item) => item.rootDomain === rootDomain)
    if (!sender) return null

    const placeholders = sender.exactAddresses.map(() => '?').join(', ')
    const rows = this.db.prepare(`
      SELECT folder, uid, message_id, sender_address, subject, received_at,
        unread, sensitive_terms, list_id, list_unsubscribe, precedence
      FROM messages
      WHERE sender_address IN (${placeholders})
      ORDER BY received_at DESC, uid DESC
      LIMIT ?
    `).all(...sender.exactAddresses, limit) as Array<{
      folder: string
      uid: number
      message_id: string | null
      sender_address: string
      subject: string
      received_at: string | null
      unread: number
      sensitive_terms: string
      list_id: string | null
      list_unsubscribe: string | null
      precedence: string | null
    }>

    return rows.map((row) => ({
      folder: row.folder,
      uid: row.uid,
      messageId: row.message_id,
      senderAddress: row.sender_address,
      subject: row.subject,
      receivedAt: row.received_at,
      unread: row.unread === 1,
      sensitiveTerms: row.sensitive_terms
        ? row.sensitive_terms.split(',').filter(Boolean)
        : [],
      listId: row.list_id,
      listUnsubscribe: row.list_unsubscribe,
      precedence: row.precedence
    }))
  }

  getMessageReference(folder: string, uid: number): IndexedMessageReference | null {
    const row = this.db.prepare(`
      SELECT messages.folder, messages.uid, messages.message_id,
        messages.sender_address, sync_state.uidvalidity
      FROM messages
      LEFT JOIN sync_state ON sync_state.folder = messages.folder
      WHERE messages.folder = ? AND messages.uid = ?
    `).get(folder, uid) as {
      folder: string
      uid: number
      message_id: string | null
      sender_address: string
      uidvalidity: number | null
    } | undefined

    return row
      ? {
          folder: row.folder,
          uid: row.uid,
          uidvalidity: row.uidvalidity,
          senderAddress: row.sender_address,
          messageId: row.message_id
        }
      : null
  }

  getMessageDistillation(folder: string, uid: number): string | null | undefined {
    const row = this.db.prepare(`
      SELECT body_distillation
      FROM messages
      WHERE folder = ? AND uid = ?
    `).get(folder, uid) as { body_distillation: string | null } | undefined
    return row?.body_distillation
  }
}

function parseJsonArray<T extends string>(value: string): T[] {
  const parsed: unknown = JSON.parse(value)
  if (!Array.isArray(parsed) || parsed.some((item) => typeof item !== 'string')) {
    throw new Error('Invalid sender label data in sender_groups')
  }
  return parsed as T[]
}

function serializeSelection<T extends string>(selection: T[] | null): string | null {
  return selection === null ? null : JSON.stringify(selection)
}
