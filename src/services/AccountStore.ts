import { mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync, chmodSync, existsSync } from 'node:fs'
import { join, resolve } from 'node:path'
import Database from 'better-sqlite3'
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
        category TEXT NOT NULL DEFAULT 'Unknown',
        disposition TEXT NOT NULL DEFAULT 'PENDING',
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
    `)
    db.close()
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
