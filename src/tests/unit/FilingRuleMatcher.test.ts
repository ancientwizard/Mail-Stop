import { describe, expect, it } from 'vitest'
import type { FilingRuleFilter } from '../../domain/FilingRule'
import { matchesFilingRuleFilters } from '../../domain/FilingRuleMatcher'

describe('matchesFilingRuleFilters', () => {
  it('ORs repeated positive contains values per field and ANDs the other conditions', () => {
    const filters: FilingRuleFilter[] = [
      { field: 'sender', operator: 'contains', value: '@gmail.com' },
      { field: 'sender', operator: 'contains', value: '@verizon.net' },
      { field: 'sender', operator: 'doesNotContain', value: 'spam' },
      { field: 'subject', operator: 'contains', value: 'family' },
      { field: 'subject', operator: 'contains', value: 'receipt' }
    ]

    expect(matchesFilingRuleFilters(filters, {
      senderAddress: 'friend@verizon.net',
      subject: 'Receipt',
      receivedAt: null
    })).toBe(true)
    expect(matchesFilingRuleFilters(filters, {
      senderAddress: 'spam@gmail.com',
      subject: 'Family receipt',
      receivedAt: null
    })).toBe(false)
    expect(matchesFilingRuleFilters(filters, {
      senderAddress: 'friend@gmail.com',
      subject: 'Unrelated',
      receivedAt: null
    })).toBe(false)
  })

  it('applies date cutoffs and relative age using the same inclusive week boundaries as preview', () => {
    const now = new Date('2025-08-01T12:00:00.000Z').getTime()
    const relativeFilter = {
      field: 'receivedAt',
      mode: 'relative',
      operator: 'withinWeeks',
      value: 4
    } as const

    expect(matchesFilingRuleFilters([relativeFilter], {
      senderAddress: '',
      subject: '',
      receivedAt: '2025-07-04T12:00:00.000Z'
    }, now)).toBe(true)
    expect(matchesFilingRuleFilters([relativeFilter], {
      senderAddress: '',
      subject: '',
      receivedAt: null
    }, now)).toBe(false)
    expect(matchesFilingRuleFilters([{
      field: 'receivedAt',
      mode: 'calendar',
      operator: 'onOrAfter',
      value: '2025-07-01'
    }], {
      senderAddress: '',
      subject: '',
      receivedAt: '2025-06-30T23:59:59.999Z'
    }, now)).toBe(false)
  })

  it('matches body conditions against available distilled text and fails closed when absent', () => {
    const filters: FilingRuleFilter[] = [
      { field: 'body', operator: 'contains', value: 'invoice' },
      { field: 'body', operator: 'doesNotContain', value: 'overdue' }
    ]
    const message = {
      senderAddress: 'billing@example.test',
      subject: 'Monthly statement',
      receivedAt: null,
      bodyText: 'Your INVOICE is ready.'
    }

    expect(matchesFilingRuleFilters(filters, message)).toBe(true)
    expect(matchesFilingRuleFilters(filters, {
      ...message,
      bodyText: 'Your invoice is overdue.'
    })).toBe(false)
    expect(matchesFilingRuleFilters(filters, {
      senderAddress: message.senderAddress,
      subject: message.subject,
      receivedAt: message.receivedAt
    })).toBe(false)
  })
})
