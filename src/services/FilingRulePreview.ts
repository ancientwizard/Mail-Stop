import type Database from 'better-sqlite3'
import { groupFilingRuleFilters } from '../domain/FilingRuleMatcher'
import type {
  FilingPreview,
  FilingPreviewDestination,
  FilingPreviewMessage,
  FilingRuleFilter
} from '../domain/FilingRule'

interface PreviewCounts {
  matched_count: number
  unread_count: number
}

interface DateBucket {
  year: string | null
  year_month: string | null
  message_count: number
}

interface PreviewMessageRow {
  folder: string
  uid: number
  sender_address: string
  subject: string
  received_at: string | null
  unread: number
}

export type FilingRuleMatch = FilingPreviewMessage
export const filingPreviewPageSize = 250

export function collectFilingPreview(
  db: Database.Database,
  filters: FilingRuleFilter[],
  destinationTemplate: string,
  now = Date.now(),
  page = 1
): FilingPreview {
  if (
    !Number.isSafeInteger(page)
    || page < 1
    || !Number.isSafeInteger((page - 1) * filingPreviewPageSize)
  ) {
    throw new Error('Filing preview page must be a positive safe integer')
  }
  const { where, parameters } = buildWhere(filters, now)
  const counts = db.prepare(`
    SELECT COUNT(*) AS matched_count,
      COALESCE(SUM(CASE WHEN m.unread = 1 THEN 1 ELSE 0 END), 0) AS unread_count
    FROM messages AS m
    WHERE ${where}
  `).get(...parameters) as PreviewCounts

  const destinations = getDestinations(
    db,
    where,
    parameters,
    destinationTemplate,
    counts.matched_count
  )
  const undatedCount = destinations.undatedCount
  const messageRows = db.prepare(`
    SELECT m.folder, m.uid, m.sender_address, m.subject, m.received_at, m.unread
    FROM messages AS m
    WHERE ${where}
    ORDER BY m.received_at IS NULL, m.received_at DESC, m.uid DESC, m.folder ASC
    LIMIT ? OFFSET ?
  `).all(
    ...parameters,
    filingPreviewPageSize,
    (page - 1) * filingPreviewPageSize
  ) as PreviewMessageRow[]

  const messages = messageRows.map((row): FilingPreviewMessage => ({
    folder: row.folder,
    uid: row.uid,
    senderAddress: row.sender_address,
    subject: row.subject,
    receivedAt: row.received_at,
    unread: row.unread === 1,
    destinationFolder: resolveFilingDestinationFolder(destinationTemplate, row.received_at)
  }))

  return {
    generatedAt: new Date(now).toISOString(),
    page,
    pageSize: filingPreviewPageSize,
    pageCount: Math.ceil(counts.matched_count / filingPreviewPageSize),
    matchedCount: counts.matched_count,
    unreadCount: counts.unread_count,
    undatedCount,
    destinations: destinations.folders,
    messages
  }
}

export function collectFilingRuleMatches(
  db: Database.Database,
  filters: FilingRuleFilter[],
  destinationTemplate: string,
  now = Date.now()
): FilingRuleMatch[] {
  const { where, parameters } = buildWhere(filters, now)
  const rows = db.prepare(`
    SELECT m.folder, m.uid, m.sender_address, m.subject, m.received_at, m.unread
    FROM messages AS m
    WHERE ${where}
    ORDER BY m.received_at IS NULL, m.received_at DESC, m.uid DESC
  `).all(...parameters) as PreviewMessageRow[]

  return rows.map((row) => ({
    folder: row.folder,
    uid: row.uid,
    senderAddress: row.sender_address,
    subject: row.subject,
    receivedAt: row.received_at,
    unread: row.unread === 1,
    destinationFolder: resolveFilingDestinationFolder(destinationTemplate, row.received_at)
  }))
}

function buildWhere(
  filters: FilingRuleFilter[],
  now: number
): { where: string; parameters: Array<string | number> } {
  const conditions: string[] = []
  const parameters: Array<string | number> = []
  const filtersByField = groupFilingRuleFilters(filters)

  for (const filter of filtersByField.receivedAt) {
    if (filter.mode === 'calendar') {
      const comparison = filter.operator === 'onOrAfter' ? '>=' : '<='
      conditions.push(`date(m.received_at) ${comparison} date(?)`)
      parameters.push(filter.value)
    } else {
      const cutoff = new Date(now - filter.value * millisecondsPerWeek).toISOString()
      if (filter.operator === 'withinWeeks') {
        conditions.push(
          'julianday(m.received_at) >= julianday(?) AND julianday(m.received_at) <= julianday(?)'
        )
        parameters.push(cutoff, new Date(now).toISOString())
      } else {
        conditions.push('julianday(m.received_at) <= julianday(?)')
        parameters.push(cutoff)
      }
    }
  }

  for (const field of ['sender', 'subject', 'body'] as const) {
    const column = field === 'sender'
      ? 'm.sender_address'
      : field === 'subject'
        ? 'm.subject'
        : "CASE WHEN json_valid(m.body_distillation) "
          + "THEN json_extract(m.body_distillation, '$.visibleContent.text') END"
    const fieldFilters = filtersByField[field]
    if (fieldFilters.contains.length > 0) {
      const bodyExists = field === 'body' ? `${column} IS NOT NULL AND ` : ''
      conditions.push(`(${bodyExists}(${fieldFilters.contains
        .map(() => `LOWER(${column}) LIKE LOWER(?) ESCAPE '!'`)
        .join(' OR ')}))`)
      parameters.push(...fieldFilters.contains.map((value) => `%${escapeLike(value)}%`))
    }
    for (const value of fieldFilters.doesNotContain) {
      const bodyExists = field === 'body' ? `${column} IS NOT NULL AND ` : ''
      conditions.push(`${bodyExists}LOWER(${column}) NOT LIKE LOWER(?) ESCAPE '!'`)
      parameters.push(`%${escapeLike(value)}%`)
    }
  }
  conditions.push(`NOT EXISTS (
    SELECT 1
    FROM filing_rule_moves AS moved
    JOIN sync_state AS state ON state.folder = moved.source_folder
    WHERE moved.source_folder = m.folder
      AND moved.source_uid = m.uid
      AND moved.source_uidvalidity = state.uidvalidity
  )`)
  return { where: conditions.join(' AND '), parameters }
}

const millisecondsPerWeek = 7 * 24 * 60 * 60 * 1000

function escapeLike(value: string): string {
  return value.replace(/[!%_]/g, (character) => `!${character}`)
}

function getDestinations(
  db: Database.Database,
  where: string,
  parameters: Array<string | number>,
  template: string,
  matchedCount: number
): { folders: FilingPreviewDestination[]; undatedCount: number } {
  if (!template.includes('{YYYY}') && !template.includes('{YYYY-MM}')) {
    return {
      folders: matchedCount === 0 ? [] : [{ folder: template, messageCount: matchedCount }],
      undatedCount: 0
    }
  }

  const buckets = db.prepare(`
    SELECT strftime('%Y', m.received_at) AS year,
      strftime('%Y-%m', m.received_at) AS year_month,
      COUNT(*) AS message_count
    FROM messages AS m
    WHERE ${where}
    GROUP BY strftime('%Y', m.received_at), strftime('%Y-%m', m.received_at)
    ORDER BY year DESC, year_month DESC
  `).all(...parameters) as DateBucket[]

  const folderCounts = new Map<string, number>()
  let undatedCount = 0
  for (const bucket of buckets) {
    const folder = resolveFilingDestinationFolder(template, bucket.year_month)
    if (!folder) {
      undatedCount += bucket.message_count
      continue
    }
    folderCounts.set(folder, (folderCounts.get(folder) ?? 0) + bucket.message_count)
  }

  return {
    folders: [...folderCounts].map(([folder, messageCount]) => ({ folder, messageCount })),
    undatedCount
  }
}

export function resolveFilingDestinationFolder(
  template: string,
  receivedAt: string | null
): string | null {
  if (!template.includes('{YYYY}') && !template.includes('{YYYY-MM}')) return template
  if (!receivedAt) return null
  const year = receivedAt.slice(0, 4)
  const yearMonth = receivedAt.slice(0, 7)
  if (!/^\d{4}-\d{2}/.test(yearMonth)) return null
  return template
    .replace(/\{YYYY-MM\}/g, yearMonth)
    .replace(/\{YYYY\}/g, year)
}
