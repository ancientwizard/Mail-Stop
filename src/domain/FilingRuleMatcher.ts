import type { FilingRuleFilter } from './FilingRule'

export interface FilingRuleMessageFields {
  senderAddress: string
  subject: string
  receivedAt: string | null
}

export interface FilingRuleFilterGroups {
  sender: { contains: string[]; doesNotContain: string[] }
  subject: { contains: string[]; doesNotContain: string[] }
  receivedAt: Array<Extract<FilingRuleFilter, { field: 'receivedAt' }>>
}

const millisecondsPerWeek = 7 * 24 * 60 * 60 * 1000

export function groupFilingRuleFilters(filters: FilingRuleFilter[]): FilingRuleFilterGroups {
  const groups: FilingRuleFilterGroups = {
    sender: { contains: [], doesNotContain: [] },
    subject: { contains: [], doesNotContain: [] },
    receivedAt: []
  }
  for (const filter of filters) {
    if (filter.field === 'receivedAt') groups.receivedAt.push(filter)
    else groups[filter.field][filter.operator].push(filter.value)
  }
  return groups
}

export function matchesFilingRuleFilters(
  filters: FilingRuleFilter[],
  message: FilingRuleMessageFields,
  now = Date.now()
): boolean {
  const groups = groupFilingRuleFilters(filters)
  if (groups.receivedAt.some((filter) => !matchesReceivedDate(filter, message.receivedAt, now))) {
    return false
  }

  for (const field of ['sender', 'subject'] as const) {
    const value = message[field === 'sender' ? 'senderAddress' : 'subject'].toLowerCase()
    const conditions = groups[field]
    if (
      conditions.contains.length > 0
      && !conditions.contains.some((term) => value.includes(term.toLowerCase()))
    ) {
      return false
    }
    if (conditions.doesNotContain.some((term) => value.includes(term.toLowerCase()))) return false
  }
  return true
}

function matchesReceivedDate(
  filter: Extract<FilingRuleFilter, { field: 'receivedAt' }>,
  receivedAt: string | null,
  now: number
): boolean {
  if (!receivedAt) return false
  const timestamp = new Date(receivedAt).getTime()
  if (!Number.isFinite(timestamp)) return false

  if (filter.mode === 'calendar') {
    const receivedDate = new Date(timestamp).toISOString().slice(0, 10)
    return filter.operator === 'onOrAfter'
      ? receivedDate >= filter.value
      : receivedDate <= filter.value
  }

  const cutoff = now - filter.value * millisecondsPerWeek
  return filter.operator === 'withinWeeks'
    ? timestamp >= cutoff && timestamp <= now
    : timestamp <= cutoff
}
