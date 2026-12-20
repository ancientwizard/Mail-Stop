import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { AccountStore } from '../../services/AccountStore'
import { defaultImapHost, inferProvider } from '../../services/ImapProviderDefaults'

const temporaryDirectories: string[] = []

afterEach(() => {
  for (const directory of temporaryDirectories.splice(0)) {
    rmSync(directory, { recursive: true, force: true })
  }
})

function createStore(): { store: AccountStore; root: string } {
  const root = mkdtempSync(join(tmpdir(), 'mail-stop-'))
  temporaryDirectories.push(root)
  return { store: new AccountStore(root), root }
}

describe('AccountStore', () => {
  it('creates isolated account configuration and database projects', () => {
    const { store } = createStore()
    const account = store.add({
      name: 'lydia',
      email: 'lydia@example.com',
      provider: 'gmail',
      host: 'imap.gmail.com',
      port: 993,
      secure: true,
      authType: 'password'
    })

    expect(account.name).toBe('lydia')
    expect(store.list().map((item) => item.name)).toEqual(['lydia'])

    store.initializeDatabase('lydia')
    const db = store.openDatabase('lydia')
    expect(db.prepare('SELECT COUNT(*) AS count FROM messages').get()).toEqual({ count: 0 })
    db.close()
  })

  it('stores credentials separately and rejects unsafe account names', () => {
    const { store } = createStore()
    store.add({
      name: 'personal',
      email: 'user@verizon.net',
      provider: 'aol',
      host: 'imap.aol.com',
      port: 993,
      secure: true,
      authType: 'password'
    })

    store.setCredentials('personal', {
      username: 'user@verizon.net',
      password: 'test-app-password',
      authType: 'password'
    })

    const credentialPath = join(store.projectPath('personal'), 'credentials.json')
    expect(JSON.parse(readFileSync(credentialPath, 'utf8'))).toMatchObject({
      username: 'user@verizon.net'
    })
    expect(store.getCredentials('personal').password).toBe('test-app-password')
    expect(() => store.get('../bad')).toThrow('Account names')
  })
})

describe('IMAP provider defaults', () => {
  it('infers Gmail and AOL-hosted Verizon accounts from their email domains', () => {
    expect(inferProvider('lmagoola62@gmail.com')).toBe('gmail')
    expect(inferProvider('user@verizon.net')).toBe('aol')
    expect(defaultImapHost(inferProvider('user@gmail.com'))).toBe('imap.gmail.com')
    expect(defaultImapHost(inferProvider('user@verizon.net'))).toBe('imap.aol.com')
  })

  it('requires an explicit host for unknown providers', () => {
    expect(inferProvider('user@example.org')).toBe('imap')
    expect(defaultImapHost('imap')).toBeUndefined()
  })
})
