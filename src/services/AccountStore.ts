import { mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync, chmodSync, existsSync } from 'node:fs'
import { join, resolve } from 'node:path'
import Database from 'better-sqlite3'
import type {
  SenderBehaviorLabel,
  SenderIdentityLabel,
  SenderRelationshipLabel
} from '../domain/SenderClassification'
import type { AccountConfig, AccountCredentials } from '../types/Account'

export class AccountStore {
  constructor(private readonly projectsRoot = resolve(process.cwd(), 'projects')) {
    mkdirSync(this.projectsRoot, { recursive: true })
  }

  getProjectsRoot(): string {
    return this.projectsRoot
  }

  list(): AccountConfig[] {
    return readdirSync(this.projectsRoot, { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => this.tryReadConfig(entry.name))
      .filter((config): config is AccountConfig => config !== null)
      .sort((a, b) => a.name.localeCompare(b.name))
  }

  exists(name: string): boolean {
    return existsSync(this.projectPath(name, 'config.json'))
  }

  add(config: Omit<AccountConfig, 'createdAt' | 'updatedAt'>): AccountConfig {
    this.assertName(config.name)
    if (this.exists(config.name)) throw new Error(`Account "${config.name}" already exists`)

    mkdirSync(this.projectPath(config.name), { recursive: true })
    const timestamp = new Date().toISOString()
    const fullConfig: AccountConfig = { ...config, createdAt: timestamp, updatedAt: timestamp }
    this.writeConfig(fullConfig)
    this.openDatabase(config.name).close()
    return fullConfig
  }

  update(name: string, patch: Partial<Omit<AccountConfig, 'name' | 'createdAt'>>): AccountConfig {
    const config = this.get(name)
    const updated: AccountConfig = {
      ...config,
      ...patch,
      name: config.name,
      createdAt: config.createdAt,
      updatedAt: new Date().toISOString()
    }
    this.writeConfig(updated)
    return updated
  }

  get(name: string): AccountConfig {
    this.assertName(name)
    const config = this.tryReadConfig(name)
    if (!config) throw new Error(`Account "${name}" was not found`)
    return config
  }

  remove(name: string): void {
    this.assertName(name)
    if (!this.exists(name)) throw new Error(`Account "${name}" was not found`)
    rmSync(this.projectPath(name), { recursive: true, force: false })
  }

  setCredentials(name: string, credentials: AccountCredentials): void {
    this.assertName(name)
    this.get(name)
    const path = this.projectPath(name, 'credentials.json')
    writeFileSync(path, JSON.stringify(credentials, null, 2), { encoding: 'utf8', mode: 0o600 })
    if (process.platform !== 'win32') chmodSync(path, 0o600)
  }

  getCredentials(name: string): AccountCredentials {
    this.assertName(name)
    const path = this.projectPath(name, 'credentials.json')
    if (!existsSync(path)) throw new Error(`Credentials for "${name}" are not configured`)
    return JSON.parse(readFileSync(path, 'utf8')) as AccountCredentials
  }

  openDatabase(name: string): Database.Database {
    this.assertName(name)
    this.get(name)
    return new Database(this.projectPath(name, 'inbox.sqlite'))
  }

  initializeDatabase(name: string): void {
    const db = this.openDatabase(name)
    db.exec(`
      PRAGMA journal_mode = WAL;
      CREATE TABLE IF NOT EXISTS sync_state (
        folder TEXT PRIMARY KEY,
        uidvalidity INTEGER,
        last_uid INTEGER NOT NULL DEFAULT 0,
        updated_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS sent_correspondents (
        folder TEXT NOT NULL,
        uid INTEGER NOT NULL,
        correspondent TEXT NOT NULL,
        PRIMARY KEY (folder, uid, correspondent)
      );
      CREATE INDEX IF NOT EXISTS idx_sent_correspondents_address
        ON sent_correspondents(correspondent);
      CREATE TABLE IF NOT EXISTS messages (
        folder TEXT NOT NULL,
        uid INTEGER NOT NULL,
        message_id TEXT,
        sender_address TEXT NOT NULL,
        display_name TEXT NOT NULL DEFAULT '',
        subject TEXT NOT NULL DEFAULT '',
        received_at TEXT,
        unread INTEGER NOT NULL DEFAULT 0,
        list_id TEXT,
        list_unsubscribe TEXT,
        precedence TEXT,
        sensitive_terms TEXT NOT NULL DEFAULT '',
        body_signals TEXT NOT NULL DEFAULT '',
        body_distillation TEXT,
        PRIMARY KEY (folder, uid)
      );
      CREATE INDEX IF NOT EXISTS idx_messages_sender ON messages(sender_address);
      CREATE TABLE IF NOT EXISTS sender_groups (
        root_domain TEXT PRIMARY KEY,
        exact_addresses TEXT NOT NULL,
        total_messages INTEGER NOT NULL DEFAULT 0,
        unread_messages INTEGER NOT NULL DEFAULT 0,
        first_seen TEXT,
        last_seen TEXT,
        display_name TEXT NOT NULL DEFAULT '',
        suggested_display_name TEXT NOT NULL DEFAULT '',
        display_name_manual INTEGER NOT NULL DEFAULT 0,
        category TEXT NOT NULL DEFAULT 'Unknown',
        suggested_category TEXT NOT NULL DEFAULT 'Unknown',
        sender_type TEXT NOT NULL DEFAULT 'UNKNOWN',
        suggested_sender_type TEXT NOT NULL DEFAULT 'UNKNOWN',
        category_manual INTEGER NOT NULL DEFAULT 0,
        sender_type_manual INTEGER NOT NULL DEFAULT 0,
        identity_labels TEXT,
        suggested_identity_labels TEXT,
        identity_labels_manual INTEGER NOT NULL DEFAULT 0,
        sector_labels TEXT,
        suggested_sector_labels TEXT,
        sector_labels_manual INTEGER NOT NULL DEFAULT 0,
        relationship_labels TEXT,
        suggested_relationship_labels TEXT,
        relationship_labels_manual INTEGER NOT NULL DEFAULT 0,
        behavior_labels TEXT,
        suggested_behavior_labels TEXT,
        behavior_labels_manual INTEGER NOT NULL DEFAULT 0,
        disposition TEXT NOT NULL DEFAULT 'PENDING',
        disposition_status TEXT NOT NULL DEFAULT 'NONE',
        trash_retention_weeks INTEGER NOT NULL DEFAULT 0,
        updated_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS audit_log (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        action TEXT NOT NULL,
        message_id TEXT,
        sender_address TEXT,
        previous_state TEXT,
        result TEXT NOT NULL,
        created_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS filing_rules (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        name TEXT NOT NULL COLLATE NOCASE UNIQUE,
        filters_json TEXT NOT NULL,
        destination_template TEXT NOT NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS filing_rule_moves (
        source_folder TEXT NOT NULL,
        source_uid INTEGER NOT NULL,
        source_uidvalidity INTEGER NOT NULL,
        destination_folder TEXT NOT NULL,
        rule_id INTEGER NOT NULL,
        moved_at TEXT NOT NULL,
        PRIMARY KEY (source_folder, source_uid, source_uidvalidity)
      );
    `)
    this.ensureColumn(db, 'sender_groups', 'display_name', "TEXT NOT NULL DEFAULT ''")
    this.ensureColumn(db, 'sender_groups', 'suggested_display_name', "TEXT NOT NULL DEFAULT ''")
    this.ensureColumn(db, 'sender_groups', 'display_name_manual', 'INTEGER NOT NULL DEFAULT 0')
    this.ensureColumn(db, 'sender_groups', 'suggested_category', "TEXT NOT NULL DEFAULT 'Unknown'")
    this.ensureColumn(db, 'sender_groups', 'sender_type', "TEXT NOT NULL DEFAULT 'UNKNOWN'")
    this.ensureColumn(db, 'sender_groups', 'suggested_sender_type', "TEXT NOT NULL DEFAULT 'UNKNOWN'")
    this.ensureColumn(db, 'sender_groups', 'category_manual', 'INTEGER NOT NULL DEFAULT 0')
    this.ensureColumn(db, 'sender_groups', 'sender_type_manual', 'INTEGER NOT NULL DEFAULT 0')
    this.ensureColumn(db, 'sender_groups', 'identity_labels', 'TEXT')
    this.ensureColumn(db, 'sender_groups', 'suggested_identity_labels', 'TEXT')
    this.ensureColumn(db, 'sender_groups', 'identity_labels_manual', 'INTEGER NOT NULL DEFAULT 0')
    this.ensureColumn(db, 'sender_groups', 'sector_labels', 'TEXT')
    this.ensureColumn(db, 'sender_groups', 'suggested_sector_labels', 'TEXT')
    this.ensureColumn(db, 'sender_groups', 'sector_labels_manual', 'INTEGER NOT NULL DEFAULT 0')
    this.ensureColumn(db, 'sender_groups', 'relationship_labels', 'TEXT')
    this.ensureColumn(db, 'sender_groups', 'suggested_relationship_labels', 'TEXT')
    this.ensureColumn(db, 'sender_groups', 'relationship_labels_manual', 'INTEGER NOT NULL DEFAULT 0')
    this.ensureColumn(db, 'sender_groups', 'behavior_labels', 'TEXT')
    this.ensureColumn(db, 'sender_groups', 'suggested_behavior_labels', 'TEXT')
    this.ensureColumn(db, 'sender_groups', 'behavior_labels_manual', 'INTEGER NOT NULL DEFAULT 0')
    this.ensureColumn(db, 'sender_groups', 'disposition_status', "TEXT NOT NULL DEFAULT 'NONE'")
    this.ensureColumn(db, 'sender_groups', 'trash_retention_weeks', 'INTEGER NOT NULL DEFAULT 0')
    this.ensureColumn(db, 'messages', 'body_signals', "TEXT NOT NULL DEFAULT ''")
    this.ensureColumn(db, 'messages', 'body_distillation', 'TEXT')
    this.migrateLegacySenderLabels(db)
    db.prepare(`
      UPDATE sender_groups
      SET disposition_status = CASE
        WHEN disposition IN ('PENDING', 'KEEP') THEN 'NONE' ELSE 'QUEUED' END
      WHERE disposition_status = 'NONE' AND disposition NOT IN ('PENDING', 'KEEP')
    `).run()
    db.exec(`
      UPDATE sender_groups
      SET display_name = root_domain, suggested_display_name = root_domain
      WHERE display_name = '' AND suggested_display_name = ''
    `)
    db.close()
  }

  resetEmailIndex(name: string): void {
    this.initializeDatabase(name)
    const db = this.openDatabase(name)
    try {
      db.transaction(() => {
        db.prepare('DELETE FROM messages').run()
        db.prepare('DELETE FROM sender_groups').run()
        db.prepare('DELETE FROM sync_state').run()
        db.prepare('DELETE FROM sent_correspondents').run()
        db.prepare('DELETE FROM filing_rule_moves').run()
      })()
    } finally {
      db.close()
    }
  }

  projectPath(name: string, ...parts: string[]): string {
    this.assertName(name)
    return join(this.projectsRoot, name, ...parts)
  }

  private assertName(name: string): void {
    if (!/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$/.test(name)) {
      throw new Error('Account names may contain letters, numbers, dots, underscores, and hyphens')
    }
  }

  private ensureColumn(
    db: Database.Database,
    table: string,
    column: string,
    definition: string
  ): void {
    const columns = db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>
    if (!columns.some((item) => item.name === column)) {
      db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`)
    }
  }

  private migrateLegacySenderLabels(db: Database.Database): void {
    const rows = db.prepare(`
      SELECT root_domain, sender_type, suggested_sender_type, category, suggested_category,
        sender_type_manual, category_manual, identity_labels, suggested_identity_labels,
        sector_labels, suggested_sector_labels, relationship_labels,
        suggested_relationship_labels, behavior_labels, suggested_behavior_labels
      FROM sender_groups
    `).all() as Array<{
      root_domain: string
      sender_type: string
      suggested_sender_type: string
      category: string
      suggested_category: string
      sender_type_manual: number
      category_manual: number
      identity_labels: string | null
      suggested_identity_labels: string | null
      sector_labels: string | null
      suggested_sector_labels: string | null
      relationship_labels: string | null
      suggested_relationship_labels: string | null
      behavior_labels: string | null
      suggested_behavior_labels: string | null
    }>
    const update = db.prepare(`
      UPDATE sender_groups SET
        identity_labels = COALESCE(identity_labels, ?),
        suggested_identity_labels = COALESCE(suggested_identity_labels, ?),
        identity_labels_manual = CASE WHEN identity_labels IS NULL THEN ? ELSE identity_labels_manual END,
        sector_labels = COALESCE(sector_labels, '[]'),
        suggested_sector_labels = COALESCE(suggested_sector_labels, '[]'),
        relationship_labels = COALESCE(relationship_labels, ?),
        suggested_relationship_labels = COALESCE(suggested_relationship_labels, ?),
        relationship_labels_manual = CASE WHEN relationship_labels IS NULL THEN ? ELSE relationship_labels_manual END,
        behavior_labels = COALESCE(behavior_labels, ?),
        suggested_behavior_labels = COALESCE(suggested_behavior_labels, ?),
        behavior_labels_manual = CASE WHEN behavior_labels IS NULL THEN ? ELSE behavior_labels_manual END
      WHERE root_domain = ?
    `)

    const migrate = db.transaction(() => {
      for (const row of rows) {
        const legacySafe = row.category === 'Individual / Safe'
        const legacyBulk = row.category === 'Organization / Bulk'
        const suggestedSafe = row.suggested_category === 'Individual / Safe'
        const suggestedBulk = row.suggested_category === 'Organization / Bulk'
        const legacyIdentity = legacyIdentityLabels(row.sender_type, legacySafe, legacyBulk)
        const suggestedIdentity = legacyIdentityLabels(
          row.suggested_sender_type,
          suggestedSafe,
          suggestedBulk
        )
        const currentRelationships: SenderRelationshipLabel[] = legacySafe ? ['KNOWN_CONTACT'] : []
        const suggestedRelationships: SenderRelationshipLabel[] = suggestedSafe
          ? ['KNOWN_CONTACT']
          : []
        const currentBehaviors = legacyBehaviorLabels(row.category)
        const suggestedBehaviors = legacyBehaviorLabels(row.suggested_category)

        update.run(
          JSON.stringify(legacyIdentity),
          JSON.stringify(suggestedIdentity),
          row.sender_type_manual === 1
            || (row.category_manual === 1 && (legacySafe || legacyBulk)) ? 1 : 0,
          JSON.stringify(currentRelationships),
          JSON.stringify(suggestedRelationships),
          legacySafe && row.category_manual === 1 ? 1 : 0,
          JSON.stringify(currentBehaviors),
          JSON.stringify(suggestedBehaviors),
          row.category_manual === 1 && !legacySafe ? 1 : 0,
          row.root_domain
        )
      }
    })
    migrate()
  }

  private tryReadConfig(name: string): AccountConfig | null {
    const path = this.projectPath(name, 'config.json')
    if (!existsSync(path)) return null
    return JSON.parse(readFileSync(path, 'utf8')) as AccountConfig
  }

  private writeConfig(config: AccountConfig): void {
    mkdirSync(this.projectPath(config.name), { recursive: true })
    writeFileSync(this.projectPath(config.name, 'config.json'), JSON.stringify(config, null, 2), 'utf8')
  }
}

function legacyIdentityLabels(
  senderType: string,
  safeCategory: boolean,
  bulkCategory: boolean
): SenderIdentityLabel[] {
  if (senderType === 'PERSON' || safeCategory) return ['PERSON']
  if (senderType === 'ORGANIZATION' || bulkCategory) return ['ORGANIZATION']
  return []
}

function legacyBehaviorLabels(category: string): SenderBehaviorLabel[] {
  switch (category) {
    case 'Organization / Bulk':
      return ['BULK']
    case 'Newsletter or Promotion':
      return ['NEWSLETTER']
    case 'Transactional':
      return ['TRANSACTIONAL']
    case 'Review':
      return ['REVIEW']
    case 'Spam / Suspicious':
      return ['SPAM_SUSPICIOUS']
    default:
      return []
  }
}
