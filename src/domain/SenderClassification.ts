export type SenderIdentityLabel = 'PERSON' | 'ORGANIZATION'
export type SenderSectorLabel =
  | 'GOVERNMENT'
  | 'HEALTHCARE'
  | 'LEGAL'
  | 'EDUCATION'
  | 'FINANCIAL'
  | 'SALES_MARKETING'
  | 'TRAVEL'
  | 'INSURANCE'
  | 'DINING'
  | 'EMPLOYMENT'
export type SenderRelationshipLabel = 'KNOWN_CONTACT' | 'PERSONAL_CORRESPONDENCE'
export type SenderBehaviorLabel = 'BULK' | 'NEWSLETTER' | 'TRANSACTIONAL' | 'REVIEW' | 'SPAM_SUSPICIOUS'

export interface SenderSignals {
  addresses: string[]
  displayNames: string[]
  hasBulkHeaders: boolean
  promotionalMessages: number
  transactionalMessages: number
  sensitiveMessages: number
  suspiciousMessages?: number
  hasSentCorrespondence?: boolean
  hasPersonalCorrespondence?: boolean
  hasKnownIndividual?: boolean
  domains?: string[]
  sectorClues?: SenderSectorLabel[]
}

export interface SenderSuggestion {
  identityLabels: SenderIdentityLabel[]
  sectorLabels: SenderSectorLabel[]
  relationshipLabels: SenderRelationshipLabel[]
  behaviorLabels: SenderBehaviorLabel[]
}

export function assessIndividualEvidence(
  addresses: string[],
  sentCorrespondents: ReadonlySet<string>,
  personalAddresses: ReadonlySet<string>
): {
  hasKnownIndividual: boolean
  hasPersonalCorrespondence: boolean
  hasSentCorrespondence: boolean
} {
  const allAddressesSent = addresses.length > 0
    && addresses.every((address) => sentCorrespondents.has(address))
  const allAddressesPersonal = addresses.length > 0
    && addresses.every((address) => personalAddresses.has(address))
  const allAddressesKnown = addresses.length > 0
    && addresses.every((address) =>
      sentCorrespondents.has(address) || personalAddresses.has(address)
    )
  return {
    hasKnownIndividual: allAddressesKnown,
    hasPersonalCorrespondence: allAddressesPersonal,
    hasSentCorrespondence: allAddressesSent
  }
}

export function suggestSenderDisplayName(
  rootDomain: string,
  displayNameCounts: ReadonlyMap<string, number>,
  totalMessages: number,
  exactAddressCount: number
): string {
  const names = [...displayNameCounts.entries()]
    .map(([name, count]) => [name.trim(), count] as const)
    .filter(([name, count]) => name.length > 0 && count > 0)
  const mostCommon = names.sort((a, b) => b[1] - a[1])[0]

  if (
    mostCommon
    && mostCommon[1] >= totalMessages * 0.6
  ) {
    return mostCommon[0].slice(0, 120)
  }
  return exactAddressCount > 1 ? 'Multiple senders' : rootDomain
}

const roleAddressPattern = /^(no[\W_]*reply|newsletter|promo|deals|marketing|sales|support|info|billing|alerts|notifications|updates|receipts)(?:[\W_]|$)/i
const personLocalPartPattern = /^[a-z]+[._-][a-z]+(?:[._-]?[0-9]{0,3})?$/i
const organizationNamePattern = /\b(inc|llc|ltd|corp|company|team|support|service|store|shop|bank|university|newsletter)\b/i
const legalOrganizationNamePattern = /\b(?:law firm|law office|attorneys|legal counsel|llp|pllc)\b/i
const personalMailboxDomains = new Set([
  'aol.com',
  'att.net',
  'bellsouth.net',
  'charter.net',
  'comcast.net',
  'cox.net',
  'earthlink.net',
  'fastmail.com',
  'gmail.com',
  'gmx.com',
  'hotmail.com',
  'icloud.com',
  'live.com',
  'mac.com',
  'me.com',
  'msn.com',
  'outlook.com',
  'protonmail.com',
  'proton.me',
  'sbcglobal.net',
  'verizon.net',
  'yahoo.com'
])
const usStateLabels = new Set([
  'al', 'alabama', 'ak', 'alaska', 'az', 'arizona', 'ar', 'arkansas',
  'ca', 'california', 'co', 'colorado', 'ct', 'connecticut', 'de', 'delaware',
  'fl', 'florida', 'ga', 'georgia', 'hi', 'hawaii', 'id', 'idaho',
  'il', 'illinois', 'in', 'indiana', 'ia', 'iowa', 'ks', 'kansas',
  'ky', 'kentucky', 'la', 'louisiana', 'me', 'maine', 'md', 'maryland',
  'ma', 'massachusetts', 'mi', 'michigan', 'mn', 'minnesota', 'ms', 'mississippi',
  'mo', 'missouri', 'mt', 'montana', 'ne', 'nebraska', 'nv', 'nevada',
  'nh', 'newhampshire', 'nj', 'newjersey', 'nm', 'newmexico', 'ny', 'newyork',
  'nc', 'northcarolina', 'nd', 'northdakota', 'oh', 'ohio', 'ok', 'oklahoma',
  'or', 'oregon', 'pa', 'pennsylvania', 'ri', 'rhodeisland', 'sc', 'southcarolina',
  'sd', 'southdakota', 'tn', 'tennessee', 'tx', 'texas', 'ut', 'utah',
  'vt', 'vermont', 'va', 'virginia', 'wa', 'washington', 'wv', 'westvirginia',
  'wi', 'wisconsin', 'wy', 'wyoming'
])
const legalDomainPattern = /(?:^|[.-])(?:law|lawfirm|lawoffice|legal|attorneys?|lawyers?|counsel|llp|pllc)(?:[.-]|$)|(?:law|lawfirm|lawoffice|legal|attorneys?|lawyers?|counsel|llp|pllc)$/i
const domainAffiliationPatterns: ReadonlyArray<readonly [SenderSectorLabel, RegExp]> = [
  ['GOVERNMENT', /(?:\.gov$|(?:^|[.-])(?:government|city|county|dmv|state)(?:[.-]|$))/i],
  ['EDUCATION', /(?:\.edu$|(?:^|[.-])(?:school|college|university)(?:[.-]|$))/i],
  ['EMPLOYMENT', /(?:job|career|employment|staffing|recruit)/i],
  ['HEALTHCARE', /(?:health|medical|clinic|hospital|pharma)/i],
  ['FINANCIAL', /(?:bank|creditunion|mortgage|finance|financial)/i],
  ['SALES_MARKETING', /(?:sales|marketing|advertising|adtech|promo|campaign|crm)/i],
  ['TRAVEL', /(?:travel|airline|airways|airport|hotel|resort|cruise|booking|flight)/i],
  ['INSURANCE', /(?:insurance|insurer|coverage|claims|policy)/i],
  ['DINING', /(?:restaurant|dining|cafe|food|eatery|takeout)/i]
]

export function suggestSenderTags(signals: SenderSignals): SenderSuggestion {
  const names = signals.displayNames.filter(Boolean)
  const isOrganizationMailbox = signals.hasBulkHeaders
    || signals.addresses.some((address) => roleAddressPattern.test(address.slice(0, address.lastIndexOf('@'))))
    || names.some((name) =>
      organizationNamePattern.test(name) || legalOrganizationNamePattern.test(name)
    )
  const hasHumanIdentity = names.some((name) => {
    const words = name.trim().split(/\s+/)
    return words.length >= 2 && words.length <= 4 && !organizationNamePattern.test(name)
  }) || signals.addresses.some((address) =>
    personLocalPartPattern.test(address.slice(0, address.lastIndexOf('@')))
  )
  const hasKnownIndividual = signals.hasKnownIndividual
    ?? (signals.hasPersonalCorrespondence
      || (signals.hasSentCorrespondence === true
        && (hasHumanIdentity || signals.addresses.length === 1)))
  const affiliationDomains = signals.domains
    ?? signals.addresses.map((address) => address.slice(address.lastIndexOf('@') + 1))
  const hasOrganizationAffiliation = affiliationDomains.some(
    (domain) => !personalMailboxDomains.has(domain.toLowerCase())
  )

  const identityLabels = new Set<SenderIdentityLabel>()
  if (hasKnownIndividual) identityLabels.add('PERSON')
  if (isOrganizationMailbox || hasOrganizationAffiliation) identityLabels.add('ORGANIZATION')

  const relationshipLabels: SenderRelationshipLabel[] = []
  if (hasKnownIndividual) relationshipLabels.push('KNOWN_CONTACT')
  if (signals.hasPersonalCorrespondence) relationshipLabels.push('PERSONAL_CORRESPONDENCE')

  const behaviorLabels: SenderBehaviorLabel[] = []
  if (signals.hasBulkHeaders) behaviorLabels.push('BULK')
  if (signals.promotionalMessages > 0) behaviorLabels.push('NEWSLETTER')
  if (signals.transactionalMessages > 0) behaviorLabels.push('TRANSACTIONAL')
  if (signals.sensitiveMessages > 0) behaviorLabels.push('REVIEW')
  if ((signals.suspiciousMessages ?? 0) > 0) behaviorLabels.push('SPAM_SUSPICIOUS')

  const sectorLabels = new Set([
    ...(signals.domains ?? []).flatMap(getDomainAffiliationClues),
    ...(signals.sectorClues ?? [])
  ])
  if (signals.promotionalMessages > 0) sectorLabels.add('SALES_MARKETING')
  return {
    identityLabels: [...identityLabels],
    sectorLabels: [...sectorLabels],
    relationshipLabels,
    behaviorLabels
  }
}

export function getDomainAffiliationClues(domain: string): SenderSectorLabel[] {
  const normalized = domain.toLowerCase()
  const labels = normalized.split('.')
  const domainStem = labels.slice(0, -1).join('.')
  const clues = domainAffiliationPatterns
    .filter(([, pattern]) => pattern.test(normalized))
    .map(([clue]) => clue)

  if (legalDomainPattern.test(domainStem)) clues.unshift('LEGAL')
  if (
    normalized.endsWith('.us')
    && labels.some((label) => usStateLabels.has(label.replace(/[^a-z]/g, '')))
    && !clues.includes('GOVERNMENT')
  ) {
    clues.push('GOVERNMENT')
  }
  return clues
}
