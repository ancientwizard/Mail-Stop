import { describe, expect, it } from 'vitest'
import {
  DispositionQueue,
  SenderAddress,
  SenderGroupingService,
  SensitiveKeywordGuard
} from '../../domain/index'

describe('SenderAddress', () => {
  it('finds the registered root domain', () => {
    const sender = new SenderAddress('Deals@Promo.Store.com')
    expect(sender.exactKey).toBe('deals@promo.store.com')
    expect(sender.getRootDomain()).toBe('store.com')
  })
})

describe('SenderGroupingService', () => {
  it('groups subdomains under one organization while keeping exact addresses', () => {
    const service = new SenderGroupingService()
    const date = new Date('2026-01-10T12:00:00Z')

    service.index('deals@promo.store.com', 'Store Deals', date, true)
    service.index('receipts@orders.store.com', 'Store Receipts', date, false)

    const groups = service.getGroups()
    expect(groups).toHaveLength(1)
    expect(groups[0].rootDomain).toBe('store.com')
    expect(groups[0].exactAddresses).toEqual([
      'deals@promo.store.com',
      'receipts@orders.store.com'
    ])
    expect(groups[0].totalMessages).toBe(2)
    expect(groups[0].unreadRatio).toBe(0.5)
  })
})

describe('SensitiveKeywordGuard', () => {
  it('flags and reports sensitive subjects', () => {
    const guard = new SensitiveKeywordGuard()
    expect(guard.findMatches('Your flight reservation')).toEqual(
      expect.arrayContaining(['reservation', 'flight'])
    )
    expect(guard.requiresReview('Password reset')).toBe(true)
  })
})

describe('DispositionQueue', () => {
  it('queues and removes sender dispositions', () => {
    const queue = new DispositionQueue()
    queue.set('store.com', 'ARCHIVE')

    expect(queue.count).toBe(1)
    expect(queue.get('store.com')?.disposition).toBe('ARCHIVE')
    expect(queue.remove('store.com')).toBe(true)
    expect(queue.count).toBe(0)
  })
})
