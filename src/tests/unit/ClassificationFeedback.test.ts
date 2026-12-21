import Database from 'better-sqlite3'
import { afterEach, describe, expect, it } from 'vitest'
import {
  collectClassificationFeedback,
  formatClassificationFeedback
} from '../../services/ClassificationFeedback'

describe('ClassificationFeedback', () => {
  let db: Database.Database | undefined

  afterEach(() => {
    db?.close()
    db = undefined
  })

  it('reports manual-label disagreements and clue counts without exposing message contents', () => {
    db = new Database(':memory:')
    db.exec(`
      CREATE TABLE sender_groups (
        root_domain TEXT PRIMARY KEY,
        exact_addresses TEXT NOT NULL,
        total_messages INTEGER NOT NULL,
        identity_labels TEXT NOT NULL,
        suggested_identity_labels TEXT NOT NULL,
        identity_labels_manual INTEGER NOT NULL,
        sector_labels TEXT NOT NULL,
        suggested_sector_labels TEXT NOT NULL,
        sector_labels_manual INTEGER NOT NULL,
        relationship_labels TEXT NOT NULL,
        suggested_relationship_labels TEXT NOT NULL,
        relationship_labels_manual INTEGER NOT NULL,
        behavior_labels TEXT NOT NULL,
        suggested_behavior_labels TEXT NOT NULL,
        behavior_labels_manual INTEGER NOT NULL
      );
      CREATE TABLE messages (
        sender_address TEXT NOT NULL,
        subject TEXT NOT NULL,
        body_signals TEXT NOT NULL,
        sensitive_terms TEXT NOT NULL
      );
      INSERT INTO sender_groups VALUES (
        'samplelaw.com', '["person@samplelaw.com"]', 2,
        '["ORGANIZATION"]', '["PERSON"]', 1,
        '["LEGAL"]', '["LEGAL"]', 1,
        '[]', '[]', 0,
        '["REVIEW"]', '[]', 1
      );
      INSERT INTO sender_groups VALUES (
        'ti.com', '["alex@ti.com","sam@ti.com"]', 1,
        '["PERSON"]', '["PERSON"]', 1,
        '[]', '[]', 0,
        '["KNOWN_CONTACT"]', '[]', 1,
        '[]', '[]', 0
      );
      INSERT INTO messages VALUES (
        'person@samplelaw.com', 'Meet with our attorney about the legal filing', 'transactional', 'legal'
      );
      INSERT INTO messages VALUES (
        'alex@ti.com', 'Lunch next week?', '', ''
      );
    `)

    const report = collectClassificationFeedback(db, 'Example')
    const output = formatClassificationFeedback(report, true)

    expect(report.manuallyTaggedGroups).toBe(2)
    expect(report.suggestedIdentities).toBe(2)
    expect(report.suggestedSectors).toBe(1)
    expect(report.suggestedRelationships).toBe(0)
    expect(report.suggestedBehaviors).toBe(0)
    expect(report.groupsWithoutSuggestions).toBe(0)
    expect(report.facetDisagreements).toBe(3)
    expect(output).toContain('run analyze --reprocess to refresh them')
    expect(output).toContain('LEGAL (ORGANIZATION 1)')
    expect(output).toContain('lunch 1')
    expect(output).toContain('transactional 1')
    expect(output).toContain('sensitive terms: legal 1')
    expect(output).not.toContain('person@samplelaw.com')
    expect(output).not.toContain('Meet with our attorney')
    expect(output).not.toContain('Lunch next week')
  })
})
