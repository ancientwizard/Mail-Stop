#!/usr/bin/env node

import { Command, Option } from 'commander'
import { AccountStore } from '../services/AccountStore'
import { ImapAnalyzer } from '../services/ImapAnalyzer'
import { defaultImapHost, inferProvider } from '../services/ImapProviderDefaults'
import type { AccountConfig, AccountCredentials } from '../types/Account'

const program = new Command()
const store = new AccountStore(
  process.env.MAIL_STOP_PROJECTS_DIR
    ? requireAbsolute(process.env.MAIL_STOP_PROJECTS_DIR)
    : undefined
)

program
  .name('mail-stop')
  .description('Safely index and clean isolated email inboxes')
  .version('0.1.0')

const account = program.command('account').description('Manage inbox account projects')

account
  .command('add')
  .argument('<name>', 'unique project name')
  .requiredOption('--email <address>', 'account email address')
  .addOption(
    new Option('--provider <provider>', 'mail provider')
      .choices(['gmail', 'aol', 'imap'])
  )
  .option('--host <host>', 'IMAP hostname')
  .option('--port <port>', 'IMAP port', Number.parseInt)
  .option('--secure', 'use implicit TLS')
  .action((name: string, options: Record<string, unknown>) => {
    const email = options.email as string
    const provider = (options.provider as AccountConfig['provider'] | undefined) ?? inferProvider(email)
    const host = typeof options.host === 'string'
      ? options.host
      : defaultImapHost(provider) ?? ''
    const port = typeof options.port === 'number'
      ? options.port
      : 993
    const secure = options.secure !== false

    if (!host) throw new Error('--host is required for provider "imap"')

    const created = store.add({
      name,
      email,
      provider,
      host,
      port,
      secure,
      authType: 'password'
    })
    console.log(`Added account "${created.name}"`)
    store.initializeDatabase(created.name)
    console.log(store.projectPath(created.name))
  })

account.command('list').description('List configured accounts').action(() => {
  const configs = store.list()
  if (configs.length === 0) {
    console.log('No accounts configured.')
    return
  }
  for (const config of configs) {
    console.log(`${config.name}\t${config.email}\t${config.host}:${config.port}`)
  }
})

account
  .command('update')
  .argument('<name>', 'account project name')
  .option('--email <address>', 'account email address')
  .option('--provider <provider>', 'mail provider')
  .option('--host <host>', 'IMAP hostname')
  .option('--port <port>', 'IMAP port', Number.parseInt)
  .option('--secure <boolean>', 'use implicit TLS', parseBoolean)
  .action((name: string, options: Record<string, unknown>) => {
    const provider = options.provider as AccountConfig['provider'] | undefined
    if (provider && !['gmail', 'aol', 'imap'].includes(provider)) {
      throw new Error('--provider must be gmail, aol, or imap')
    }
    const updated = store.update(name, {
      ...(typeof options.email === 'string' ? { email: options.email } : {}),
      ...(provider ? { provider } : {}),
      ...(typeof options.host === 'string' ? { host: options.host } : {}),
      ...(typeof options.port === 'number' ? { port: options.port } : {}),
      ...(typeof options.secure === 'boolean' ? { secure: options.secure } : {})
    })
    console.log(`Updated account "${updated.name}"`)
  })

account
  .command('remove')
  .argument('<name>', 'account project name')
  .option('--force', 'confirm account folder deletion')
  .action((name: string, options: { force?: boolean }) => {
    if (!options.force) throw new Error('Refusing to remove an account; repeat with --force')
    store.remove(name)
    console.log(`Removed account "${name}"`)
  })

const credentials = program.command('credentials').description('Manage account credentials')

credentials
  .command('set')
  .argument('<name>', 'account project name')
  .requiredOption('--username <username>', 'IMAP username')
  .option('--password <password>', 'IMAP app password')
  .option('--password-env <name>', 'name of an environment variable containing the password')
  .action((name: string, options: Record<string, unknown>) => {
    let password = typeof options.password === 'string' ? options.password : ''
    if (typeof options.passwordEnv === 'string') {
      password = process.env[options.passwordEnv] ?? ''
      if (!password) throw new Error(`Environment variable ${options.passwordEnv} is not set`)
    }
    if (!password) throw new Error('Provide --password or --password-env')

    const credentials: AccountCredentials = {
      username: options.username as string,
      password,
      authType: 'password'
    }
    store.setCredentials(name, credentials)
    console.log(`Updated credentials for "${name}"`)
  })

credentials.command('status').argument('<name>').action((name: string) => {
  const accountConfig = store.get(name)
  const credentials = store.getCredentials(name)

  console.log(`Account: ${accountConfig.name}`)
  console.log(`Email: ${accountConfig.email}`)
  console.log(`Provider: ${accountConfig.provider}`)
  console.log(`IMAP server: ${accountConfig.host}:${accountConfig.port}`)
  console.log(`TLS: ${accountConfig.secure ? 'enabled' : 'disabled'}`)
  console.log(`Username: ${credentials.username}`)
  console.log(`Authentication: ${credentials.authType}`)
  console.log(`Secret stored: ${credentials.password ? 'yes' : 'no'}`)
})

program
  .command('analyze')
  .argument('<name>', 'account project name')
  .option('--folder <folder>', 'IMAP folder to scan', 'INBOX')
  .option('--limit <count>', 'maximum incremental messages in this run', Number.parseInt)
  .action(async (name: string, options: { folder: string; limit?: number }) => {
    const config = store.get(name)
    const credentials = store.getCredentials(name)
    store.initializeDatabase(name)
    const db = store.openDatabase(name)

    try {
      console.log(`Analyzing ${config.email} (${options.folder}) read-only...`)
      const result = await new ImapAnalyzer().analyze(config, credentials, db, {
        folder: options.folder,
        limit: options.limit
      })
      console.log(`Processed: ${result.processed}`)
      console.log(`Sender groups: ${result.senderGroups}`)
      console.log(`Checkpoint UID: ${result.lastUid}`)
    } finally {
      db.close()
    }
  })

program
  .command('status')
  .argument('<name>', 'account project name')
  .action((name: string) => {
    const config = store.get(name)
    store.initializeDatabase(name)
    const db = store.openDatabase(name)
    try {
      const messages = db.prepare('SELECT COUNT(*) AS count FROM messages').get() as { count: number }
      const groups = db.prepare('SELECT COUNT(*) AS count FROM sender_groups').get() as { count: number }
      console.log(`${config.name}\t${config.email}\t${messages.count} messages\t${groups.count} sender groups`)
    } finally {
      db.close()
    }
  })

program
  .command('menu')
  .description('Print the available command menu')
  .action(() => {
    console.log(`
Mail-Stop commands
  mail-stop account add <name> --email <address> [--provider gmail|aol|imap]
  mail-stop account list
  mail-stop account update <name>
  mail-stop account remove <name> --force
  mail-stop credentials set <name> --username <address> --password-env <variable>
  mail-stop credentials status <name>
  mail-stop analyze <name> [--folder INBOX] [--limit 1000]
  mail-stop status <name>
`)
  })

program.parseAsync().catch((error: unknown) => {
  const message = error instanceof Error ? error.message : String(error)
  console.error(`Error: ${message}`)
  process.exitCode = 1
})

function parseBoolean(value: string): boolean {
  if (!/^(true|false)$/i.test(value)) throw new Error('Expected true or false')
  return value.toLowerCase() === 'true'
}

function requireAbsolute(value: string): string {
  if (!value.trim()) throw new Error('MAIL_STOP_PROJECTS_DIR cannot be empty')
  return value
}
