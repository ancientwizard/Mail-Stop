import { ImapFlow, type MailboxLockObject } from 'imapflow'
import type Database from 'better-sqlite3'
import type { AccountConfig, AccountCredentials } from '../types/Account'
import { analyzeMessageContent } from '../domain/MessageContentAnalyzer'
import { EmailBodyDistiller } from '../domain/EmailBodyDistiller'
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
  onProgress?: (progress: AnalysisProgress) => void
}

export interface AnalysisProgress {
  scanned: number
  total: number
}

export interface AnalysisResult {
  folder: string
  processed: number
  scannedCount: number
  totalCount: number
  senderGroups: number
  uidvalidity: number | null
  lastUid: number
  oldestReceivedAt: string | null
  newestReceivedAt: string | null
}

interface FetchedMessage {
  uid: number
  envelope?: {
    from?: Array<{ name?: string; address?: string }>
    to?: Array<{ name?: string; address?: string }>
    subject?: string
    date?: Date | string
    messageId?: string
  }
  internalDate?: Date | string
  headers?: unknown
  source?: Buffer
  flags?: Set<string>
  sensitiveTerms?: string[]
  bodySignals?: string[]
  bodyDistillation?: string | null
}

export class ImapAnalyzer {
  private readonly bodyDistiller = new EmailBodyDistiller()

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
        const mailbox = client.mailbox
        if (!mailbox) throw new Error(`IMAP folder "${folder}" is no longer selected`)
        if (!Number.isSafeInteger(mailbox.uidNext) || mailbox.uidNext < 1) {
          throw new Error(`IMAP folder "${folder}" reported an invalid UIDNEXT value`)
        }
        const uidvalidity = Number(mailbox.uidValidity)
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
        const highestAvailableUid = mailbox.uidNext - 1
        const rangeEndUid = highestAvailableUid < startingUid
          ? null
          : highestAvailableUid
        const range = rangeEndUid === null ? null : `${startingUid}:${rangeEndUid}`
        const limit = options.limit !== undefined
          && Number.isSafeInteger(options.limit)
          && options.limit > 0
          ? options.limit
          : null

        const insert = db.prepare(`
          INSERT INTO messages (
            folder, uid, message_id, sender_address, display_name, subject,
            received_at, unread, list_id, list_unsubscribe, precedence, sensitive_terms,
            body_signals, body_distillation
          ) VALUES (
            @folder, @uid, @messageId, @senderAddress, @displayName, @subject,
            @receivedAt, @unread, @listId, @listUnsubscribe, @precedence, @sensitiveTerms,
            @bodySignals, @bodyDistillation
          )
          ON CONFLICT(folder, uid) DO UPDATE SET
            subject = excluded.subject,
            received_at = excluded.received_at,
            list_id = excluded.list_id,
            list_unsubscribe = excluded.list_unsubscribe,
            precedence = excluded.precedence,
            unread = excluded.unread,
            sensitive_terms = excluded.sensitive_terms,
            body_signals = excluded.body_signals,
            body_distillation = excluded.body_distillation
        `)

        let processed = 0
        let lastUid = previousLastUid
        let oldestReceivedAt: string | null = null
        let newestReceivedAt: string | null = null
        const recordReceivedAt = (receivedAt: string | null): void => {
          oldestReceivedAt = this.earlier(oldestReceivedAt, receivedAt)
          newestReceivedAt = this.later(newestReceivedAt, receivedAt)
        }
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
              const receivedAt = serializeReceivedAt(envelope.date, message.uid, message.internalDate)
              const accountAddress = new SenderAddress(account.email).exactKey
              for (const recipient of envelope.to ?? []) {
                if (!recipient.address) continue
                const address = new SenderAddress(recipient.address).exactKey
                if (address !== accountAddress) insertCorrespondent.run(folder, message.uid, address)
              }
              processed += 1
              recordReceivedAt(receivedAt)
              lastUid = Math.max(lastUid, message.uid)
              continue
            }
            const from = envelope.from?.[0]
            if (!from?.address) continue

            const sender = new SenderAddress(from.address, from.name ?? '')
            const subject = envelope.subject ?? ''
            const receivedAt = serializeReceivedAt(envelope.date, message.uid, message.internalDate)
            const headers = parseFetchedHeaders(message.headers)

            insert.run({
              folder,
              uid: message.uid,
              messageId: envelope.messageId ?? null,
              senderAddress: sender.exactKey,
              displayName: sender.displayName,
              subject,
              receivedAt,
              unread: message.flags?.has('\\Seen') ? 0 : 1,
              listId: headers['list-id'] ?? null,
              listUnsubscribe: headers['list-unsubscribe'] ?? null,
              precedence: headers.precedence ?? null,
              sensitiveTerms: message.sensitiveTerms?.join(',') ?? '',
              bodySignals: message.bodySignals?.join(',') ?? '',
              bodyDistillation: message.bodyDistillation ?? null
            })

            processed += 1
            recordReceivedAt(receivedAt)
            lastUid = Math.max(lastUid, message.uid)
          }
        })

        const batch: FetchedMessage[] = []
        const fetchOptions = getMessageFetchOptions(options.sentMail ?? false)
        const fetchRanges: Array<string | number[]> = range ? [range] : []
        let checkpointUid = rangeEndUid
        let totalCount = 0
        let scannedCount = 0
        let lastProgressCount = -1
        const reportProgress = (): void => {
          if (!options.onProgress || lastProgressCount === scannedCount) return
          options.onProgress({ scanned: scannedCount, total: totalCount })
          lastProgressCount = scannedCount
        }
        try {
          if (options.reprocess && range && rangeEndUid !== null) {
            const searchResult = await client.search({ uid: range }, { uid: true })
            totalCount = (searchResult || []).filter(
              (uid) => uid >= startingUid && uid <= rangeEndUid
            ).length
            reportProgress()
          }
          if (range && rangeEndUid !== null && limit !== null) {
            const searchResult = await client.search({ uid: range }, { uid: true })
            const matchingUids = (searchResult || [])
              .filter(uid => uid >= startingUid && uid <= rangeEndUid)
              .sort((left, right) => left - right)
            const selectedUids = matchingUids.slice(0, limit)

            fetchRanges.length = 0
            for (let index = 0; index < selectedUids.length; index += 250) {
              fetchRanges.push(selectedUids.slice(index, index + 250))
            }
            if (matchingUids.length > limit) {
              checkpointUid = selectedUids[selectedUids.length - 1]
            }
          }

          for (const fetchRange of fetchRanges) {
            for await (const message of client.fetch(fetchRange, fetchOptions, { uid: true })) {
              scannedCount += 1
              const fetched = message as unknown as FetchedMessage
              const content = await this.extractMessageContent(fetched)
              fetched.sensitiveTerms = content.sensitiveTerms
              fetched.bodySignals = content.bodySignals
              fetched.bodyDistillation = content.bodyDistillation
              batch.push(fetched)
              if (batch.length >= 250) {
                write(batch)
                batch.length = 0
              }
              if (scannedCount % 2500 === 0) reportProgress()
            }
          }
          if (batch.length > 0) write(batch)
          if (options.reprocess) reportProgress()
        } catch (error) {
          throw new Error(
            `Could not read messages from IMAP folder "${folder}": ${formatImapError(error)}`
          )
        }

        if (checkpointUid !== null) lastUid = Math.max(lastUid, checkpointUid)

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
          scannedCount,
          totalCount,
          senderGroups: senderGroups.count,
          uidvalidity,
          lastUid,
          oldestReceivedAt,
          newestReceivedAt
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
          THEN 1 ELSE 0 END) AS legal_messages,
        SUM(CASE WHEN instr(',' || body_signals || ',', ',employment,') > 0
          THEN 1 ELSE 0 END) AS employment_messages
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
      employment_messages: number
    }>

    const groups = new Map<string, SenderGroupSuggestion & {
      displayNames: Map<string, number>
      senderDomains: Set<string>
      personalAddresses: Set<string>
      sectorClues: Set<
        'TRAVEL' | 'INSURANCE' | 'DINING' | 'HEALTHCARE' | 'LEGAL' | 'EMPLOYMENT'
      >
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
      if (row.employment_messages > 0) group.sectorClues.add('EMPLOYMENT')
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

  private async extractMessageContent(
    message: FetchedMessage
  ): Promise<{
    sensitiveTerms: string[]
    bodySignals: string[]
    bodyDistillation: string | null
  }> {
    if (message.source) {
      try {
        const { body: distillation, analysisText } =
          await this.bodyDistiller.distillForAnalysis(message.source)
        const signals = analyzeMessageContent(
          message.envelope?.subject ?? '',
          analysisText,
          this.guard
        )
        return {
          ...signals,
          bodyDistillation: JSON.stringify(distillation)
        }
      } catch (error) {
        const reason = error instanceof Error ? error.message : String(error)
        throw new Error(`Could not inspect message body for UID ${message.uid}: ${reason}`)
      }
    }

    return {
      ...analyzeMessageContent(message.envelope?.subject ?? '', '', this.guard),
      bodyDistillation: null
    }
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

export function parseFetchedHeaders(headers: unknown): Record<string, string> {
  const relevantHeaders = new Set(['list-id', 'list-unsubscribe', 'precedence'])
  const result: Record<string, string> = {}

  if (Buffer.isBuffer(headers)) {
    let currentHeader: string | null = null
    for (const line of headers.toString('utf8').split(/\r?\n/)) {
      if (!line) break
      if (/^[ \t]/.test(line)) {
        if (currentHeader) result[currentHeader] += ` ${line.trim()}`
        continue
      }

      const separator = line.indexOf(':')
      if (separator < 1) {
        currentHeader = null
        continue
      }
      const name = line.slice(0, separator).trim().toLowerCase()
      currentHeader = relevantHeaders.has(name) ? name : null
      if (currentHeader) result[currentHeader] = line.slice(separator + 1).trim()
    }
    return result
  }

  if (!(headers instanceof Map)) return result
  for (const [key, value] of headers.entries()) {
    const name = String(key).toLowerCase()
    if (relevantHeaders.has(name)) result[name] = String(value)
  }
  return result
}

export function serializeReceivedAt(
  value: Date | string | undefined,
  uid: number,
  internalDate?: Date | string
): string | null {
  const parsed = parseReceivedDate(value)
  if (parsed.kind === 'valid') return parsed.date.toISOString()

  const fallback = parseReceivedDate(internalDate)
  if (fallback.kind === 'valid') {
    const reason = receivedDateProblem(parsed.kind)
    console.warn(
      `Warning: ${reason} received date for message UID ${uid}; received value `
      + `${JSON.stringify(displayReceivedDate(value))}; using IMAP INTERNALDATE `
      + `${JSON.stringify(displayReceivedDate(internalDate))} instead.`
    )
    return fallback.date.toISOString()
  }

  if (parsed.kind === 'missing' && fallback.kind === 'missing') return null

  const reason = receivedDateProblem(parsed.kind)
  const fallbackDetails = fallback.kind === 'missing'
    ? ''
    : `; IMAP INTERNALDATE ${receivedDateProblem(fallback.kind).toLowerCase()}`
      + ` (${JSON.stringify(displayReceivedDate(internalDate))})`
  console.warn(
    `Warning: ${reason} received date for message UID ${uid}; received value `
    + `${JSON.stringify(displayReceivedDate(value))}${fallbackDetails}; `
    + 'indexing it without a date.'
  )
  return null
}

type ParsedReceivedDate =
  | { kind: 'valid'; date: Date }
  | { kind: 'missing' }
  | { kind: 'invalid' }
  | { kind: 'implausibly future' }

function parseReceivedDate(value: Date | string | undefined): ParsedReceivedDate {
  if (value == null) return { kind: 'missing' }

  const dottedUtcDate = value instanceof Date ? null : parseDottedUtcDate(value)
  const normalizedValue = value instanceof Date
    ? value
    : dottedUtcDate ?? value.replace(/\b(CEST|CET)\s*$/i, (zone) =>
        zone.toUpperCase() === 'CEST' ? '+0200' : '+0100')
  const date = normalizedValue instanceof Date ? normalizedValue : new Date(normalizedValue)
  if (!Number.isFinite(date.getTime())) return { kind: 'invalid' }

  const maximumPlausibleTimestamp = Date.now() + 366 * 24 * 60 * 60 * 1000
  if (date.getTime() > maximumPlausibleTimestamp) return { kind: 'implausibly future' }
  return { kind: 'valid', date }
}

function receivedDateProblem(kind: Exclude<ParsedReceivedDate['kind'], 'valid'>): string {
  switch (kind) {
    case 'missing':
      return 'No usable'
    case 'implausibly future':
      return 'Implausibly future'
    case 'invalid':
      return 'Invalid'
  }
}

function displayReceivedDate(value: Date | string | undefined): string {
  if (value == null) return '<missing>'
  const displayedValue = value instanceof Date
    ? Number.isFinite(value.getTime()) ? value.toISOString() : value.toString()
    : value
  return displayedValue.length > 120 ? `${displayedValue.slice(0, 120)}...` : displayedValue
}

function parseDottedUtcDate(value: string): Date | null {
  const match = /^(\d{4})\.(\d{2})\.(\d{2})-(\d{2})\.(\d{2})\.(\d{2})$/.exec(value)
  if (!match) return null

  const [year, month, day, hour, minute, second] = match.slice(1).map(Number)
  const date = new Date(Date.UTC(year, month - 1, day, hour, minute, second))
  if (
    date.getUTCFullYear() !== year
    || date.getUTCMonth() !== month - 1
    || date.getUTCDate() !== day
    || date.getUTCHours() !== hour
    || date.getUTCMinutes() !== minute
    || date.getUTCSeconds() !== second
  ) {
    return null
  }
  return date
}
