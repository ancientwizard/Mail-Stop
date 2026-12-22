#!/usr/bin/env node

import { Command, Option } from 'commander'
import Database from 'better-sqlite3'
import { existsSync } from 'node:fs'
import { createInterface } from 'node:readline/promises'
import { AccountStore } from '../services/AccountStore'
import { collectActionPreview } from '../services/ActionPreview'
import {
  collectClassificationFeedback,
  formatClassificationFeedback
} from '../services/ClassificationFeedback'
import {
  formatActionExecutionResult,
  formatActionPreflight,
  formatActionPreview
} from '../services/ActionOutputFormatter'
import { ImapAnalyzer } from '../services/ImapAnalyzer'
import { ImapActionExecutor } from '../services/ImapActionExecutor'
import { ImapFolderManager } from '../services/ImapFolderManager'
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

program
  .command('reset-email')
  .description('Clear a local email index for a fresh scan; does not change the mailbox')
  .argument('<name>', 'account project name')
  .option('--force', 'confirm intent to reset local email data')
  .action(async (name: string, options: { force?: boolean }) => {
    if (!options.force) {
      throw new Error('Refusing to reset local email data; repeat with --force')
    }
    const config = store.get(name)
    if (!process.stdin.isTTY || !process.stdout.isTTY) {
      throw new Error('Local email reset requires an interactive terminal for typed confirmation')
    }

    console.log(`This clears indexed messages, sender groups, sync checkpoints, and sent-contact evidence for "${name}".`)
    console.log('Manual tags and dispositions will be removed. Account settings, credentials, and audit history are preserved.')
    console.log('This command only clears local data; it does not connect to or change the mailbox.')
    console.log('Stop any running analyze or reprocess command for this account before continuing.')

    const readline = createInterface({ input: process.stdin, output: process.stdout })
    let answer: string
    try {
      answer = await readline.question(`Type "${config.name}" to continue: `)
    } finally {
      readline.close()
    }
    if (answer !== config.name) {
      console.log('Reset cancelled.')
      return
    }

    store.resetEmailIndex(config.name)
    console.log(`Cleared local email index for "${config.name}".`)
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
  .command('execute')
  .description('Preview queued actions, or explicitly move eligible indexed mail to Trash')
  .argument('<name>', 'account project name')
  .option('--execute', 'connect to IMAP and perform supported live actions')
  .option('--trash-folder <folder>', 'exact IMAP Trash path when autodetection is ambiguous or unavailable')
  .action(async (
    name: string,
    options: { execute?: boolean; trashFolder?: string }
  ) => {
    const config = store.get(name)
    store.initializeDatabase(name)
    const db = store.openDatabase(name)
    try {
      const preview = collectActionPreview(db)
      console.log(formatActionPreview(config.name, preview))
      if (!options.execute) {
        return
      }
      if (!process.stdin.isTTY || !process.stdout.isTTY) {
        throw new Error('Live execution requires an interactive terminal for typed confirmation')
      }

      const credentials = store.getCredentials(name)
      const result = await new ImapActionExecutor().execute(
        config,
        credentials,
        db,
        async (preflight) => {
          console.log(formatActionPreflight(preflight))
          const readline = createInterface({ input: process.stdin, output: process.stdout })
          try {
            const answer = await readline.question('> ')
            return answer === 'EXECUTE'
          } finally {
            readline.close()
          }
        },
        options.trashFolder
      )

      console.log(formatActionExecutionResult(result))
    } finally {
      db.close()
    }
  })

const folder = program.command('folder').description('Inspect and manage live IMAP folders')

folder
  .command('status')
  .argument('<name>', 'account project name')
  .argument('<folder-path>', 'exact folder path reported by the IMAP server')
  .option('--senders', 'scan messages and report counts by sender')
  .action(async (
    name: string,
    folderPath: string,
    options: { senders?: boolean }
  ) => {
    const config = store.get(name)
    const credentials = store.getCredentials(name)
    const status = await new ImapFolderManager().status(
      config,
      credentials,
      folderPath,
      options.senders
    )
    if (!status.found) {
      console.log(`Folder "${folderPath}": not found`)
      return
    }
    if (status.selectable === false) {
      console.log(`Folder "${folderPath}": found, but it is a non-selectable hierarchy node`)
      return
    }

    console.log(`Folder "${status.path}": found`)
    console.log(`Messages: ${status.messageCount}`)
    if (status.senders) {
      console.log('Sender counts (live message headers):')
      if (status.senders.length === 0) {
        console.log('  No messages found.')
      } else {
        for (const sender of status.senders) {
          console.log(`  ${sender.sender}\t${sender.messageCount}`)
        }
      }
    }
  })

folder
  .command('create')
  .argument('<name>', 'account project name')
  .argument('<folder-path>', 'exact folder path to create')
  .action(async (name: string, folderPath: string) => {
    const config = store.get(name)
    const credentials = store.getCredentials(name)
    const result = await new ImapFolderManager().create(config, credentials, folderPath)
    console.log(result.created
      ? `Created IMAP folder "${result.path}".`
      : `IMAP folder "${result.path}" already exists.`)
  })

folder
  .command('remove')
  .argument('<name>', 'account project name')
  .argument('<folder-path>', 'exact folder path to remove')
  .option(
    '--move-contents-to-trash',
    'move every message to the server-detected Trash folder before removal'
  )
  .option('--trash-folder <folder>', 'exact IMAP Trash path if autodetection is ambiguous')
  .action(async (
    name: string,
    folderPath: string,
    options: { moveContentsToTrash?: boolean; trashFolder?: string }
  ) => {
    const config = store.get(name)
    const credentials = store.getCredentials(name)
    const result = await new ImapFolderManager().remove(
      config,
      credentials,
      folderPath,
      {
        moveContentsToTrash: options.moveContentsToTrash,
        trashFolder: options.trashFolder,
        confirm: async ({ path, messageCount, trashFolder }) => {
          if (!process.stdin.isTTY || !process.stdout.isTTY) {
            throw new Error('Folder removal requires an interactive terminal for typed confirmation')
          }
          if (messageCount > 0) {
            console.log(`This will move ${messageCount} message(s) from "${path}" to "${trashFolder}".`)
          } else {
            console.log(`This will remove the empty folder "${path}".`)
          }
          const readline = createInterface({ input: process.stdin, output: process.stdout })
          try {
            const answer = await readline.question(`Type "${path}" to confirm: `)
            return answer === path
          } finally {
            readline.close()
          }
        }
      }
    )
    if (result.cancelled) {
      console.log('Folder removal cancelled.')
      return
    }
    console.log(result.movedMessageCount > 0
      ? `Removed IMAP folder "${result.path}" after moving ${result.movedMessageCount} message(s) to Trash.`
      : `Removed empty IMAP folder "${result.path}".`)
  })

program
  .command('analyze')
  .argument('<name>', 'account project name')
  .option('--folder <folder>', 'IMAP folder path to scan (default: INBOX; --sent-mail auto-detects)')
  .option(
    '--limit <count>',
    'maximum number of messages to scan (default: all remaining)',
    Number.parseInt
  )
  .option('--sent-mail', 'treat this folder as Sent Mail for safe-correspondent evidence')
  .option(
    '--reprocess',
    'refetch the entire IMAP folder and refresh analysis of already indexed messages'
  )
  .action(async (
    name: string,
    options: { folder?: string; limit?: number; sentMail?: boolean; reprocess?: boolean }
  ) => {
    if (options.sentMail && options.folder?.toLowerCase() === 'inbox') {
      throw new Error('--sent-mail cannot use INBOX; omit --folder to auto-detect Sent or specify its IMAP path')
    }
    if (options.reprocess && options.limit) {
      throw new Error('--reprocess cannot be combined with --limit')
    }

    const config = store.get(name)
    const credentials = store.getCredentials(name)
    store.initializeDatabase(name)
    const db = store.openDatabase(name)

    try {
      const target = options.sentMail
        ? (options.folder ? `Sent folder "${options.folder}"` : 'auto-detected Sent folder')
        : (options.folder ?? 'INBOX')
      console.log(`Analyzing ${config.email} (${target}) read-only...`)
      const result = await new ImapAnalyzer().analyze(config, credentials, db, {
        folder: options.folder,
        limit: options.limit,
        sentMail: options.sentMail,
        reprocess: options.reprocess
      })
      if (options.sentMail) console.log(`Sent folder: ${result.folder}`)
      console.log(`Processed: ${result.processed}`)
      if (result.processed > 0) {
        console.log(`Oldest processed email (UTC): ${result.oldestReceivedAt ?? 'unavailable'}`)
        console.log(`Newest processed email (UTC): ${result.newestReceivedAt ?? 'unavailable'}`)
      }
      console.log(`Sender groups: ${result.senderGroups}`)
      console.log(`Checkpoint UID: ${result.lastUid}`)
    } finally {
      db.close()
    }
  })

program
  .command('status')
  .argument('<name>', 'account project name')
  .action(async (name: string) => {
    const config = store.get(name)
    const folders = await new ImapFolderManager().listFolders(
      config,
      store.getCredentials(name)
    )
    store.initializeDatabase(name)
    const db = store.openDatabase(name)
    try {
      const messages = db.prepare('SELECT COUNT(*) AS count FROM messages').get() as { count: number }
      const groups = db.prepare('SELECT COUNT(*) AS count FROM sender_groups').get() as { count: number }
      console.log(`${config.name}\t${config.email}\t${messages.count} messages\t${groups.count} sender groups`)
      console.log('Live IMAP folders:')
      if (folders.length === 0) {
        console.log('  (none reported)')
      } else {
        for (const folder of folders) {
          const isNoSelect = [...(folder.flags ?? [])]
            .some((flag) => flag.toLowerCase() === '\\noselect')
          const attributes = [
            ...(folder.specialUse ? [folder.specialUse] : []),
            ...(isNoSelect && folder.specialUse?.toLowerCase() !== '\\noselect'
              ? ['\\Noselect']
              : [])
          ]
          const suffix = attributes.length > 0 ? ` [${attributes.join(', ')}]` : ''
          console.log(`  ${JSON.stringify(folder.path)}${suffix}`)
        }
      }
    } finally {
      db.close()
    }
  })

program
  .command('classification-feedback')
  .description('Review local sender labels and classification clues without connecting to mail')
  .option('--account <name>', 'inspect one configured account instead of all accounts')
  .option('--verbose', 'list each manually tagged domain and its aggregate clues')
  .action((options: { account?: string; verbose?: boolean }) => {
    const accounts = options.account
      ? [store.get(options.account)]
      : store.list()
    if (accounts.length === 0) {
      console.log('No accounts configured.')
      return
    }

    for (const account of accounts) {
      const databasePath = store.projectPath(account.name, 'inbox.sqlite')
      if (!existsSync(databasePath)) {
        console.log(`${account.name}: no local indexed database.`)
        continue
      }
      const db = new Database(databasePath, { readonly: true, fileMustExist: true })
      try {
        console.log(formatClassificationFeedback(
          collectClassificationFeedback(db, account.name),
          options.verbose
        ))
      } finally {
        db.close()
      }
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
  mail-stop reset-email <name> --force
  mail-stop credentials set <name> --username <address> --password-env <variable>
  mail-stop credentials status <name>
  mail-stop analyze <name> [--folder <path>] [--limit <count>] [--sent-mail] [--reprocess]
  mail-stop execute <name> [--execute] [--trash-folder <exact-path>]
  mail-stop folder status <name> <exact-path> [--senders]
  mail-stop folder create <name> <exact-path>
  mail-stop folder remove <name> <exact-path> [--move-contents-to-trash] [--trash-folder <exact-path>]
  mail-stop classification-feedback [--account <name>] [--verbose]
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
