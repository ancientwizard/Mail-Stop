import { ImapFlow, type MailboxLockObject } from 'imapflow'
import type Database from 'better-sqlite3'
import type { AccountConfig, AccountCredentials } from '../types/Account'
import {
  analyzeMessageContent,
  analyzeMessageSource,
  maxMessageSourceBytes
} from '../domain/MessageContentAnalyzer'
import { SensitiveKeywordGuard } from '../domain/SensitiveKeywordGuard'
import { SenderAddress } from '../domain/SenderAddress'
import {
  assessIndividualEvidence,
  suggestSenderDisplayName,
  suggestSenderTags
} from '../domain/SenderClassification'
import { SenderRepository, type SenderGroupSuggestion } from './SenderRepository'
import { resolveSentFolder } from './ImapFolderResolver'
import { getMessageFetchOptions } from './ImapFetchOptions'

export interface AnalysisOptions {
  folder?: string
  limit?: number
  sentMail?: boolean
  reprocess?: boolean
}

export interface AnalysisResult {
  folder: string
  processed: number
  senderGroups: number
  uidvalidity: number | null
  lastUid: number
}

interface FetchedMessage {
  uid: number
  envelope?: {
    from?: Array<{ name?: string; address?: string }>
    to?: Array<{ name?: string; address?: string }>
    subject?: string
    date?: Date
    messageId?: string
  }
  headers?: unknown
  source?: Buffer
  flags?: Set<string>
  sensitiveTerms?: string[]
  bodySignals?: string[]
}

export class ImapAnalyzer {
  constructor(private readonly guard = new SensitiveKeywordGuard()) {}

  async analyze(
    account: AccountConfig,
    credentials: AccountCredentials,
    db: Database.Database,
    options: AnalysisOptions = {}
  ): Promise<AnalysisResult> {
    if (options.reprocess && options.limit) {
      throw new Error('Cannot combine --reprocess with --limit; a partial rescan would leave the checkpoint ambiguous')
    }

    const client = new ImapFlow({
      host: account.host,
      port: account.port,
      secure: account.secure,
      logger: false,
      auth: {
        user: credentials.username,
        pass: credentials.password
      },
      emitLogs: false
    })

    let connected = false
    let analysisFailure: unknown
    try {
      try {
        await client.connect()
        connected = true
      } catch (error) {
        throw new Error(
          `Could not connect to IMAP server "${account.host}:${account.port}": ${formatImapError(error)}`
        )
      }

      const folder = options.sentMail
        ? await this.resolveSentFolder(client, options.folder)
        : options.folder ?? 'INBOX'
      let lock: MailboxLockObject
      try {
        lock = await client.getMailboxLock(folder)
      } catch (error) {
        throw new Error(`Could not open IMAP folder "${folder}": ${formatImapError(error)}`)
      }

      try {
        const mailbox = client.mailbox as unknown as { uidValidity?: bigint | number }
        const uidvalidity = mailbox.uidValidity == null ? null : Number(mailbox.uidValidity)
        const state = db.prepare(
          'SELECT uidvalidity, last_uid FROM sync_state WHERE folder = ?'
        ).get(folder) as { uidvalidity: number | null; last_uid: number } | undefined
        if (options.sentMail && (options.reprocess || state?.uidvalidity !== uidvalidity)) {
          db.prepare('DELETE FROM sent_correspondents WHERE folder = ?').run(folder)
        }

        const previousLastUid = options.reprocess
          ? 0
          : state?.uidvalidity === uidvalidity
            ? (state.last_uid ?? 0)
            : 0
        const startingUid = previousLastUid > 0 ? previousLastUid + 1 : 1
        let range = `${startingUid}:*`

        if (options.limit && options.limit > 0) {
          const end = startingUid + options.limit - 1
          range = `${startingUid}:${end}`
        }

        const insert = db.prepare(`
          INSERT INTO messages (
            folder, uid, message_id, sender_address, display_name, subject,
            received_at, unread, list_id, list_unsubscribe, precedence, sensitive_terms,
            body_signals
          ) VALUES (
            @folder, @uid, @messageId, @senderAddress, @displayName, @subject,
            @receivedAt, @unread, @listId, @listUnsubscribe, @precedence, @sensitiveTerms,
            @bodySignals
          )
          ON CONFLICT(folder, uid) DO UPDATE SET
            subject = excluded.subject,
            unread = excluded.unread,
            sensitive_terms = excluded.sensitive_terms,
            body_signals = excluded.body_signals
        `)

        let processed = 0
        let lastUid = previousLastUid
        const accountAddress = new SenderAddress(account.email).exactKey
        const insertCorrespondent = db.prepare(`
          INSERT OR IGNORE INTO sent_correspondents (folder, uid, correspondent)
          VALUES (?, ?, ?)
        `)
        const write = db.transaction((messages: FetchedMessage[]) => {
          for (const message of messages) {
            const envelope = message.envelope
            if (!envelope) continue
            if (options.sentMail) {
              const accountAddress = new SenderAddress(account.email).exactKey
              for (const recipient of envelope.to ?? []) {
                if (!recipient.address) continue
                const address = new SenderAddress(recipient.address).exactKey
                if (address !== accountAddress) insertCorrespondent.run(folder, message.uid, address)
              }
              processed += 1
              lastUid = Math.max(lastUid, message.uid)
              continue
            }
            const from = envelope.from?.[0]
            if (!from?.address) continue

            const sender = new SenderAddress(from.address, from.name ?? '')
            const subject = envelope.subject ?? ''
            const receivedAt = envelope.date ?? null
            const headers = this.readHeaders(message.headers)

            insert.run({
              folder,
              uid: message.uid,
              messageId: envelope.messageId ?? null,
              senderAddress: sender.exactKey,
              displayName: sender.displayName,
              subject,
              receivedAt: receivedAt?.toISOString() ?? null,
              unread: message.flags?.has('\\Seen') ? 0 : 1,
              listId: headers['list-id'] ?? null,
              listUnsubscribe: headers['list-unsubscribe'] ?? null,
              precedence: headers.precedence ?? null,
              sensitiveTerms: message.sensitiveTerms?.join(',') ?? '',
              bodySignals: message.bodySignals?.join(',') ?? ''
            })

            processed += 1
            lastUid = Math.max(lastUid, message.uid)
          }
        })

        const batch: FetchedMessage[] = []
        const fetchOptions = getMessageFetchOptions(options.sentMail ?? false)
        try {
          for await (const message of client.fetch(range, fetchOptions)) {
            const fetched = message as unknown as FetchedMessage
            const content = await this.extractMessageContent(fetched)
            fetched.sensitiveTerms = content.sensitiveTerms
            fetched.bodySignals = content.bodySignals
            batch.push(fetched)
            if (batch.length >= 250) {
              write(batch)
              batch.length = 0
            }
          }
          if (batch.length > 0) write(batch)
        } catch (error) {
          throw new Error(
            `Could not read messages from IMAP folder "${folder}": ${formatImapError(error)}`
          )
        }

        db.prepare(`
          INSERT INTO sync_state (folder, uidvalidity, last_uid, updated_at)
          VALUES (?, ?, ?, ?)
          ON CONFLICT(folder) DO UPDATE SET
            uidvalidity = excluded.uidvalidity,
            last_uid = excluded.last_uid,
            updated_at = excluded.updated_at
        `).run(folder, uidvalidity, lastUid, new Date().toISOString())

        this.refreshSenderGroups(db)
        const senderGroups = db.prepare('SELECT COUNT(*) AS count FROM sender_groups').get() as { count: number }

        return {
          folder,
          processed,
          senderGroups: senderGroups.count,
          uidvalidity,
          lastUid
        }
      } finally {
        lock.release()
      }
    } catch (error) {
      analysisFailure = error
      throw error
    } finally {
      if (connected) {
        try {
          await client.logout()
        } catch (error) {
          const logoutError = `Could not log out from IMAP server: ${formatImapError(error)}`
          if (analysisFailure !== undefined) {
            throw new Error(`${formatImapError(analysisFailure)}; ${logoutError}`)
          }
          throw new Error(logoutError)
        }
      }
    }
  }

  private refreshSenderGroups(db: Database.Database): void {
    const sentCorrespondents = new Set(
      (db.prepare('SELECT DISTINCT correspondent FROM sent_correspondents').all() as Array<{
        correspondent: string
      }>).map((row) => row.correspondent)
    )
    const rows = db.prepare(`
      SELECT sender_address,
        COUNT(*) AS total, SUM(unread) AS unread,
        MIN(received_at) AS first_seen, MAX(received_at) AS last_seen,
        SUM(CASE WHEN list_id IS NOT NULL OR list_unsubscribe IS NOT NULL
          OR lower(COALESCE(precedence, '')) IN ('bulk', 'list', 'junk')
          THEN 1 ELSE 0 END) AS bulk_messages,
        SUM(CASE WHEN lower(subject) LIKE '%sale%'
          OR lower(subject) LIKE '%deal%'
          OR lower(subject) LIKE '%discount%'
          OR lower(subject) LIKE '%coupon%'
          OR lower(subject) LIKE '%promotion%'
          OR lower(subject) LIKE '%newsletter%'
          OR lower(subject) LIKE '%marketing%'
          OR instr(',' || body_signals || ',', ',promotion,') > 0
          THEN 1 ELSE 0 END) AS promotional_messages,
        SUM(CASE WHEN lower(subject) LIKE '%receipt%'
          OR lower(subject) LIKE '%invoice%'
          OR lower(subject) LIKE '%statement%'
          OR lower(subject) LIKE '%password%'
          OR lower(subject) LIKE '%verification%'
          OR lower(subject) LIKE '%warranty%'
          OR lower(subject) LIKE '%flight%'
          OR lower(subject) LIKE '%reservation%'
          OR lower(subject) LIKE '%shipment%'
          OR lower(subject) LIKE '%medical%'
          OR lower(subject) LIKE '%legal%'
          OR lower(subject) LIKE '%order%'
          OR lower(subject) LIKE '%delivery%'
          OR instr(',' || body_signals || ',', ',transactional,') > 0
          THEN 1 ELSE 0 END) AS transactional_messages,
        SUM(CASE WHEN sensitive_terms != '' THEN 1 ELSE 0 END) AS sensitive_messages,
        SUM(CASE WHEN instr(',' || body_signals || ',', ',suspicious,') > 0
          THEN 1 ELSE 0 END) AS suspicious_messages,
        SUM(CASE WHEN instr(',' || body_signals || ',', ',personal,') > 0
          THEN 1 ELSE 0 END) AS personal_messages,
        SUM(CASE WHEN instr(',' || body_signals || ',', ',travel,') > 0
          THEN 1 ELSE 0 END) AS travel_messages,
        SUM(CASE WHEN instr(',' || body_signals || ',', ',insurance,') > 0
          THEN 1 ELSE 0 END) AS insurance_messages,
        SUM(CASE WHEN instr(',' || body_signals || ',', ',dining,') > 0
          THEN 1 ELSE 0 END) AS dining_messages,
        SUM(CASE WHEN instr(',' || body_signals || ',', ',healthcare,') > 0
          THEN 1 ELSE 0 END) AS healthcare_messages,
        SUM(CASE WHEN instr(',' || body_signals || ',', ',legal,') > 0
          THEN 1 ELSE 0 END) AS legal_messages
      FROM messages
      GROUP BY sender_address
      ORDER BY total DESC
    `).all() as Array<{
      sender_address: string
      total: number
      unread: number
      first_seen: string | null
      last_seen: string | null
      bulk_messages: number
      promotional_messages: number
      transactional_messages: number
      sensitive_messages: number
      suspicious_messages: number
      personal_messages: number
      travel_messages: number
      insurance_messages: number
      dining_messages: number
      healthcare_messages: number
      legal_messages: number
    }>

    const groups = new Map<string, SenderGroupSuggestion & {
      displayNames: Map<string, number>
      senderDomains: Set<string>
      personalAddresses: Set<string>
      sectorClues: Set<'TRAVEL' | 'INSURANCE' | 'DINING' | 'HEALTHCARE' | 'LEGAL'>
      bulkMessages: number
      promotionalMessages: number
      transactionalMessages: number
      sensitiveMessages: number
      suspiciousMessages: number
    }>()

    for (const row of rows) {
      const sender = new SenderAddress(row.sender_address)
      const root = sender.getRootDomain()
      const group = groups.get(root) ?? {
        rootDomain: root,
        exactAddresses: [],
        totalMessages: 0,
        unreadMessages: 0,
        firstSeen: null,
        lastSeen: null,
        suggestedDisplayName: root,
        suggestedIdentityLabels: [],
        suggestedSectorLabels: [],
        suggestedRelationshipLabels: [],
        suggestedBehaviorLabels: [],
        displayNames: new Map<string, number>(),
        senderDomains: new Set<string>(),
        personalAddresses: new Set<string>(),
        sectorClues: new Set(),
        bulkMessages: 0,
        promotionalMessages: 0,
        transactionalMessages: 0,
        sensitiveMessages: 0,
        suspiciousMessages: 0
      }
      group.exactAddresses.push(row.sender_address)
      group.senderDomains.add(sender.domain())
      group.totalMessages += row.total
      group.unreadMessages += row.unread
      group.firstSeen = this.earlier(group.firstSeen, row.first_seen)
      group.lastSeen = this.later(group.lastSeen, row.last_seen)
      group.bulkMessages += row.bulk_messages
      group.promotionalMessages += row.promotional_messages
      group.transactionalMessages += row.transactional_messages
      group.sensitiveMessages += row.sensitive_messages
      group.suspiciousMessages += row.suspicious_messages
      if (row.personal_messages > 0) group.personalAddresses.add(row.sender_address)
      if (row.travel_messages > 0) group.sectorClues.add('TRAVEL')
      if (row.insurance_messages > 0) group.sectorClues.add('INSURANCE')
      if (row.dining_messages > 0) group.sectorClues.add('DINING')
      if (row.healthcare_messages > 0) group.sectorClues.add('HEALTHCARE')
      if (row.legal_messages > 0) group.sectorClues.add('LEGAL')
      groups.set(root, group)
    }

    const displayNameRows = db.prepare(`
      SELECT sender_address, trim(display_name) AS display_name, COUNT(*) AS message_count
      FROM messages
      WHERE trim(display_name) != ''
      GROUP BY sender_address, trim(display_name)
    `).all() as Array<{
      sender_address: string
      display_name: string
      message_count: number
    }>
    for (const row of displayNameRows) {
      const root = new SenderAddress(row.sender_address).getRootDomain()
      const group = groups.get(root)
      if (group) {
        group.displayNames.set(
          row.display_name,
          (group.displayNames.get(row.display_name) ?? 0) + row.message_count
        )
      }
    }

    const suggestions = [...groups.values()].map((group) => {
      group.suggestedDisplayName = suggestSenderDisplayName(
        group.rootDomain,
        group.displayNames,
        group.totalMessages,
        group.exactAddresses.length
      )
      const individualEvidence = assessIndividualEvidence(
        group.exactAddresses,
        sentCorrespondents,
        group.personalAddresses
      )
      const suggestion = suggestSenderTags({
        addresses: group.exactAddresses,
        displayNames: [...group.displayNames.keys()],
        hasBulkHeaders: group.bulkMessages > 0,
        promotionalMessages: group.promotionalMessages,
        transactionalMessages: group.transactionalMessages,
        sensitiveMessages: group.sensitiveMessages,
        suspiciousMessages: group.suspiciousMessages,
        hasKnownIndividual: individualEvidence.hasKnownIndividual,
        hasPersonalCorrespondence: individualEvidence.hasPersonalCorrespondence,
        domains: [...group.senderDomains],
        sectorClues: [...group.sectorClues],
        hasSentCorrespondence: individualEvidence.hasSentCorrespondence
      })
      group.suggestedIdentityLabels = suggestion.identityLabels
      group.suggestedSectorLabels = suggestion.sectorLabels
      group.suggestedRelationshipLabels = suggestion.relationshipLabels
      group.suggestedBehaviorLabels = suggestion.behaviorLabels
      return group
    })
    new SenderRepository(db).refreshSuggestions(suggestions)
  }

  private readHeaders(headers: unknown): Record<string, string> {
    if (!headers) return {}
    if (!(headers instanceof Map)) return {}
    const result: Record<string, string> = {}
    for (const [key, value] of headers.entries()) {
      result[String(key).toLowerCase()] = String(value)
    }
    return result
  }

  private async extractMessageContent(
    message: FetchedMessage
  ): Promise<{ sensitiveTerms: string[]; bodySignals: string[] }> {
    if (message.source) {
      try {
        return await analyzeMessageSource(
          message.source,
          message.envelope?.subject ?? '',
          this.guard
        )
      } catch (error) {
        const reason = error instanceof Error ? error.message : String(error)
        throw new Error(`Could not inspect message body for UID ${message.uid}: ${reason}`)
      }
    }

    return analyzeMessageContent(message.envelope?.subject ?? '', '', this.guard)
  }

  private async resolveSentFolder(client: ImapFlow, requestedPath?: string): Promise<string> {
    let folders: Awaited<ReturnType<ImapFlow['list']>>
    try {
      folders = await client.list()
    } catch (error) {
      throw new Error(`Could not list IMAP folders to locate Sent: ${formatImapError(error)}`)
    }
    return resolveSentFolder(folders, requestedPath)
  }

  private earlier(a: string | null, b: string | null): string | null {
    if (!a) return b
    if (!b) return a
    return a < b ? a : b
  }

  private later(a: string | null, b: string | null): string | null {
    if (!a) return b
    if (!b) return a
    return a > b ? a : b
  }
}

function formatImapError(error: unknown): string {
  if (!(error instanceof Error)) return String(error)

  const details = error as Error & {
    responseStatus?: string
    responseText?: string
  }
  const response = [details.responseStatus, details.responseText]
    .filter((value): value is string => typeof value === 'string' && value.length > 0)
    .join(': ')
  return response ? `${error.message} (${response})` : error.message
}
