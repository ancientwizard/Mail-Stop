import { describe, expect, it } from 'vitest'
import {
  DispositionQueue,
  SenderAddress,
  SenderGroupingService,
  SensitiveKeywordGuard
} from '../../domain/index'
import {
  analyzeMessageContent,
  analyzeMessageSource,
  maxMessageSourceBytes
} from '../../domain/MessageContentAnalyzer'
import {
  assessIndividualEvidence,
  getDomainAffiliationClues,
  suggestSenderDisplayName,
  suggestSenderTags
} from '../../domain/SenderClassification'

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
    expect(guard.findMatches('Taxi service and syntax support')).not.toContain('tax')
    expect(guard.findMatches('Tax forms and taxes')).toContain('tax')
  })
})

describe('suggestSenderTags', () => {
  it('requires individual evidence for every address in an organization group', () => {
    expect(assessIndividualEvidence(
      ['person1@company.com', 'person2@company.com'],
      new Set(['person1@company.com']),
      new Set()
    )).toEqual({
      hasKnownIndividual: false,
      hasPersonalCorrespondence: false,
      hasSentCorrespondence: false
    })
    expect(assessIndividualEvidence(
      ['person1@company.com', 'person2@company.com'],
      new Set(['person1@company.com']),
      new Set(['person2@company.com'])
    )).toEqual({
      hasKnownIndividual: true,
      hasPersonalCorrespondence: false,
      hasSentCorrespondence: false
    })
  })

  it('uses the dominant observed display name and falls back when names conflict', () => {
    expect(suggestSenderDisplayName('example.com', new Map([
      ['Example News', 8],
      ['Example Newsletter', 2]
    ]), 10, 2)).toBe('Example News')
    expect(suggestSenderDisplayName('gmail.com', new Map([
      ['Alex Person', 4],
      ['Jordan Person', 3]
    ]), 7, 2)).toBe('Multiple senders')
    expect(suggestSenderDisplayName('example.com', new Map(), 10, 1)).toBe('example.com')
  })

  it('suggests organization and promotion tags from bulk evidence and subject matches', () => {
    expect(suggestSenderTags({
      addresses: ['deals@promo.store.com'],
      displayNames: ['Store Deals'],
      hasBulkHeaders: true,
      promotionalMessages: 3,
      transactionalMessages: 0,
      sensitiveMessages: 0
    })).toEqual({
      identityLabels: ['ORGANIZATION'],
      sectorLabels: ['SALES_MARKETING'],
      relationshipLabels: [],
      behaviorLabels: ['BULK', 'NEWSLETTER']
    })
  })

  it('keeps sensitive or weakly evidenced senders out of the safe category', () => {
    expect(suggestSenderTags({
      addresses: ['jane.doe@example.com'],
      displayNames: ['Jane Doe'],
      hasBulkHeaders: false,
      promotionalMessages: 0,
      transactionalMessages: 0,
      sensitiveMessages: 1
    })).toEqual({
      identityLabels: ['ORGANIZATION'],
      sectorLabels: [],
      relationshipLabels: [],
      behaviorLabels: ['REVIEW']
    })

    expect(suggestSenderTags({
      addresses: ['jane.doe@example.com'],
      displayNames: ['Jane Doe'],
      hasBulkHeaders: false,
      promotionalMessages: 0,
      transactionalMessages: 0,
      sensitiveMessages: 0
    })).toEqual({
      identityLabels: ['ORGANIZATION'],
      sectorLabels: [],
      relationshipLabels: [],
      behaviorLabels: []
    })

    expect(suggestSenderTags({
      addresses: ['jane.doe@example.com'],
      displayNames: ['Jane Doe'],
      hasBulkHeaders: false,
      promotionalMessages: 0,
      transactionalMessages: 0,
      sensitiveMessages: 0,
      hasSentCorrespondence: true
    })).toMatchObject({
      identityLabels: ['PERSON', 'ORGANIZATION'],
      relationshipLabels: ['KNOWN_CONTACT']
    })

    expect(suggestSenderTags({
      addresses: ['sarah@gmail.com'],
      displayNames: ['Sarah'],
      hasBulkHeaders: false,
      promotionalMessages: 0,
      transactionalMessages: 0,
      sensitiveMessages: 0,
      hasSentCorrespondence: true
    })).toMatchObject({
      identityLabels: ['PERSON'],
      relationshipLabels: ['KNOWN_CONTACT']
    })

    expect(suggestSenderTags({
      addresses: ['alerts@example.com'],
      displayNames: ['Account Alert'],
      hasBulkHeaders: false,
      promotionalMessages: 0,
      transactionalMessages: 0,
      sensitiveMessages: 0,
      suspiciousMessages: 1
    })).toMatchObject({
      identityLabels: ['ORGANIZATION'],
      behaviorLabels: ['SPAM_SUSPICIOUS']
    })
  })

  it('requires relationship evidence before a named sender becomes a person', () => {
    const base = {
      addresses: ['contact@hollyfullerlaw.com'],
      displayNames: [],
      hasBulkHeaders: false,
      promotionalMessages: 0,
      transactionalMessages: 0,
      sensitiveMessages: 0
    }

    expect(suggestSenderTags({
      ...base,
      domains: ['hollyfullerlaw.com']
    }).identityLabels).toEqual(['ORGANIZATION'])
    expect(suggestSenderTags({
      ...base,
      addresses: ['holly.fuller@hollyfullerlaw.com'],
      displayNames: ['Holly Fuller'],
      domains: ['hollyfullerlaw.com']
    }).identityLabels).toEqual(['ORGANIZATION'])
    expect(suggestSenderTags({
      ...base,
      addresses: ['holly.fuller@hollyfullerlaw.com'],
      displayNames: ['Holly Fuller'],
      domains: ['hollyfullerlaw.com'],
      hasKnownIndividual: true
    }).identityLabels).toEqual(['PERSON', 'ORGANIZATION'])
    expect(suggestSenderTags({
      ...base,
      addresses: ['john.smith@ti.com'],
      displayNames: ['John Smith'],
      domains: ['ti.com'],
      hasKnownIndividual: true
    }).identityLabels).toEqual(['PERSON', 'ORGANIZATION'])
    expect(suggestSenderTags({
      ...base,
      addresses: ['john.smith@ti.com'],
      displayNames: ['John Smith'],
      domains: ['ti.com'],
      hasPersonalCorrespondence: true
    }).identityLabels).toEqual(['PERSON', 'ORGANIZATION'])
    expect(suggestSenderTags({
      ...base,
      addresses: ['alex@ti.com', 'jordan@ti.com'],
      domains: ['ti.com']
    }).identityLabels).toEqual(['ORGANIZATION'])
    expect(suggestSenderTags({
      ...base,
      addresses: ['alex@gmail.com', 'jordan@gmail.com'],
      domains: ['gmail.com']
    }).identityLabels).toEqual([])
  })

  it('recognizes legal, government, healthcare, and state-domain affiliations', () => {
    expect(getDomainAffiliationClues('hollyfullerlaw.com')).toContain('LEGAL')
    expect(getDomainAffiliationClues('flawless.com')).not.toContain('LEGAL')
    expect(getDomainAffiliationClues('garlandtx.gov')).toContain('GOVERNMENT')
    expect(getDomainAffiliationClues('health.example.com')).toContain('HEALTHCARE')
    expect(getDomainAffiliationClues('state.tx.us')).toContain('GOVERNMENT')
    expect(getDomainAffiliationClues('marketing.example.com')).toContain('SALES_MARKETING')
    expect(getDomainAffiliationClues('travel.example.com')).toContain('TRAVEL')
    expect(getDomainAffiliationClues('insurance.example.com')).toContain('INSURANCE')
    expect(getDomainAffiliationClues('restaurant.example.com')).toContain('DINING')
  })

  it('combines sector clues with independent identity and behavior labels', () => {
    expect(suggestSenderTags({
      addresses: ['alex@airline.example'],
      displayNames: ['Alex Smith'],
      hasBulkHeaders: true,
      promotionalMessages: 2,
      transactionalMessages: 0,
      sensitiveMessages: 0,
      hasKnownIndividual: true,
      domains: ['airline.example'],
      sectorClues: ['TRAVEL', 'DINING']
    })).toEqual({
      identityLabels: ['PERSON', 'ORGANIZATION'],
      sectorLabels: ['TRAVEL', 'DINING', 'SALES_MARKETING'],
      relationshipLabels: ['KNOWN_CONTACT'],
      behaviorLabels: ['BULK', 'NEWSLETTER']
    })
  })
})

describe('analyzeMessageContent', () => {
  it('detects promotion, sensitive terms, and multiple suspicious patterns', () => {
    expect(analyzeMessageContent(
      'Special offer',
      'Claim your prize now. Verify your account or it will be locked. Your password is needed.'
    )).toEqual({
      sensitiveTerms: ['password'],
      bodySignals: ['promotion', 'transactional', 'suspicious']
    })
  })

  it('detects direct personal invitations without treating a generic lunch offer as personal', () => {
    expect(analyzeMessageContent('', 'Would you like to grab lunch next week?').bodySignals)
      .toContain('personal')
    expect(analyzeMessageContent('', 'Join us for our complimentary lunch and learn').bodySignals)
      .not.toContain('personal')
  })

  it('flags strong card and free-shipment bait without treating ordinary shipment notices as spam', () => {
    expect(analyzeMessageContent('Please obtain your card', '').bodySignals)
      .toContain('suspicious')
    expect(analyzeMessageContent('Shipment of free stuff', '').bodySignals)
      .toContain('suspicious')
    expect(analyzeMessageContent('Your card shipment is confirmed', '').bodySignals)
      .not.toContain('suspicious')
  })

  it('extracts travel, insurance, dining, healthcare, and legal clues without retaining text', () => {
    const signals = analyzeMessageContent(
      'Insurance policy renewal and restaurant reservation',
      'Your flight itinerary and hotel are confirmed. Contact your doctor or attorney if needed.'
    )
    expect(signals.bodySignals).toEqual(expect.arrayContaining([
      'travel',
      'insurance',
      'dining',
      'healthcare',
      'legal'
    ]))
  })

  it('detects job-related messages as employment sector clues', () => {
    expect(analyzeMessageContent('New job alert', '').bodySignals).toContain('employment')
    expect(getDomainAffiliationClues('jobrapidoalert.com')).toContain('EMPLOYMENT')
  })

  it('parses message text into signals without persisting the body', async () => {
    const source = Buffer.from(
      'From: offers@example.com\r\n'
      + 'Content-Type: text/plain; charset=utf-8\r\n'
      + '\r\n'
      + 'Special offer: save 20% today. Claim your prize and verify your account.'
    )

    await expect(analyzeMessageSource(source, 'Monthly update')).resolves.toEqual({
      sensitiveTerms: [],
      bodySignals: ['promotion', 'suspicious']
    })
  })

  it('handles a source sample truncated inside an oversized MIME header', async () => {
    const source = Buffer.from(
      'From: offers@example.com\r\n'
      + 'Subject: Special offer\r\n'
      + `X-Huge: ${'a'.repeat(maxMessageSourceBytes * 2)}\r\n\r\n`
      + 'This body is beyond the source sample.'
    ).subarray(0, maxMessageSourceBytes)

    await expect(analyzeMessageSource(source, 'Special offer')).resolves.toEqual({
      sensitiveTerms: [],
      bodySignals: ['promotion']
    })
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
