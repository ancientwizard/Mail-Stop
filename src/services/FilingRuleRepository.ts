import type Database from 'better-sqlite3'
import type { FilingRule, FilingRuleDraft } from '../domain/FilingRule'
import { parseFilingRuleDraft } from '../domain/FilingRule'

interface FilingRuleRow {
  id: number
  name: string
  filters_json: string
  destination_template: string
  created_at: string
  updated_at: string
}

export class DuplicateFilingRuleNameError extends Error {
  constructor(name: string) {
    super(`A filing rule named "${name}" already exists for this inbox`)
    this.name = 'DuplicateFilingRuleNameError'
  }
}

export class FilingRuleRepository {
  constructor(private readonly db: Database.Database) {}

  list(): FilingRule[] {
    const rows = this.db.prepare(`
      SELECT id, name, filters_json, destination_template, created_at, updated_at
      FROM filing_rules
      ORDER BY name COLLATE NOCASE, id
    `).all() as FilingRuleRow[]
    return rows.map((row) => this.mapRow(row))
  }

  getById(id: number): FilingRule | null {
    const row = this.db.prepare(`
      SELECT id, name, filters_json, destination_template, created_at, updated_at
      FROM filing_rules
      WHERE id = ?
    `).get(id) as FilingRuleRow | undefined
    return row ? this.mapRow(row) : null
  }

  create(draft: FilingRuleDraft): FilingRule {
    this.assertUniqueName(draft.name)
    const now = new Date().toISOString()
    const result = this.db.prepare(`
      INSERT INTO filing_rules (name, filters_json, destination_template, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?)
    `).run(
      draft.name,
      JSON.stringify(draft.filters),
      draft.destinationTemplate,
      now,
      now
    )
    return this.get(Number(result.lastInsertRowid))
  }

  update(id: number, draft: FilingRuleDraft): FilingRule | null {
    if (!this.exists(id)) return null
    this.assertUniqueName(draft.name, id)
    this.db.prepare(`
      UPDATE filing_rules
      SET name = ?, filters_json = ?, destination_template = ?, updated_at = ?
      WHERE id = ?
    `).run(
      draft.name,
      JSON.stringify(draft.filters),
      draft.destinationTemplate,
      new Date().toISOString(),
      id
    )
    return this.get(id)
  }

  remove(id: number): boolean {
    return this.db.prepare('DELETE FROM filing_rules WHERE id = ?').run(id).changes === 1
  }

  private get(id: number): FilingRule {
    const row = this.db.prepare(`
      SELECT id, name, filters_json, destination_template, created_at, updated_at
      FROM filing_rules
      WHERE id = ?
    `).get(id) as FilingRuleRow | undefined
    if (!row) throw new Error(`Saved filing rule ${id} could not be read after writing`)
    return this.mapRow(row)
  }

  private exists(id: number): boolean {
    return this.db.prepare('SELECT 1 FROM filing_rules WHERE id = ?').get(id) !== undefined
  }

  private assertUniqueName(name: string, excludingId?: number): void {
    const duplicate = this.db.prepare(`
      SELECT 1 FROM filing_rules
      WHERE name = ? COLLATE NOCASE AND (? IS NULL OR id != ?)
    `).get(name, excludingId ?? null, excludingId ?? null)
    if (duplicate) throw new DuplicateFilingRuleNameError(name)
  }

  private mapRow(row: FilingRuleRow): FilingRule {
    const parsed = parseFilingRuleDraft({
      name: row.name,
      filters: JSON.parse(row.filters_json) as unknown,
      destinationTemplate: row.destination_template
    })
    if (!parsed) throw new Error(`Saved filing rule ${row.id} contains invalid data`)
    return {
      id: row.id,
      ...parsed,
      createdAt: row.created_at,
      updatedAt: row.updated_at
    }
  }
}
