export type FilingRuleFilter =
  | {
      field: 'sender' | 'subject' | 'body'
      operator: 'contains' | 'doesNotContain'
      value: string
    }
  | {
      field: 'receivedAt'
      mode: 'calendar'
      operator: 'onOrAfter' | 'onOrBefore'
      value: string
    }
  | {
      field: 'receivedAt'
      mode: 'relative'
      operator: 'withinWeeks' | 'atLeastWeeksOld'
      value: number
    }

export interface FilingRuleDraft {
  name: string
  filters: FilingRuleFilter[]
  destinationTemplate: string
}

export interface FilingRule extends FilingRuleDraft {
  id: number
  createdAt: string
  updatedAt: string
}

export interface FilingPreviewMessage {
  folder: string
  uid: number
  senderAddress: string
  subject: string
  receivedAt: string | null
  unread: boolean
  destinationFolder: string | null
}

export interface FilingPreviewDestination {
  folder: string
  messageCount: number
}

export interface FilingPreview {
  generatedAt: string
  page: number
  pageSize: number
  pageCount: number
  matchedCount: number
  unreadCount: number
  undatedCount: number
  destinations: FilingPreviewDestination[]
  messages: FilingPreviewMessage[]
}

export function parseFilingRuleFilters(value: unknown): FilingRuleFilter[] | null {
  if (!Array.isArray(value) || value.length < 1 || value.length > 10) return null

  const filters: FilingRuleFilter[] = []
  for (const item of value) {
    if (typeof item !== 'object' || item === null) return null
    const filter = item as Record<string, unknown>

    if (
      (filter.field === 'sender' || filter.field === 'subject' || filter.field === 'body')
      && (filter.operator === 'contains' || filter.operator === 'doesNotContain')
      && typeof filter.value === 'string'
      && filter.value.trim().length > 0
      && filter.value.trim().length <= 200
    ) {
      filters.push({
        field: filter.field,
        operator: filter.operator,
        value: filter.value.trim()
      })
      continue
    }

    if (
      filter.field === 'receivedAt'
      && (filter.mode === undefined || filter.mode === 'calendar')
      && (filter.operator === 'onOrAfter' || filter.operator === 'onOrBefore')
      && typeof filter.value === 'string'
      && isDateOnly(filter.value.trim())
    ) {
      filters.push({
        field: filter.field,
        mode: 'calendar',
        operator: filter.operator,
        value: filter.value.trim()
      })
      continue
    }

    if (
      filter.field === 'receivedAt'
      && filter.mode === 'relative'
      && (filter.operator === 'withinWeeks' || filter.operator === 'atLeastWeeksOld')
      && isRelativeWeekCount(filter.value)
    ) {
      filters.push({
        field: filter.field,
        mode: 'relative',
        operator: filter.operator,
        value: parseRelativeWeekCount(filter.value)
      })
      continue
    }

    return null
  }

  return filters
}

export function isFilingDestinationTemplate(value: unknown): value is string {
  if (
    typeof value !== 'string'
    || value.trim().length === 0
    || value.trim().length > 200
    || /[\u0000-\u001f]/.test(value)
  ) {
    return false
  }
  return !/[{}]/.test(value.replace(/\{YYYY-MM\}|\{YYYY\}/g, ''))
}

export function parseFilingRuleDraft(value: unknown): FilingRuleDraft | null {
  if (typeof value !== 'object' || value === null) return null
  const draft = value as Record<string, unknown>
  if (typeof draft.name !== 'string') return null
  const name = draft.name.trim()
  const filters = parseFilingRuleFilters(draft.filters)
  if (
    !name
    || name.length > 80
    || !filters
    || !isFilingDestinationTemplate(draft.destinationTemplate)
  ) {
    return null
  }

  return {
    name,
    filters,
    destinationTemplate: draft.destinationTemplate.trim()
  }
}

function isDateOnly(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false
  const date = new Date(`${value}T00:00:00.000Z`)
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value
}

function isRelativeWeekCount(value: unknown): boolean {
  const weeks = parseRelativeWeekCount(value)
  return Number.isSafeInteger(weeks)
    && weeks >= 0
    && !Number.isNaN(new Date(Date.now() - weeks * 7 * 24 * 60 * 60 * 1000).getTime())
}

function parseRelativeWeekCount(value: unknown): number {
  return typeof value === 'number'
    ? value
    : typeof value === 'string' && /^\d+$/.test(value)
      ? Number(value)
      : Number.NaN
}
