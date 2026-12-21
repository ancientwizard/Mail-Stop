import type Database from 'better-sqlite3'
import type {
  SenderBehaviorLabel,
  SenderIdentityLabel,
  SenderRelationshipLabel,
  SenderSectorLabel
} from '../domain/SenderClassification'
import { getDomainAffiliationClues } from '../domain/SenderClassification'
import { SenderAddress } from '../domain/SenderAddress'

export interface ClassificationFeedbackGroup {
  rootDomain: string
  exactAddressCount: number
  totalMessages: number
  identityLabels: SenderIdentityLabel[]
  suggestedIdentityLabels: SenderIdentityLabel[]
  manualIdentityLabels: SenderIdentityLabel[] | null
  sectorLabels: SenderSectorLabel[]
  suggestedSectorLabels: SenderSectorLabel[]
  manualSectorLabels: SenderSectorLabel[] | null
  relationshipLabels: SenderRelationshipLabel[]
  suggestedRelationshipLabels: SenderRelationshipLabel[]
  manualRelationshipLabels: SenderRelationshipLabel[] | null
  behaviorLabels: SenderBehaviorLabel[]
  suggestedBehaviorLabels: SenderBehaviorLabel[]
  manualBehaviorLabels: SenderBehaviorLabel[] | null
  domainClues: string[]
  subjectClues: Map<string, number>
  bodySignals: Map<string, number>
  sensitiveTerms: Map<string, number>
}

export interface ClassificationFeedbackReport {
  accountName: string
  totalGroups: number
  manuallyTaggedGroups: number
  manuallyTaggedIdentities: number
  manuallyTaggedSectors: number
  manuallyTaggedRelationships: number
  manuallyTaggedBehaviors: number
  suggestedIdentities: number
  suggestedSectors: number
  suggestedRelationships: number
  suggestedBehaviors: number
  groupsWithoutSuggestions: number
  facetDisagreements: number
  groups: ClassificationFeedbackGroup[]
}

const subjectPatterns: ReadonlyArray<readonly [string, RegExp]> = [
  ['lunch', /\blunch\b/i],
  ['coffee', /\bcoffee\b/i],
  ['catch-up', /\bcatch(?:ing)? up\b/i],
  ['meeting', /\bmeeting\b/i],
  ['meet', /\bmeet\b/i],
  ['dinner', /\bdinner\b/i],
  ['attorney', /\battorney\b/i],
  ['lawyer', /\blawyer\b/i],
  ['counsel', /\bcounsel\b/i],
  ['law firm', /\blaw firm\b/i],
  ['litigation', /\blitigation\b/i],
  ['court', /\bcourt\b/i],
  ['legal', /\blegal\b/i]
]

interface SenderGroupRow {
  root_domain: string
  exact_addresses: string
  total_messages: number
  identity_labels: string
  suggested_identity_labels: string
  identity_labels_manual: number
  sector_labels: string
  suggested_sector_labels: string
  sector_labels_manual: number
  relationship_labels: string
  suggested_relationship_labels: string
  relationship_labels_manual: number
  behavior_labels: string
  suggested_behavior_labels: string
  behavior_labels_manual: number
}

interface MessageClueRow {
  subject: string
  body_signals: string
  sensitive_terms: string
}

export function collectClassificationFeedback(
  db: Database.Database,
  accountName: string
): ClassificationFeedbackReport {
  const totalGroups = (db.prepare(
    'SELECT COUNT(*) AS count FROM sender_groups'
  ).get() as { count: number }).count

  const suggestionCoverage = db.prepare(`
    SELECT
      COALESCE(SUM(json_array_length(suggested_identity_labels) > 0), 0) AS identities,
      COALESCE(SUM(json_array_length(suggested_sector_labels) > 0), 0) AS sectors,
      COALESCE(SUM(json_array_length(suggested_relationship_labels) > 0), 0) AS relationships,
      COALESCE(SUM(json_array_length(suggested_behavior_labels) > 0), 0) AS behaviors,
      COALESCE(SUM(
        json_array_length(suggested_identity_labels) = 0
        AND json_array_length(suggested_sector_labels) = 0
        AND json_array_length(suggested_relationship_labels) = 0
        AND json_array_length(suggested_behavior_labels) = 0
      ), 0) AS without_suggestions
    FROM sender_groups
  `).get() as {
    identities: number
    sectors: number
    relationships: number
    behaviors: number
    without_suggestions: number
  }

  const rows = db.prepare(`
    SELECT root_domain, exact_addresses, total_messages,
      identity_labels, suggested_identity_labels, identity_labels_manual,
      sector_labels, suggested_sector_labels, sector_labels_manual,
      relationship_labels, suggested_relationship_labels, relationship_labels_manual,
      behavior_labels, suggested_behavior_labels, behavior_labels_manual
    FROM sender_groups
    WHERE identity_labels_manual = 1 OR sector_labels_manual = 1
      OR relationship_labels_manual = 1 OR behavior_labels_manual = 1
    ORDER BY total_messages DESC, root_domain COLLATE NOCASE
  `).all() as SenderGroupRow[]

  const getMessages = db.prepare(`
    SELECT subject, body_signals, sensitive_terms
    FROM messages
    WHERE sender_address IN (SELECT value FROM json_each(?))
  `)

  const groups = rows.map((row): ClassificationFeedbackGroup => {
    const addresses = parseAddresses(row.exact_addresses)
    const subjectClues = new Map<string, number>()
    const bodySignals = new Map<string, number>()
    const sensitiveTerms = new Map<string, number>()

    for (const message of getMessages.all(JSON.stringify(addresses)) as MessageClueRow[]) {
      for (const [clue, pattern] of subjectPatterns) {
        if (pattern.test(message.subject)) {
          subjectClues.set(clue, (subjectClues.get(clue) ?? 0) + 1)
        }
      }
      for (const signal of message.body_signals.split(',').filter(Boolean)) {
        bodySignals.set(signal, (bodySignals.get(signal) ?? 0) + 1)
      }
      for (const term of message.sensitive_terms.split(',').filter(Boolean)) {
        sensitiveTerms.set(term, (sensitiveTerms.get(term) ?? 0) + 1)
      }
    }

    const domainClues = new Set(
      [row.root_domain, ...addresses.map((address) => new SenderAddress(address).domain())]
        .flatMap(getDomainAffiliationClues)
    )
    const identityLabels = parseLabelArray<SenderIdentityLabel>(row.identity_labels)
    const suggestedIdentityLabels = parseLabelArray<SenderIdentityLabel>(
      row.suggested_identity_labels
    )
    const sectorLabels = parseLabelArray<SenderSectorLabel>(row.sector_labels)
    const suggestedSectorLabels = parseLabelArray<SenderSectorLabel>(row.suggested_sector_labels)
    const relationshipLabels = parseLabelArray<SenderRelationshipLabel>(row.relationship_labels)
    const suggestedRelationshipLabels = parseLabelArray<SenderRelationshipLabel>(
      row.suggested_relationship_labels
    )
    const behaviorLabels = parseLabelArray<SenderBehaviorLabel>(row.behavior_labels)
    const suggestedBehaviorLabels = parseLabelArray<SenderBehaviorLabel>(
      row.suggested_behavior_labels
    )

    return {
      rootDomain: row.root_domain,
      exactAddressCount: addresses.length,
      totalMessages: row.total_messages,
      identityLabels,
      suggestedIdentityLabels,
      manualIdentityLabels: row.identity_labels_manual === 1 ? identityLabels : null,
      sectorLabels,
      suggestedSectorLabels,
      manualSectorLabels: row.sector_labels_manual === 1 ? sectorLabels : null,
      relationshipLabels,
      suggestedRelationshipLabels,
      manualRelationshipLabels: row.relationship_labels_manual === 1 ? relationshipLabels : null,
      behaviorLabels,
      suggestedBehaviorLabels,
      manualBehaviorLabels: row.behavior_labels_manual === 1 ? behaviorLabels : null,
      domainClues: [...domainClues],
      subjectClues,
      bodySignals,
      sensitiveTerms
    }
  })

  return {
    accountName,
    totalGroups,
    manuallyTaggedGroups: groups.length,
    manuallyTaggedIdentities: groups.filter((group) => group.manualIdentityLabels !== null).length,
    manuallyTaggedSectors: groups.filter((group) => group.manualSectorLabels !== null).length,
    manuallyTaggedRelationships: groups.filter(
      (group) => group.manualRelationshipLabels !== null
    ).length,
    manuallyTaggedBehaviors: groups.filter((group) => group.manualBehaviorLabels !== null).length,
    suggestedIdentities: suggestionCoverage.identities,
    suggestedSectors: suggestionCoverage.sectors,
    suggestedRelationships: suggestionCoverage.relationships,
    suggestedBehaviors: suggestionCoverage.behaviors,
    groupsWithoutSuggestions: suggestionCoverage.without_suggestions,
    facetDisagreements: groups.reduce((count, group) => count + [
      labelsDiffer(group.manualIdentityLabels, group.suggestedIdentityLabels),
      labelsDiffer(group.manualSectorLabels, group.suggestedSectorLabels),
      labelsDiffer(group.manualRelationshipLabels, group.suggestedRelationshipLabels),
      labelsDiffer(group.manualBehaviorLabels, group.suggestedBehaviorLabels)
    ].filter(Boolean).length, 0),
    groups
  }
}

export function formatClassificationFeedback(
  report: ClassificationFeedbackReport,
  verbose = false
): string {
  const lines = [
    `${report.accountName}: ${report.totalGroups} sender groups; `
      + `${report.manuallyTaggedGroups} manually tagged `
      + `(${report.manuallyTaggedIdentities} identity, ${report.manuallyTaggedSectors} sector, `
      + `${report.manuallyTaggedRelationships} relationship, ${report.manuallyTaggedBehaviors} behavior).`,
    `Current suggestions across all groups: ${report.suggestedIdentities} identity, `
      + `${report.suggestedSectors} sector, ${report.suggestedRelationships} relationship, `
      + `${report.suggestedBehaviors} behavior; ${report.groupsWithoutSuggestions} group`
      + `${report.groupsWithoutSuggestions === 1 ? ' has' : 's have'} no suggestions.`,
    `Last-analysis disagreements across manual facets: ${report.facetDisagreements}.`,
    'Suggestions shown are from the last analysis; run analyze --reprocess to refresh them.'
  ]

  const domainClues = summarizeClues(report.groups, 'domain')
  const subjectClues = summarizeClues(report.groups, 'subject')
  lines.push('Candidate clues from manually tagged groups (evidence only; not applied automatically):')
  lines.push(`  Domain: ${formatClueSummary(domainClues)}`)
  lines.push(`  Subjects: ${formatClueSummary(subjectClues)}`)
  lines.push('  Body text is not retained; stored body-signal and sensitive-term counts are shown per group.')

  if (verbose) {
    lines.push(report.groups.length > 0 ? 'Manually tagged groups:' : 'No manually tagged groups found.')
    for (const group of report.groups) {
      const tags = [
        formatManualFacet('identity', group.manualIdentityLabels, group.suggestedIdentityLabels),
        formatManualFacet('sector', group.manualSectorLabels, group.suggestedSectorLabels),
        formatManualFacet(
          'relationship',
          group.manualRelationshipLabels,
          group.suggestedRelationshipLabels
        ),
        formatManualFacet('behavior', group.manualBehaviorLabels, group.suggestedBehaviorLabels)
      ].filter(Boolean)
      const clues = [
        group.domainClues.length ? `domain: ${group.domainClues.join(', ')}` : '',
        formatCountMap('subject', group.subjectClues),
        formatCountMap('body signals', group.bodySignals),
        formatCountMap('sensitive terms', group.sensitiveTerms)
      ].filter(Boolean)

      lines.push(
        `  ${group.rootDomain} — ${group.exactAddressCount} addresses, `
        + `${group.totalMessages} messages; ${tags.join('; ') || 'no manual facet overrides'}`
      )
      lines.push(`    ${clues.length ? clues.join('; ') : 'no domain, subject, or stored-body clues'}`)
    }
  }

  return lines.join('\n')
}

type ClueSource = 'domain' | 'subject'

function summarizeClues(
  groups: ClassificationFeedbackGroup[],
  source: ClueSource
): Map<string, Map<SenderIdentityLabel, number>> {
  const summary = new Map<string, Map<SenderIdentityLabel, number>>()
  for (const group of groups) {
    if (!group.manualIdentityLabels?.length) continue
    const clues = source === 'domain'
      ? new Map(group.domainClues.map((clue) => [clue, 1]))
      : group.subjectClues
    for (const [clue, count] of clues) {
      const byIdentity = summary.get(clue) ?? new Map<SenderIdentityLabel, number>()
      for (const identity of group.manualIdentityLabels) {
        byIdentity.set(identity, (byIdentity.get(identity) ?? 0) + count)
      }
      summary.set(clue, byIdentity)
    }
  }
  return summary
}

function formatClueSummary(clues: Map<string, Map<SenderIdentityLabel, number>>): string {
  if (clues.size === 0) return 'none found'
  return [...clues.entries()]
    .map(([clue, byIdentity]) => {
      const counts = [...byIdentity.entries()]
        .map(([identity, count]) => `${identity} ${count}`)
        .join(', ')
      return `${clue} (${counts})`
    })
    .join('; ')
}

function formatManualFacet<T extends string>(
  name: string,
  manual: T[] | null,
  suggested: T[]
): string {
  if (manual === null) return ''
  return `${name} ${manual.join(', ') || 'none'} (suggested ${suggested.join(', ') || 'none'})`
}

function labelsDiffer<T extends string>(manual: T[] | null, suggested: T[]): boolean {
  return manual !== null
    && [...manual].sort().join(',') !== [...suggested].sort().join(',')
}

function formatCountMap(label: string, counts: Map<string, number>): string {
  if (counts.size === 0) return ''
  return `${label}: ${[...counts.entries()]
    .map(([clue, count]) => `${clue} ${count}`)
    .join(', ')}`
}

function parseAddresses(value: string): string[] {
  const addresses: unknown = JSON.parse(value)
  if (!Array.isArray(addresses) || addresses.some((address) => typeof address !== 'string')) {
    throw new Error('Invalid exact_addresses data in sender_groups')
  }
  return addresses
}

function parseLabelArray<T extends string>(value: string): T[] {
  const labels: unknown = JSON.parse(value)
  if (!Array.isArray(labels) || labels.some((label) => typeof label !== 'string')) {
    throw new Error('Invalid sender label data in sender_groups')
  }
  return labels as T[]
}
