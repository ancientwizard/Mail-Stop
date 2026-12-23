import { describe, expect, it } from 'vitest'
import { parseFilingRuleFilters } from '../../domain/FilingRule'

describe('FilingRule filters', () => {
  it('accepts relative week ages and normalizes older calendar-date rules', () => {
    expect(parseFilingRuleFilters([{
      field: 'receivedAt',
      mode: 'relative',
      operator: 'atLeastWeeksOld',
      value: '4'
    }])).toEqual([{
      field: 'receivedAt',
      mode: 'relative',
      operator: 'atLeastWeeksOld',
      value: 4
    }])

    expect(parseFilingRuleFilters([{
      field: 'receivedAt',
      operator: 'onOrAfter',
      value: '2025-01-01'
    }])).toEqual([{
      field: 'receivedAt',
      mode: 'calendar',
      operator: 'onOrAfter',
      value: '2025-01-01'
    }])
  })

  it('accepts body filters and rejects invalid relative week values', () => {
    expect(parseFilingRuleFilters([{
      field: 'body',
      operator: 'contains',
      value: 'receipt'
    }])).toEqual([{
      field: 'body',
      operator: 'contains',
      value: 'receipt'
    }])
    expect(parseFilingRuleFilters([{
      field: 'receivedAt',
      mode: 'relative',
      operator: 'withinWeeks',
      value: '-1'
    }])).toBeNull()
  })
})
