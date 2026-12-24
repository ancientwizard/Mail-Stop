import { randomUUID } from 'node:crypto'
import type Database from 'better-sqlite3'
import { EmailBodyDistiller } from '../domain/EmailBodyDistiller'

export interface EmailTriageRequest {
  schema_version: '1.0'
  request_id: string
  messages: EmailTriageMessage[]
  policy: {
    enabled_tags: string[]
    allowed_action_types: ['TAG', 'NO_ACTION', 'REQUEST_REVIEW']
    allowed_custom_tags: []
    allowed_destinations: string[]
    require_review_for: ['DELETE_PERMANENTLY', 'TRASH', 'CREATE_FOLDER', 'FORWARD', 'SEND']
    default_action: 'NO_ACTION'
  }
}

export interface EmailTriageMessage {
  id: string
  sender: {
    address: string
    display_name: string | null
  }
  subject: string | null
  received_at: string | null
  body: {
    text: string
    body_truncated: boolean
  } | null
  metadata: {
    has_links: boolean | null
    has_images: boolean | null
    has_unsubscribe: boolean
    links?: string[]
    headers: {
      'List-ID': string | null
      'List-Unsubscribe': string | null
      Precedence: string | null
    }
  }
}

interface IndexedMessage {
  folder: string
  uid: number
  sender_address: string
  display_name: string
  subject: string
  received_at: string | null
  list_id: string | null
  list_unsubscribe: string | null
  precedence: string | null
  body_distillation: string | null
}

export interface EmailTriageRequestOptions {
  accountName: string
  folder: string
  uids: number[]
  enabledTags: string[]
  requestId?: string
}

const bodyDistiller = new EmailBodyDistiller()

export function parseMessageUids(value: string): number[] {
  const parts = value.split(',').map((part) => part.trim())
  if (parts.length === 0 || parts.some((part) => !/^[1-9]\d*$/.test(part))) {
    throw new Error('--messages must be a comma-separated list of positive message UIDs')
  }

  const uids = parts.map(Number)
  if (uids.some((uid) => !Number.isSafeInteger(uid))) {
    throw new Error('--messages contains a UID outside the safe integer range')
  }
  const uniqueUids = new Set(uids)
  if (uniqueUids.size !== uids.length) {
    throw new Error('--messages must not contain duplicate UIDs')
  }
  return uids
}

export function buildEmailTriageRequest(
  db: Database.Database,
  options: EmailTriageRequestOptions
): EmailTriageRequest {
  if (!options.accountName.trim()) throw new Error('Account name must not be empty')
  if (!options.folder.trim()) throw new Error('Folder must not be empty')
  if (options.uids.length === 0) throw new Error('Select at least one message UID')
  if (options.uids.some((uid) => !Number.isSafeInteger(uid) || uid < 1)) {
    throw new Error('Message UIDs must be positive safe integers')
  }
  if (new Set(options.uids).size !== options.uids.length) {
    throw new Error('Message UIDs must not contain duplicates')
  }
  if (
    options.enabledTags.some((tag) => !tag.trim())
    || new Set(options.enabledTags).size !== options.enabledTags.length
  ) {
    throw new Error('Enabled tag keys must be non-empty and unique')
  }

  const placeholders = options.uids.map(() => '?').join(', ')
  const rows = db.prepare(`
    SELECT folder, uid, sender_address, display_name, subject, received_at,
      list_id, list_unsubscribe, precedence, body_distillation
    FROM messages
    WHERE folder = ? AND uid IN (${placeholders})
  `).all(options.folder, ...options.uids) as IndexedMessage[]
  const byUid = new Map(rows.map((row) => [row.uid, row]))
  const missingUids = options.uids.filter((uid) => !byUid.has(uid))
  if (missingUids.length > 0) {
    throw new Error(
      `Message UID(s) not found in indexed folder "${options.folder}": ${missingUids.join(', ')}`
    )
  }

  const messages = options.uids.map((uid) => {
    const row = byUid.get(uid)
    if (!row) throw new Error(`Message UID ${uid} could not be loaded`)
    const distillation = row.body_distillation === null
      ? null
      : bodyDistiller.deserialize(row.body_distillation)
    const links = distillation?.links
      .map((link) => link.url)
      .filter((url) => url.length <= 2_048)
      .slice(0, 50)
    const bodyText = distillation?.visibleContent.text ?? null
    const receivedAt = normalizeReceivedAt(row.received_at, row.folder, row.uid)

    return {
      id: `mail-stop/${encodeURIComponent(options.accountName)}/`
        + `${encodeURIComponent(row.folder)}/${row.uid}`,
      sender: {
        address: row.sender_address,
        display_name: row.display_name || null
      },
      subject: row.subject || null,
      received_at: receivedAt,
      body: distillation
        ? {
            text: bodyText ?? '',
            body_truncated: distillation.visibleContent.truncated
          }
        : null,
      metadata: {
        has_links: distillation ? distillation.links.length > 0 : null,
        has_images: distillation ? distillation.images.length > 0 : null,
        has_unsubscribe: row.list_unsubscribe !== null
          || (bodyText !== null && /\bunsubscribe\b/i.test(bodyText)),
        ...(links ? { links } : {}),
        headers: {
          'List-ID': row.list_id,
          'List-Unsubscribe': row.list_unsubscribe,
          Precedence: row.precedence
        }
      }
    }
  })

  const requestId = options.requestId ?? randomUUID()
  if (!requestId.trim()) throw new Error('Request ID must not be empty')

  return {
    schema_version: '1.0',
    request_id: requestId,
    messages,
    policy: {
      enabled_tags: options.enabledTags,
      allowed_action_types: ['TAG', 'NO_ACTION', 'REQUEST_REVIEW'],
      allowed_custom_tags: [],
      allowed_destinations: [],
      require_review_for: ['DELETE_PERMANENTLY', 'TRASH', 'CREATE_FOLDER', 'FORWARD', 'SEND'],
      default_action: 'NO_ACTION'
    }
  }
}

function normalizeReceivedAt(
  value: string | null,
  folder: string,
  uid: number
): string | null {
  if (value === null) return null
  const timestamp = Date.parse(value)
  if (!Number.isFinite(timestamp)) {
    throw new Error(`Indexed message ${folder}/${uid} has an invalid received date`)
  }
  return new Date(timestamp).toISOString()
}
