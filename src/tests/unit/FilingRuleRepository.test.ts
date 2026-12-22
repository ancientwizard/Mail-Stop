import Database from 'better-sqlite3'
import { afterEach, describe, expect, it } from 'vitest'
import {
  DuplicateFilingRuleNameError,
  FilingRuleRepository
} from '../../services/FilingRuleRepository'

describe('FilingRuleRepository', () => {
  let db: Database.Database | undefined

  afterEach(() => {
    db?.close()
    db = undefined
  })

  it('persists, updates, and removes saved filing rules', () => {
    db = new Database(':memory:')
    db.exec(`
      CREATE TABLE filing_rules (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        name TEXT NOT NULL COLLATE NOCASE UNIQUE,
        filters_json TEXT NOT NULL,
        destination_template TEXT NOT NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      )
    `)
    const repository = new FilingRuleRepository(db)
    const saved = repository.create({
      name: 'Tax receipts',
      filters: [{ field: 'subject', operator: 'contains', value: 'receipt' }],
      destinationTemplate: 'Taxes/{YYYY}'
    })

    expect(new FilingRuleRepository(db).list()).toEqual([saved])
    expect(repository.getById(saved.id)).toEqual(saved)
    expect(repository.getById(saved.id + 1)).toBeNull()
    expect(repository.update(saved.id, {
      name: 'Tax statements',
      filters: [{ field: 'sender', operator: 'doesNotContain', value: 'promo' }],
      destinationTemplate: 'Taxes/{YYYY-MM}'
    })).toMatchObject({
      id: saved.id,
      name: 'Tax statements',
      destinationTemplate: 'Taxes/{YYYY-MM}',
      filters: [{ field: 'sender', operator: 'doesNotContain', value: 'promo' }]
    })
    expect(repository.remove(saved.id)).toBe(true)
    expect(repository.list()).toEqual([])
  })

  it('rejects case-insensitive duplicate names', () => {
    db = new Database(':memory:')
    db.exec(`
      CREATE TABLE filing_rules (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        name TEXT NOT NULL COLLATE NOCASE UNIQUE,
        filters_json TEXT NOT NULL,
        destination_template TEXT NOT NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      )
    `)
    const repository = new FilingRuleRepository(db)
    const draft = {
      name: 'Receipts',
      filters: [{ field: 'subject' as const, operator: 'contains' as const, value: 'receipt' }],
      destinationTemplate: 'Receipts/{YYYY}'
    }
    repository.create(draft)

    expect(() => repository.create({ ...draft, name: 'receipts' }))
      .toThrow(DuplicateFilingRuleNameError)
  })
})
